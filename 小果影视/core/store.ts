import { Buffer } from "node:buffer"
import { fetch } from "scripting"
import { moduleManager } from "./moduleManager"
import { streamProxy } from "./streamProxy"
import {
  type AppSettings,
  type DiagnosticEntry,
  type Drama,
  type FollowEntry,
  type FollowGroup,
  type FollowSeasonRef,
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
  danmakuOpacity: 1.0,
  danmakuSpeed: 1.0,
  danmakuArea: 1.0,
  danmakuBlockedWords: "",
  incognitoMode: "off",
  filterHlsAds: true,
  playerDecodeMode: "hardware4k",
  playerVolume: 1,
  playerMuted: false,
  videoGravity: "resizeAspect",
  mirrored: false,
  playerZoom: 1,
  loopSingle: false,
  backgroundAudio: false,
  skipIntroSec: 0,
  skipOutroSec: 0,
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
    // 无痕浏览下不写入搜索历史
    if (this.settings.incognitoMode !== "off") return
    const next = [q, ...this.settings.recentSearches.filter((x) => x !== q)].slice(0, 100)
    this.updateSettings({ recentSearches: next })
  }

  /** 当前站源（或全局）是否命中无痕浏览 */
  isIncognito(sourceId?: string): boolean {
    const mode = this.settings.incognitoMode
    if (mode === "all") return true
    if (mode !== "adult") return false
    if (!sourceId) return false
    return Boolean(moduleManager.getModule(sourceId)?.manifest.adult)
  }

  /** 无痕浏览是否对任意内容生效（用于设置页与首页提示） */
  incognitoActive(): boolean {
    return this.settings.incognitoMode !== "off"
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

  /**
   * 手动检查追剧更新：穿透模块自建 detail/seasons 缓存，同时比对集数与分季基线。
   * @param source 可选，仅检查指定站源的追剧
   */
  async checkFollowUpdates(source?: string): Promise<{ checked: number; updated: number; failed: number }> {
    const followId = (entry: FollowEntry) => entry.drama.source || entry.drama.id.split(":")[0]
    const targets = new Set(
      this.follows.filter((item) => (source ? followId(item) === source : true)).map((item) => item.drama.id)
    )
    let updatedTotal = 0
    let checked = 0
    let failed = 0
    const nextById = new Map<string, FollowEntry>()

    for (const item of this.follows) {
      if (!targets.has(item.drama.id)) {
        nextById.set(item.drama.id, item)
        continue
      }
      const modId = followId(item)
      const mod = moduleManager.getModule(modId)
      if (!mod || !mod.enabled || mod.error) {
        nextById.set(item.drama.id, item)
        continue
      }
      const sourceId = sourceIdOf(item.drama)
      // 主动刷新必须绕过模块自身的短期缓存，否则拿到的仍是旧集数
      moduleManager.clearModuleCache(modId, [
        `detail:${sourceId}`,
        `seasons:${sourceId}`,
        `book:${sourceId}`,
      ])
      try {
        const detail = await moduleManager.detail(modId, sourceId)
        const newCount = detail.chapters.length
        const prevCount = item.latestEpisodeCount ?? totalEpisodeCountOf(item.drama) ?? newCount
        let entry: FollowEntry = {
          ...item,
          drama: { ...item.drama, ...detail.drama },
          lastCheckedAt: Date.now(),
          latestEpisodeCount: newCount,
        }
        let episodeUpdate = false
        if (newCount > prevCount) {
          episodeUpdate = true
          entry.hasUpdate = true
          entry.updatedCount = newCount - prevCount
        }

        // 分季站源：首次建立季基线（不报更新），后续新增季则标红
        if (moduleManager.hasCapability(modId, "seasons")) {
          try {
            const seasons = await moduleManager.seasons(modId, sourceId)
            const ids = seasons.map((season) => season.drama?.id || "").filter((id) => id.length > 0)
            const catalog: FollowSeasonRef[] = []
            const seenSeasonIds = new Set<string>()
            for (const season of seasons) {
              const id = season?.drama?.id || ""
              const number = Number(season?.number)
              if (!id || !Number.isFinite(number) || number < 1 || seenSeasonIds.has(id)) continue
              seenSeasonIds.add(id)
              catalog.push({
                id,
                number,
                title: String(season.drama.title || season.drama.name || "").trim().slice(0, 300),
              })
            }
            if (catalog.length > 0) {
              entry.seriesCatalog = catalog.sort((a, b) => a.number - b.number).slice(0, 200)
            }
            if (ids.length > 0) {
              const known = item.knownSeasonIds || []
              if (!item.seasonsSeeded) {
                entry.knownSeasonIds = ids
                entry.seasonsSeeded = true
              } else {
                const fresh = ids.filter((id) => !known.includes(id))
                if (fresh.length > 0) {
                  entry.knownSeasonIds = Array.from(new Set([...known, ...fresh]))
                  entry.hasUpdate = true
                  entry.newSeasonCount = (item.newSeasonCount || 0) + fresh.length
                  if (!episodeUpdate) updatedTotal += 1
                }
              }
            }
          } catch {
            // 分季查询失败不影响主集数结果
          }
        }

        if (episodeUpdate) updatedTotal += 1
        checked += 1
        nextById.set(item.drama.id, entry)
      } catch {
        failed += 1
        nextById.set(item.drama.id, item)
      }
    }

    const next = this.follows.map((item) => nextById.get(item.drama.id) ?? item)
    next.sort((a, b) => Number(!!b.hasUpdate) - Number(!!a.hasUpdate) || b.followedAt - a.followedAt)
    this.follows = next
    Storage.set(FOLLOWS_KEY, this.follows)
    this.emit()
    this.scheduleAutoSync()
    return { checked, updated: updatedTotal, failed }
  }

  /**
   * 追剧分组：同源且分季目录互相包含的条目合并为一张系列卡片。
   * `display` 优先选最近观看的一季，否则取最早追剧的条目。
   */
  groupedFollows(): FollowGroup[] {
    const follows = this.follows
    if (follows.length === 0) return []
    const parent = new Map<string, string>()
    for (const item of follows) parent.set(item.drama.id, item.drama.id)
    const find = (id: string): string => {
      const next = parent.get(id) ?? id
      if (next === id) return id
      const root = find(next)
      parent.set(id, root)
      return root
    }
    const union = (a: string, b: string): void => {
      if (!parent.has(a) || !parent.has(b)) return
      const ra = find(a)
      const rb = find(b)
      if (ra !== rb) parent.set(rb, ra)
    }

    const catalogs = new Map<string, FollowSeasonRef[]>()
    for (const item of follows) {
      const catalog = (item.seriesCatalog || []).filter((ref) => ref && ref.id && Number.isFinite(ref.number))
      if (catalog.length < 2) continue
      if (!catalog.some((ref) => ref.id === item.drama.id)) continue
      catalogs.set(item.drama.id, catalog)
      for (const ref of catalog) union(item.drama.id, ref.id)
    }

    const buckets = new Map<string, FollowEntry[]>()
    for (const item of follows) {
      const root = find(item.drama.id)
      const list = buckets.get(root) ?? []
      list.push(item)
      buckets.set(root, list)
    }

    const groups: FollowGroup[] = []
    for (const [root, list] of buckets) {
      const merged: FollowSeasonRef[] = []
      const seen = new Set<string>()
      for (const item of list) {
        for (const ref of item.seriesCatalog || []) {
          if (!ref || !ref.id || seen.has(ref.id)) continue
          seen.add(ref.id)
          merged.push(ref)
        }
      }
      merged.sort((a, b) => a.number - b.number)

      let display = list[0].drama
      let watchingSeason: number | undefined
      if (merged.length >= 2) {
        let latestAt = -1
        let latestId = ""
        for (const ref of merged) {
          const watch = this.lastWatchFor(ref.id)
          if (!watch) continue
          if (watch.updatedAt > latestAt) {
            latestAt = watch.updatedAt
            latestId = ref.id
          }
        }
        if (latestId) {
          display = list.find((item) => item.drama.id === latestId)?.drama ?? display
        }
        watchingSeason = merged.find((ref) => ref.id === display.id)?.number
      }

      groups.push({
        key: root,
        display,
        dramas: list,
        seasonCount: merged.length >= 2 ? merged.length : 0,
        watchingSeason,
        hasUpdate: list.some((item) => item.hasUpdate),
        updatedCount: list.reduce((sum, item) => sum + (item.updatedCount || 0), 0),
        newSeasonCount: list.reduce((sum, item) => sum + (item.newSeasonCount || 0), 0),
      })
    }
    groups.sort(
      (a, b) =>
        Number(b.hasUpdate) - Number(a.hasUpdate) || b.dramas[0].followedAt - a.dramas[0].followedAt
    )
    return groups
  }

  /** 批量清除整系列的更新标记 */
  markFollowSeriesRead(dramaIds: Set<string>): void {
    if (dramaIds.size === 0) return
    let changed = false
    this.follows = this.follows.map((item) => {
      if (!dramaIds.has(item.drama.id) || !item.hasUpdate) return item
      changed = true
      return { ...item, hasUpdate: false, updatedCount: 0, newSeasonCount: 0 }
    })
    if (changed) {
      Storage.set(FOLLOWS_KEY, this.follows)
      this.emit()
    }
  }

  /** 取消整系列追剧 */
  removeFollowSeries(dramaIds: Set<string>): void {
    this.removeFollows(dramaIds)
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
    const sourceId = entry.drama.source || entry.drama.id.split(":")[0]
    // 无痕浏览：不写观看记录、也不清除追剧更新标记
    if (this.isIncognito(sourceId)) return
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
    let currentMethod = method.toUpperCase()
    let currentBody = body
    let currentHeaders: Record<string, string> = { ...extraHeaders }
    const baseOrigin = new URL(rawUrl).origin
    for (let hop = 0; hop <= 5; hop++) {
      const targetOrigin = new URL(currentUrl).origin
      const sameOrigin = targetOrigin === baseOrigin
      const headers: Record<string, string> = { ...currentHeaders }
      if (sameOrigin) {
        Object.assign(headers, this.webDavHeaders())
      }
      // 强制非压缩响应，避免代理透传 Content-Encoding 导致 JSON 解析失败
      if (currentMethod === "GET" || currentMethod === "HEAD") {
        headers["Accept-Encoding"] = "identity"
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
        if (hop >= 5) throw new Error("WebDAV 重定向次数过多")
        const nextUrl = new URL(loc, currentUrl)
        if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
          throw new Error("WebDAV 重定向协议不受支持")
        }
        const isRead = currentMethod === "GET" || currentMethod === "HEAD"
        // 写请求不允许跳转到其他主机，避免凭证/PUT 体发往外域；读请求允许 Alist 等跨主机 302 下载
        if (!isRead && nextUrl.origin !== baseOrigin) {
          throw new Error("WebDAV 重定向地址异常")
        }
        if (nextUrl.origin !== baseOrigin) {
          // 跨主机读跳转剥离凭证与条件请求头
          currentHeaders = Object.fromEntries(
            Object.entries(currentHeaders).filter(([key]) => {
              const k = key.toLowerCase()
              return k !== "authorization" && k !== "if-none-match"
            })
          )
        }
        if ((res.status === 301 || res.status === 302 || res.status === 303) && !isRead) {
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
