import * as http from "node:http"
import * as crypto from "node:crypto"
import { Buffer } from "node:buffer"
import { fetch } from "scripting"
import { clearCfSession, getCfSession, isCloudflareChallenge } from "./cfSession"
import { moduleManager } from "./moduleManager"
import { validateExternalHttpUrl } from "./security"
import type { CoverDecryptRule, MediaResult } from "./types"

interface StreamAsset {
  kind: "entry_playlist" | "child_playlist" | "key" | "map" | "segment" | "media"
  address: string
  contentType: string
  data?: Uint8Array
  rewritten?: string
  rewrittenAds?: boolean
}

interface StreamSession {
  token: string
  sourceId: string
  referer: string
  headers: Record<string, string>
  hlsKey?: Uint8Array
  cencKey?: Uint8Array
  cencLayout?: CencLayout
  cencLayoutAddress?: string
  assets: Map<string, StreamAsset>
  lastUsed: number
  mediaAuthProvider?: (address: string, referer: string) => Promise<{ header: string; value: string } | null>
}

function decodeKeyBytes(raw: MediaResult["hlsKey"]): Uint8Array | undefined {
  if (!raw) return undefined
  if (raw instanceof Uint8Array) return raw
  if (Array.isArray(raw)) return Uint8Array.from(raw.map((v) => Number(v) & 0xff))
  if (typeof raw === "string") {
    const clean = raw.trim()
    if (!clean) return undefined
    if (/^[0-9a-fA-F]{32}$/.test(clean)) return new Uint8Array(Buffer.from(clean, "hex"))
    return new Uint8Array(Buffer.from(clean, "base64"))
  }
  return undefined
}

interface CencMp4Box {
  kind: string
  start: number
  body: number
  end: number
}

interface CencSample {
  offset: number
  size: number
  iv: Uint8Array
  spans: number[]
}

interface CencLayout {
  key: Uint8Array
  start: number
  moov: Uint8Array
  total: number
  samples: CencSample[]
}

const CENC_LAYOUT_ERROR = "加密视频的文件结构无法识别"

function cencReadU32(data: Uint8Array, pos: number): number {
  return ((data[pos] << 24) | (data[pos + 1] << 16) | (data[pos + 2] << 8) | data[pos + 3]) >>> 0
}

function cencReadU64(data: Uint8Array, pos: number): number {
  return cencReadU32(data, pos) * 4294967296 + cencReadU32(data, pos + 4)
}

function cencMp4Boxes(data: Uint8Array, start: number, end: number): CencMp4Box[] {
  const boxes: CencMp4Box[] = []
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let p = start
  while (p < end) {
    if (end - p < 8) throw new Error(CENC_LAYOUT_ERROR)
    let size = dv.getUint32(p, false)
    let head = 8
    if (size === 1) {
      if (end - p < 16) throw new Error(CENC_LAYOUT_ERROR)
      const hi = dv.getUint32(p + 8, false)
      const lo = dv.getUint32(p + 12, false)
      size = hi * 4294967296 + lo
      head = 16
    } else if (size === 0) {
      size = end - p
    }
    if (size < head || size > end - p) throw new Error(CENC_LAYOUT_ERROR)
    const kind = String.fromCharCode(data[p + 4], data[p + 5], data[p + 6], data[p + 7])
    boxes.push({ kind, start: p, body: p + head, end: p + size })
    p += size
  }
  return boxes
}

function cencMp4Child(data: Uint8Array, start: number, end: number, kind: string): CencMp4Box | null {
  try {
    for (const box of cencMp4Boxes(data, start, end)) {
      if (box.kind === kind) return box
    }
  } catch {}
  return null
}

function cencMp4Table(data: Uint8Array, box: CencMp4Box, skip: number, width: number): { rows: Uint8Array; count: number } {
  if (box.end - box.body < skip + 4) throw new Error(CENC_LAYOUT_ERROR)
  const count = cencReadU32(data, box.body + skip)
  const rows = data.subarray(box.body + skip + 4, box.end)
  if (width > 0 && count > Math.floor(rows.length / width)) throw new Error(CENC_LAYOUT_ERROR)
  return { rows, count }
}

function cencTrackSamples(moov: Uint8Array, track: CencMp4Box): CencSample[] {
  let table = track
  for (const kind of ["mdia", "minf", "stbl"]) {
    const child = cencMp4Child(moov, table.body, table.end, kind)
    if (!child) throw new Error(CENC_LAYOUT_ERROR)
    table = child
  }
  const description = cencMp4Child(moov, table.body, table.end, "stsd")
  if (!description || description.end - description.body < 8) throw new Error(CENC_LAYOUT_ERROR)
  const entries = cencMp4Boxes(moov, description.body + 8, description.end)
  if (entries.length === 0) throw new Error(CENC_LAYOUT_ERROR)
  const entry = entries[0]
  const fixed = entry.kind === "encv" ? 78 : entry.kind === "enca" ? 28 : 0
  if (fixed === 0) return []
  if (entries.length !== 1 || entry.end - entry.body < fixed) throw new Error(CENC_LAYOUT_ERROR)
  const protection = cencMp4Child(moov, entry.body + fixed, entry.end, "sinf")
  if (!protection) throw new Error(CENC_LAYOUT_ERROR)
  const format = cencMp4Child(moov, protection.body, protection.end, "frma")
  const scheme = cencMp4Child(moov, protection.body, protection.end, "schm")
  const information = cencMp4Child(moov, protection.body, protection.end, "schi")
  if (!format || !scheme || !information || format.end - format.body < 4 || scheme.end - scheme.body < 8) {
    throw new Error(CENC_LAYOUT_ERROR)
  }
  const schemeType = String.fromCharCode(
    moov[scheme.body + 4],
    moov[scheme.body + 5],
    moov[scheme.body + 6],
    moov[scheme.body + 7]
  )
  if (schemeType !== "cenc") throw new Error(`视频用了暂不支持的加密方式 ${schemeType}`)
  const encryption = cencMp4Child(moov, information.body, information.end, "tenc")
  if (!encryption || encryption.end - encryption.body < 24) throw new Error(CENC_LAYOUT_ERROR)
  const vector = moov[encryption.body + 7]
  if (vector !== 8 && vector !== 16) throw new Error(CENC_LAYOUT_ERROR)

  const boxes: Record<string, CencMp4Box> = {}
  for (const child of cencMp4Boxes(moov, table.body, table.end)) boxes[child.kind] = child
  const sizes = boxes["stsz"]
  const runs = boxes["stsc"]
  const auxiliary = boxes["senc"]
  if (!sizes || !runs || !auxiliary || sizes.end - sizes.body < 12 || auxiliary.end - auxiliary.body < 8) {
    throw new Error(CENC_LAYOUT_ERROR)
  }
  const uniform = cencReadU32(moov, sizes.body + 4)
  const sizeTable = cencMp4Table(moov, sizes, 8, 0)
  if (uniform === 0 && sizeTable.count > Math.floor(sizeTable.rows.length / 4)) throw new Error(CENC_LAYOUT_ERROR)
  const runTable = cencMp4Table(moov, runs, 4, 12)
  let offsetBox: CencMp4Box | undefined = boxes["stco"]
  let wide = 4
  if (boxes["co64"]) {
    offsetBox = boxes["co64"]
    wide = 8
  }
  if (!offsetBox) throw new Error(CENC_LAYOUT_ERROR)
  const offsetTable = cencMp4Table(moov, offsetBox, 4, wide)
  const subsamples = (moov[auxiliary.body + 3] & 2) !== 0
  const auxTable = cencMp4Table(moov, auxiliary, 4, 0)
  if (auxTable.count !== sizeTable.count) throw new Error(CENC_LAYOUT_ERROR)

  const samples: CencSample[] = []
  const auxRows = auxTable.rows
  let auxPos = 0
  let run = 0
  for (let chunk = 0; chunk < offsetTable.count && samples.length < sizeTable.count; chunk++) {
    while (run + 1 < runTable.count && cencReadU32(runTable.rows, (run + 1) * 12) <= chunk + 1) run++
    if (runTable.count === 0) throw new Error(CENC_LAYOUT_ERROR)
    let offset = wide === 8 ? cencReadU64(offsetTable.rows, chunk * 8) : cencReadU32(offsetTable.rows, chunk * 4)
    const samplesInChunk = cencReadU32(runTable.rows, run * 12 + 4)
    for (let j = 0; j < samplesInChunk; j++) {
      if (samples.length === sizeTable.count) break
      const sampleSize = uniform === 0 ? cencReadU32(sizeTable.rows, samples.length * 4) : uniform
      if (auxRows.length - auxPos < vector) throw new Error(CENC_LAYOUT_ERROR)
      const iv = new Uint8Array(16)
      iv.set(auxRows.subarray(auxPos, auxPos + vector), 0)
      auxPos += vector
      const spans: number[] = []
      if (subsamples) {
        if (auxRows.length - auxPos < 2) throw new Error(CENC_LAYOUT_ERROR)
        const spanCount = (auxRows[auxPos] << 8) | auxRows[auxPos + 1]
        auxPos += 2
        if (auxRows.length - auxPos < spanCount * 6) throw new Error(CENC_LAYOUT_ERROR)
        for (let s = 0; s < spanCount; s++) {
          const clear = (auxRows[auxPos] << 8) | auxRows[auxPos + 1]
          const protectedLen = cencReadU32(auxRows, auxPos + 2)
          auxPos += 6
          spans.push(clear, protectedLen)
        }
      } else {
        spans.push(0, sampleSize)
      }
      samples.push({ offset, size: sampleSize, iv, spans })
      offset += sampleSize
    }
  }
  if (samples.length !== sizeTable.count) throw new Error(CENC_LAYOUT_ERROR)

  const formatKind = moov.slice(format.body, format.body + 4)
  moov.set(formatKind, entry.start + 4)
  for (const kind of ["senc", "saiz", "saio"]) {
    const box = boxes[kind]
    if (box) moov.set(Buffer.from("free", "ascii"), box.start + 4)
  }
  moov.set(Buffer.from("free", "ascii"), protection.start + 4)
  return samples
}

function newCencLayout(moov: Uint8Array, start: number, total: number, key: Uint8Array): CencLayout {
  if (key.length !== 16 && key.length !== 24 && key.length !== 32) throw new Error("视频解密密钥无效")
  const boxes = cencMp4Boxes(moov, 0, moov.length)
  if (boxes.length !== 1 || boxes[0].kind !== "moov") throw new Error(CENC_LAYOUT_ERROR)
  const tracks = cencMp4Boxes(moov, boxes[0].body, boxes[0].end)
  const samples: CencSample[] = []
  for (const track of tracks) {
    if (track.kind !== "trak") continue
    samples.push(...cencTrackSamples(moov, track))
  }
  samples.sort((a, b) => a.offset - b.offset)
  return { key, start, moov: moov.slice(), total, samples }
}

function cencAddCounter(counter: Uint8Array, blocks: number): void {
  let carry = blocks
  for (let i = 15; i >= 0 && carry > 0; i--) {
    const value = counter[i] + (carry % 256)
    counter[i] = value & 0xff
    carry = Math.floor(carry / 256) + (value > 255 ? 1 : 0)
  }
}

function cencKeystream(layout: CencLayout, sample: CencSample, position: number, data: Uint8Array): void {
  const counter = new Uint8Array(16)
  counter.set(sample.iv)
  cencAddCounter(counter, Math.floor(position / 16))
  const algorithm = layout.key.length === 16 ? "aes-128-ctr" : layout.key.length === 24 ? "aes-192-ctr" : "aes-256-ctr"
  const cipher = crypto.createCipheriv(algorithm, layout.key, counter)
  const skip = position % 16
  if (skip > 0) cipher.update(new Uint8Array(skip))
  const out = cipher.update(data)
  data.set(out)
  cipher.final()
}

function applyCencLayout(layout: CencLayout, offset: number, data: Uint8Array): void {
  const end = offset + data.length
  const moovStart = layout.start
  const moovEnd = layout.start + layout.moov.length
  const low = Math.max(offset, moovStart)
  const high = Math.min(end, moovEnd)
  if (low < high) {
    data.set(layout.moov.subarray(low - moovStart, high - moovStart), low - offset)
  }
  let lo = 0
  let hi = layout.samples.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    const sample = layout.samples[mid]
    if (sample.offset + sample.size > offset) hi = mid
    else lo = mid + 1
  }
  for (let index = lo; index < layout.samples.length; index++) {
    const sample = layout.samples[index]
    if (sample.offset >= end) break
    let position = sample.offset
    let protectedOffset = 0
    for (let span = 0; span + 1 < sample.spans.length; span += 2) {
      position += sample.spans[span]
      const length = sample.spans[span + 1]
      const spanLow = Math.max(offset, position)
      const spanHigh = Math.min(end, position + length)
      if (spanLow < spanHigh) {
        const slice = data.subarray(spanLow - offset, spanHigh - offset)
        cencKeystream(layout, sample, protectedOffset + (spanLow - position), slice)
      }
      position += length
      protectedOffset += length
    }
  }
}

function parseCencRange(header: string, total: number): [number, number] | null {
  if (!header) return [0, total - 1]
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match) return null
  const first = match[1]
  const last = match[2]
  if (first === "" && last === "") return null
  if (first === "") {
    const suffix = Number(last)
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    return [Math.max(0, total - suffix), total - 1]
  }
  const start = Number(first)
  if (!Number.isFinite(start) || start < 0 || start >= total) return null
  let end = total - 1
  if (last !== "") {
    end = Number(last)
    if (!Number.isFinite(end) || end < start) return null
    end = Math.min(end, total - 1)
  }
  return [start, end]
}

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_IMAGE_CACHE_ITEM_BYTES = 2 * 1024 * 1024
const MAX_IMAGE_CACHE = 120
const ENCRYPTED_COVER_SOURCES = new Set(["yeguo", "huangguo-old", "huangguo-video", "huangguoai", "beabox", "heitao"])
const COVER_AES_KEY = Uint8Array.from(Buffer.from("f5d965df75336270", "utf8"))
const COVER_AES_IV = Uint8Array.from(Buffer.from("97b60394abc2fbe1", "utf8"))
const COVER_XOR_KEY = Buffer.from("2019ysapp7527", "utf8")

function detectImageMime(buf: Buffer): string | null {
  if (buf.length < 12) return null
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return "image/png"
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg"
  const head6 = buf.subarray(0, 6).toString("ascii")
  if (head6 === "GIF87a" || head6 === "GIF89a") return "image/gif"
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp"
  }
  if (buf.length >= 16 && buf.subarray(4, 8).toString("ascii") === "ftyp") {
    const brand = buf.subarray(8, 12).toString("ascii")
    if (brand === "avif" || brand === "avis") return "image/avif"
    if (["heic", "heix", "hevc", "hevx", "mif1"].includes(brand)) return "image/heic"
  }
  return null
}

function decodeTextCover(buf: Buffer): { data: Buffer; mime: string } | null {
  if (buf.length < 16) return null
  const prefix = "data:"
  for (let i = 0; i < prefix.length; i++) {
    if ((buf[i] ^ 18) !== prefix.charCodeAt(i)) return null
  }
  const decoded = Buffer.from(buf)
  const xorLimit = Math.min(4096, decoded.length)
  for (let i = 0; i < xorLimit; i++) decoded[i] ^= 18
  const text = decoded.toString("utf8")
  const comma = text.indexOf(",")
  if (comma < 0) return null
  const header = text.slice(0, comma).toLowerCase()
  if (!header.startsWith("data:image/") || !header.endsWith(";base64")) return null
  const payload = text.slice(comma + 1).replace(/\s+/g, "")
  const img = Buffer.from(payload, "base64")
  const mime = detectImageMime(img)
  return mime ? { data: img, mime } : null
}

function decryptAesProbe(
  encrypted: Buffer,
  key: Uint8Array,
  iv: Uint8Array | null,
  algorithm: "aes-cbc" | "aes-ecb",
  probeBytes = 256
): boolean {
  const probeLen = Math.min(probeBytes, encrypted.length)
  const aligned = Math.floor(probeLen / 16) * 16
  if (aligned < 16) return false
  const name = `${key.length === 16 ? "aes-128" : key.length === 24 ? "aes-192" : "aes-256"}-${algorithm === "aes-cbc" ? "cbc" : "ecb"}`
  // Scripting 的 crypto 实现要求 ECB 传入零长度 IV（null/undefined 会报 iv.length）
  const cipherIv = algorithm === "aes-ecb" ? new Uint8Array(0) : iv
  try {
    const decipher = crypto.createDecipheriv(name, key, cipherIv)
    decipher.setAutoPadding(false)
    const head = Uint8Array.from(encrypted.subarray(0, aligned))
    const probe = Buffer.concat([decipher.update(head), decipher.final()] as unknown as Uint8Array[])
    return detectImageMime(probe) !== null
  } catch {
    return false
  }
}

/** 按模块声明的 coverDecrypt 规则尝试解密（aes-cbc / aes-ecb / xor / text-xor） */
function decodeDeclaredCover(buf: Buffer, rule: CoverDecryptRule): { data: Buffer; mime: string } | null {
  const key = Uint8Array.from(Buffer.from(rule.key, "hex"))
  if (key.length === 0) return null

  if (rule.type === "aes-cbc" || rule.type === "aes-ecb") {
    const iv = rule.type === "aes-cbc" ? Uint8Array.from(Buffer.from(rule.iv || "", "hex")) : null
    if (rule.type === "aes-cbc" && (!iv || iv.length !== 16)) return null
    if (rule.type === "aes-ecb" && rule.iv) return null
    let encrypted = buf
    if (rule.type === "aes-cbc" && encrypted.length > 16 && encrypted.subarray(0, 8).toString("ascii") === "Salted__") {
      encrypted = encrypted.subarray(16)
    }
    if (encrypted.length === 0) return null
    if (rule.padding === "none" && encrypted.length % 16 !== 0) return null
    if (!decryptAesProbe(encrypted, key, iv, rule.type)) return null
    const name = `${key.length === 16 ? "aes-128" : key.length === 24 ? "aes-192" : "aes-256"}-${rule.type === "aes-cbc" ? "cbc" : "ecb"}`
    const cipherIv = rule.type === "aes-ecb" ? new Uint8Array(0) : iv
    for (const autoPadding of rule.padding === "none" ? [false] : [true, false]) {
      try {
        const decipher = crypto.createDecipheriv(name, key, cipherIv)
        decipher.setAutoPadding(autoPadding)
        const body = Uint8Array.from(encrypted)
        const plain = Buffer.concat([decipher.update(body), decipher.final()] as unknown as Uint8Array[])
        const mime = detectImageMime(plain)
        if (mime) return { data: plain, mime }
      } catch {}
    }
    return null
  }

  if (rule.type === "text-xor") {
    if (key.length !== 1) return null
    // text-xor 解密后是 data:image/...;base64 文本，不能用图片魔数做探针
    const total = rule.limit && rule.limit > 0 ? Math.min(buf.length, rule.limit) : Math.min(buf.length, 4096)
    const plain = Buffer.from(buf)
    for (let i = 0; i < total; i++) plain[i] ^= key[0]
    const text = plain.toString("utf8")
    const comma = text.indexOf(",")
    if (comma < 0) return null
    const header = text.slice(0, comma).toLowerCase()
    if (!header.startsWith("data:image/") || !header.endsWith(";base64")) return null
    const img = Buffer.from(text.slice(comma + 1).replace(/\s+/g, ""), "base64")
    const mime = detectImageMime(img)
    return mime ? { data: img, mime } : null
  }

  if (rule.type === "xor") {
    const total = rule.limit && rule.limit > 0 ? Math.min(buf.length, rule.limit) : buf.length
    const probeLen = Math.min(256, buf.length)
    const probeXor = Math.min(probeLen, total)
    const probe = Buffer.from(buf.subarray(0, probeLen))
    for (let i = 0; i < probeXor; i++) probe[i] ^= key[i % key.length]
    if (!detectImageMime(probe)) return null
    const plain = Buffer.from(buf)
    for (let i = 0; i < total; i++) plain[i] ^= key[i % key.length]
    const mime = detectImageMime(plain)
    return mime ? { data: plain, mime } : null
  }

  return null
}

export function decodeCoverBuffer(
  buf: Buffer,
  fallbackCt: string,
  rules: CoverDecryptRule[] = []
): { data: Buffer; mime: string } | null {
  const directMime = detectImageMime(buf)
  if (directMime) return { data: buf, mime: directMime }

  // 模块声明规则（api: 2 coverDecrypt）优先，未命中再回退内置启发式
  for (const rule of rules) {
    try {
      const declared = decodeDeclaredCover(buf, rule)
      if (declared) return declared
    } catch {
      // 单条规则异常不影响后续规则与内置回退
    }
  }

  const textImg = decodeTextCover(buf)
  if (textImg) return textImg

  // AES-128-CBC (支持可选 "Salted__" 16 字节头与 PKCS7 去填充)
  let encrypted = buf
  if (encrypted.length > 16 && encrypted.subarray(0, 8).toString("ascii") === "Salted__") {
    encrypted = encrypted.subarray(16)
  }
  if (encrypted.length >= 16 && encrypted.length % 16 === 0) {
    const encBytes = Uint8Array.from(encrypted)
    try {
      const decipher = crypto.createDecipheriv("aes-128-cbc", COVER_AES_KEY, COVER_AES_IV)
      const plain = Buffer.concat([decipher.update(encBytes), decipher.final()] as unknown as Uint8Array[])
      const mime = detectImageMime(plain)
      if (mime) return { data: plain, mime }
    } catch {
      try {
        const decipher = crypto.createDecipheriv("aes-128-cbc", COVER_AES_KEY, COVER_AES_IV)
        decipher.setAutoPadding(false)
        const plain = Buffer.concat([decipher.update(encBytes), decipher.final()] as unknown as Uint8Array[])
        const mime = detectImageMime(plain)
        if (mime) return { data: plain, mime }
      } catch {}
    }
  }

  // XOR "2019ysapp7527" 前 100 字节
  if (buf.length >= 12) {
    const xorPlain = Buffer.from(buf)
    const limit = Math.min(100, xorPlain.length)
    for (let i = 0; i < limit; i++) {
      xorPlain[i] ^= COVER_XOR_KEY[i % COVER_XOR_KEY.length]
    }
    const mime = detectImageMime(xorPlain)
    if (mime) return { data: xorPlain, mime }
  }

  // 单字节 XOR：首字节为 key，解密后校验魔数
  if (buf.length > 16) {
    const key = buf[0]
    const probeLen = Math.min(256, buf.length - 1)
    const probe = Buffer.allocUnsafe(probeLen)
    for (let i = 0; i < probeLen; i++) {
      probe[i] = buf[i + 1] ^ key
    }
    const mime = detectImageMime(probe)
    if (mime) {
      const plain = Buffer.allocUnsafe(buf.length - 1)
      for (let i = 0; i < probeLen; i++) plain[i] = probe[i]
      for (let i = probeLen; i < plain.length; i++) {
        plain[i] = buf[i + 1] ^ key
      }
      return { data: plain, mime }
    }
  }

  if (fallbackCt.startsWith("image/")) return { data: buf, mime: fallbackCt }
  return null
}

function parseExtInfSeconds(line: string): number | null {
  if (!line.startsWith("#EXTINF:")) return null
  let value = line.slice(8).trim()
  const comma = value.indexOf(",")
  if (comma >= 0) value = value.slice(0, comma)
  const seconds = parseFloat(value.trim())
  if (!Number.isFinite(seconds) || seconds < 0) return null
  return seconds
}

function hlsSegmentScope(base: string, ref: string): string {
  try {
    const resolved = new URL(ref, base || undefined)
    const host = resolved.hostname.toLowerCase()
    const slash = resolved.pathname.lastIndexOf("/")
    const dir = (slash >= 0 ? resolved.pathname.slice(0, slash) : ".").toLowerCase() || "/"
    if (!host && dir === ".") return ""
    return `${host}${dir}`
  } catch {
    return ""
  }
}

function normalizeHLSKeyLine(line: string): string {
  const m = line.match(/\bMETHOD\s*=\s*([A-Z0-9-]+)/i)
  if (m && m[1].toUpperCase() === "NONE") return ""
  return line
}

export function filterHLSAds(body: string, base: string): string {
  if (
    !body.includes("#EXT-X-DISCONTINUITY") ||
    !body.includes("#EXT-X-ENDLIST") ||
    body.includes("#EXT-X-STREAM-INF:") ||
    body.includes("#EXT-X-I-FRAME-STREAM-INF:")
  ) {
    return body
  }

  const lines = body.replace(/\r\n/g, "\n").split("\n")
  interface HlsSegment {
    lines: string[]
    duration: number
    scope: string
    effectiveKey: string
    effectiveMap: string
    hasKey: boolean
    hasMap: boolean
  }
  interface HlsBlock {
    segments: HlsSegment[]
    duration: number
  }

  const header: string[] = []
  const footer: string[] = []
  const blocks: HlsBlock[] = []
  let current: HlsBlock = { segments: [], duration: 0 }
  let pending: string[] = []
  let inSegments = false
  let pendingDuration = 0
  let pendingHasKey = false
  let pendingHasMap = false
  let activeKey = ""
  let activeMap = ""

  const flushBlock = () => {
    if (current.segments.length > 0) {
      blocks.push(current)
      current = { segments: [], duration: 0 }
    }
  }

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const text = line.trim()
    if (text === "#EXT-X-ENDLIST") {
      flushBlock()
      footer.push(...lines.slice(index))
      break
    }
    if (text === "#EXT-X-DISCONTINUITY") {
      if (inSegments) flushBlock()
      continue
    }
    if (!text) {
      if (!inSegments) header.push(line)
      continue
    }
    if (text.startsWith("#")) {
      if (text.startsWith("#EXT-X-KEY:")) {
        activeKey = normalizeHLSKeyLine(line)
        pendingHasKey = true
        inSegments = true
        pending.push(line)
        continue
      }
      if (text.startsWith("#EXT-X-MAP:")) {
        activeMap = line
        pendingHasMap = true
        inSegments = true
        pending.push(line)
        continue
      }
      const sec = parseExtInfSeconds(text)
      if (sec !== null) {
        pendingDuration = sec
        inSegments = true
        pending.push(line)
        continue
      }
      if (
        text.startsWith("#EXT-X-BYTERANGE:") ||
        text.startsWith("#EXT-X-PROGRAM-DATE-TIME:") ||
        text.startsWith("#EXT-X-GAP") ||
        text.startsWith("#EXT-X-BITRATE:")
      ) {
        inSegments = true
        pending.push(line)
        continue
      }
      if (!inSegments) header.push(line)
      else pending.push(line)
      continue
    }

    inSegments = true
    current.segments.push({
      lines: [...pending, line],
      duration: pendingDuration,
      scope: hlsSegmentScope(base, text),
      effectiveKey: activeKey,
      effectiveMap: activeMap,
      hasKey: pendingHasKey,
      hasMap: pendingHasMap,
    })
    current.duration += pendingDuration
    pending = []
    pendingDuration = 0
    pendingHasKey = false
    pendingHasMap = false
  }
  flushBlock()

  if (blocks.length < 2) return body

  let totalDuration = 0
  let maxBlockDuration = 0
  const scopeDurations = new Map<string, number>()
  for (const block of blocks) {
    totalDuration += block.duration
    if (block.duration > maxBlockDuration) maxBlockDuration = block.duration
    for (const seg of block.segments) {
      if (seg.scope) {
        scopeDurations.set(seg.scope, (scopeDurations.get(seg.scope) || 0) + seg.duration)
      }
    }
  }
  if (totalDuration <= 0 || maxBlockDuration <= 0) return body

  let mainScope = ""
  let mainScopeDuration = 0
  for (const [scope, dur] of scopeDurations.entries()) {
    if (dur > mainScopeDuration) {
      mainScope = scope
      mainScopeDuration = dur
    }
  }

  const isMain: boolean[] = new Array(blocks.length).fill(false)
  let mainDuration = 0
  let firstMain = -1
  let lastMain = -1
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (b.duration >= 30 || b.duration >= maxBlockDuration * 0.4) {
      isMain[i] = true
      mainDuration += b.duration
      if (firstMain < 0) firstMain = i
      lastMain = i
    }
  }
  if (mainDuration < totalDuration * 0.7) return body

  const hasDominantScope = !!mainScope && mainScopeDuration >= totalDuration * 0.75
  const ad: boolean[] = new Array(blocks.length).fill(false)
  let removed = false
  let keptDuration = 0
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (!isMain[i]) {
      const outside =
        !!mainScope &&
        b.segments.length > 0 &&
        b.segments.every((s) => s.scope && s.scope !== mainScope)
      const foreignShort =
        hasDominantScope && outside && b.duration > 0 && b.duration <= 90 && b.duration < totalDuration * 0.2
      const midrollShort =
        firstMain >= 0 && i > firstMain && i < lastMain && b.duration > 0 && b.duration <= 30
      if (foreignShort || midrollShort) {
        ad[i] = true
        removed = true
        continue
      }
    }
    keptDuration += b.duration
  }
  if (!removed || keptDuration < totalDuration * 0.5) return body

  const output: string[] = [...header]
  let prevKept = -1
  let emittedKey = ""
  let emittedMap = ""
  for (let i = 0; i < blocks.length; i++) {
    if (ad[i]) continue
    if (prevKept >= 0 && i === prevKept + 1) {
      output.push("#EXT-X-DISCONTINUITY")
    }
    for (const seg of blocks[i].segments) {
      if (!seg.hasKey && seg.effectiveKey !== emittedKey) {
        output.push(seg.effectiveKey || "#EXT-X-KEY:METHOD=NONE")
        emittedKey = seg.effectiveKey
      }
      if (!seg.hasMap && seg.effectiveMap !== emittedMap && seg.effectiveMap) {
        output.push(seg.effectiveMap)
        emittedMap = seg.effectiveMap
      }
      for (const line of seg.lines) {
        const trimmed = line.trim()
        if (trimmed.startsWith("#EXT-X-KEY:")) emittedKey = normalizeHLSKeyLine(line)
        else if (trimmed.startsWith("#EXT-X-MAP:")) emittedMap = line
        output.push(line)
      }
    }
    prevKept = i
  }
  output.push(...footer)
  return output.join("\n")
}

function isDoubanImageHost(hostname: string): boolean {
  const h = hostname.toLowerCase()
  return h === "doubanio.com" || h.endsWith(".doubanio.com")
}

function isHanimeImageHost(hostname: string): boolean {
  const h = hostname.toLowerCase()
  return h === "hanime1.me" || h.endsWith(".hanime1.me") || h === "hembed.com" || h.endsWith(".hembed.com")
}

function isEncryptedCoverHost(hostname: string): boolean {
  const h = hostname.toLowerCase()
  return (
    h === "vojggi.cn" ||
    h.endsWith(".vojggi.cn") ||
    h === "qnlycc.cn" ||
    h.endsWith(".qnlycc.cn") ||
    h === "lkkwip.cn" ||
    h.endsWith(".lkkwip.cn")
  )
}

function needsProxiedImage(rawUrl: string, sourceId?: string): boolean {
  try {
    const u = new URL(rawUrl.trim())
    if (u.protocol !== "https:" && u.protocol !== "http:") return false
    const h = u.hostname.toLowerCase()
    if (sourceId && ENCRYPTED_COVER_SOURCES.has(sourceId)) return true
    if (u.pathname.toLowerCase().endsWith(".txt")) return true
    return isDoubanImageHost(h) || isHanimeImageHost(h) || isEncryptedCoverHost(h) || getCfSession(h) !== null
  } catch {
    return false
  }
}

async function fetchSafeWithRedirects(
  rawUrl: string,
  method: string,
  headers: Record<string, string>,
  timeoutSec: number
): Promise<Awaited<ReturnType<typeof fetch>>> {
  let currentUrl = rawUrl
  let currentMethod = method
  for (let hop = 0; hop <= 5; hop++) {
    validateExternalHttpUrl(currentUrl, false)
    const res = await fetch(currentUrl, {
      method: currentMethod,
      headers,
      timeout: timeoutSec,
      handleRedirect: async () => null,
    })
    const loc = res.headers.get("location")
    if (res.status >= 300 && res.status < 400 && loc) {
      if (hop >= 5) throw new Error("媒体重定向次数过多")
      currentUrl = new URL(loc, currentUrl).href
      validateExternalHttpUrl(currentUrl, false)
      if ((res.status === 301 || res.status === 302 || res.status === 303) && currentMethod !== "HEAD") {
        currentMethod = "GET"
      }
      continue
    }
    return res
  }
  throw new Error("媒体重定向次数过多")
}

export class LocalStreamProxy {
  private server: http.Server | null = null
  private origin = ""
  private readonly imageToken = crypto.randomBytes(16).toString("hex")
  private readonly imageCache = new Map<string, { contentType: string; data: Buffer }>()
  private readonly sessions = new Map<string, StreamSession>()
  private starting: Promise<string> | null = null
  private filterHlsAdsEnabled = true
  private onLog?: (level: "info" | "warn" | "error", source: string, message: string) => void

  setFilterHlsAds(enabled: boolean): void {
    this.filterHlsAdsEnabled = enabled
  }

  setLogger(logger: (level: "info" | "warn" | "error", source: string, message: string) => void): void {
    this.onLog = logger
  }

  imageUrlFor(rawUrl: string, sourceId?: string): string {
    const url = rawUrl.trim()
    if (!url || !this.origin || !needsProxiedImage(url, sourceId)) return url
    const srcParam = sourceId ? `&s=${encodeURIComponent(sourceId)}` : ""
    return `${this.origin}/img/${this.imageToken}?u=${encodeURIComponent(url)}${srcParam}`
  }

  async ensureStarted(): Promise<string> {
    if (this.origin && this.server) return this.origin
    if (this.starting) return this.starting
    this.starting = new Promise<string>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handleRequest(req, res)
      })
      server.on("error", (err) => {
        this.starting = null
        reject(err)
      })
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address()
        if (!addr || typeof addr === "string") {
          this.starting = null
          reject(new Error("无法获取本地代理端口"))
          return
        }
        this.server = server
        this.origin = `http://127.0.0.1:${addr.port}`
        this.starting = null
        resolve(this.origin)
      })
    })
    return this.starting
  }

  needsProxy(media: MediaResult, hasMediaAuth: boolean): boolean {
    if (media.playlist && media.playlist.trim()) return true
    if (media.hlsKey) return true
    if (media.cencKey) return true
    if (hasMediaAuth) return true
    if (media.credentials?.cookie || media.credentials?.origin || media.credentials?.referer || media.credentials?.userAgent) {
      return true
    }
    if (media.referer) return true
    try {
      const u = new URL(media.url)
      if (getCfSession(u.hostname) !== null) return true
    } catch {}
    return false
  }

  async openSession(
    sourceId: string,
    media: MediaResult,
    mediaAuthProvider?: StreamSession["mediaAuthProvider"]
  ): Promise<{ url: string; token: string }> {
    const origin = await this.ensureStarted()
    validateExternalHttpUrl(media.url, false)

    // Evict expired (> 15 min) or excess (> 8) sessions
    const now = Date.now()
    for (const [k, s] of this.sessions.entries()) {
      if (now - s.lastUsed > 15 * 60 * 1000) this.sessions.delete(k)
    }
    while (this.sessions.size >= 8) {
      let oldestKey: string | null = null
      let oldestTime = Infinity
      for (const [k, s] of this.sessions.entries()) {
        if (s.lastUsed < oldestTime) {
          oldestTime = s.lastUsed
          oldestKey = k
        }
      }
      if (oldestKey) this.sessions.delete(oldestKey)
      else break
    }

    const token = crypto.randomBytes(24).toString("hex")
    const headers: Record<string, string> = { ...(media.headers || {}) }
    const referer = media.credentials?.referer || media.referer || ""
    if (referer) headers["Referer"] = referer
    if (media.credentials?.origin) headers["Origin"] = media.credentials.origin
    if (media.credentials?.cookie) headers["Cookie"] = media.credentials.cookie
    if (media.credentials?.userAgent) headers["User-Agent"] = media.credentials.userAgent
    try {
      const host = new URL(media.url).hostname
      const cf = getCfSession(host)
      if (cf) {
        if (!headers["Cookie"]) headers["Cookie"] = cf.cookie
        if (!headers["User-Agent"]) headers["User-Agent"] = cf.userAgent
      }
    } catch {}

    const session: StreamSession = {
      token,
      sourceId,
      referer,
      headers,
      hlsKey: decodeKeyBytes(media.hlsKey),
      cencKey: decodeKeyBytes(media.cencKey),
      assets: new Map(),
      lastUsed: now,
      mediaAuthProvider,
    }
    this.sessions.set(token, session)

    const isHls =
      !!media.playlist ||
      /\.(m3u8|hls)$/i.test(new URL(media.url).pathname)
    const asset: StreamAsset = {
      kind: isHls ? "entry_playlist" : "media",
      address: media.url,
      contentType: isHls ? "application/vnd.apple.mpegurl" : "video/mp4",
      data: media.playlist ? new Uint8Array(Buffer.from(media.playlist, "utf8")) : undefined,
    }
    const url = this.registerAsset(origin, session, asset)
    return { url, token }
  }

  releaseSession(token: string | null | undefined): void {
    if (token) this.sessions.delete(token)
  }

  closeAll(): void {
    this.sessions.clear()
    this.imageCache.clear()
    if (this.server) {
      try {
        this.server.close()
      } catch {}
      this.server = null
      this.origin = ""
    }
  }

  private registerAsset(origin: string, session: StreamSession, asset: StreamAsset): string {
    const hash = crypto
      .createHash("sha256")
      .update(`${asset.address}\0${asset.contentType}`)
      .digest("hex")
      .slice(0, 24)
    let ext = ".ts"
    if (asset.contentType === "application/vnd.apple.mpegurl") ext = ".m3u8"
    else if (asset.contentType === "application/octet-stream") ext = ".key"
    else if (asset.contentType === "video/mp4") ext = ".mp4"
    else {
      try {
        const p = new URL(asset.address).pathname.toLowerCase()
        const m = p.match(/\.(m3u8|ts|m4s|mp4|aac|m4a|mp3|vtt|webvtt|key)$/)
        if (m) ext = `.${m[1]}`
      } catch {}
    }
    const id = `${hash}${ext}`
    const prev = session.assets.get(id)
    if (!prev || !prev.data?.length || (asset.data && asset.data.length > 0)) {
      session.assets.set(id, asset)
    }
    return `${origin}/${session.token}/${id}`
  }

  private rewritePlaylist(session: StreamSession, body: string, baseUrl: string): string {
    if (this.filterHlsAdsEnabled) {
      body = filterHLSAds(body, baseUrl)
    }
    const origin = this.origin
    const lines = body.replace(/\r\n/g, "\n").split("\n")
    const out: string[] = []
    let nextIsPlaylist = false

    const rewriteUri = (ref: string, isKey: boolean, contentType: string): string => {
      if (ref.startsWith("data:")) return ref
      const resolved = new URL(ref, baseUrl).href
      validateExternalHttpUrl(resolved, false)
      let kind: StreamAsset["kind"] = "segment"
      if (contentType === "application/vnd.apple.mpegurl") kind = "child_playlist"
      else if (contentType === "application/octet-stream") kind = "key"
      else if (contentType === "video/mp4") kind = "map"
      const asset: StreamAsset = { kind, address: resolved, contentType }
      if (isKey && session.hlsKey && session.hlsKey.length === 16) {
        asset.data = session.hlsKey
        asset.contentType = "application/octet-stream"
      }
      return this.registerAsset(origin, session, asset)
    }

    for (let line of lines) {
      const text = line.trim()
      if (text && !text.startsWith("#")) {
        const ct = nextIsPlaylist ? "application/vnd.apple.mpegurl" : ""
        line = rewriteUri(text, false, ct)
        nextIsPlaylist = false
      } else if (text.includes("URI=")) {
        const isKey = text.startsWith("#EXT-X-KEY:") || text.startsWith("#EXT-X-SESSION-KEY:")
        let ct = ""
        if (isKey) ct = "application/octet-stream"
        else if (text.startsWith("#EXT-X-MAP:")) ct = "video/mp4"
        else if (
          text.startsWith("#EXT-X-MEDIA:") ||
          text.startsWith("#EXT-X-I-FRAME-STREAM-INF:") ||
          text.startsWith("#EXT-X-RENDITION-REPORT:")
        ) {
          ct = "application/vnd.apple.mpegurl"
        }
        line = line.replace(/URI="([^"]+)"/g, (_, ref: string) => {
          return `URI="${rewriteUri(ref, isKey, ct)}"`
        })
      }
      if (text.startsWith("#EXT-X-STREAM-INF:")) {
        nextIsPlaylist = true
      }
      out.push(line)
    }
    return out.join("\n")
  }

  private async fetchCencRange(
    session: StreamSession,
    asset: StreamAsset,
    start: number,
    end: number
  ): Promise<{ data: Uint8Array; total: number }> {
    const headers: Record<string, string> = {
      ...session.headers,
      "Accept-Encoding": "identity",
      Range: `bytes=${start}-${end}`,
    }
    if (session.mediaAuthProvider) {
      const auth = await session.mediaAuthProvider(asset.address, session.referer)
      if (auth && auth.header && auth.value) headers[auth.header] = auth.value
    }
    const res = await fetchSafeWithRedirects(asset.address, "GET", headers, 300)
    if (res.status !== 206) {
      throw new Error(`视频服务器不支持按位置读取（HTTP ${res.status}）`)
    }
    const contentRange = res.headers.get("content-range") || ""
    const match = /bytes\s+\d+-\d+\/(\d+)/i.exec(contentRange)
    const total = match ? Number(match[1]) : 0
    if (!match || !Number.isFinite(total) || total <= 0) throw new Error("视频服务器返回的范围信息无效")
    const data = new Uint8Array(await res.arrayBuffer())
    return { data, total }
  }

  private async cencLayout(session: StreamSession, asset: StreamAsset): Promise<CencLayout> {
    if (session.cencLayout && session.cencLayoutAddress === asset.address) return session.cencLayout
    const key = session.cencKey
    if (!key || key.length === 0) throw new Error("缺少视频解密密钥")
    const window = 1 << 20
    let position = 0
    let origin = 0
    let total = 0
    let data: Uint8Array = new Uint8Array(0)
    const first = await this.fetchCencRange(session, asset, 0, window - 1)
    data = first.data
    total = first.total
    for (let step = 0; step < 64; step++) {
      if (position + 16 > origin + data.length) {
        if (position + 16 > total) break
        origin = position
        const end = Math.min(origin + window - 1, total - 1)
        data = (await this.fetchCencRange(session, asset, origin, end)).data
      }
      if (position + 16 > origin + data.length) break
      const head = position - origin
      let size = cencReadU32(data, head)
      if (size === 1) size = cencReadU64(data, head + 8)
      else if (size === 0) size = total - position
      if (size < 8 || size > total - position) break
      const kind = String.fromCharCode(data[head + 4], data[head + 5], data[head + 6], data[head + 7])
      if (kind !== "moov") {
        position += size
        continue
      }
      if (size > 64 * 1024 * 1024) break
      if (position + size > origin + data.length) {
        origin = position
        const end = Math.min(position + size - 1, total - 1)
        data = (await this.fetchCencRange(session, asset, origin, end)).data
      }
      if (position + size > origin + data.length) break
      const moov = data.slice(position - origin, position - origin + size)
      const layout = newCencLayout(moov, position, total, key)
      session.cencLayout = layout
      session.cencLayoutAddress = asset.address
      return layout
    }
    throw new Error(CENC_LAYOUT_ERROR)
  }

  private async handleCencRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    session: StreamSession,
    asset: StreamAsset,
    method: string
  ): Promise<void> {
    const layout = await this.cencLayout(session, asset)
    const total = layout.total
    const rangeHeader = typeof req.headers["range"] === "string" ? req.headers["range"] : ""
    const range = parseCencRange(rangeHeader, total)
    res.setHeader("Accept-Ranges", "bytes")
    if (!range) {
      res.statusCode = 416
      res.setHeader("Content-Range", `bytes */${total}`)
      res.end()
      return
    }
    const [start, end] = range
    const status = rangeHeader ? 206 : 200
    if (method === "HEAD") {
      res.statusCode = status
      res.setHeader("Content-Type", "video/mp4")
      res.setHeader("Content-Length", String(end - start + 1))
      if (status === 206) res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`)
      res.end()
      return
    }
    const headers: Record<string, string> = {
      ...session.headers,
      "Accept-Encoding": "identity",
      Range: `bytes=${start}-${end}`,
    }
    if (session.mediaAuthProvider) {
      const auth = await session.mediaAuthProvider(asset.address, session.referer)
      if (auth && auth.header && auth.value) headers[auth.header] = auth.value
    }
    const upstream = await fetchSafeWithRedirects(asset.address, "GET", headers, 300)
    if (upstream.status !== 206) {
      res.statusCode = upstream.status >= 400 ? upstream.status : 502
      res.end()
      return
    }
    res.statusCode = status
    res.setHeader("Content-Type", "video/mp4")
    res.setHeader("Content-Length", String(end - start + 1))
    if (status === 206) res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`)
    const streamBody = upstream.body
    if (streamBody && typeof streamBody.getReader === "function") {
      const reader = streamBody.getReader()
      let offset = start
      let clientClosed = false
      const onClose = () => {
        clientClosed = true
        void reader.cancel().catch(() => {})
      }
      req.on("close", onClose)
      res.on("close", onClose)
      try {
        while (!clientClosed) {
          const { done, value } = await reader.read()
          if (done) break
          if (value && value.byteLength > 0) {
            const buf = new Uint8Array(value.byteLength)
            buf.set(value)
            applyCencLayout(layout, offset, buf)
            offset += buf.length
            const ok = res.write(Buffer.from(buf))
            if (!ok && !clientClosed) {
              await new Promise<void>((resolve) => res.once("drain", resolve))
            }
          }
        }
      } finally {
        req.off("close", onClose)
        res.off("close", onClose)
        if (!res.writableEnded) res.end()
      }
      return
    }
    const buf = new Uint8Array(await upstream.arrayBuffer())
    applyCencLayout(layout, start, buf)
    res.end(Buffer.from(buf))
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const method = (req.method || "GET").toUpperCase()
      if (method !== "GET" && method !== "HEAD") {
        res.statusCode = 405
        res.end()
        return
      }
      const rawReqUrl = req.url || "/"
      const qIdx = rawReqUrl.indexOf("?")
      const pathOnly = qIdx >= 0 ? rawReqUrl.slice(0, qIdx) : rawReqUrl
      const queryPart = qIdx >= 0 ? rawReqUrl.slice(qIdx + 1) : ""
      const parts = pathOnly.replace(/^\/+|\/+$/g, "").split("/")
      if (parts.length === 2 && parts[0] === "img") {
        await this.handleImageRequest(method, parts[1], queryPart, res)
        return
      }
      if (parts.length !== 2) {
        res.statusCode = 404
        res.end("Not Found")
        return
      }
      const [token, assetId] = parts
      const session = this.sessions.get(token)
      if (!session) {
        res.statusCode = 410
        res.end("Session Expired")
        return
      }
      session.lastUsed = Date.now()
      const asset = session.assets.get(assetId)
      if (!asset) {
        res.statusCode = 404
        res.end("Asset Not Found")
        return
      }

      res.setHeader("Cache-Control", "no-store")
      if (session.cencKey && session.cencKey.length > 0 && asset.kind === "media") {
        await this.handleCencRequest(req, res, session, asset, method)
        return
      }
      if (asset.data && asset.data.length > 0) {
        if (asset.contentType.includes("mpegurl")) {
          const cachedBody = asset.rewritten
          const cacheValid = cachedBody !== undefined && asset.rewrittenAds === this.filterHlsAdsEnabled
          const rewritten = cacheValid
            ? cachedBody
            : this.rewritePlaylist(session, Buffer.from(asset.data).toString("utf8"), asset.address)
          if (!cacheValid) {
            // 播放列表重写结果（含广告过滤）按开关状态缓存，避免同一会话重复解析
            asset.rewritten = rewritten
            asset.rewrittenAds = this.filterHlsAdsEnabled
          }
          const buf = Buffer.from(rewritten, "utf8")
          res.statusCode = 200
          res.setHeader("Content-Type", "application/vnd.apple.mpegurl")
          res.setHeader("Content-Length", String(buf.length))
          res.end(method === "HEAD" ? undefined : buf)
        } else {
          res.statusCode = 200
          res.setHeader("Content-Type", asset.contentType || "application/octet-stream")
          res.setHeader("Content-Length", String(asset.data.length))
          res.end(method === "HEAD" ? undefined : Buffer.from(asset.data))
        }
        return
      }

      validateExternalHttpUrl(asset.address, false)
      const upHeaders: Record<string, string> = { ...session.headers }
      // 避免上游返回 gzip 压缩体导致代理透传 Content-Encoding 后客户端无法解码
      upHeaders["Accept-Encoding"] = "identity"
      const range = req.headers["range"]
      if (typeof range === "string" && range) upHeaders["Range"] = range
      const ifRange = req.headers["if-range"]
      if (typeof ifRange === "string" && ifRange) upHeaders["If-Range"] = ifRange

      if (session.mediaAuthProvider) {
        const auth = await session.mediaAuthProvider(asset.address, session.referer)
        if (auth && auth.header && auth.value) {
          upHeaders[auth.header] = auth.value
        }
      }

      const doMediaFetch = (hdrs: Record<string, string>) =>
        fetchSafeWithRedirects(asset.address, method, hdrs, 300)

      let upstream = await doMediaFetch(upHeaders)
      if (
        upstream.status === 403 &&
        upHeaders["Referer"] &&
        (asset.kind === "media" || asset.kind === "entry_playlist" || asset.kind === "child_playlist") &&
        !getCfSession(new URL(asset.address).hostname)
      ) {
        const noRefHeaders = { ...upHeaders }
        delete noRefHeaders["Referer"]
        upstream = await doMediaFetch(noRefHeaders)
      }

      if (upstream.url) {
        validateExternalHttpUrl(upstream.url, false)
      }

      const ct = (upstream.headers.get("content-type") || "").toLowerCase()
      const finalUrl = upstream.url || asset.address
      const isPlaylist =
        ct.includes("mpegurl") ||
        (new URL(finalUrl).pathname.toLowerCase().endsWith(".m3u8") && !ct.includes("video/mp4"))

      if (upstream.status !== 200 && upstream.status !== 206) {
        const finalHost = new URL(finalUrl).hostname
        if (isCloudflareChallenge(upstream.status, upstream.headers, "")) {
          clearCfSession(finalHost)
          this.onLog?.("warn", session.sourceId, `媒体代理遭遇 Cloudflare 拦截 (HTTP ${upstream.status})，已清理过期凭证，请刷新页面重新验证: ${finalHost}`)
        } else {
          this.onLog?.("warn", session.sourceId, `媒体代理上游返回 HTTP ${upstream.status}: ${finalHost}`)
        }
        res.statusCode = upstream.status
        res.end()
        return
      }

      if (isPlaylist && method === "GET") {
        const text = (await upstream.text()).replace(/^\ufeff/, "").trim()
        if (!text.startsWith("#EXTM3U")) {
          this.onLog?.("warn", session.sourceId, `媒体代理未返回有效 M3U8: ${new URL(finalUrl).hostname}`)
          res.statusCode = 502
          res.end("Invalid Playlist")
          return
        }
        const rewritten = (() => {
          if (asset.rewritten !== undefined && asset.rewrittenAds === this.filterHlsAdsEnabled && finalUrl === asset.address) {
            return asset.rewritten
          }
          const body = this.rewritePlaylist(session, text, finalUrl)
          if (finalUrl === asset.address) {
            asset.rewritten = body
            asset.rewrittenAds = this.filterHlsAdsEnabled
          }
          return body
        })()
        const buf = Buffer.from(rewritten, "utf8")
        res.statusCode = 200
        res.setHeader("Content-Type", "application/vnd.apple.mpegurl")
        res.setHeader("Content-Length", String(buf.length))
        res.end(buf)
        return
      }

      for (const h of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
        const v = upstream.headers.get(h)
        if (v) res.setHeader(h, v)
      }
      res.statusCode = upstream.status
      if (method === "HEAD") {
        res.end()
        return
      }
      const streamBody = upstream.body
      if (streamBody && typeof streamBody.getReader === "function") {
        const reader = streamBody.getReader()
        let clientClosed = false
        const onClose = () => {
          clientClosed = true
          void reader.cancel().catch(() => {})
        }
        req.on("close", onClose)
        res.on("close", onClose)
        try {
          while (!clientClosed) {
            const { done, value } = await reader.read()
            if (done) break
            if (value && value.byteLength > 0) {
              const ok = res.write(Buffer.from(value))
              if (!ok && !clientClosed) {
                await new Promise<void>((resolve) => res.once("drain", resolve))
              }
            }
          }
        } finally {
          req.off("close", onClose)
          res.off("close", onClose)
          if (!res.writableEnded) res.end()
        }
        return
      }
      const data = Buffer.from(await upstream.arrayBuffer())
      res.end(data)
    } catch (err) {
      this.onLog?.("warn", "streamProxy", `代理转发异常: ${err instanceof Error ? err.message : String(err)}`)
      if (!res.headersSent) {
        res.statusCode = 502
        res.end(String(err))
      } else {
        res.end()
      }
    }
  }

  private async handleImageRequest(
    method: string,
    token: string,
    queryPart: string,
    res: http.ServerResponse
  ): Promise<void> {
    if (token !== this.imageToken) {
      res.statusCode = 403
      res.end("Forbidden")
      return
    }
    const params = new URLSearchParams(queryPart)
    const targetUrl = params.get("u") || ""
    const sourceHint = params.get("s") || undefined
    if (!targetUrl || !needsProxiedImage(targetUrl, sourceHint)) {
      res.statusCode = 400
      res.end("Bad Image URL")
      return
    }
    const parsedTarget = validateExternalHttpUrl(targetUrl, false)
    const targetHost = parsedTarget.hostname.toLowerCase()

    const cached = this.imageCache.get(targetUrl)
    if (cached) {
      this.imageCache.delete(targetUrl)
      this.imageCache.set(targetUrl, cached)
      res.statusCode = 200
      res.setHeader("Content-Type", cached.contentType)
      res.setHeader("Content-Length", String(cached.data.length))
      res.setHeader("Cache-Control", "public, max-age=86400")
      res.end(method === "HEAD" ? undefined : cached.data)
      return
    }

    const reqHeaders: Record<string, string> = {
      "User-Agent": MOBILE_UA,
      Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
      "Accept-Encoding": "identity",
    }
    if (isDoubanImageHost(targetHost)) {
      reqHeaders["Referer"] = "https://movie.douban.com/"
    } else if (targetHost === "hanime1.me" || targetHost.endsWith(".hanime1.me")) {
      reqHeaders["Referer"] = "https://hanime1.me/"
      const cf = getCfSession(targetHost) || getCfSession("hanime1.me")
      if (cf) {
        reqHeaders["User-Agent"] = cf.userAgent
        reqHeaders["Cookie"] = cf.cookie
      }
    } else if (isHanimeImageHost(targetHost)) {
      // hembed.com (CDN77) 不是 Cloudflare 域名，不发送 hanime1.me 的 Cookie
      reqHeaders["Referer"] = "https://hanime1.me/"
    } else {
      const cf = getCfSession(targetHost)
      if (cf) {
        reqHeaders["User-Agent"] = cf.userAgent
        reqHeaders["Cookie"] = cf.cookie
      }
    }

    const doImgFetch = (hdrs: Record<string, string>) =>
      fetchSafeWithRedirects(targetUrl, method, hdrs, 20)

    let upstream = await doImgFetch(reqHeaders)
    if (upstream.status === 403 && !isDoubanImageHost(targetHost) && reqHeaders["Referer"]) {
      const noRefHeaders = { ...reqHeaders }
      delete noRefHeaders["Referer"]
      upstream = await doImgFetch(noRefHeaders)
    }
    if (upstream.url) validateExternalHttpUrl(upstream.url, false)
    if (upstream.status !== 200) {
      if (isCloudflareChallenge(upstream.status, upstream.headers, "")) {
        clearCfSession(targetHost)
        this.onLog?.("warn", sourceHint || "coverProxy", `封面遭遇 Cloudflare 拦截 HTTP ${upstream.status}，已清理凭证: ${targetHost}`)
      } else {
        this.onLog?.("warn", sourceHint || "coverProxy", `封面请求失败 HTTP ${upstream.status}: ${targetHost}`)
      }
      res.statusCode = upstream.status || 502
      res.end()
      return
    }
    const rawCt = (upstream.headers.get("content-type") || "").split(";")[0].trim().toLowerCase()
    if (method === "HEAD") {
      res.statusCode = 200
      res.setHeader("Content-Type", rawCt.startsWith("image/") ? rawCt : "image/jpeg")
      const cl = upstream.headers.get("content-length")
      if (cl) res.setHeader("Content-Length", cl)
      res.end()
      return
    }
    const rawBuf = Buffer.from(await upstream.arrayBuffer())
    if (rawBuf.length === 0 || rawBuf.length > MAX_IMAGE_BYTES) {
      res.statusCode = 502
      res.end("Image Size Out Of Range")
      return
    }
    let rules: CoverDecryptRule[] = []
    if (sourceHint) {
      try {
        rules = await moduleManager.coverDecryptRules(sourceHint, targetUrl)
      } catch {}
    }
    const decoded = decodeCoverBuffer(rawBuf, rawCt, rules)
    if (!decoded) {
      this.onLog?.("warn", sourceHint || "coverProxy", `封面格式无效或解密失败 (${rawCt || "unknown"}): ${targetHost}`)
      res.statusCode = 502
      res.end("Invalid Image Payload")
      return
    }
    if (decoded.data.length <= MAX_IMAGE_CACHE_ITEM_BYTES) {
      if (this.imageCache.size >= MAX_IMAGE_CACHE) {
        const oldest = this.imageCache.keys().next().value
        if (oldest !== undefined) this.imageCache.delete(oldest)
      }
      this.imageCache.set(targetUrl, { contentType: decoded.mime, data: decoded.data })
    }
    res.statusCode = 200
    res.setHeader("Content-Type", decoded.mime)
    res.setHeader("Content-Length", String(decoded.data.length))
    res.setHeader("Cache-Control", "public, max-age=86400")
    res.end(decoded.data)
  }
}

export const streamProxy = new LocalStreamProxy()
