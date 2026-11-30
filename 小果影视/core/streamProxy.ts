import * as http from "node:http"
import * as crypto from "node:crypto"
import { Buffer } from "node:buffer"
import { fetch } from "scripting"
import { validateExternalHttpUrl } from "./security"
import type { MediaResult } from "./types"

interface StreamAsset {
  kind: "entry_playlist" | "child_playlist" | "key" | "map" | "segment" | "media"
  address: string
  contentType: string
  data?: Uint8Array
}

interface StreamSession {
  token: string
  sourceId: string
  referer: string
  headers: Record<string, string>
  hlsKey?: Uint8Array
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

export class LocalStreamProxy {
  private server: http.Server | null = null
  private origin = ""
  private readonly sessions = new Map<string, StreamSession>()
  private starting: Promise<string> | null = null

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
    if (hasMediaAuth) return true
    if (media.credentials?.cookie || media.credentials?.origin || media.credentials?.referer || media.credentials?.userAgent) {
      return true
    }
    if (media.referer) return true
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

    const session: StreamSession = {
      token,
      sourceId,
      referer,
      headers,
      hlsKey: decodeKeyBytes(media.hlsKey),
      assets: new Map(),
      lastUsed: now,
      mediaAuthProvider,
    }
    this.sessions.set(token, session)

    const isHls =
      !!media.playlist ||
      new URL(media.url).pathname.toLowerCase().endsWith(".m3u8")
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

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const method = (req.method || "GET").toUpperCase()
      if (method !== "GET" && method !== "HEAD") {
        res.statusCode = 405
        res.end()
        return
      }
      const pathOnly = (req.url || "/").split("?")[0]
      const parts = pathOnly.replace(/^\/+|\/+$/g, "").split("/")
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
      if (asset.data && asset.data.length > 0) {
        if (asset.contentType.includes("mpegurl")) {
          const rewritten = this.rewritePlaylist(session, Buffer.from(asset.data).toString("utf8"), asset.address)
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

      const upstream = await fetch(asset.address, {
        method,
        headers: upHeaders,
        handleRedirect: async (nextReq) => {
          validateExternalHttpUrl(nextReq.url, false)
          return nextReq
        },
      })

      if (upstream.url) {
        validateExternalHttpUrl(upstream.url, false)
      }

      const ct = (upstream.headers.get("content-type") || "").toLowerCase()
      const finalUrl = upstream.url || asset.address
      const isPlaylist =
        ct.includes("mpegurl") ||
        (new URL(finalUrl).pathname.toLowerCase().endsWith(".m3u8") && !ct.includes("video/mp4"))

      if (upstream.status !== 200 && upstream.status !== 206) {
        res.statusCode = upstream.status
        res.end()
        return
      }

      if (isPlaylist && method === "GET") {
        const text = (await upstream.text()).replace(/^\ufeff/, "").trim()
        if (!text.startsWith("#EXTM3U")) {
          res.statusCode = 502
          res.end("Invalid Playlist")
          return
        }
        const rewritten = this.rewritePlaylist(session, text, finalUrl)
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
      const data = Buffer.from(await upstream.arrayBuffer())
      res.end(data)
    } catch (err) {
      if (!res.headersSent) {
        res.statusCode = 502
        res.end(String(err))
      } else {
        res.end()
      }
    }
  }
}

export const streamProxy = new LocalStreamProxy()
