import {
  Button,
  Device,
  HStack,
  List,
  Menu,
  Navigation,
  NavigationStack,
  Picker,
  ProgressView,
  ScrollView,
  Section,
  Spacer,
  Text,
  Toggle,
  VStack,
  VideoPlaybackPlayer,
  fetch,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "scripting"
import { replaceDanmakuEmoji } from "../core/danmakuEmoji"
import {
  describeDanmuApiResult,
  mapDanmuApiComments,
  normalizeDanmuApiBaseUrl,
  resolveDanmuApiComments,
} from "../core/danmakuApi"
import { moduleManager } from "../core/moduleManager"
import { playbackAttemptOrder } from "../core/playback"
import { validateExternalHttpUrl } from "../core/security"
import { appStore } from "../core/store"
import { streamProxy } from "../core/streamProxy"
import { displayTitle, episodeNumberOf, type Chapter, type DanmakuCommentItem, type Drama, type DramaSkipRange, type MediaResult, type PlayerDecodeMode, type VideoGravityMode } from "../core/types"
import { AccountLoginView } from "./AccountLoginView"
import { DanmakuSettingsSection, applyDanmakuSettings } from "./DanmakuSettingsView"

export interface PlayerViewProps {
  drama: Drama
  chapters: Chapter[]
  initialIndex: number
  initialPositionSec?: number
}

const PLAYBACK_RATES = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0]

const GRAVITY_LABELS: Record<VideoGravityMode, string> = {
  resizeAspect: "适应",
  resizeAspectFill: "填充",
  resize: "拉伸",
}

const VOLUME_PRESETS = [0, 0.2, 0.4, 0.6, 0.8, 1]
const ZOOM_PRESETS = [1, 1.25, 1.5, 2]
const SKIP_PRESETS = [0, 15, 30, 45, 60, 90]
const SLEEP_PRESETS = [0, 15, 30, 60, 90]

const DECODE_MODE_LABELS: Record<PlayerDecodeMode, string> = {
  hardware4k: "优先硬解 4K",
  auto: "智能自动",
  system: "系统原生",
}


function formatMediaSummary(info: VideoPlaybackInfo): string {
  const videoTrack = info.tracks?.find((t) => t.kind === "video")
  const parts: string[] = []
  if (videoTrack?.width && videoTrack?.height) {
    const h = videoTrack.height
    if (h >= 2000 || videoTrack.width >= 3800) parts.push(`4K (${videoTrack.width}×${h})`)
    else parts.push(`${videoTrack.width}×${h}`)
  }
  if (videoTrack?.codec) parts.push(videoTrack.codec.toUpperCase())
  if (info.hardwareAccelerated !== undefined) {
    parts.push(info.hardwareAccelerated ? "硬件加速" : "软解")
  }
  if (info.backend) parts.push(info.backend)
  return parts.join(" · ")
}

function buildMediaCandidates(media: MediaResult): MediaResult[] {
  const list: MediaResult[] = []
  const seen = new Set<string>()
  const add = (item: MediaResult) => {
    const u = (item?.url || "").trim()
    if (!u || seen.has(u)) return
    seen.add(u)
    list.push({
      ...item,
      url: u,
      referer: item.referer ?? media.referer,
      headers: item.headers ?? media.headers,
      credentials: item.credentials ?? media.credentials,
      hlsKey: item.hlsKey ?? media.hlsKey,
      cencKey: item.cencKey ?? media.cencKey,
    })
  }
  add(media)
  if (Array.isArray(media.variants)) {
    for (const v of media.variants) add(v)
  }
  return list
}

function variantLabel(item: MediaResult, idx: number): string {
  let host = ""
  try {
    host = new URL(item.url).hostname
  } catch {}
  const q = item.quality && item.quality > 0 ? ` · ${item.quality}P` : ""
  return `线路 ${idx + 1}${q}${host ? ` (${host})` : ""}`
}

async function probeFetchWithRedirects(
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
      if (hop >= 5) throw new Error("探活重定向次数过多")
      currentUrl = new URL(loc, currentUrl).href
      validateExternalHttpUrl(currentUrl, false)
      if ((res.status === 301 || res.status === 302 || res.status === 303) && currentMethod !== "HEAD") {
        currentMethod = "GET"
      }
      continue
    }
    return res
  }
  throw new Error("探活重定向次数过多")
}

async function probeMediaCandidate(
  candidate: MediaResult,
  authProvider?: (address: string, referer: string) => Promise<{ header: string; value: string } | null>
): Promise<MediaResult | null> {
  if (candidate.playlist && candidate.playlist.trim()) return candidate
  try {
    validateExternalHttpUrl(candidate.url, false)
    const headers: Record<string, string> = { ...(candidate.headers || {}) }
    const referer = candidate.credentials?.referer || candidate.referer || ""
    if (referer) headers["Referer"] = referer
    if (candidate.credentials?.origin) headers["Origin"] = candidate.credentials.origin
    if (candidate.credentials?.cookie) headers["Cookie"] = candidate.credentials.cookie
    if (candidate.credentials?.userAgent) headers["User-Agent"] = candidate.credentials.userAgent
    if (authProvider) {
      const auth = await authProvider(candidate.url, referer)
      if (auth?.header && auth?.value) headers[auth.header] = auth.value
    }
    const isHls = new URL(candidate.url).pathname.toLowerCase().includes(".m3u8")
    if (isHls) {
      const resp = await probeFetchWithRedirects(candidate.url, "GET", headers, 5)
      if (resp.status !== 200) return null
      const text = (await resp.text()).replace(/^\ufeff/, "").trim()
      if (!text.startsWith("#EXTM3U")) return null
      const finalUrl = resp.url || candidate.url
      validateExternalHttpUrl(finalUrl, false)
      return { ...candidate, url: finalUrl, playlist: text }
    }
    const resp = await probeFetchWithRedirects(candidate.url, "HEAD", headers, 5)
    if (resp.status === 200 || resp.status === 206) return candidate
    // 部分直链 MP4 CDN（如 CDN77）可能拒绝对 HEAD 放行或要求 Range GET
    if (resp.status === 403 || resp.status === 405) {
      const rangeResp = await probeFetchWithRedirects(candidate.url, "GET", { ...headers, Range: "bytes=0-1" }, 5)
      return rangeResp.status === 200 || rangeResp.status === 206 ? candidate : null
    }
    return null
  } catch {
    return null
  }
}

export function PlayerView({
  drama,
  chapters,
  initialIndex,
  initialPositionSec = 0,
}: PlayerViewProps) {
  const dismiss = Navigation.useDismiss()
  const [currentIndex, setCurrentIndex] = useState(
    Math.min(Math.max(initialIndex, 0), Math.max(chapters.length - 1, 0))
  )
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [loginRequired, setLoginRequired] = useState(false)
  const [showLoginSheet, setShowLoginSheet] = useState(false)
  const [rate, setRate] = useState(appStore.settings.defaultPlaybackRate || 1.0)
  const [danmakuOn, setDanmakuOn] = useState(appStore.settings.danmakuEnabled)
  const [loadedComments, setLoadedComments] = useState<DanmakuCommentItem[]>([])
  const [apiLoading, setApiLoading] = useState(false)
  const [apiMessage, setApiMessage] = useState<string | null>(null)
  const danmakuSeqRef = useRef(0)
  const danmakuLoadedChapterRef = useRef("")
  const danmakuAttemptedChapterRef = useRef("")
  const loadedCommentsRef = useRef<DanmakuCommentItem[]>([])
  const [dramaSkip, setDramaSkip] = useState<DramaSkipRange>(() => appStore.dramaSkipFor(drama.id))
  const [decodeMode, setDecodeMode] = useState<PlayerDecodeMode>(
    appStore.settings.playerDecodeMode || "hardware4k"
  )
  const [mediaSummary, setMediaSummary] = useState<string>("")
  const [variants, setVariants] = useState<MediaResult[]>([])
  const [activeVariantIdx, setActiveVariantIdx] = useState(0)
  const [showEpisodesSheet, setShowEpisodesSheet] = useState(false)
  const [sheetTab, setSheetTab] = useState<"episodes" | "danmaku" | "playback">("episodes")
  const [volume, setVolume] = useState(appStore.settings.playerVolume ?? 1)
  const [muted, setMuted] = useState(appStore.settings.playerMuted ?? false)
  const [gravity, setGravity] = useState<VideoGravityMode>(appStore.settings.videoGravity || "resizeAspect")
  const [mirrored, setMirrored] = useState(appStore.settings.mirrored ?? false)
  const [zoom, setZoom] = useState(appStore.settings.playerZoom ?? 1)
  const [loopSingle, setLoopSingle] = useState(appStore.settings.loopSingle ?? false)
  const [backgroundAudio, setBackgroundAudio] = useState(appStore.settings.backgroundAudio ?? false)
  const [playerGestures, setPlayerGestures] = useState(appStore.settings.playerGestures === true)
  const [tracks, setTracks] = useState<readonly VideoPlaybackTrack[]>([])
  const [subtitleDelay, setSubtitleDelay] = useState(0)
  const [externalSubtitleName, setExternalSubtitleName] = useState<string | null>(null)
  const [liveRanges, setLiveRanges] = useState<readonly VideoPlaybackSeekableRange[] | null>(null)
  const [sleepUntil, setSleepUntil] = useState<number | null>(null)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null)
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const skipRef = useRef({ chapterId: "", introDone: false, outroDone: false })
  const [reloadNonce, setReloadNonce] = useState(0)

  const controller = useMemo(() => new VideoPlaybackController(), [])
  const proxyTokenRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  const openingRef = useRef(false)
  const lastSavedRef = useRef(0)
  const manualVariantRef = useRef<number | null>(null)
  const resolvedCacheRef = useRef<{ chapterId: string; candidates: MediaResult[] } | null>(null)
  const mediaDurationMsRef = useRef(0)
  const bestProgressRef = useRef<{ index: number; posSec: number; dropConfirmed: number }>({
    index: -1,
    posSec: 0,
    dropConfirmed: 0,
  })

  useEffect(() => {
    let prevKey = JSON.stringify(appStore.dramaSkipFor(drama.id))
    return appStore.subscribe(() => {
      const next = appStore.dramaSkipFor(drama.id)
      const key = `${next.introSeconds}|${next.outroSeconds}`
      if (key !== prevKey) {
        prevKey = key
        setDramaSkip(next)
      }
    })
  }, [drama.id])

  const currentChapter = chapters[currentIndex]
  const sourceId = drama.source || drama.id.split(":")[0]
  const dramaTitle = displayTitle(drama)
  const latestEpisodeRef = useRef({ chapter: currentChapter, index: currentIndex })
  latestEpisodeRef.current = { chapter: currentChapter, index: currentIndex }
  const rateOptions = PLAYBACK_RATES.includes(rate)
    ? PLAYBACK_RATES
    : Array.from(new Set([...PLAYBACK_RATES, rate])).sort((a, b) => a - b)

  const saveProgress = (chap: Chapter, idx: number, pos: number, dur: number) => {
    const cleanPos = Number.isFinite(pos) ? Math.max(0, pos) : 0
    const prev = bestProgressRef.current
    if (prev.index === idx && prev.posSec >= 15 && cleanPos < prev.posSec - 10) {
      // 防止 HLS 插播广告/断片导致瞬时归零覆盖真实观看进度；仅在用户主动回拖并持续播放时才更新
      if (cleanPos <= 3 || prev.dropConfirmed < 1) {
        bestProgressRef.current = { ...prev, dropConfirmed: prev.dropConfirmed + 1 }
        return
      }
    }
    bestProgressRef.current = { index: idx, posSec: cleanPos, dropConfirmed: 0 }
    appStore.recordWatch({
      drama,
      chapterId: chap.id,
      chapterTitle: chap.title || `第 ${episodeNumberOf(chap, idx + 1)} 集`,
      episodeIndex: idx,
      positionSec: Math.floor(cleanPos),
      durationSec: Math.max(0, Math.floor(dur)),
      updatedAt: Date.now(),
    })
  }

  const applyPlaybackSettings = () => {
    controller.volume = Math.min(Math.max(volume, 0), 1)
    controller.muted = muted
    controller.backgroundAudioEnabled = backgroundAudio
  }

  const applyRate = (next: number) => {
    const clamped = Math.min(4, Math.max(0.25, Math.round(next * 100) / 100))
    setRate(clamped)
    controller.playbackRate = clamped
    appStore.updateSettings({ defaultPlaybackRate: clamped })
  }

  const loadDanmakuForEpisode = async (
    chapter: Chapter,
    idx: number,
    options: { manual?: boolean; skipModule?: boolean; episodeId?: string; apiUrl?: string; durationMs?: number } = {}
  ) => {
    const seq = ++danmakuSeqRef.current
    const manual = options.manual === true
    const title = displayTitle(drama)
    const episode = episodeNumberOf(chapter, idx + 1)
    danmakuAttemptedChapterRef.current = chapter.id
    if (manual) setApiMessage("正在请求弹幕 API…")

    if (!options.skipModule && moduleManager.hasCapability(sourceId, "danmaku")) {
      try {
        const durationMs = options.durationMs ?? mediaDurationMsRef.current
        const comments = await moduleManager.danmaku(
          sourceId,
          drama,
          chapter,
          idx + 1,
          chapters.length,
          durationMs > 0 ? durationMs : undefined
        )
        if (seq !== danmakuSeqRef.current || !mountedRef.current) return
        if (comments.length > 0) {
          // 原生弹幕只支持文本，将红果 [表情名] 映射为 Unicode emoji
          const mapped: DanmakuCommentItem[] = comments.map((item) => ({
            ...item,
            text: replaceDanmakuEmoji(String(item.text ?? "")),
          }))
          loadedCommentsRef.current = mapped
          setLoadedComments(mapped)
          danmakuLoadedChapterRef.current = chapter.id
          await controller.loadDanmaku(mapped).catch(() => {})
          if (manual) {
            controller.danmakuEnabled = true
            setDanmakuOn(true)
            appStore.updateSettings({ danmakuEnabled: true })
            const msg = `已从站源模块加载弹幕 ${mapped.length} 条`
            setApiMessage(msg)
            setNoticeMsg(msg)
          }
          return
        }
      } catch (err) {
        if (manual) {
          setApiMessage(`站源模块弹幕加载失败：${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }

    const rawApiUrl = options.apiUrl !== undefined ? options.apiUrl : appStore.settings.danmakuApiUrl || ""
    const apiUrl = normalizeDanmuApiBaseUrl(rawApiUrl)
    if (!apiUrl) {
      if (manual) {
        const msg = rawApiUrl.trim() ? "弹幕 API 地址无效" : "请先在弹幕设置中填写弹幕 API 地址"
        setApiMessage(msg)
        setNoticeMsg(msg)
      }
      return
    }
    if (!manual && appStore.settings.danmakuApiAutoLoad === false) return

    setApiLoading(true)
    if (!manual) setApiMessage(null)
    try {
      const result = await resolveDanmuApiComments(apiUrl, {
        title,
        episode,
        episodeId: options.episodeId?.trim() || undefined,
      })
      if (seq !== danmakuSeqRef.current || !mountedRef.current) return
      if (result.comments.length === 0) {
        const msg = describeDanmuApiResult(result)
        setApiMessage(msg)
        if (manual) {
          setNoticeMsg(msg)
        } else {
          appStore.addDiagnostic("info", "danmaku", `${title} 第 ${episode} 集：${msg}`)
        }
        return
      }
      const mapped = mapDanmuApiComments(result.comments)
      loadedCommentsRef.current = mapped
      setLoadedComments(mapped)
      danmakuLoadedChapterRef.current = chapter.id
      if (manual) {
        controller.danmakuEnabled = true
        setDanmakuOn(true)
        appStore.updateSettings({ danmakuEnabled: true })
      }
      await controller.loadDanmaku(mapped).catch(() => {})
      const msg = describeDanmuApiResult(result)
      setApiMessage(msg)
      if (manual) setNoticeMsg(msg)
      appStore.addDiagnostic("info", "danmaku", `${title} 第 ${episode} 集：${msg}`)
    } catch (err) {
      if (seq !== danmakuSeqRef.current || !mountedRef.current) return
      const msg = `弹幕 API 加载失败：${err instanceof Error ? err.message : String(err)}`
      setApiMessage(msg)
      if (manual) setNoticeMsg(msg)
      appStore.addDiagnostic("warn", "danmaku", msg)
    } finally {
      if (seq === danmakuSeqRef.current) setApiLoading(false)
    }
  }

  const applyLoopMode = async () => {
    try {
      if (loopSingle && controller.duration && controller.duration > 1) {
        await controller.setLoopRange({ startTime: 0, endTime: controller.duration })
      } else {
        await controller.setLoopRange(null)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      appStore.addDiagnostic("warn", sourceId, `单集循环设置失败: ${message}`)
      // 在线流等不支持 A-B 循环的源：自动关闭开关，避免每次起播都重复报错
      if (loopSingle) {
        setLoopSingle(false)
        appStore.updateSettings({ loopSingle: false })
        setNoticeMsg(`当前播放源不支持单集循环（仅限本地/系统播放）`)
      }
    }
  }

  const refreshTracks = async () => {
    try {
      setTracks(await controller.getTracks())
    } catch {}
  }

  const pickExternalSubtitle = async () => {
    try {
      const files = await DocumentPicker.pickFiles({
        allowsMultipleSelection: false,
        types: ["public.text", "public.data"],
      })
      if (!files || files.length === 0) return
      const path = files[0]
      await controller.loadSubtitleFile(path)
      controller.subtitlesEnabled = true
      setExternalSubtitleName(path.split("/").pop() || "外挂字幕")
      setNoticeMsg("外挂字幕已加载")
    } catch (err) {
      setNoticeMsg(`加载字幕失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const captureSnapshot = async () => {
    try {
      const image = await controller.snapshot()
      if (!image) throw new Error("当前画面不可用")
      await ShareSheet.present([image])
    } catch (err) {
      setNoticeMsg(`截图失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const goToLive = async () => {
    try {
      await controller.seekToLive()
    } catch (err) {
      setNoticeMsg(`回到直播失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  useEffect(() => {
    applyPlaybackSettings()
  }, [volume, muted, backgroundAudio])

  useEffect(() => {
    void applyLoopMode()
  }, [loopSingle])

  useEffect(() => {
    if (sleepUntil === null) return
    const remaining = sleepUntil - Date.now()
    const timer = setTimeout(() => {
      controller.pause()
      setSleepUntil(null)
      setNoticeMsg("睡眠定时已到，已暂停播放")
    }, Math.max(remaining, 0))
    return () => clearTimeout(timer)
  }, [sleepUntil])

  useEffect(() => {
    if (countdown === null) return
    if (countdown <= 0) {
      setCountdown(null)
      manualVariantRef.current = null
      setCurrentIndex((prev) => Math.min(chapters.length - 1, prev + 1))
      return
    }
    const timer = setTimeout(() => setCountdown((prev) => (prev === null ? null : prev - 1)), 1000)
    return () => clearTimeout(timer)
  }, [countdown, chapters.length])

  useEffect(() => {
    const timer = setInterval(() => {
      const ranges = controller.liveSeekableRanges
      setLiveRanges(ranges && ranges.length > 0 ? ranges.slice() : null)
    }, 5000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const prevOrientations = Device.userConfiguredInterfaceOrientations
    try {
      Device.supportedInterfaceOrientations = ["allButUpsideDown"]
    } catch {}
    return () => {
      mountedRef.current = false
      try {
        Device.supportedInterfaceOrientations = prevOrientations
      } catch {}
      if (latestEpisodeRef.current.chapter) {
        saveProgress(
          latestEpisodeRef.current.chapter,
          latestEpisodeRef.current.index,
          controller.position || 0,
          controller.duration || 0
        )
      }
      streamProxy.releaseSession(proxyTokenRef.current)
      proxyTokenRef.current = null
      void controller.stop().catch(() => {})
      void controller.dispose().catch(() => {})
    }
  }, [])

  useEffect(() => {
    const offEnded = controller.on("ended", () => {
      if (!mountedRef.current) return
      if (loopSingle) return
      if (appStore.settings.autoNextEpisode && currentIndex + 1 < chapters.length) {
        setCountdown(10)
      }
    })
    const offTime = controller.on("progress", (snapshot) => {
      if (!mountedRef.current || !currentChapter) return
      const pos = snapshot.position || 0
      const dur = snapshot.duration || 0
      if (skipRef.current.chapterId !== currentChapter.id) {
        skipRef.current = { chapterId: currentChapter.id, introDone: false, outroDone: false }
      }
      // 按剧设置优先，未设置时回退到全局跳过秒数
      const dramaRange = appStore.dramaSkipFor(drama.id)
      // 片头跳过：仅在开头附近命中，避免用户回拖时被反复拉走
      const intro = dramaRange.introSeconds > 0 ? dramaRange.introSeconds : appStore.settings.skipIntroSec || 0
      if (intro > 0 && !skipRef.current.introDone && pos >= 1 && pos < intro + 20) {
        skipRef.current.introDone = true
        void controller.seek(intro).catch(() => {})
      }
      // 片尾跳过：进入尾段直接切下一集，末集暂停
      const outro = dramaRange.outroSeconds > 0 ? dramaRange.outroSeconds : appStore.settings.skipOutroSec || 0
      if (outro > 0 && dur > outro + 60 && pos >= dur - outro && !skipRef.current.outroDone) {
        skipRef.current.outroDone = true
        if (currentIndex + 1 < chapters.length) {
          manualVariantRef.current = null
          setCurrentIndex((prev) => Math.min(chapters.length - 1, prev + 1))
        } else {
          controller.pause()
        }
      }
      const now = Date.now()
      if (now - lastSavedRef.current > 5000) {
        lastSavedRef.current = now
        saveProgress(currentChapter, currentIndex, pos, dur)
      }
    })
    const offErr = controller.on("error", (err) => {
      if (!mountedRef.current) return
      const msg = err?.message || "未知播放错误"
      const re = err?.readError
      const detailParts: string[] = []
      if (re?.stage) detailParts.push(`stage=${re.stage}`)
      if (re?.ffmpegCode) detailParts.push(`ffmpeg=${re.ffmpegCode}`)
      if (re?.httpStatus) detailParts.push(`http=${re.httpStatus}`)
      if (re?.byteOffset !== undefined) detailParts.push(`offset=${re.byteOffset}`)
      if (re?.line) detailParts.push(re.line)
      const detail = detailParts.length > 0 ? ` [${detailParts.join(", ")}]` : ""
      appStore.addDiagnostic("error", sourceId, `播放器错误: ${msg}${detail}`)
      // 起播/回退期间的错误由打开流程处理，不替换播放器界面
      if (openingRef.current) return
      setNoticeMsg(`播放异常: ${msg}${detail}`)
    })
    const offTracks = controller.on("tracks", (value) => {
      if (!mountedRef.current) return
      setTracks(value.tracks)
    })
    const offSeeked = controller.on("seeked", (snapshot) => {
      if (!mountedRef.current) return
      const pos = snapshot.position || 0
      // 用户主动拖动/快进后不再被片头/片尾跳过逻辑强行拉走
      skipRef.current.introDone = true
      const dur = snapshot.duration || controller.duration || 0
      const range = appStore.dramaSkipFor(drama.id)
      const outro = range.outroSeconds > 0 ? range.outroSeconds : appStore.settings.skipOutroSec || 0
      if (outro > 0 && dur > outro + 60 && pos >= dur - outro) {
        skipRef.current.outroDone = true
      }
    })
    const offState = controller.on("state", (snapshot) => {
      if (!mountedRef.current) return
      if (snapshot.state === "playing" || snapshot.state === "ready") {
        setErrorMsg((prev) => (prev ? null : prev))
      }
    })
    return () => {
      offEnded()
      offTime()
      offErr()
      offTracks()
      offSeeked()
      offState()
    }
  }, [currentIndex, chapters.length, drama.id])

  useEffect(() => {
    let cancelled = false
    async function openWithConfiguredDecoder(
      playUrl: string,
      headers: Record<string, string> | undefined,
      startAt: number
    ): Promise<VideoPlaybackInfo> {
      const buffering = {
        fastStart: true,
        preferredForwardBufferDuration: 4,
        maxBufferDuration: 45,
      }
      const hasHeaders = !!headers && Object.keys(headers).length > 0
      type Attempt = { label: string; run: () => Promise<VideoPlaybackInfo> }
      const nativeHardware: Attempt = {
        label: "native+hardware",
        run: () =>
          controller.open(playUrl, {
            backend: "native",
            decoder: "hardware",
            headers,
            startTime: startAt,
            buffering,
          }),
      }
      const auto: Attempt = {
        label: "auto",
        run: () =>
          controller.open(playUrl, {
            backend: "auto",
            decoder: "auto",
            headers,
            startTime: startAt,
            buffering,
          }),
      }
      const system: Attempt = {
        label: "system",
        run: () =>
          controller.open(playUrl, {
            backend: "system",
            startTime: startAt,
            buffering,
          }),
      }

      const byKind: Record<"nativeHardware" | "auto" | "system", Attempt> = {
        nativeHardware,
        auto,
        system,
      }
      const attempts: Attempt[] = playbackAttemptOrder(decodeMode, playUrl, hasHeaders).map(
        (kind) => byKind[kind]
      )

      let lastErr: unknown = null
      for (let i = 0; i < attempts.length; i++) {
        const attempt = attempts[i]
        try {
          return await attempt.run()
        } catch (err) {
          lastErr = err
          const next = attempts[i + 1]
          const stackLine = err instanceof Error && err.stack ? (err.stack.split("\n")[1] || "").trim() : ""
          appStore.addDiagnostic(
            "warn",
            sourceId,
            `${attempt.label} 打开失败${next ? `，回退 ${next.label}` : ""}: ${err instanceof Error ? err.message : String(err)}${stackLine ? ` @ ${stackLine}` : ""}`
          )
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || "所有播放后端均无法打开"))
    }

    async function loadEpisode() {
      if (!currentChapter) {
        setErrorMsg("没有可播放的分集")
        setLoading(false)
        return
      }
      setLoading(true)
      setErrorMsg(null)
      setNoticeMsg(null)
      setLoginRequired(false)
      setMediaSummary("")
      skipRef.current = { chapterId: currentChapter.id, introDone: false, outroDone: false }
      setLoadedComments([])
      loadedCommentsRef.current = []
      danmakuLoadedChapterRef.current = ""
      danmakuAttemptedChapterRef.current = ""
      danmakuSeqRef.current += 1
      mediaDurationMsRef.current = 0
      setApiMessage(null)
      setApiLoading(false)
      streamProxy.releaseSession(proxyTokenRef.current)
      proxyTokenRef.current = null
      try {
        await SharedAudioSession.setCategory("playback", ["defaultToSpeaker"]).catch(() => {})
        await SharedAudioSession.setActive(true).catch(() => {})
        await controller.stop().catch(() => {})

        const authProvider = moduleManager.getMediaAuthProvider(sourceId)
        let candidates: MediaResult[]
        const cached = resolvedCacheRef.current
        if (cached && cached.chapterId === currentChapter.id && cached.candidates.length > 0) {
          candidates = cached.candidates
        } else {
          const media = await moduleManager.resolveMedia(
            sourceId,
            drama,
            currentChapter,
            currentIndex + 1,
            chapters.length
          )
          if (cancelled) return
          mediaDurationMsRef.current = typeof media.durationMs === "number" && media.durationMs > 0 ? media.durationMs : 0
          candidates = buildMediaCandidates(media)
          resolvedCacheRef.current = { chapterId: currentChapter.id, candidates }
        }
        setVariants(candidates)

        const manualIdx = manualVariantRef.current
        let tryOrder: number[] = []
        if (manualIdx != null && manualIdx >= 0 && manualIdx < candidates.length) {
          tryOrder = [manualIdx, ...candidates.map((_, i) => i).filter((i) => i !== manualIdx)]
        } else if (candidates.length > 1 && !candidates[0].playlist) {
          let pickedIdx = -1
          for (let start = 0; start < candidates.length && !cancelled; start += 5) {
            const batchIndices = Array.from(
              { length: Math.min(5, candidates.length - start) },
              (_, k) => start + k
            )
            const probed = await Promise.all(
              batchIndices.map(async (idx) => ({
                idx,
                res: await probeMediaCandidate(candidates[idx], authProvider),
              }))
            )
            if (cancelled) return
            const firstHit = probed.find((p) => p.res !== null)
            if (firstHit && firstHit.res) {
              candidates[firstHit.idx] = firstHit.res
              pickedIdx = firstHit.idx
              break
            }
          }
          if (pickedIdx >= 0) {
            tryOrder = [pickedIdx, ...candidates.map((_, i) => i).filter((i) => i !== pickedIdx)]
          } else {
            tryOrder = candidates.map((_, i) => i)
          }
        } else {
          tryOrder = candidates.map((_, i) => i)
        }

        const startAt = currentIndex === initialIndex && initialPositionSec > 3 ? initialPositionSec : 0
        // 从历史进度续播时不自动跳过片头
        if (startAt > 0) skipRef.current.introDone = true
        let openedInfo: VideoPlaybackInfo | null = null
        let openedIdx = 0
        let lastErr: unknown = null

        for (const idx of tryOrder) {
          if (cancelled) return
          const candidate = candidates[idx]
          let candidateToken: string | null = null
          try {
            const needProxy = streamProxy.needsProxy(candidate, !!authProvider)
            let playUrl = candidate.url
            let headers: Record<string, string> | undefined = candidate.headers
            if (needProxy) {
              const proxied = await streamProxy.openSession(sourceId, candidate, authProvider)
              if (cancelled) {
                streamProxy.releaseSession(proxied.token)
                return
              }
              candidateToken = proxied.token
              playUrl = proxied.url
              headers = undefined
            }
            let info: VideoPlaybackInfo
            openingRef.current = true
            try {
              info = await openWithConfiguredDecoder(playUrl, headers, startAt)
            } finally {
              openingRef.current = false
            }
            if (cancelled) {
              streamProxy.releaseSession(candidateToken)
              return
            }
            proxyTokenRef.current = candidateToken
            openedInfo = info
            openedIdx = idx
            break
          } catch (err) {
            streamProxy.releaseSession(candidateToken)
            lastErr = err
            const stackLine = err instanceof Error && err.stack ? (err.stack.split("\n")[1] || "").trim() : ""
            appStore.addDiagnostic(
              "warn",
              sourceId,
              `线路 ${idx + 1} 打开失败: ${err instanceof Error ? err.message : String(err)}${stackLine ? ` @ ${stackLine}` : ""}`
            )
          }
        }

        if (!openedInfo) {
          throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || "所有线路均无法播放"))
        }

        setErrorMsg(null)
        setActiveVariantIdx(openedIdx)
        const summary = formatMediaSummary(openedInfo)
        setMediaSummary(candidates.length > 1 ? `线路 ${openedIdx + 1}/${candidates.length}${summary ? ` · ${summary}` : ""}` : summary)
        controller.playbackRate = rate
        controller.danmakuEnabled = danmakuOn
        applyPlaybackSettings()
        applyDanmakuSettings(controller)
        if (danmakuOn) {
          void loadDanmakuForEpisode(currentChapter, currentIndex, { manual: false })
        }

        await controller.play()
        await applyLoopMode()
        setSubtitleDelay(0)
        controller.subtitleDelay = 0
        controller.subtitlesEnabled = true
        controller.clearSubtitles()
        setExternalSubtitleName(null)
        void refreshTracks()
        saveProgress(currentChapter, currentIndex, startAt, controller.duration || 0)
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err)
          const needLogin =
            Boolean((err as { loginRequired?: boolean } | null)?.loginRequired) ||
            msg.includes("需要登录") ||
            msg.includes("登录已失效")
          setLoginRequired(needLogin)
          setErrorMsg(msg)
          appStore.addDiagnostic("error", sourceId, `解析播放失败: ${msg}`)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void loadEpisode()
    return () => {
      cancelled = true
    }
  }, [currentIndex, decodeMode, reloadNonce])

  return (
    <NavigationStack>
      <VStack
        spacing={0}
        navigationTitle={`${dramaTitle} · ${currentChapter?.title || ""}`}
        navigationBarTitleDisplayMode="inline"
        toolbar={{
          topBarLeading: (
            <Button
              title="关闭"
              action={() => {
                dismiss()
              }}
            />
          ),
          topBarTrailing: (
            <Menu title="更多" systemImage="ellipsis.circle">
              <Button
                title={danmakuOn ? "关闭弹幕" : "开启弹幕"}
                systemImage={danmakuOn ? "captions.bubble.fill" : "captions.bubble"}
                action={() => {
                  const next = !danmakuOn
                  setDanmakuOn(next)
                  controller.danmakuEnabled = next
                  appStore.updateSettings({ danmakuEnabled: next })
                  if (next && currentChapter && danmakuAttemptedChapterRef.current !== currentChapter.id) {
                    void loadDanmakuForEpisode(currentChapter, currentIndex, { manual: false })
                  }
                }}
              />
              <Button
                title="弹幕设置"
                systemImage="textformat.size"
                action={() => {
                  setSheetTab("danmaku")
                  setShowEpisodesSheet(true)
                }}
              />
              <Button
                title={apiLoading ? "弹幕 API 加载中…" : "从弹幕 API 加载"}
                systemImage="arrow.down.circle"
                disabled={apiLoading || !currentChapter}
                action={() => {
                  if (!currentChapter) return
                  void loadDanmakuForEpisode(currentChapter, currentIndex, {
                    manual: true,
                    skipModule: true,
                    apiUrl: appStore.settings.danmakuApiUrl,
                  })
                }}
              />
              <Button
                title="播放设置"
                systemImage="slider.horizontal.3"
                action={() => {
                  setSheetTab("playback")
                  setShowEpisodesSheet(true)
                }}
              />
              {variants.length > 1 ? (
                <Button
                  title={`下一线路（${activeVariantIdx + 1}/${variants.length}）`}
                  systemImage="antenna.radiowaves.left.and.right"
                  action={() => {
                    manualVariantRef.current = (activeVariantIdx + 1) % variants.length
                    setReloadNonce((n) => n + 1)
                  }}
                />
              ) : null}
              <Button
                title={`切换解码（当前：${DECODE_MODE_LABELS[decodeMode]}）`}
                systemImage="cpu"
                action={() => {
                  const order: PlayerDecodeMode[] = ["hardware4k", "auto", "system"]
                  const next = order[(order.indexOf(decodeMode) + 1) % order.length]
                  setDecodeMode(next)
                  appStore.updateSettings({ playerDecodeMode: next })
                }}
              />
              <Button
                title={`切换倍速（当前 ${rate}x）`}
                systemImage="speedometer"
                action={() => {
                  const idx = PLAYBACK_RATES.findIndex((r) => r >= rate - 0.001)
                  const next = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length]
                  applyRate(next)
                }}
              />
              <Button title="截图" systemImage="camera" action={() => void captureSnapshot()} />
              <Button
                title="画中画"
                systemImage="pip.enter"
                action={() => {
                  void controller
                    .startPictureInPicture()
                    .catch((err) =>
                      setNoticeMsg(`画中画不可用: ${err instanceof Error ? err.message : String(err)}`)
                    )
                }}
              />
            </Menu>
          ),
        }}
        sheet={{
          isPresented: showEpisodesSheet,
          onChanged: setShowEpisodesSheet,
          content: (
            <NavigationStack>
              <List
                navigationTitle={
                  sheetTab === "episodes"
                    ? `选集 (${chapters.length})`
                    : sheetTab === "danmaku"
                      ? "弹幕设置"
                      : "播放设置"
                }
                navigationBarTitleDisplayMode="inline"
                toolbar={{
                  cancellationAction: (
                    <Button title="完成" action={() => setShowEpisodesSheet(false)} />
                  ),
                }}
              >
                <Section>
                  <Picker
                    title="视图"
                    value={sheetTab}
                    onChanged={(v: string) =>
                      setSheetTab(v === "danmaku" ? "danmaku" : v === "playback" ? "playback" : "episodes")
                    }
                    pickerStyle="segmented"
                  >
                    <Text tag="episodes">选集</Text>
                    <Text tag="danmaku">弹幕</Text>
                    <Text tag="playback">播放</Text>
                  </Picker>
                </Section>
                {sheetTab === "danmaku" ? (
                  <DanmakuSettingsSection
                    controller={controller}
                    comments={loadedComments}
                    apiState={{
                      loading: apiLoading,
                      message: apiMessage,
                      onLoadFromApi: (episodeId, apiUrl) => {
                        if (!currentChapter) {
                          setApiMessage("当前没有可加载弹幕的分集")
                          return
                        }
                        void loadDanmakuForEpisode(currentChapter, currentIndex, {
                          manual: true,
                          skipModule: true,
                          episodeId,
                          apiUrl,
                        })
                      },
                    }}
                  />
                ) : null}
                {sheetTab === "playback" ? (
                  <>
                    <Section header={<Text>线路与解码</Text>}>
                      {variants.length > 1 ? (
                        variants.map((v, idx) => (
                          <Button
                            key={`${idx}_${v.url}`}
                            title={`${idx === activeVariantIdx ? "✓ " : ""}${variantLabel(v, idx)}`}
                            action={() => {
                              manualVariantRef.current = idx
                              setShowEpisodesSheet(false)
                              setReloadNonce((n) => n + 1)
                            }}
                          />
                        ))
                      ) : (
                        <Text font={12} foregroundStyle="secondaryLabel">
                          当前仅 1 条线路
                        </Text>
                      )}
                      <Picker
                        title="视频解码引擎"
                        value={decodeMode}
                        onChanged={(v: string) => {
                          const next = v as PlayerDecodeMode
                          setDecodeMode(next)
                          appStore.updateSettings({ playerDecodeMode: next })
                        }}
                      >
                        <Text tag="hardware4k">优先硬解 4K（HLS 用系统）</Text>
                        <Text tag="auto">智能自动 (Auto)</Text>
                        <Text tag="system">系统原生 (System，失败回退)</Text>
                      </Picker>
                      <Text font={11} foregroundStyle="tertiaryLabel">
                        HLS 流自动使用系统/自动后端；在线 MP4/MOV 优先系统播放（拖动响应更快），失败自动回退。
                      </Text>
                    </Section>
                    <Section header={<Text>声音</Text>}>
                      <Picker
                        title="音量"
                        value={String(volume)}
                        onChanged={(v: string) => {
                          const next = Number(v)
                          setVolume(next)
                          appStore.updateSettings({ playerVolume: next })
                        }}
                      >
                        {VOLUME_PRESETS.map((value) => (
                          <Text key={value} tag={String(value)}>
                            {`${Math.round(value * 100)}%`}
                          </Text>
                        ))}
                      </Picker>
                      <Picker
                        title="倍速"
                        value={String(rate)}
                        onChanged={(v: string) => applyRate(Number(v))}
                      >
                        {rateOptions.map((r) => (
                          <Text key={r} tag={String(r)}>
                            {r === 1 ? "1x（默认）" : `${r}x`}
                          </Text>
                        ))}
                      </Picker>
                      <HStack spacing={8}>
                        <Text font={13}>倍速微调</Text>
                        <Spacer />
                        <Button title="-0.05" controlSize="small" action={() => applyRate(rate - 0.05)} />
                        <Text font={13} bold>{`${rate.toFixed(2)}x`}</Text>
                        <Button title="+0.05" controlSize="small" action={() => applyRate(rate + 0.05)} />
                      </HStack>
                      <Toggle
                        title="静音"
                        value={muted}
                        onChanged={(v) => {
                          setMuted(v)
                          appStore.updateSettings({ playerMuted: v })
                        }}
                      />
                      <Toggle
                        title="后台音频"
                        value={backgroundAudio}
                        onChanged={(v) => {
                          setBackgroundAudio(v)
                          appStore.updateSettings({ backgroundAudio: v })
                        }}
                      />
                    </Section>
                    <Section header={<Text>画面</Text>}>
                      <Picker
                        title="画面模式"
                        value={gravity}
                        onChanged={(v: string) => {
                          const next = v as VideoGravityMode
                          setGravity(next)
                          appStore.updateSettings({ videoGravity: next })
                        }}
                      >
                        {(["resizeAspect", "resizeAspectFill", "resize"] as VideoGravityMode[]).map((mode) => (
                          <Text key={mode} tag={mode}>
                            {GRAVITY_LABELS[mode]}
                          </Text>
                        ))}
                      </Picker>
                      <Toggle
                        title="水平镜像"
                        value={mirrored}
                        onChanged={(v) => {
                          setMirrored(v)
                          appStore.updateSettings({ mirrored: v })
                        }}
                      />
                      <Picker
                        title="缩放"
                        value={String(zoom)}
                        onChanged={(v: string) => {
                          const next = Number(v)
                          setZoom(next)
                          appStore.updateSettings({ playerZoom: next })
                        }}
                      >
                        {ZOOM_PRESETS.map((value) => (
                          <Text key={value} tag={String(value)}>
                            {`${value}x`}
                          </Text>
                        ))}
                      </Picker>
                      <Toggle
                        title="单集循环"
                        value={loopSingle}
                        onChanged={(v) => {
                          setLoopSingle(v)
                          appStore.updateSettings({ loopSingle: v })
                        }}
                      />
                      <Toggle
                        title="播放器手势控制"
                        value={playerGestures}
                        onChanged={(v) => {
                          setPlayerGestures(v)
                          appStore.updateSettings({ playerGestures: v })
                        }}
                      />
                      <Text font={11} foregroundStyle="tertiaryLabel">
                        关闭后仍可点按画面显示控制层，避免手势与进度条/菜单抢触摸；开启后支持双击快进、滑动跳转与亮度/音量调节。
                      </Text>
                    </Section>
                    <Section header={<Text>跳过与定时</Text>}>
                      <Picker
                        title="跳过片头"
                        value={String(appStore.settings.skipIntroSec || 0)}
                        onChanged={(v: string) => appStore.updateSettings({ skipIntroSec: Number(v) })}
                      >
                        {SKIP_PRESETS.map((value) => (
                          <Text key={value} tag={String(value)}>
                            {value === 0 ? "关闭" : `${value} 秒`}
                          </Text>
                        ))}
                      </Picker>
                      <Picker
                        title="跳过片尾"
                        value={String(appStore.settings.skipOutroSec || 0)}
                        onChanged={(v: string) => appStore.updateSettings({ skipOutroSec: Number(v) })}
                      >
                        {SKIP_PRESETS.map((value) => (
                          <Text key={value} tag={String(value)}>
                            {value === 0 ? "关闭" : `${value} 秒`}
                          </Text>
                        ))}
                      </Picker>
                      <Picker
                        title="本剧片头"
                        value={String(dramaSkip.introSeconds)}
                        onChanged={(v: string) => appStore.setDramaSkip(drama.id, { introSeconds: Number(v) })}
                      >
                        {SKIP_PRESETS.map((value) => (
                          <Text key={value} tag={String(value)}>
                            {value === 0 ? "跟随全局" : `${value} 秒`}
                          </Text>
                        ))}
                      </Picker>
                      <Picker
                        title="本剧片尾"
                        value={String(dramaSkip.outroSeconds)}
                        onChanged={(v: string) => appStore.setDramaSkip(drama.id, { outroSeconds: Number(v) })}
                      >
                        {SKIP_PRESETS.map((value) => (
                          <Text key={value} tag={String(value)}>
                            {value === 0 ? "跟随全局" : `${value} 秒`}
                          </Text>
                        ))}
                      </Picker>
                      {dramaSkip.introSeconds > 0 || dramaSkip.outroSeconds > 0 ? (
                        <Button
                          title="清除本剧跳过设置"
                          controlSize="small"
                          role="destructive"
                          action={() => appStore.clearDramaSkip(drama.id)}
                        />
                      ) : null}
                      <Text font={11} foregroundStyle="tertiaryLabel">
                        本剧设置优先于全局；设为「跟随全局」时使用上方全局秒数。
                      </Text>
                      <HStack spacing={8}>
                        <Text font={13}>睡眠定时</Text>
                        <Spacer />
                        {SLEEP_PRESETS.map((minutes) => (
                          <Button
                            key={minutes}
                            title={minutes === 0 ? "关闭" : `${minutes}分`}
                            controlSize="small"
                            buttonStyle={
                              (minutes === 0 && sleepUntil === null) ||
                              (sleepUntil !== null && Math.round((sleepUntil - Date.now()) / 60000) === minutes)
                                ? "borderedProminent"
                                : "bordered"
                            }
                            action={() =>
                              setSleepUntil(minutes === 0 ? null : Date.now() + minutes * 60000)
                            }
                          />
                        ))}
                      </HStack>
                    </Section>
                    <Section header={<Text>音轨与字幕轨道</Text>}>
                      {tracks.filter((t) => t.kind === "audio").map((track) => (
                        <Button
                          key={`audio_${track.id}`}
                          title={`${track.selected ? "✓ " : ""}音轨：${track.name || track.language || track.codec || track.id}`}
                          action={() => {
                            void controller
                              .selectAudioTrack(track.id)
                              .then(() => refreshTracks())
                              .catch((err) =>
                                setNoticeMsg(`切换音轨失败: ${err instanceof Error ? err.message : String(err)}`)
                              )
                          }}
                        />
                      ))}
                      {tracks.filter((t) => t.kind === "subtitle").map((track) => (
                        <Button
                          key={`sub_${track.id}`}
                          title={`${track.selected ? "✓ " : ""}字幕：${track.name || track.language || track.codec || track.id}`}
                          action={() => {
                            controller.subtitlesEnabled = true
                            void controller
                              .selectSubtitleTrack(track.id)
                              .then(() => refreshTracks())
                              .catch((err) =>
                                setNoticeMsg(`切换字幕失败: ${err instanceof Error ? err.message : String(err)}`)
                              )
                          }}
                        />
                      ))}
                      <Button
                        title="关闭字幕"
                        action={() => {
                          controller.subtitlesEnabled = false
                          void controller
                            .selectSubtitleTrack(null)
                            .then(() => refreshTracks())
                            .catch((err) =>
                              setNoticeMsg(`关闭字幕失败: ${err instanceof Error ? err.message : String(err)}`)
                            )
                        }}
                      />
                      {tracks.filter((t) => t.kind === "audio").length === 0 &&
                      tracks.filter((t) => t.kind === "subtitle").length === 0 ? (
                        <Text font={12} foregroundStyle="secondaryLabel">
                          当前媒体未检测到内嵌音轨/字幕轨道
                        </Text>
                      ) : null}
                    </Section>
                    <Section header={<Text>外挂字幕</Text>}>
                      <Text font={12} foregroundStyle="secondaryLabel">
                        {externalSubtitleName ? `外挂字幕: ${externalSubtitleName}` : "未加载外挂字幕"}
                      </Text>
                      <Text font={12} foregroundStyle="secondaryLabel">
                        {`字幕延迟: ${subtitleDelay.toFixed(1)} 秒`}
                      </Text>
                      <HStack spacing={10}>
                        <Button title="加载外挂字幕" controlSize="small" action={() => void pickExternalSubtitle()} />
                        <Button
                          title="清除"
                          controlSize="small"
                          role="destructive"
                          action={() => {
                            controller.clearSubtitles()
                            setExternalSubtitleName(null)
                          }}
                        />
                      </HStack>
                      <HStack spacing={10}>
                        <Button
                          title="字幕延迟 -0.5s"
                          controlSize="small"
                          action={() => {
                            const next = Math.max(subtitleDelay - 0.5, -30)
                            setSubtitleDelay(next)
                            controller.subtitleDelay = next
                          }}
                        />
                        <Button
                          title="字幕延迟 +0.5s"
                          controlSize="small"
                          action={() => {
                            const next = Math.min(subtitleDelay + 0.5, 30)
                            setSubtitleDelay(next)
                            controller.subtitleDelay = next
                          }}
                        />
                      </HStack>
                    </Section>
                  </>
                ) : null}
                {sheetTab === "episodes" ? (
                <Section>
                  {chapters.map((ch, idx) => (
                    <Button
                      key={ch.id}
                      action={() => {
                        setShowEpisodesSheet(false)
                        if (idx !== currentIndex) {
                          manualVariantRef.current = null
                          setCurrentIndex(idx)
                        }
                      }}
                    >
                      <HStack>
                        <Text
                          foregroundStyle={idx === currentIndex ? "systemRed" : "label"}
                          bold={idx === currentIndex}
                        >
                          {ch.title || `第 ${episodeNumberOf(ch, idx + 1)} 集`}
                        </Text>
                        <Spacer />
                        {ch.vip ? (
                          <Text font={11} foregroundStyle="systemOrange">
                            VIP
                          </Text>
                        ) : null}
                        {idx === currentIndex ? (
                          <Text font={12} foregroundStyle="systemRed">
                            播放中
                          </Text>
                        ) : null}
                      </HStack>
                    </Button>
                  ))}
                </Section>
                ) : null}
              </List>
            </NavigationStack>
          ),
        }}
      >
      <VStack
        frame={{ height: 260 }}
        background="black"
        sheet={{
          isPresented: showLoginSheet,
          onChanged: setShowLoginSheet,
          content: (
            <AccountLoginView
              sourceId={sourceId}
              sourceName={moduleManager.getModule(sourceId)?.manifest.name || sourceId}
              onResult={(ok) => {
                setShowLoginSheet(false)
                if (ok) {
                  resolvedCacheRef.current = null
                  setReloadNonce((n) => n + 1)
                }
              }}
            />
          ),
        }}
      >
        {errorMsg ? (
          <VStack spacing={12} padding={20}>
            <Text foregroundStyle="white" font={14} multilineTextAlignment="center">
              {errorMsg}
            </Text>
            <HStack spacing={12}>
              {loginRequired && moduleManager.hasCapability(sourceId, "account") ? (
                <Button
                  title="去登录"
                  buttonStyle="borderedProminent"
                  action={() => setShowLoginSheet(true)}
                />
              ) : null}
                <Button
                  title="重试"
                  buttonStyle={loginRequired ? "bordered" : "borderedProminent"}
                  action={() => {
                    resolvedCacheRef.current = null
                    setReloadNonce((n) => n + 1)
                  }}
                />
                {variants.length > 1 ? (
                  <Button
                    title="换下一线路"
                    buttonStyle="bordered"
                    action={() => {
                      manualVariantRef.current = (activeVariantIdx + 1) % variants.length
                      setReloadNonce((n) => n + 1)
                    }}
                  />
                ) : null}
              </HStack>
            </VStack>
          ) : (
            <VideoPlaybackPlayer
              controller={controller}
              title={currentChapter?.title || dramaTitle}
              language="zh"
              gestures={playerGestures}
              showFullscreenButton={true}
              videoGravity={gravity}
              mirrored={mirrored}
              zoom={zoom}
              frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
            />
          )}
        </VStack>

        {loading ? (
          <HStack spacing={8} padding={10}>
            <ProgressView />
            <Text font={13} foregroundStyle="secondaryLabel">
              正在以「{DECODE_MODE_LABELS[decodeMode]}」加载视频…
            </Text>
          </HStack>
        ) : mediaSummary ? (
          <HStack spacing={6} padding={{ horizontal: 16, top: 8 }}>
            <Text font={11} foregroundStyle="systemGreen" bold>
              ●
            </Text>
            <Text font={11} foregroundStyle="secondaryLabel" lineLimit={1}>
              {mediaSummary}
            </Text>
            <Spacer />
          </HStack>
        ) : null}

        {noticeMsg ? (
          <HStack spacing={10} padding={{ horizontal: 16, vertical: 6 }}>
            <Text font={12} foregroundStyle="systemOrange" lineLimit={2}>
              {noticeMsg}
            </Text>
            <Spacer />
            <Button title="关闭" controlSize="small" action={() => setNoticeMsg(null)} />
          </HStack>
        ) : null}

        {countdown !== null ? (
          <HStack
            spacing={10}
            padding={{ horizontal: 16, vertical: 8 }}
            background={{ style: "secondarySystemFill", shape: { type: "rect", cornerRadius: 10 } }}
          >
            <Text font={13}>{`${countdown} 秒后播放下一集`}</Text>
            <Spacer />
            <Button title="取消" controlSize="small" action={() => setCountdown(null)} />
            <Button
              title="立即播放"
              controlSize="small"
              buttonStyle="borderedProminent"
              action={() => setCountdown(0)}
            />
          </HStack>
        ) : null}

        <HStack spacing={12} padding={{ horizontal: 16, vertical: 10 }}>
          <Button
            title="上一集"
            systemImage="backward.end.fill"
            disabled={currentIndex <= 0}
            action={() => {
              manualVariantRef.current = null
              setCurrentIndex((p) => Math.max(0, p - 1))
            }}
          />
          <Spacer />
          <Button
            title={`选集 (${currentIndex + 1}/${chapters.length})`}
            systemImage="list.bullet"
            action={() => {
              setSheetTab("episodes")
              setShowEpisodesSheet(true)
            }}
          />
          <Button
            title="设置"
            systemImage="slider.horizontal.3"
            action={() => {
              setSheetTab("playback")
              setShowEpisodesSheet(true)
            }}
          />
          {liveRanges ? (
            <Button
              title="回到直播"
              systemImage="dot.radiowaves.left.and.right"
              buttonStyle="bordered"
              action={() => void goToLive()}
            />
          ) : null}
          <Spacer />
          <Button
            title="下一集"
            systemImage="forward.end.fill"
            disabled={currentIndex + 1 >= chapters.length}
            action={() => {
              manualVariantRef.current = null
              setCurrentIndex((p) => Math.min(chapters.length - 1, p + 1))
            }}
          />
        </HStack>

        <ScrollView>
          <VStack alignment="leading" spacing={10} padding={16}>
            <Text font={17} bold>
              {dramaTitle}
            </Text>
            <Text font={13} foregroundStyle="secondaryLabel">
              {`当前：${currentChapter?.title || `第 ${currentIndex + 1} 集`}`}
            </Text>
            {drama.desc || drama.intro ? (
              <Text font={13} foregroundStyle="secondaryLabel" lineSpacing={4}>
                {(drama.desc || drama.intro || "").trim()}
              </Text>
            ) : null}
          </VStack>
        </ScrollView>
      </VStack>
    </NavigationStack>
  )
}
