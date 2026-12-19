import { Buffer } from "node:buffer"
import { AppEvents, fetch } from "scripting"
import { moduleManager } from "./moduleManager"
import { streamProxy } from "./streamProxy"
import {
  type AppSettings,
  type DiagnosticEntry,
  type Drama,
  type DramaSkipRange,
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
const WEBDAV_SYNC_CACHE_KEY = "guoapp.webdav.sync.v1"
const BACKUP_VERSION = 2
const EDIT_SYNC_DELAY_MS = 3000
const PROGRESS_SYNC_DELAY_MS = 5 * 60 * 1000
const MAX_DRAMA_SKIPS = 500

export function clampSkipSeconds(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(600, Math.round(n))
}

export function sanitizeDramaSkips(raw: unknown): Record<string, DramaSkipRange> {
  const out: Record<string, DramaSkipRange> = {}
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || id.length > 200) continue
    if (!value || typeof value !== "object") continue
    const v = value as Record<string, unknown>
    const introSeconds = clampSkipSeconds(v.introSeconds)
    const outroSeconds = clampSkipSeconds(v.outroSeconds)
    if (introSeconds <= 0 && outroSeconds <= 0) continue
    out[id] = { introSeconds, outroSeconds }
  }
  const keys = Object.keys(out)
  if (keys.length > MAX_DRAMA_SKIPS) {
    for (const key of keys.slice(0, keys.length - MAX_DRAMA_SKIPS)) delete out[key]
  }
  return out
}

function stableStringify(value: unknown): string {
  // 与 JSON.stringify 保持一致：对象里的 undefined 属性省略，数组里的 undefined 记为 null
  if (value === undefined || typeof value === "function" || typeof value === "symbol") return "null"
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null"
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]"
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined && typeof obj[key] !== "function" && typeof obj[key] !== "symbol")
    .sort()
  return "{" + keys.map((key) => JSON.stringify(key) + ":" + stableStringify(obj[key])).join(",") + "}"
}

function isPreconditionFailed(err: unknown): boolean {
  return Boolean((err as { preconditionFailed?: boolean } | null)?.preconditionFailed)
}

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
  danmakuBlockEnabled: true,
  danmakuApiUrl: "https://dm.199333.xyz/dm",
  danmakuApiAutoLoad: true,
  incognitoMode: "off",
  filterHlsAds: true,
  playerDecodeMode: "hardware4k",
  playerGestures: false,
  playerVolume: 1,
  playerMuted: false,
  videoGravity: "resizeAspect",
  mirrored: false,
  playerZoom: 1,
  loopSingle: false,
  backgroundAudio: false,
  skipIntroSec: 0,
  skipOutroSec: 0,
  dramaSkips: {},
  topBarStyle: "frosted",
  topBarOpacity: 0.85,
  dockStyle: "traditional",
  dockMaterial: "frosted",
  dockOpacity: 0.85,
  dockAutoCollapse: true,
  termsAcceptedVersion: 0,
  activeSourceId: "hongguo",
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
  private progressSyncTimer: ReturnType<typeof setTimeout> | null = null
  private syncCache: { profile: string; etag: string; fingerprint: string } | null = null

  constructor() {
    this.load()
    try {
      AppEvents.scenePhase.addListener((phase) => {
        if (phase === "background") this.flushProgressSync()
      })
    } catch {}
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
      void this.autoSyncNow("edit")
    }, EDIT_SYNC_DELAY_MS)
  }

  /** 播放进度变更：5 分钟窗口内合并，避免每 5 秒保存就触发一次上传 */
  private scheduleProgressSync(): void {
    if (!this.webdav.autoSync || !this.webdav.url.trim()) return
    if (this.progressSyncTimer) return
    this.progressSyncTimer = setTimeout(() => {
      this.progressSyncTimer = null
      void this.autoSyncNow("progress")
    }, PROGRESS_SYNC_DELAY_MS)
  }

  private flushProgressSync(): void {
    if (!this.webdav.autoSync || !this.webdav.url.trim()) return
    if (!this.progressSyncTimer) return
    clearTimeout(this.progressSyncTimer)
    this.progressSyncTimer = null
    void this.autoSyncNow("progress")
  }

  private async autoSyncNow(kind: "edit" | "progress"): Promise<void> {
    try {
      await this.syncWebDav()
    } catch (err) {
      this.addDiagnostic(
        "warn",
        "webdav",
        `自动同步失败(${kind === "progress" ? "进度" : "编辑"}): ${err instanceof Error ? err.message : String(err)}`
      )
    }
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
      const merged: AppSettings = { ...DEFAULT_SETTINGS, ...savedSettings }
      merged.dramaSkips = sanitizeDramaSkips(merged.dramaSkips)
      merged.danmakuBlockEnabled = merged.danmakuBlockEnabled !== false
      // 旧版本默认源是 jsexample，升级后迁移到内置红果默认源；用户手动选择的其他源保持不变
      if (merged.activeSourceId === "jsexample") merged.activeSourceId = "hongguo"
      this.settings = merged
    }
    const cachedSync = Storage.get<{ profile?: string; etag?: string; fingerprint?: string }>(WEBDAV_SYNC_CACHE_KEY)
    if (cachedSync && typeof cachedSync === "object" && cachedSync.profile) {
      this.syncCache = {
        profile: String(cachedSync.profile),
        etag: String(cachedSync.etag || ""),
        fingerprint: String(cachedSync.fingerprint || ""),
      }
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
    if (patch.dramaSkips !== undefined) {
      this.settings = { ...this.settings, dramaSkips: sanitizeDramaSkips(this.settings.dramaSkips) }
    }
    Storage.set(SETTINGS_KEY, this.settings)
    if (patch.filterHlsAds !== undefined) {
      streamProxy.setFilterHlsAds(this.settings.filterHlsAds !== false)
    }
    this.emit()
    this.scheduleAutoSync()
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
    // 播放进度按 5 分钟窗口合并上传，编辑类操作才用短防抖
    this.scheduleProgressSync()
  }

  /** 按剧跳过范围；未设置时返回 0/0，由调用方回退到全局设置 */
  dramaSkipFor(dramaId: string): DramaSkipRange {
    if (!dramaId) return { introSeconds: 0, outroSeconds: 0 }
    const entry = this.settings.dramaSkips?.[dramaId]
    if (!entry) return { introSeconds: 0, outroSeconds: 0 }
    return {
      introSeconds: clampSkipSeconds(entry.introSeconds),
      outroSeconds: clampSkipSeconds(entry.outroSeconds),
    }
  }

  setDramaSkip(dramaId: string, patch: Partial<DramaSkipRange>): void {
    if (!dramaId) return
    const cur = this.dramaSkipFor(dramaId)
    const next: DramaSkipRange = {
      introSeconds: patch.introSeconds !== undefined ? clampSkipSeconds(patch.introSeconds) : cur.introSeconds,
      outroSeconds: patch.outroSeconds !== undefined ? clampSkipSeconds(patch.outroSeconds) : cur.outroSeconds,
    }
    const all: Record<string, DramaSkipRange> = { ...(this.settings.dramaSkips || {}) }
    if (next.introSeconds <= 0 && next.outroSeconds <= 0) {
      delete all[dramaId]
    } else {
      all[dramaId] = next
    }
    this.updateSettings({ dramaSkips: sanitizeDramaSkips(all) })
  }

  clearDramaSkip(dramaId: string): void {
    if (!dramaId) return
    if (!this.settings.dramaSkips?.[dramaId]) return
    const all: Record<string, DramaSkipRange> = { ...(this.settings.dramaSkips || {}) }
    delete all[dramaId]
    this.updateSettings({ dramaSkips: all })
  }

  lastWatchFor(dramaId: string): WatchEntry | undefined {
    return this.history.find((h) => h.drama.id === dramaId)
  }

  removeHistory(dramaIds: Set<string>): void {
    this.history = this.history.filter((h) => !dramaIds.has(h.drama.id))
    Storage.set(HISTORY_KEY, this.history)
    this.emit()
    this.scheduleAutoSync()
  }

  clearHistory(sourceId?: string): void {
    if (!sourceId) {
      this.history = []
    } else {
      this.history = this.history.filter((h) => (h.drama.source || h.drama.id.split(":")[0]) !== sourceId)
    }
    Storage.set(HISTORY_KEY, this.history)
    this.emit()
    this.scheduleAutoSync()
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
    body?: string | Data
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
              return k !== "authorization" && k !== "if-none-match" && k !== "if-match"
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

  private webDavProfileKey(): string {
    return `${this.webdav.url.trim()}|${this.webdav.directory.trim()}|${this.webdav.username.trim()}`
  }

  private loadSyncCache(): { etag: string; fingerprint: string } | null {
    const cache = this.syncCache
    if (!cache || cache.profile !== this.webDavProfileKey()) return null
    return { etag: cache.etag || "", fingerprint: cache.fingerprint || "" }
  }

  private saveSyncCache(etag: string, fingerprint: string): void {
    this.syncCache = {
      profile: this.webDavProfileKey(),
      etag: etag || "",
      fingerprint: fingerprint || "",
    }
    Storage.set(WEBDAV_SYNC_CACHE_KEY, this.syncCache)
  }

  private normalizeIfMatch(etag: string): string {
    let t = etag.trim()
    if (!t) return ""
    if (t.startsWith('W/"')) t = t.slice(2)
    if (!t.startsWith('"')) t = `"${t}"`
    return t
  }

  private encodeSyncBody(json: string): { body: string | Data; contentType: string; compressed: boolean } {
    try {
      const raw = Data.fromRawString(json, "utf8")
      if (raw) {
        const compressed = raw.compressed(CompressionAlgorithm.lzfse)
        if (compressed.size > 0 && compressed.size < raw.size) {
          return { body: compressed, contentType: "application/octet-stream", compressed: true }
        }
      }
    } catch {}
    return { body: json, contentType: "application/json; charset=utf-8", compressed: false }
  }

  private decodeSyncData(data: Data): string {
    const bytes = data.toUint8Array()
    // Apple 压缩流头部为 bvx?（第 4 字节随版本/算法变化），只匹配前 3 字节
    if (bytes && bytes.length >= 4 && bytes[0] === 0x62 && bytes[1] === 0x76 && bytes[2] === 0x78) {
      try {
        return data.decompressed(CompressionAlgorithm.lzfse).toDecodedString("utf8")
      } catch {}
    }
    return data.toDecodedString("utf8")
  }

  private backupCoreObject(): Record<string, unknown> {
    return {
      app: "guoapp-scripting",
      version: BACKUP_VERSION,
      settings: this.settings,
      follows: this.follows,
      history: this.history,
      installedModules: moduleManager.listModules().map((m) => ({
        id: m.id,
        name: m.manifest.name,
        version: m.manifest.version,
        enabled: m.enabled,
      })),
    }
  }

  private syncCoreOf(parsed: Record<string, any>): Record<string, unknown> {
    const settings = parsed && typeof parsed.settings === "object" && parsed.settings ? parsed.settings : {}
    return {
      follows: Array.isArray(parsed?.follows) ? parsed.follows : [],
      history: Array.isArray(parsed?.history) ? parsed.history : [],
      recentSearches: Array.isArray(settings.recentSearches) ? settings.recentSearches : [],
      dramaSkips: sanitizeDramaSkips(settings.dramaSkips),
    }
  }

  private fingerprintOf(parsed: Record<string, any>): string {
    const raw = stableStringify(this.syncCoreOf(parsed))
    try {
      const data = Data.fromRawString(raw, "utf8")
      if (data) return Crypto.sha256(data).toHexString()
    } catch {}
    return `${raw.length}:${raw.slice(0, 64)}`
  }

  localSyncFingerprint(): string {
    return this.fingerprintOf(this.backupCoreObject())
  }

  private async fetchRemoteBackup(
    url: string,
    ifNoneMatch?: string
  ): Promise<{ status: number; etag: string; parsed?: Record<string, any> }> {
    const headers: Record<string, string> = {}
    if (ifNoneMatch) headers["If-None-Match"] = ifNoneMatch
    const res = await this.webDavFetch(url, "GET", headers)
    if (res.status === 304) return { status: 304, etag: ifNoneMatch || "" }
    if (res.status === 404) return { status: 404, etag: "" }
    if (!res.ok) throw new Error(`WebDAV 下载失败: HTTP ${res.status}`)
    const etag = res.headers.get("etag") || ""
    const buffer = await res.arrayBuffer()
    const data = Data.fromArrayBuffer(buffer)
    if (!data) throw new Error("WebDAV 备份内容为空")
    const raw = this.decodeSyncData(data)
    let parsed: Record<string, any>
    try {
      parsed = JSON.parse(raw) as Record<string, any>
    } catch {
      throw new Error("云端备份不是有效 JSON")
    }
    if (!parsed || typeof parsed !== "object" || (parsed.version !== 1 && parsed.version !== 2)) {
      throw new Error("云端备份格式不受支持")
    }
    return { status: 200, etag, parsed }
  }

  private async putBackup(url: string, obj: Record<string, unknown>, ifMatch?: string): Promise<{ etag: string }> {
    const dirUrl = url.slice(0, url.lastIndexOf("/") + 1)
    await this.webDavFetch(dirUrl, "MKCOL").catch(() => {})
    const json = JSON.stringify(obj, null, 2)
    const encoded = this.encodeSyncBody(json)
    const headers: Record<string, string> = { "Content-Type": encoded.contentType }
    const normalized = ifMatch ? this.normalizeIfMatch(ifMatch) : ""
    if (normalized) headers["If-Match"] = normalized
    const res = await this.webDavFetch(url, "PUT", headers, encoded.body)
    if (res.status === 412) {
      const err = new Error("WebDAV 并发写入冲突") as Error & { preconditionFailed?: boolean }
      err.preconditionFailed = true
      throw err
    }
    if (![200, 201, 204].includes(res.status)) {
      throw new Error(`WebDAV 上传失败: HTTP ${res.status}`)
    }
    return { etag: res.headers.get("etag") || "" }
  }

  /** 双向自动同步：ETag 条件请求 + 指纹比对 + 冲突重拉合并一次 */
  async syncWebDav(): Promise<{ action: "none" | "downloaded" | "uploaded" | "merged"; fingerprint: string }> {
    const url = this.webDavFileUrl()
    const cache = this.loadSyncCache()
    let remote: { status: number; etag: string; parsed?: Record<string, any> } | null = null
    let ifNoneMatch: string | undefined = cache?.etag || undefined

    for (let attempt = 0; attempt < 2; attempt++) {
      const localFp = this.localSyncFingerprint()
      if (attempt === 0 || remote === null) {
        const res = await this.fetchRemoteBackup(url, ifNoneMatch)
        if (res.status === 304) {
          if (cache && cache.fingerprint === localFp) {
            return { action: "none", fingerprint: localFp }
          }
          try {
            const put = await this.putBackup(url, this.backupCoreObject(), res.etag || cache?.etag || undefined)
            this.saveSyncCache(put.etag || res.etag || cache?.etag || "", localFp)
            this.addDiagnostic("info", "webdav", "同步完成：已上传本地变更")
            return { action: "uploaded", fingerprint: localFp }
          } catch (err) {
            if (!isPreconditionFailed(err)) throw err
            ifNoneMatch = undefined
            continue
          }
        }
        if (res.status === 404) {
          try {
            const put = await this.putBackup(url, this.backupCoreObject())
            this.saveSyncCache(put.etag, localFp)
            this.addDiagnostic("info", "webdav", "同步完成：已创建云端备份")
            return { action: "uploaded", fingerprint: localFp }
          } catch (err) {
            if (!isPreconditionFailed(err)) throw err
            ifNoneMatch = undefined
            continue
          }
        }
        remote = res
        ifNoneMatch = undefined
      }

      if (!remote || remote.status !== 200 || !remote.parsed) {
        throw new Error("WebDAV 远端备份不可用")
      }
      const remoteFp = this.fingerprintOf(remote.parsed)
      if (remoteFp === localFp) {
        this.saveSyncCache(remote.etag || "", localFp)
        return { action: "none", fingerprint: localFp }
      }

      this.mergeRemoteSnapshot(remote.parsed)
      this.emit()
      const mergedFp = this.localSyncFingerprint()
      if (mergedFp === remoteFp) {
        this.saveSyncCache(remote.etag || "", mergedFp)
        this.addDiagnostic("info", "webdav", "同步完成：已合并远端数据")
        return { action: "downloaded", fingerprint: mergedFp }
      }

      try {
        const put = await this.putBackup(url, this.backupCoreObject(), remote.etag || undefined)
        this.saveSyncCache(put.etag || remote.etag || "", mergedFp)
        this.addDiagnostic("info", "webdav", "同步完成：已合并并上传")
        return { action: "merged", fingerprint: mergedFp }
      } catch (err) {
        if (!isPreconditionFailed(err)) throw err
        remote = null
        ifNoneMatch = undefined
        if (attempt === 1) throw err
      }
    }
    throw new Error("WebDAV 同步冲突，请重试")
  }

  async syncWebDavUpload(): Promise<void> {
    const url = this.webDavFileUrl()
    const put = await this.putBackup(url, this.backupCoreObject())
    this.saveSyncCache(put.etag, this.localSyncFingerprint())
    this.addDiagnostic("info", "webdav", "备份已上传至 WebDAV")
  }

  async syncWebDavDownload(): Promise<void> {
    const url = this.webDavFileUrl()
    const res = await this.webDavFetch(url, "GET")
    if (res.status === 404) throw new Error("WebDAV 云端暂无备份文件")
    if (!res.ok) throw new Error(`WebDAV 下载失败: HTTP ${res.status}`)
    const etag = res.headers.get("etag") || ""
    const buffer = await res.arrayBuffer()
    const data = Data.fromArrayBuffer(buffer)
    if (!data) throw new Error("WebDAV 备份内容为空")
    const text = this.decodeSyncData(data)
    this.importBackupJson(text)
    this.saveSyncCache(etag, this.localSyncFingerprint())
    this.addDiagnostic("info", "webdav", "已从 WebDAV 恢复备份")
  }

  exportBackupJson(): string {
    return JSON.stringify({ ...this.backupCoreObject(), exportedAt: Date.now() }, null, 2)
  }

  importBackupJson(raw: string): void {
    const parsed = JSON.parse(raw) as Record<string, any>
    if (!parsed || typeof parsed !== "object" || (parsed.version !== 1 && parsed.version !== 2)) {
      throw new Error("备份文件格式不受支持")
    }
    if (parsed.settings && typeof parsed.settings === "object") {
      const merged: AppSettings = { ...DEFAULT_SETTINGS, ...parsed.settings }
      merged.dramaSkips = sanitizeDramaSkips(merged.dramaSkips)
      merged.danmakuBlockEnabled = merged.danmakuBlockEnabled !== false
      this.settings = merged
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

  /** 合并远端同步快照到本地（追剧/历史/最近搜索/按剧跳过），其余本地设置保持不变 */
  private mergeRemoteSnapshot(parsed: Record<string, any>): void {
    if (Array.isArray(parsed.follows)) {
      const byId = new Map<string, FollowEntry>()
      for (const item of this.follows) {
        if (item?.drama?.id) byId.set(item.drama.id, item)
      }
      for (const remote of parsed.follows as FollowEntry[]) {
        const id = remote?.drama?.id
        if (!id || typeof id !== "string") continue
        const local = byId.get(id)
        if (!local) {
          byId.set(id, remote)
          continue
        }
        const localTs = local.lastCheckedAt ?? local.followedAt ?? 0
        const remoteTs = remote.lastCheckedAt ?? remote.followedAt ?? 0
        if (remoteTs > localTs) byId.set(id, { ...local, ...remote })
      }
      this.follows = Array.from(byId.values()).slice(0, 5000)
      Storage.set(FOLLOWS_KEY, this.follows)
    }
    if (Array.isArray(parsed.history)) {
      const byId = new Map<string, WatchEntry>()
      for (const item of this.history) {
        if (item?.drama?.id) byId.set(item.drama.id, item)
      }
      for (const remote of parsed.history as WatchEntry[]) {
        const id = remote?.drama?.id
        if (!id || typeof id !== "string") continue
        const cur = byId.get(id)
        if (!cur || (remote.updatedAt ?? 0) > (cur.updatedAt ?? 0)) byId.set(id, remote)
      }
      this.history = Array.from(byId.values())
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        .slice(0, 300)
      Storage.set(HISTORY_KEY, this.history)
    }
    const remoteSettings =
      parsed.settings && typeof parsed.settings === "object" ? (parsed.settings as Record<string, any>) : null
    if (remoteSettings) {
      const mergedSearches: string[] = []
      const remoteSearches = Array.isArray(remoteSettings.recentSearches) ? remoteSettings.recentSearches : []
      for (const q of [...this.settings.recentSearches, ...remoteSearches]) {
        const t = String(q ?? "").trim()
        if (t && !mergedSearches.includes(t)) mergedSearches.push(t)
        if (mergedSearches.length >= 100) break
      }
      const mergedSkips = sanitizeDramaSkips({
        ...(remoteSettings.dramaSkips || {}),
        ...(this.settings.dramaSkips || {}),
      })
      this.settings = { ...this.settings, recentSearches: mergedSearches, dramaSkips: mergedSkips }
      Storage.set(SETTINGS_KEY, this.settings)
    }
  }
}

export const appStore = new AppStore()
