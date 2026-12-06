import { Buffer } from "node:buffer"
import { fetch } from "scripting"
import { moduleManager } from "./moduleManager"
import { streamProxy } from "./streamProxy"
import {
  type AppSettings,
  type DiagnosticEntry,
  type Drama,
  type FollowEntry,
  type WatchEntry,
  type WebDavConfig,
  sourceIdOf,
  totalEpisodeCountOf,
} from "./types"

const SETTINGS_KEY = "guoapp.settings.v1"
const FOLLOWS_KEY = "guoapp.follows.v1"
const HISTORY_KEY = "guoapp.history.v1"
const WEBDAV_CFG_KEY = "guoapp.webdav.config.v1"
const WEBDAV_PW_KEYCHAIN_KEY = "guoapp.webdav.password"

const DEFAULT_SETTINGS: AppSettings = {
  coverBlurMode: "adult",
  showAdultModulesInStore: false,
  defaultPlaybackRate: 1.0,
  autoNextEpisode: true,
  danmakuEnabled: true,
  filterHlsAds: true,
  playerDecodeMode: "hardware4k",
  termsAcceptedVersion: 0,
  activeSourceId: "jsexample",
  recentSearches: [],
}

const DEFAULT_WEBDAV: WebDavConfig = {
  url: "",
  directory: "guoapp",
  username: "",
  autoSync: false,
}

export class AppStore {
  settings: AppSettings = { ...DEFAULT_SETTINGS }
  follows: FollowEntry[] = []
  history: WatchEntry[] = []
  webdav: WebDavConfig = { ...DEFAULT_WEBDAV }
  diagnostics: DiagnosticEntry[] = []
  private listeners = new Set<() => void>()
  private diagnosticListeners = new Set<() => void>()
  private autoSyncTimer: ReturnType<typeof setTimeout> | null = null

  constructor() {
    this.load()
    moduleManager.setLogger((level, source, message) => {
      this.addDiagnostic(level, source, message)
    })
    moduleManager.setOnChanged(() => {
      const active = moduleManager.getModule(this.settings.activeSourceId)
      if (!active || !active.enabled || active.error) {
        const first = moduleManager.listEnabledModules()[0]
        if (first && first.id !== this.settings.activeSourceId) {
          this.settings = { ...this.settings, activeSourceId: first.id }
          Storage.set(SETTINGS_KEY, this.settings)
        }
      }
      this.emit()
    })
    streamProxy.setLogger((level, source, message) => {
      this.addDiagnostic(level, source, message)
    })
  }

  private scheduleAutoSync(): void {
    if (!this.webdav.autoSync || !this.webdav.url.trim()) return
    if (this.autoSyncTimer) clearTimeout(this.autoSyncTimer)
    this.autoSyncTimer = setTimeout(() => {
      this.autoSyncTimer = null
      void this.syncWebDavUpload().catch((err) => {
        this.addDiagnostic("warn", "webdav", `自动同步上传失败: ${err instanceof Error ? err.message : String(err)}`)
      })
    }, 3000)
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  subscribeDiagnostics(fn: () => void): () => void {
    this.diagnosticListeners.add(fn)
    return () => {
      this.diagnosticListeners.delete(fn)
    }
  }

  private emit(): void {
    for (const fn of this.listeners) {
      try {
        fn()
      } catch {}
    }
  }

  private emitDiagnostics(): void {
    for (const fn of this.diagnosticListeners) {
      try {
        fn()
      } catch {}
    }
  }

  load(): void {
    const savedSettings = Storage.get<Partial<AppSettings>>(SETTINGS_KEY)
    if (savedSettings && typeof savedSettings === "object") {
      this.settings = { ...DEFAULT_SETTINGS, ...savedSettings }
    }
    streamProxy.setFilterHlsAds(this.settings.filterHlsAds !== false)
    const savedFollows = Storage.get<FollowEntry[]>(FOLLOWS_KEY)
    if (Array.isArray(savedFollows)) {
      this.follows = savedFollows
    }
    const savedHistory = Storage.get<WatchEntry[]>(HISTORY_KEY)
    if (Array.isArray(savedHistory)) {
      this.history = savedHistory
    }
    const savedWebDav = Storage.get<Partial<WebDavConfig>>(WEBDAV_CFG_KEY)
    if (savedWebDav && typeof savedWebDav === "object") {
      this.webdav = { ...DEFAULT_WEBDAV, ...savedWebDav }
    }
  }

  addDiagnostic(level: DiagnosticEntry["level"], source: string, message: string): void {
    const entry: DiagnosticEntry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      time: Date.now(),
      level,
      source,
      message,
    }
    this.diagnostics = [entry, ...this.diagnostics].slice(0, 200)
    this.emitDiagnostics()
  }

  clearDiagnostics(): void {
    this.diagnostics = []
    this.emitDiagnostics()
  }

  updateSettings(patch: Partial<AppSettings>): void {
    this.settings = { ...this.settings, ...patch }
    Storage.set(SETTINGS_KEY, this.settings)
    if (patch.filterHlsAds !== undefined) {
      streamProxy.setFilterHlsAds(this.settings.filterHlsAds !== false)
    }
    this.emit()
  }

  setActiveSource(sourceId: string): void {
    this.updateSettings({ activeSourceId: sourceId })
  }

  addRecentSearch(query: string): void {
    const q = query.trim()
    if (!q) return
    const next = [q, ...this.settings.recentSearches.filter((x) => x !== q)].slice(0, 15)
    this.updateSettings({ recentSearches: next })
  }

  clearRecentSearches(): void {
    this.updateSettings({ recentSearches: [] })
  }

  isFollowed(dramaId: string): boolean {
    return this.follows.some((f) => f.drama.id === dramaId)
  }

  toggleFollow(drama: Drama): boolean {
    const exists = this.isFollowed(drama.id)
    if (exists) {
      this.follows = this.follows.filter((f) => f.drama.id !== drama.id)
    } else {
      const count = totalEpisodeCountOf(drama) ?? undefined
      this.follows = [
        { drama, followedAt: Date.now(), latestEpisodeCount: count, hasUpdate: false },
        ...this.follows,
      ]
    }
    Storage.set(FOLLOWS_KEY, this.follows)
    this.emit()
    this.scheduleAutoSync()
    return !exists
  }

  removeFollows(dramaIds: Set<string>): void {
    this.follows = this.follows.filter((f) => !dramaIds.has(f.drama.id))
    Storage.set(FOLLOWS_KEY, this.follows)
    this.emit()
    this.scheduleAutoSync()
  }

  async checkFollowUpdates(): Promise<number> {
    let updatedTotal = 0
    const next: FollowEntry[] = []
    for (const item of this.follows) {
      const modId = item.drama.source || item.drama.id.split(":")[0]
      const mod = moduleManager.getModule(modId)
      if (!mod || !mod.enabled || mod.error) {
        next.push(item)
        continue
      }
      try {
        const detail = await moduleManager.detail(modId, sourceIdOf(item.drama))
        const newCount = detail.chapters.length
        const prevCount = item.latestEpisodeCount ?? totalEpisodeCountOf(item.drama) ?? newCount
        if (newCount > prevCount) {
          updatedTotal++
          next.push({
            ...item,
            drama: { ...item.drama, ...detail.drama },
            lastCheckedAt: Date.now(),
            latestEpisodeCount: newCount,
            hasUpdate: true,
            updatedCount: newCount - prevCount,
          })
        } else {
          next.push({
            ...item,
            drama: { ...item.drama, ...detail.drama },
            lastCheckedAt: Date.now(),
            latestEpisodeCount: newCount,
          })
        }
      } catch {
        next.push(item)
      }
    }
    next.sort((a, b) => Number(!!b.hasUpdate) - Number(!!a.hasUpdate) || b.followedAt - a.followedAt)
    this.follows = next
    Storage.set(FOLLOWS_KEY, this.follows)
    this.emit()
    return updatedTotal
  }

  clearFollowUpdateBadge(dramaId: string): void {
    let changed = false
    this.follows = this.follows.map((f) => {
      if (f.drama.id === dramaId && f.hasUpdate) {
        changed = true
        return { ...f, hasUpdate: false, updatedCount: 0 }
      }
      return f
    })
    if (changed) {
      Storage.set(FOLLOWS_KEY, this.follows)
      this.emit()
    }
  }

  recordWatch(entry: WatchEntry): void {
    const filtered = this.history.filter((h) => h.drama.id !== entry.drama.id)
    this.history = [entry, ...filtered].slice(0, 300)
    Storage.set(HISTORY_KEY, this.history)
    this.clearFollowUpdateBadge(entry.drama.id)
    this.emit()
    this.scheduleAutoSync()
  }

  lastWatchFor(dramaId: string): WatchEntry | undefined {
    return this.history.find((h) => h.drama.id === dramaId)
  }

  removeHistory(dramaIds: Set<string>): void {
    this.history = this.history.filter((h) => !dramaIds.has(h.drama.id))
    Storage.set(HISTORY_KEY, this.history)
    this.emit()
  }

  clearHistory(sourceId?: string): void {
    if (!sourceId) {
      this.history = []
    } else {
      this.history = this.history.filter((h) => (h.drama.source || h.drama.id.split(":")[0]) !== sourceId)
    }
    Storage.set(HISTORY_KEY, this.history)
    this.emit()
  }

  getWebDavPassword(): string {
    return Keychain.get(WEBDAV_PW_KEYCHAIN_KEY) ?? ""
  }

  saveWebDavConfig(cfg: WebDavConfig, password?: string): void {
    this.webdav = { ...cfg, url: cfg.url.trim(), directory: cfg.directory.trim() || "guoapp" }
    Storage.set(WEBDAV_CFG_KEY, this.webdav)
    if (password !== undefined) {
      if (password === "") {
        Keychain.remove(WEBDAV_PW_KEYCHAIN_KEY)
      } else {
        Keychain.set(WEBDAV_PW_KEYCHAIN_KEY, password)
      }
    }
    this.emit()
  }

  private webDavFileUrl(): string {
    const raw = this.webdav.url.trim()
    if (!raw) throw new Error("请先配置 WebDAV 服务器地址")
    const parsed = new URL(raw)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("WebDAV 地址必须以 http:// 或 https:// 开头")
    }
    const dir = this.webdav.directory.trim().replace(/^\/+|\/+$/g, "")
    const basePath = parsed.pathname.replace(/\/+$/, "")
    const fullPath = dir ? `${basePath}/${dir}/guoapp-backup.json` : `${basePath}/guoapp-backup.json`
    parsed.pathname = fullPath
    return parsed.href
  }

  private webDavHeaders(): Record<string, string> {
    const headers: Record<string, string> = {}
    const pw = this.getWebDavPassword()
    if (this.webdav.username || pw) {
      const token = Buffer.from(`${this.webdav.username}:${pw}`, "utf8").toString("base64")
      headers["Authorization"] = `Basic ${token}`
    }
    return headers
  }

  private async webDavFetch(
    rawUrl: string,
    method: string,
    extraHeaders: Record<string, string> = {},
    body?: string
  ): Promise<Awaited<ReturnType<typeof fetch>>> {
    let currentUrl = rawUrl
    let currentMethod = method
    let currentBody = body
    const baseOrigin = new URL(rawUrl).origin
    for (let hop = 0; hop <= 3; hop++) {
      const targetOrigin = new URL(currentUrl).origin
      const headers: Record<string, string> = { ...extraHeaders }
      if (targetOrigin === baseOrigin) {
        Object.assign(headers, this.webDavHeaders())
      }
      const res = await fetch(currentUrl, {
        method: currentMethod,
        headers,
        body: currentBody,
        timeout: 20,
        handleRedirect: async () => null,
      })
      const loc = res.headers.get("location")
      if (res.status >= 300 && res.status < 400 && loc) {
        if (hop >= 3) throw new Error("WebDAV 重定向次数过多")
        const nextUrl = new URL(loc, currentUrl)
        if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
          throw new Error("WebDAV 重定向协议不受支持")
        }
        if ((res.status === 301 || res.status === 302 || res.status === 303) && currentMethod === "POST") {
          currentMethod = "GET"
          currentBody = undefined
        }
        currentUrl = nextUrl.href
        continue
      }
      return res
    }
    throw new Error("WebDAV 重定向次数过多")
  }

  async testWebDav(): Promise<void> {
    const raw = this.webdav.url.trim()
    if (!raw) throw new Error("请先填写 WebDAV 地址")
    const parsed = new URL(raw)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("WebDAV 地址无效")
    }
    const res = await this.webDavFetch(parsed.href, "PROPFIND", { Depth: "0" })
    if (res.status === 401 || res.status === 403) {
      throw new Error("WebDAV 认证失败，请检查用户名或应用密码")
    }
    if (![200, 204, 207, 405].includes(res.status)) {
      throw new Error(`WebDAV 连接失败: HTTP ${res.status}`)
    }
  }

  async syncWebDavUpload(): Promise<void> {
    const url = this.webDavFileUrl()
    const payload = this.exportBackupJson()
    // Ensure directory exists via MKCOL if needed
    const dirUrl = url.slice(0, url.lastIndexOf("/") + 1)
    await this.webDavFetch(dirUrl, "MKCOL").catch(() => {})
    const res = await this.webDavFetch(url, "PUT", { "Content-Type": "application/json; charset=utf-8" }, payload)
    if (![200, 201, 204].includes(res.status)) {
      throw new Error(`WebDAV 上传失败: HTTP ${res.status}`)
    }
    this.addDiagnostic("info", "webdav", "备份已上传至 WebDAV")
  }

  async syncWebDavDownload(): Promise<void> {
    const url = this.webDavFileUrl()
    const res = await this.webDavFetch(url, "GET")
    if (res.status === 404) throw new Error("WebDAV 云端暂无备份文件")
    if (!res.ok) throw new Error(`WebDAV 下载失败: HTTP ${res.status}`)
    const text = await res.text()
    this.importBackupJson(text)
    this.addDiagnostic("info", "webdav", "已从 WebDAV 恢复备份")
  }

  exportBackupJson(): string {
    return JSON.stringify(
      {
        app: "guoapp-scripting",
        version: 1,
        exportedAt: Date.now(),
        settings: this.settings,
        follows: this.follows,
        history: this.history,
        installedModules: moduleManager.listModules().map((m) => ({
          id: m.id,
          name: m.manifest.name,
          version: m.manifest.version,
          enabled: m.enabled,
        })),
      },
      null,
      2
    )
  }

  importBackupJson(raw: string): void {
    const parsed = JSON.parse(raw) as Record<string, any>
    if (!parsed || typeof parsed !== "object" || parsed.version !== 1) {
      throw new Error("备份文件格式不受支持")
    }
    if (parsed.settings && typeof parsed.settings === "object") {
      this.settings = { ...DEFAULT_SETTINGS, ...parsed.settings }
      Storage.set(SETTINGS_KEY, this.settings)
      streamProxy.setFilterHlsAds(this.settings.filterHlsAds !== false)
    }
    if (Array.isArray(parsed.follows)) {
      this.follows = parsed.follows.slice(0, 5000)
      Storage.set(FOLLOWS_KEY, this.follows)
    }
    if (Array.isArray(parsed.history)) {
      this.history = parsed.history.slice(0, 300)
      Storage.set(HISTORY_KEY, this.history)
    }
    this.emit()
  }
}

export const appStore = new AppStore()
