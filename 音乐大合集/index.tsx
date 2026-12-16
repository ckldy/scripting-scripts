// 音乐大合集 —— 本地 WebView 版（原名：Apple 音乐源）
// 本地 HttpServer 托管 web/ 目录；并注入原生搜索桥（QQ 老接口失效时走 musicu.fcg，绕过 CORS）。

import { Script, Path } from "scripting"

declare const fetch: any
declare const DownloadManager: any
declare const SharedAudioSession: any

function sanitizeDownloadFilename(raw: string): string {
  return String(raw || "").replace(/[\\/:*?"<>|\r\n\t]/g, "_").trim()
}

async function ensurePlaybackAudioSession(): Promise<void> {
  try {
    if (typeof SharedAudioSession === "undefined") return
    try {
      await SharedAudioSession.configure({
        category: "playback",
        mode: "default",
        routeSharingPolicy: "longFormAudio",
      })
    } catch (eCfg) {
      try {
        await SharedAudioSession.setCategory("playback", [])
      } catch (eCat) {}
    }
    await SharedAudioSession.setActive(true)
  } catch (e) {
    console.warn("[audioSession]", e)
  }
}

const activeDownloadTasks = new Map<string, any>()

let dlQueueInstance: any = null
async function getDlQueue(): Promise<any> {
  if (!dlQueueInstance) {
    dlQueueInstance = await DownloadManager.open({
      identifier: "music_downloads_mgr",
      mode: "foreground",
      maxConcurrentTasks: 2,
      allowsCellularAccess: true,
      timeoutIntervalForRequest: 60,
    })
  }
  return dlQueueInstance
}

async function nativeDownloadFile(params: any, webView: WebViewController): Promise<any> {
  const id = String(params?.__id || "")
  const url = String(params?.url || "")
  let filename = sanitizeDownloadFilename(String(params?.filename || ""))
  if (!url) return { ok: false, error: "缺少下载地址" }
  if (!filename) filename = "song_" + Date.now() + ".mp3"

  try {
    const queue = await getDlQueue()
    const targetPath = Path.join(DOWNLOADS_DIR, filename)

    if (FileManager.existsSync(targetPath)) {
      try { FileManager.removeSync(targetPath) } catch (eRem) {}
    }

    try {
      const oldTask = await queue.getTaskByURL(url)
      if (oldTask) await oldTask.remove({ deleteFile: true })
    } catch (eOld) {}

    const hdrs: Record<string, string> = {
      "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      "Accept": "*/*",
    }
    if (params?.headers && typeof params.headers === "object") {
      Object.keys(params.headers).forEach((k) => {
        if (!/^(host|content-length|range)$/i.test(k)) hdrs[k] = String(params.headers[k])
      })
    }

    const task = await queue.download({
      url: url,
      destination: targetPath,
      headers: hdrs,
      priority: 0.8,
    })

    if (id) {
      activeDownloadTasks.set(id, task)
      let lastProgAt = 0
      task.onProgress = (p: any) => {
        try {
          const fraction = typeof p?.fractionCompleted === "number" ? p.fractionCompleted : 0
          const now = Date.now()
          if (fraction < 1 && now - lastProgAt < 80) return
          lastProgAt = now
          const completed = Number(p?.completedBytes) || 0
          const total = Number(p?.totalBytes) || 0
          const speed = Number(p?.bytesPerSecond) || 0
          webView.evaluateJavaScript(
            `window.__aqDlProgress && window.__aqDlProgress(${JSON.stringify(id)}, ${JSON.stringify({
              fraction,
              completed,
              total,
              speed,
            })})`,
          ).catch(() => {})
        } catch (e) {}
      }
    }

    const timeoutPromise = new Promise((_, reject) => {
      setTimeout(() => reject(new Error("下载超时 (75s)")), 75000)
    })
    const finalPath = (await Promise.race([task.waitUntilFinished(), timeoutPromise])) as string

    if (!finalPath || !FileManager.existsSync(finalPath)) {
      throw new Error("下载完成但未检测到目标文件")
    }

    const size = FileManager.statSync(finalPath).size
    if (size < 1000) {
      try { FileManager.removeSync(finalPath) } catch (e) {}
      throw new Error("下载文件为空或损坏")
    }

    const actualName = Path.basename(finalPath)
    const mime = FileManager.mimeType(finalPath) || ""

    return {
      ok: true,
      filename: actualName,
      localUrl: "/downloads/" + encodeURIComponent(actualName),
      size: size,
      mime: mime,
    }
  } catch (e: any) {
    console.warn("[nativeDownload] " + e)
    return { ok: false, error: String(e?.message || e) }
  } finally {
    if (id) activeDownloadTasks.delete(id)
  }
}

/** localStorage 按 origin（含端口）隔离，随机端口会让设置活不过一次重启；
 *  所以设置另存为本地文件，启动时通过 /settings.js 下发给页面。 */
const WEB_PORT = 17853
const SETTINGS_FILE = Path.join(FileManager.appGroupDocumentsDirectory, "music_settings.json")
const SETTINGS_FILE_FALLBACK = Path.join(Script.directory, "music_settings.json")
const DOWNLOADS_DIR = Path.join(FileManager.appGroupDocumentsDirectory, "music_downloads")
if (!FileManager.existsSync(DOWNLOADS_DIR)) {
  try { FileManager.createDirectorySync(DOWNLOADS_DIR, true) } catch (e) {}
}
const DOWNLOADS_RECORD_FILE = Path.join(FileManager.appGroupDocumentsDirectory, "music_downloads_record.json")

function readSavedDownloads(): any[] {
  try {
    if (!FileManager.existsSync(DOWNLOADS_RECORD_FILE)) return []
    const arr = JSON.parse(FileManager.readAsStringSync(DOWNLOADS_RECORD_FILE))
    if (!Array.isArray(arr)) return []
    // 启动校验：剔除磁盘物理文件已缺失的幽灵记录，避免离线播放 404
    const valid: any[] = []
    let dirty = false
    for (const item of arr) {
      if (!item || typeof item !== "object") { dirty = true; continue }
      const fname = sanitizeDownloadFilename(String(item.localName || ""))
      if (fname) {
        const fp = Path.join(DOWNLOADS_DIR, fname)
        try {
          if (!FileManager.existsSync(fp) || FileManager.statSync(fp).size < 1000) {
            dirty = true
            continue
          }
        } catch (eSt) {
          dirty = true
          continue
        }
      }
      valid.push(item)
    }
    if (dirty) writeSavedDownloads(valid)
    return valid
  } catch (e) {
    return []
  }
}

function writeSavedDownloads(list: any[]): boolean {
  try {
    FileManager.writeAsStringSync(DOWNLOADS_RECORD_FILE, JSON.stringify(Array.isArray(list) ? list : []))
    return true
  } catch (e) {
    return false
  }
}

function readSavedSettings(): Record<string, string> {
  try {
    if (!FileManager.existsSync(SETTINGS_FILE) && !FileManager.existsSync(SETTINGS_FILE_FALLBACK)) return {}
    const src = FileManager.existsSync(SETTINGS_FILE) ? SETTINGS_FILE : SETTINGS_FILE_FALLBACK
    const obj = JSON.parse(FileManager.readAsStringSync(src))
    if (!obj || typeof obj !== "object") return {}
    const out: Record<string, string> = {}
    Object.keys(obj).forEach((k) => {
      if (obj[k] != null) out[k] = String(obj[k])
    })
    return out
  } catch (e) {
    console.warn("[settings] read fail: " + e)
    return {}
  }
}

function hasSavedSettings(): boolean {
  try { return FileManager.existsSync(SETTINGS_FILE) || FileManager.existsSync(SETTINGS_FILE_FALLBACK) } catch (e) { return false }
}

/** 保存整份设置；返回是否成功 */
function writeSavedSettings(obj: any): boolean {
  try {
    const clean: Record<string, string> = {}
    Object.keys(obj || {}).forEach((k) => {
      if (obj[k] != null) clean[k] = String(obj[k])
    })
    const text = JSON.stringify(clean)
    try {
      FileManager.writeAsStringSync(SETTINGS_FILE, text)
      return true
    } catch (ePrimary) {
      FileManager.writeAsStringSync(SETTINGS_FILE_FALLBACK, text)
      return true
    }
  } catch (e) {
    console.warn("[settings] save fail: " + e)
    return false
  }
}

function settingsScript(): string {
  return (
    "window.__AQ_SETTINGS=" + JSON.stringify(readSavedSettings()) + ";" +
    "window.__AQ_HAS_SAVED=" + (hasSavedSettings() ? "true" : "false") + ";" +
    "window.__AQ_DOWNLOADS_RECORD=" + JSON.stringify(readSavedDownloads()) + ";"
  )
}

function jsResponse(body: string): HttpResponse {
  return HttpResponse.raw(200, "OK", {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "no-store",
    },
    body: Data.fromRawString(body)!,
  })
}

function jsonResponse(body: string): HttpResponse {
  return HttpResponse.raw(200, "OK", {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
    body: Data.fromRawString(body)!,
  })
}

function mapQQSongList(list: any[]): any[] {
  return (list || []).map((s: any) => {
    const singer = (s.singer || []).map((a: any) => a.name).filter(Boolean).join(" / ")
    const amid = (s.album && (s.album.mid || s.album.pmid)) || s.albummid || ""
    const mid = s.mid || s.songmid || ""
    return {
      name: s.name || s.title || s.songname || "",
      artist: singer || "未知",
      songmid: mid,
      id: mid,
      albummid: amid,
      album: (s.album && (s.album.title || s.album.name)) || s.albumname || "",
      cover: amid ? "https://y.gtimg.cn/music/photo_new/T002R300x300M000" + amid + ".jpg" : "",
      interval: s.interval || 0,
      source: "qq",
    }
  }).filter((s) => s.songmid && s.name)
}

/** QQ 搜索：client_search_cp 优先；空时回退 POST musicu.fcg（无 CORS 限制） */
async function nativeSearchQQ(kw: string, page: number): Promise<any[]> {
  const p = page || 1
  try {
    const cpUrl = "https://c.y.qq.com/soso/fcgi-bin/client_search_cp?p=" + p + "&n=30&w=" + encodeURIComponent(kw) + "&format=json&cr=1&new_json=1"
    const r0 = await fetch(cpUrl, { headers: { Referer: "https://y.qq.com/", Accept: "application/json" }, timeout: 10 })
    if (r0.ok) {
      const j0 = await r0.json()
      const list0 = mapQQSongList(j0?.data?.song?.list || [])
      if (list0.length) return list0
    }
  } catch (e0) {}
  const payload = {
    comm: { ct: 19, cv: 1859, uin: 0, format: "json", platform: "yqq.json", needNewCode: 0 },
    req_1: {
      method: "DoSearchForQQMusicDesktop",
      module: "music.search.SearchCgiService",
      param: {
        query: kw,
        num_per_page: 30,
        page_num: p,
        search_type: 0,
      },
    },
  }
  try {
    const r = await fetch(
      "https://u.y.qq.com/cgi-bin/musicu.fcg",
      {
        method: "POST",
        headers: { Referer: "https://y.qq.com/", "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
        timeout: 12,
      },
    )
    if (!r.ok) return []
    const j = await r.json()
    return mapQQSongList(j?.req_1?.data?.body?.song?.list || [])
  } catch (e) {
    console.warn("[nativeSearchQQ]", e)
    return []
  }
}

/** 通用原生 HTTP 桥（推送模式）：网页 postMessage 发请求（不等返回值），
 *  原生 fetch 完成后用 evaluateJavaScript 把结果推回 window.__aqHttpCbs[id]。
 *  注意：Scripting 的 message handler 异步返回值无法回传到网页，必须用推送模式。 */
async function nativeHttpDo(params: any): Promise<string> {
  try {
    const url = String(params?.url || "")
    if (!url) return ""
    const method = String(params?.method || "GET").toUpperCase()
    const headers: Record<string, string> = {}
    Object.entries(params?.headers || {}).forEach(([k, v]) => {
      try { if (v != null && !/^user-agent$/i.test(k)) headers[k] = String(v) } catch (e) {}
    })
    const init: any = { method, headers, timeout: Number(params?.timeout) || 15 }
    if (method !== "GET" && method !== "HEAD" && params?.body) init.body = String(params.body)
    const r = await fetch(url, init)
    return await r.text()
  } catch (e) {
    console.warn("[aqHttp] " + (e as any))
    return ""
  }
}

/** 探测音频文件信息：HEAD 优先；HEAD 不可用（403/405/无长度）时用 Range GET 取 Content-Range，
 *  全程不读 body（避免把整首音频读进内存）。 */
async function nativeMediaInfo(params: any): Promise<string> {
  const url = String(params?.url || "")
  if (!url) return JSON.stringify({ ok: false })
  const timeout = Number(params?.timeout) || 15
  const hdrs: Record<string, string> = {}
  Object.entries(params?.headers || {}).forEach(([k, v]) => {
    try { if (v != null && !/^(range|user-agent)$/i.test(k)) hdrs[k] = String(v) } catch (e) {}
  })
  const readHeaders = (r: any): Record<string, string> => {
    const h: Record<string, string> = {}
    try {
      if (r && r.headers && typeof r.headers.forEach === "function") {
        r.headers.forEach((v: string, k: string) => { h[String(k).toLowerCase()] = String(v) })
      } else if (r && r.headers && typeof r.headers === "object") {
        Object.keys(r.headers).forEach((k) => { h[k.toLowerCase()] = String(r.headers[k]) })
      }
    } catch (e) {}
    return h
  }
  const snap = (r: any): any => {
    const h = readHeaders(r)
    let length = typeof r?.expectedContentLength === "number" ? r.expectedContentLength : 0
    if (!length) length = Number(h["content-length"] || 0) || 0
    const cr = String(h["content-range"] || "")
    if (!length) {
      const m = cr.match(/\/\s*(\d+)\s*$/)
      if (m) length = Number(m[1]) || 0
    }
    return {
      ok: true,
      status: Number(r?.status) || 0,
      finalUrl: String(r?.url || url),
      mime: String(r?.mimeType || h["content-type"] || ""),
      length: length || 0,
      acceptRanges: String(h["accept-ranges"] || ""),
      contentRange: cr,
    }
  }
  let out: any = null
  try {
    out = snap(await fetch(url, { method: "HEAD", headers: hdrs, timeout }))
  } catch (eHead) {
    out = null
  }

  // HEAD 已明确报错 / 非音频类型 / 过短试听片 → 无需再发 Range 请求
  const headMime = String(out?.mime || "").toLowerCase()
  const headClearlyDead =
    out && (
      out.status >= 400 ||
      /json|html|xml|javascript|text\//i.test(headMime) ||
      (out.length > 0 && out.length < 220000)
    )

  // 若 HEAD 不可用/缺长度/缺真实格式，只发一次 Range: bytes=0-4095 同时补全元信息与容器魔数
  const sniffAudioFormat = async (): Promise<string> => {
    try {
      const r: any = await fetch(url, {
        method: "GET",
        headers: Object.assign({ Range: "bytes=0-4095" }, hdrs),
        timeout,
      })
      const s2 = snap(r)
      if (!out || out.status >= 400) out = s2
      else {
        out.length = out.length || s2.length
        out.mime = out.mime || s2.mime
        out.acceptRanges = out.acceptRanges || s2.acceptRanges
      }
      const status = Number(r?.status) || 0
      if (status >= 400 || status === 0) return ""
      let head: Uint8Array | null = null
      try {
        const stream = r?.dataStream
        if (stream && typeof stream.getReader === "function") {
          const reader = stream.getReader()
          const first = await reader.read()
          try { await reader.cancel() } catch (eC) {}
          const val: any = first?.value
          if (val instanceof Uint8Array) head = val
          else if (val && typeof val.toUint8Array === "function") head = val.toUint8Array()
        }
      } catch (eS) {}
      if (!head) {
        // 只有在服务端明确没忽略 Range（或体积很小）时才整体读取，避免把整首歌拉进内存
        const expected = Number(r?.expectedContentLength) || 0
        if (status === 206 || (expected > 0 && expected <= 65536)) {
          try {
            const buf = await r.arrayBuffer()
            head = buf ? new Uint8Array(buf as ArrayBuffer) : null
          } catch (eB) {}
        }
      }
      if (!head || head.length < 4) return ""
      return detectAudioMagic(head)
    } catch (e) {
      return ""
    }
  }

  const fmt = headClearlyDead ? "" : await sniffAudioFormat()
  if (!out) out = { ok: false, status: 0 }
  if (Number(out.status) >= 400 || Number(out.status) === 0) out.ok = false
  out.rawMime = String(out.mime || "")
  if (fmt) {
    out.detected = fmt
    out.playable = fmt !== "ogg"
    out.mime = mimeForFormat(fmt, out.rawMime)
  } else if (out.rawMime) {
    // 嗅探不到则结合 URL 判断：QQ 的 .flac 会谎报 audio/x-ogg，不能仅凭 MIME 把真 .flac 拒掉
    const isFlacUrl = /\.flac(\?|#|$)|\/F000/i.test(url)
    out.playable = isFlacUrl
      ? !/json|html|xml|javascript|text\//i.test(out.rawMime)
      : !/ogg|opus|webm|video\/|json|html|xml|javascript|text\//i.test(out.rawMime)
  }
  return JSON.stringify(out || { ok: false })
}

/** 识别音频容器魔数（仅需前 12+ 字节） */
function detectAudioMagic(b: Uint8Array): string {
  if (!b || b.length < 4) return ""
  const at = (off: number, n: number): string => {
    let s = ""
    for (let i = off; i < off + n && i < b.length; i++) s += String.fromCharCode(b[i])
    return s
  }
  if (at(0, 4) === "fLaC") return "flac"
  if (at(0, 4) === "OggS") return "ogg"
  if (at(0, 4) === "RIFF") return "wav"
  if (b.length > 12 && at(4, 4) === "ftyp") return "m4a"
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return "mp3" // ID3
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return "mp3" // MPEG 帧同步
  return ""
}

function detectFileAudioFormat(filePath: string): string {
  try {
    const f = FileEntity.openForReading(filePath)
    try {
      f.seek(0)
      const d = f.read(64)
      const u8 = d?.toUint8Array()
      return u8 ? detectAudioMagic(u8) : ""
    } finally {
      try { f.close() } catch (eC) {}
    }
  } catch (e) {
    return ""
  }
}

/** 解码请求查询参数（Scripting 的 req.queryParams 为未解码原始串） */
function parseQueryParams(req: HttpRequest): Record<string, string> {
  const out: Record<string, string> = {}
  const dec = (s: string): string => {
    try { return decodeURIComponent(s.replace(/\+/g, " ")) } catch (e) { return s }
  }
  const rawTarget = String(req.target || "")
  const qIdx = rawTarget.indexOf("?")
  if (qIdx >= 0) {
    for (const pair of rawTarget.slice(qIdx + 1).split("&")) {
      if (!pair) continue
      const eq = pair.indexOf("=")
      const k = dec(eq >= 0 ? pair.slice(0, eq) : pair)
      const v = dec(eq >= 0 ? pair.slice(eq + 1) : "")
      if (k) out[k] = v
    }
  }
  if (!Object.keys(out).length) {
    try {
      ;(req.queryParams || []).forEach((it: any) => {
        const k = dec(String(it.key || ""))
        const v = dec(String(it.value ?? ""))
        if (k) out[k] = v
      })
    } catch (eQp) {}
  }
  return out
}

function getHeaderCI(headers: Record<string, string> | undefined, name: string): string {
  if (!headers) return ""
  const target = name.toLowerCase()
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === target) return String(headers[k] ?? "")
  }
  return ""
}

/** 音频中转：缓存键（FNV-1a + 长度） */
function relayCacheKey(raw: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return "s_" + h.toString(16) + "_" + raw.length.toString(16)
}

/** 嗅探到的真实格式 → 浏览器能正确解码的 MIME */
function mimeForFormat(fmt: string, fallback: string): string {
  const f = String(fmt || "").toLowerCase()
  if (f === "flac") return "audio/flac"
  if (f === "mp3") return "audio/mpeg"
  if (f === "m4a" || f === "mp4") return "audio/mp4"
  if (f === "wav") return "audio/wav"
  if (f === "aac") return "audio/aac"
  return fallback || "application/octet-stream"
}

/** 把远端音频流式原子写到本地文件（.part 完成后再 rename，避免并发请求读到半截文件） */
async function relayDownloadTo(url: string, headers: Record<string, string>, target: string): Promise<void> {
  const partPath = target + ".part." + Date.now() + "_" + Math.floor(Math.random() * 1000)
  const r: any = await fetch(url, { method: "GET", headers, timeout: 90 })
  const status = Number(r?.status) || 0
  if (!r || status === 0 || status >= 400) throw new Error("上游返回 " + status)
  const f = FileEntity.openNewForWriting(partPath)
  try {
    const stream = r?.dataStream
    if (stream && typeof stream.getReader === "function") {
      const reader = stream.getReader()
      while (true) {
        const step = await reader.read()
        if (step?.done) break
        const v: any = step?.value
        let data: Data | null = null
        if (v instanceof Data) data = v
        else if (v && typeof v.toUint8Array === "function") data = Data.fromUint8Array(v.toUint8Array())
        else if (v instanceof Uint8Array) data = Data.fromUint8Array(v)
        if (data && data.size > 0) f.write(data)
      }
    } else {
      const whole: Data = await r.data()
      if (whole && whole.size > 0) f.write(whole)
    }
  } catch (eWrite) {
    try { f.close() } catch (eC) {}
    try { if (FileManager.existsSync(partPath)) FileManager.removeSync(partPath) } catch (eRm) {}
    throw eWrite
  }
  try { f.close() } catch (eC) {}
  if (!FileManager.existsSync(partPath) || FileManager.statSync(partPath).size < 1000) {
    try { if (FileManager.existsSync(partPath)) FileManager.removeSync(partPath) } catch (eRm) {}
    throw new Error("上游返回空音频")
  }
  try { if (FileManager.existsSync(target)) FileManager.removeSync(target) } catch (eRm2) {}
  FileManager.renameSync(partPath, target)
}

const MAX_RELAY_RANGE_CHUNK = 2 * 1024 * 1024 // 每次 206 最多读取 2MB，防止整首 FLAC 拉爆内存

/** 服务已缓存的中转文件，支持 HEAD 与分块 Range（<audio> 拖动与逐段缓冲必需） */
async function serveRelayFile(filePath: string, req: HttpRequest, contentType: string): Promise<HttpResponse> {
  const total = FileManager.statSync(filePath).size
  const hdr: Record<string, string> = {
    "content-type": contentType,
    "accept-ranges": "bytes",
    "cache-control": "no-store",
  }
  if (String(req.method || "").toUpperCase() === "HEAD") {
    hdr["content-length"] = String(total)
    return HttpResponse.raw(200, "OK", { headers: hdr })
  }
  const rangeRaw = getHeaderCI(req.headers, "range")
  const m = rangeRaw.match(/bytes=(\d*)-(\d*)/i)
  if (m) {
    let start = m[1] === "" ? Math.max(0, total - (Number(m[2]) || 0)) : Number(m[1])
    let end = (m[1] === "" || m[2] === "") ? total - 1 : Number(m[2])
    if (!isFinite(start) || start < 0) start = 0
    if (start >= total) {
      return HttpResponse.raw(416, "Range Not Satisfiable", {
        headers: { "content-range": "bytes */" + total },
      })
    }
    if (!isFinite(end) || end >= total) end = total - 1
    if (end < start) end = start
    if (end - start + 1 > MAX_RELAY_RANGE_CHUNK) {
      end = start + MAX_RELAY_RANGE_CHUNK - 1
    }
    const len = end - start + 1
    let data: Data | null = null
    const f = FileEntity.openForReading(filePath)
    try {
      f.seek(start)
      data = f.read(len)
    } finally {
      try { f.close() } catch (eC) {}
    }
    if (!data) return HttpResponse.internalServerError()
    hdr["content-range"] = "bytes " + start + "-" + end + "/" + total
    hdr["content-length"] = String(data.size || len)
    return HttpResponse.raw(206, "Partial Content", { headers: hdr, body: data })
  }
  hdr["content-length"] = String(total)
  const f = FileEntity.openForReading(filePath)
  f.seek(0)
  return HttpResponse.raw(200, "OK", { headers: hdr, body: f })
}

async function main() {
  // 0) 音频中转缓存目录（临时目录，启动时清空，并发下载去重 + 数量上限）
  const RELAY_CACHE_DIR = Path.join(FileManager.temporaryDirectory, "aq_stream_cache")
  const relayInflight = new Map<string, Promise<void>>()
  try {
    if (FileManager.existsSync(RELAY_CACHE_DIR)) {
      const olds = FileManager.readDirectorySync(RELAY_CACHE_DIR)
      for (const f of olds) {
        const p = f.startsWith("/") ? f : Path.join(RELAY_CACHE_DIR, f)
        try { FileManager.removeSync(p) } catch (eRm) {}
      }
    } else {
      FileManager.createDirectorySync(RELAY_CACHE_DIR, true)
    }
  } catch (eCacheDir) {}
  function pruneRelayCache(): void {
    try {
      const names = FileManager.readDirectorySync(RELAY_CACHE_DIR)
      if (names.length <= 10) return
      const entries = names.map((nm) => {
        const p = nm.startsWith("/") ? nm : Path.join(RELAY_CACHE_DIR, nm)
        let mtime = 0
        try { mtime = Number(FileManager.statSync(p).modificationDate || 0) } catch (e) {}
        return { p, mtime }
      }).sort((a, b) => a.mtime - b.mtime)
      while (entries.length > 8) {
        const drop = entries.shift()
        if (drop) { try { FileManager.removeSync(drop.p) } catch (eRm) {} }
      }
    } catch (ePr) {}
  }

  // 1) 本地静态服务器托管 web/ 目录
  const webDir = Path.join(Script.directory, "web")
  function newServer(): HttpServer {
    const s = new HttpServer()
    // GET /settings.js：中间件抢在静态目录前处理（registerHandler 会被 /:file 遮住）
    s.registerMiddleware(async (req) => {
      if (req.path === "/settings.js") return jsResponse(settingsScript())
      return null
    })
    // POST /settings/save：registerAsyncHandler 能拿到 body（middleware 看不到 POST）
    s.registerAsyncHandler("/settings/save", async (req) => {
      let text = ""
      try { text = req.body ? (req.body.toRawString("utf-8") || "") : "" } catch (eB) { text = "" }
      // 兼容 URL 编码表单或 text/plain 直接提交
      if (!text && req.body && req.body.size > 0) {
        try {
          const f = req.parseUrlencodedForm()
          if (f && f.length) {
            const o: any = {}
            f.forEach((it) => { o[it.key] = it.value })
            text = JSON.stringify(o)
          }
        } catch (eF) {}
      }
      let ok = false
      try {
        const obj = JSON.parse(text)
        if (obj && typeof obj === "object") ok = writeSavedSettings(obj)
      } catch (eP) { ok = false }
      return jsonResponse(JSON.stringify({ ok }))
    })
    s.registerFilesFromDirectory("/downloads/:file", DOWNLOADS_DIR)
    // 音频中转（最后手段）：部分 CDN 把真 FLAC 谎报成 audio/x-ogg，iOS <audio> 直接拒播；
    // 又有些 CDN 强制校验 Referer。这里把真字节拉回本地后用正确的 Content-Type + Range 回放。
    s.registerAsyncHandler("/stream/relay", async (req) => {
      const qp = parseQueryParams(req)
      const target = String(qp["u"] || "").trim()
      if (!/^https?:\/\//i.test(target)) return HttpResponse.badRequest()
      const fmt = String(qp["f"] || "").trim()
      const ref = String(qp["r"] || "").trim()
      const cachePath = Path.join(RELAY_CACHE_DIR, relayCacheKey(target) + (fmt ? "." + fmt : ""))
      try {
        const missing = !FileManager.existsSync(cachePath) || FileManager.statSync(cachePath).size < 1000
        if (missing) {
          let job = relayInflight.get(cachePath)
          if (!job) {
            pruneRelayCache()
            const isBili = /bilivideo|bilibili|hdslb|akamaized/i.test(target + " " + ref)
            const up: Record<string, string> = {
              "User-Agent": isBili
                ? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
                : "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
              "Accept": "*/*",
            }
            if (ref) up["Referer"] = ref
            job = relayDownloadTo(target, up, cachePath).finally(() => {
              relayInflight.delete(cachePath)
            })
            relayInflight.set(cachePath, job)
          }
          await job
        }
        if (!FileManager.existsSync(cachePath)) return HttpResponse.internalServerError()
        const realFmt = detectFileAudioFormat(cachePath) || fmt
        if (realFmt === "ogg") {
          try { FileManager.removeSync(cachePath) } catch (eRmOgg) {}
          return HttpResponse.raw(415, "Unsupported Media Type", {
            headers: { "content-type": "text/plain; charset=utf-8" },
            body: Data.fromRawString("Ogg Vorbis unsupported in WKWebView")!,
          })
        }
        return await serveRelayFile(cachePath, req, mimeForFormat(realFmt, "audio/mpeg"))
      } catch (eRelay) {
        console.warn("[relay] " + eRelay)
        try { if (FileManager.existsSync(cachePath)) FileManager.removeSync(cachePath) } catch (eR) {}
        return HttpResponse.internalServerError()
      }
    })
    s.registerFilesFromDirectory("/:file", webDir, { defaults: ["index.html"] })
    return s
  }
  // 先试固定端口（保住 localStorage 里的其它缓存），占用则退回随机端口
  let server = newServer()
  let startErr = server.start({ port: WEB_PORT, forceIPv4: true })
  if (startErr) {
    server = newServer()
    startErr = server.start({ port: 0, forceIPv4: true })
  }
  if (startErr) {
    console.error("本地服务启动失败: " + startErr)
    await console.present()
    Script.exit()
    return
  }
  const base = `http://127.0.0.1:${server.port}/`

  // 2) WebView 以 http 源加载
  // allowsInlineMediaPlayback + 无手势播放：解析链接是异步的（1~8s），等到音频地址就绪时
  // iOS 的用户手势上下文已过期，默认策略会直接抛 NotAllowedError 静默不出声。
  const webView = new WebViewController({
    allowsInlineMediaPlayback: true,
    mediaTypesRequiringUserActionForPlayback: "none",
    allowsAirPlayForMediaPlayback: true,
  })

  // 原生搜索桥：网页调用 window.webkit.messageHandlers.nativeSearchQQ.postMessage({kw, page})
  await webView.addScriptMessageHandler("nativeSearchQQ", async (params: any) => {
    return await nativeSearchQQ(String(params?.kw || ""), Number(params?.page) || 1)
  })

  // 通用 HTTP 桥（推送模式）：网页发 {__id, url, method, headers, body, timeout}，结果推回 __aqHttpCbs
  await webView.addScriptMessageHandler("aqHttp", (params: any) => {
    const id = String(params?.__id || "")
    // 异步执行，不阻塞 handler；完成后推送结果回网页
    ;(async () => {
      const text = await nativeHttpDo(params)
      try {
        await webView.evaluateJavaScript(
          `window.__aqHttpCbs && window.__aqHttpCbs[${JSON.stringify(id)}] && window.__aqHttpCbs[${JSON.stringify(id)}](${JSON.stringify(text)})`,
        )
      } catch (e) {}
    })()
    return null
  })

  // 文件信息桥（推送模式）：网页传 {__id, url, headers}，结果推回 __aqMediaCbs
  await webView.addScriptMessageHandler("aqMediaInfo", (params: any) => {
    const id = String(params?.__id || "")
    ;(async () => {
      const text = await nativeMediaInfo(params)
      try {
        await webView.evaluateJavaScript(
          `window.__aqMediaCbs && window.__aqMediaCbs[${JSON.stringify(id)}] && window.__aqMediaCbs[${JSON.stringify(id)}](${JSON.stringify(text)})`,
        )
      } catch (e) {}
    })()
    return null
  })

  // 原生下载桥（使用原生 DownloadManager 流式写入，无内存膨胀与主线程卡死）
  await webView.addScriptMessageHandler("aqDownload", (params: any) => {
    const id = String(params?.__id || "")
    ;(async () => {
      const res = await nativeDownloadFile(params, webView)
      try {
        await webView.evaluateJavaScript(
          `window.__aqDownloadCbs && window.__aqDownloadCbs[${JSON.stringify(id)}] && window.__aqDownloadCbs[${JSON.stringify(id)}](${JSON.stringify(res)})`,
        )
      } catch (eEval) {}
    })()
    return null
  })

  // 原生取消下载任务桥
  await webView.addScriptMessageHandler("aqCancelDownload", (params: any) => {
    const id = String(params?.__id || "")
    if (id && activeDownloadTasks.has(id)) {
      const task = activeDownloadTasks.get(id)
      try {
        task.cancel().catch(() => {})
        task.remove({ deleteFile: true }).catch(() => {})
      } catch (e) {}
      activeDownloadTasks.delete(id)
    }
    return null
  })

  // 原生删除已下载音频文件桥
  await webView.addScriptMessageHandler("aqDeleteDownload", (params: any) => {
    const id = String(params?.__id || "")
    const filename = sanitizeDownloadFilename(String(params?.filename || ""))
    let ok = false
    if (filename) {
      try {
        const filePath = Path.join(DOWNLOADS_DIR, filename)
        if (FileManager.existsSync(filePath)) {
          FileManager.removeSync(filePath)
          ok = true
        }
      } catch (e) {
        console.warn("[aqDeleteDownload]", e)
      }
    }
    try {
      webView.evaluateJavaScript(
        `window.__aqDeleteCbs && window.__aqDeleteCbs[${JSON.stringify(id)}] && window.__aqDeleteCbs[${JSON.stringify(id)}](${JSON.stringify({ ok })})`,
      )
    } catch (e) {}
    return null
  })

  // 同步已下载记录到本地磁盘
  await webView.addScriptMessageHandler("aqSaveDownloadsRecord", (params: any) => {
    try {
      const list = params?.list
      if (Array.isArray(list)) writeSavedDownloads(list)
    } catch (e) {}
    return null
  })

  // 窗口控制桥：允许前端调用主动关闭或最小化保活
  await webView.addScriptMessageHandler("closeWindow", () => {
    try {
      webView.dismiss()
    } catch (e) {}
    return null
  })
  await webView.addScriptMessageHandler("minimizeWindow", () => {
    ;(async () => {
      try {
        if (Script.supportsMinimization()) await Script.minimize()
      } catch (e) {}
    })()
    return null
  })

  // 配置后台音频会话 + 启用滑动最小化保活（多窗口模式下系统自动忽略）
  await ensurePlaybackAudioSession()
  try {
    if (Script.supportsMinimization()) Script.enableMinimize(true)
  } catch (eMin) {}

  // 监听恢复与异常事件（音频中断后切回重激活会话）
  Script.onResume(() => {
    ensurePlaybackAudioSession().catch(() => {})
  })

  // 在 loadURL 前用 documentStart 注入全部原生桥，消除页面首屏脚本与桥注入的竞态窗口
  const bridgeScript = `
    (function () {
      if (!window.__aqHttpPush) {
        window.__aqHttpCbs = window.__aqHttpCbs || {};
        window.__aqHttpPush = function (url, opts) {
          opts = opts || {};
          return new Promise(function (resolve) {
            var seq = (window.__aqHttpSeq = (window.__aqHttpSeq || 0) + 1);
            var id = "aqh_" + Date.now() + "_" + seq;
            var ms = ((Number(opts.timeout) || 15) + 3) * 1000;
            var timer = setTimeout(function () {
              delete window.__aqHttpCbs[id];
              resolve("");
            }, ms);
            window.__aqHttpCbs[id] = function (t) {
              clearTimeout(timer);
              delete window.__aqHttpCbs[id];
              resolve(String(t || ""));
            };
            try {
              window.webkit.messageHandlers.aqHttp.postMessage({
                __id: id, url: url, method: opts.method || "GET",
                headers: opts.headers || {}, body: opts.body || "",
                timeout: opts.timeout || 15,
              });
            } catch (e) {
              clearTimeout(timer);
              delete window.__aqHttpCbs[id];
              resolve("");
            }
          });
        };
      }
      if (!window.__nativeSearchQQ) {
        // 原生 QQ 搜索桥：client_search_cp 优先 + POST musicu.fcg 兜底
        window.__nativeSearchQQ = function (kw, page) {
          var p = page || 1;
          function mapList(list) {
            return (list || []).map(function (s) {
              var singer = (s.singer || []).map(function (a) { return a.name; }).filter(Boolean).join(" / ");
              var amid = (s.album && (s.album.mid || s.album.pmid)) || s.albummid || "";
              var mid = s.mid || s.songmid || "";
              return {
                name: s.name || s.title || s.songname || "", artist: singer || "未知",
                songmid: mid, id: mid, albummid: amid,
                album: (s.album && (s.album.title || s.album.name)) || s.albumname || "",
                cover: amid ? "https://y.gtimg.cn/music/photo_new/T002R300x300M000" + amid + ".jpg" : "",
                interval: s.interval || 0, source: "qq",
              };
            }).filter(function (s) { return s.songmid && s.name; });
          }
          var cpUrl = "https://c.y.qq.com/soso/fcgi-bin/client_search_cp?p=" + p + "&n=30&w=" + encodeURIComponent(kw) + "&format=json&cr=1&new_json=1";
          return window.__aqHttpPush(cpUrl, { headers: { Referer: "https://y.qq.com/", Accept: "application/json" }, timeout: 10 }).then(function (txt0) {
            try {
              var j0 = JSON.parse(txt0);
              var l0 = mapList(j0 && j0.data && j0.data.song && j0.data.song.list);
              if (l0.length) return l0;
            } catch (e0) {}
            var payload = {
              comm: { ct: 19, cv: 1859, uin: 0, format: "json", platform: "yqq.json", needNewCode: 0 },
              req_1: {
                method: "DoSearchForQQMusicDesktop",
                module: "music.search.SearchCgiService",
                param: { query: kw, num_per_page: 30, page_num: p, search_type: 0 },
              },
            };
            return window.__aqHttpPush(
              "https://u.y.qq.com/cgi-bin/musicu.fcg",
              { method: "POST", headers: { Referer: "https://y.qq.com/", "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(payload), timeout: 12 },
            ).then(function (txt) {
              try {
                var j = JSON.parse(txt);
                return mapList(j && j.req_1 && j.req_1.data && j.req_1.data.body && j.req_1.data.body.song && j.req_1.data.body.song.list);
              } catch (e) { return []; }
            });
          });
        };
      }
      if (!window.__closeWindow) {
        window.__closeWindow = function () {
          try { window.webkit.messageHandlers.closeWindow.postMessage({}); } catch (e) {}
        };
      }
      if (!window.__aqMediaInfo) {
        window.__aqMediaCbs = window.__aqMediaCbs || {};
        window.__aqMediaInfo = function (url, headers) {
          return new Promise(function (resolve) {
            var seq = (window.__aqMediaSeq = (window.__aqMediaSeq || 0) + 1);
            var id = "aqm_" + Date.now() + "_" + seq;
            var timer = setTimeout(function () {
              delete window.__aqMediaCbs[id];
              resolve(null);
            }, 22000);
            window.__aqMediaCbs[id] = function (t) {
              clearTimeout(timer);
              delete window.__aqMediaCbs[id];
              try { resolve(JSON.parse(String(t || "null"))); } catch (e) { resolve(null); }
            };
            try {
              window.webkit.messageHandlers.aqMediaInfo.postMessage({
                __id: id, url: url, headers: headers || {}, timeout: 15,
              });
            } catch (e) {
              clearTimeout(timer);
              delete window.__aqMediaCbs[id];
              resolve(null);
            }
          });
        };
      }
      window.__aqDownloadCbs = window.__aqDownloadCbs || {};
      window.__aqDlProgressCbs = window.__aqDlProgressCbs || {};
      if (!window.__aqDlProgress) {
        window.__aqDlProgress = function (id, data) {
          if (window.__aqDlProgressCbs && window.__aqDlProgressCbs[id]) {
            try { window.__aqDlProgressCbs[id](data); } catch (e) {}
          }
        };
      }
      if (!window.__aqCancelDownload) {
        window.__aqCancelDownload = function (id) {
          try { window.webkit.messageHandlers.aqCancelDownload.postMessage({ __id: id }); } catch (e) {}
        };
      }
      if (!window.__aqDownloadFile) {
        window.__aqDownloadFile = function (url, filename, headers, customId) {
          return new Promise(function (resolve) {
            var seq = (window.__aqDlSeq = (window.__aqDlSeq || 0) + 1);
            var id = customId || ("aqdl_" + Date.now() + "_" + seq);
            var timer = setTimeout(function () {
              delete window.__aqDownloadCbs[id];
              delete window.__aqDlProgressCbs[id];
              resolve({ ok: false, error: "下载超时" });
            }, 85000);
            window.__aqDownloadCbs[id] = function (res) {
              clearTimeout(timer);
              delete window.__aqDownloadCbs[id];
              delete window.__aqDlProgressCbs[id];
              resolve(res || { ok: false, error: "未返回结果" });
            };
            try {
              window.webkit.messageHandlers.aqDownload.postMessage({
                __id: id, url: url, filename: filename, headers: headers || {},
              });
            } catch (e) {
              clearTimeout(timer);
              delete window.__aqDownloadCbs[id];
              delete window.__aqDlProgressCbs[id];
              resolve({ ok: false, error: String(e) });
            }
          });
        };
      }
      window.__aqDeleteCbs = window.__aqDeleteCbs || {};
      if (!window.__aqDeleteFile) {
        window.__aqDeleteFile = function (filename) {
          return new Promise(function (resolve) {
            var seq = (window.__aqDelSeq = (window.__aqDelSeq || 0) + 1);
            var id = "aqdel_" + Date.now() + "_" + seq;
            window.__aqDeleteCbs[id] = function (res) {
              delete window.__aqDeleteCbs[id];
              resolve(res || { ok: false });
            };
            try {
              window.webkit.messageHandlers.aqDeleteDownload.postMessage({
                __id: id, filename: filename,
              });
            } catch (e) {
              delete window.__aqDeleteCbs[id];
              resolve({ ok: false });
            }
          });
        };
      }
      if (!window.__aqSyncDownloadsRecord) {
        window.__aqSyncDownloadsRecord = function (list) {
          try { window.webkit.messageHandlers.aqSaveDownloadsRecord.postMessage({ list: list || [] }); } catch (e) {}
        };
      }
      if (!window.__aqMinimize) {
        window.__aqMinimize = function () {
          try { window.webkit.messageHandlers.minimizeWindow.postMessage({}); } catch (e) {}
        };
      }
    })();
  `
  await webView.addUserScript({
    source: bridgeScript,
    injectionTime: "documentStart",
    forMainFrameOnly: true,
  })

  const ok = await webView.loadURL(base)
  if (!ok) {
    console.error("加载本地页面失败: " + base)
    server.stop()
    await console.present()
    Script.exit()
    return
  }

  try {
    await webView.present({ fullscreen: true, navigationTitle: "音乐大合集" })
  } finally {
    try { webView.dispose() } catch (e) {}
    try { server.stop() } catch (e) {}
    Script.exit()
  }
}

main()
