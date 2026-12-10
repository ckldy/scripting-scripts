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
  VStack,
  VideoPlaybackPlayer,
  fetch,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "scripting"
import { moduleManager } from "../core/moduleManager"
import { validateExternalHttpUrl } from "../core/security"
import { appStore } from "../core/store"
import { streamProxy } from "../core/streamProxy"
import { displayTitle, episodeNumberOf, type Chapter, type Drama, type MediaResult, type PlayerDecodeMode } from "../core/types"
import { AccountLoginView } from "./AccountLoginView"
import { DanmakuSettingsSection, applyDanmakuSettings } from "./DanmakuSettingsView"

export interface PlayerViewProps {
  drama: Drama
  chapters: Chapter[]
  initialIndex: number
  initialPositionSec?: number
}

const PLAYBACK_RATES = [0.75, 1.0, 1.25, 1.5, 2.0]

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
  const [decodeMode, setDecodeMode] = useState<PlayerDecodeMode>(
    appStore.settings.playerDecodeMode || "hardware4k"
  )
  const [mediaSummary, setMediaSummary] = useState<string>("")
  const [variants, setVariants] = useState<MediaResult[]>([])
  const [activeVariantIdx, setActiveVariantIdx] = useState(0)
  const [showEpisodesSheet, setShowEpisodesSheet] = useState(false)
  const [sheetTab, setSheetTab] = useState<"episodes" | "danmaku">("episodes")
  const [reloadNonce, setReloadNonce] = useState(0)

  const controller = useMemo(() => new VideoPlaybackController(), [])
  const proxyTokenRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  const lastSavedRef = useRef(0)
  const manualVariantRef = useRef<number | null>(null)
  const resolvedCacheRef = useRef<{ chapterId: string; candidates: MediaResult[] } | null>(null)
  const bestProgressRef = useRef<{ index: number; posSec: number; dropConfirmed: number }>({
    index: -1,
    posSec: 0,
    dropConfirmed: 0,
  })

  const currentChapter = chapters[currentIndex]
  const sourceId = drama.source || drama.id.split(":")[0]
  const dramaTitle = displayTitle(drama)
  const latestEpisodeRef = useRef({ chapter: currentChapter, index: currentIndex })
  latestEpisodeRef.current = { chapter: currentChapter, index: currentIndex }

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
      if (appStore.settings.autoNextEpisode && currentIndex + 1 < chapters.length) {
        manualVariantRef.current = null
        setCurrentIndex((prev) => prev + 1)
      }
    })
    const offTime = controller.on("progress", (snapshot) => {
      if (!mountedRef.current || !currentChapter) return
      const now = Date.now()
      if (now - lastSavedRef.current > 5000) {
        lastSavedRef.current = now
        saveProgress(currentChapter, currentIndex, snapshot.position || 0, snapshot.duration || 0)
      }
    })
    const offErr = controller.on("error", (err) => {
      if (!mountedRef.current) return
      const msg = err?.message || "未知播放错误"
      setErrorMsg(`播放异常: ${msg}`)
      appStore.addDiagnostic("error", sourceId, `播放器错误: ${msg}`)
    })
    return () => {
      offEnded()
      offTime()
      offErr()
    }
  }, [currentIndex, chapters.length])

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
      if (decodeMode === "hardware4k") {
        try {
          return await controller.open(playUrl, {
            backend: "native",
            decoder: "hardware",
            headers,
            startTime: startAt,
            buffering,
          })
        } catch (err) {
          appStore.addDiagnostic(
            "warn",
            sourceId,
            `native+hardware 打开失败，自动回退 auto 模式: ${err instanceof Error ? err.message : String(err)}`
          )
          return await controller.open(playUrl, {
            backend: "auto",
            decoder: "auto",
            headers,
            startTime: startAt,
            buffering,
          })
        }
      }
      if (decodeMode === "system") {
        if (headers && Object.keys(headers).length > 0) {
          return await controller.open(playUrl, {
            backend: "auto",
            decoder: "auto",
            headers,
            startTime: startAt,
            buffering,
          })
        }
        return await controller.open(playUrl, {
          backend: "system",
          startTime: startAt,
          buffering,
        })
      }
      return await controller.open(playUrl, {
        backend: "auto",
        decoder: "auto",
        headers,
        startTime: startAt,
        buffering,
      })
    }

    async function loadEpisode() {
      if (!currentChapter) {
        setErrorMsg("没有可播放的分集")
        setLoading(false)
        return
      }
      setLoading(true)
      setErrorMsg(null)
      setLoginRequired(false)
      setMediaSummary("")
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
            const info = await openWithConfiguredDecoder(playUrl, headers, startAt)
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
            appStore.addDiagnostic(
              "warn",
              sourceId,
              `线路 ${idx + 1} 打开失败: ${err instanceof Error ? err.message : String(err)}`
            )
          }
        }

        if (!openedInfo) {
          throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || "所有线路均无法播放"))
        }

        setActiveVariantIdx(openedIdx)
        const summary = formatMediaSummary(openedInfo)
        setMediaSummary(candidates.length > 1 ? `线路 ${openedIdx + 1}/${candidates.length}${summary ? ` · ${summary}` : ""}` : summary)
        controller.playbackRate = rate
        controller.danmakuEnabled = danmakuOn
        applyDanmakuSettings(controller)
        if (danmakuOn && moduleManager.hasCapability(sourceId, "danmaku")) {
          moduleManager
            .danmaku(sourceId, drama, currentChapter, currentIndex + 1, chapters.length)
            .then((comments) => {
              if (!cancelled && comments.length > 0) {
                void controller.loadDanmaku(comments)
              }
            })
            .catch(() => {})
        }

        await controller.play()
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
          cancellationAction: (
            <Button
              title="关闭"
              action={() => {
                dismiss()
              }}
            />
          ),
          primaryAction: (
            <Menu title="更多" systemImage="ellipsis.circle">
              {variants.length > 1 ? (
                <Menu title={`线路 (${activeVariantIdx + 1}/${variants.length})`} systemImage="antenna.radiowaves.left.and.right">
                  {variants.map((v, idx) => (
                    <Button
                      key={`${idx}_${v.url}`}
                      title={idx === activeVariantIdx ? `✓ ${variantLabel(v, idx)}` : variantLabel(v, idx)}
                      action={() => {
                        manualVariantRef.current = idx
                        setReloadNonce((n) => n + 1)
                      }}
                    />
                  ))}
                </Menu>
              ) : null}
              <Menu title={`解码：${DECODE_MODE_LABELS[decodeMode]}`} systemImage="cpu">
                {(["hardware4k", "auto", "system"] as PlayerDecodeMode[]).map((mode) => (
                  <Button
                    key={mode}
                    title={mode === decodeMode ? `✓ ${DECODE_MODE_LABELS[mode]}` : DECODE_MODE_LABELS[mode]}
                    action={() => {
                      setDecodeMode(mode)
                      appStore.updateSettings({ playerDecodeMode: mode })
                    }}
                  />
                ))}
              </Menu>
              <Menu title={`倍速 ${rate}x`} systemImage="speedometer">
                {PLAYBACK_RATES.map((r) => (
                  <Button
                    key={r}
                    title={r === rate ? `✓ ${r}x` : `${r}x`}
                    action={() => {
                      setRate(r)
                      controller.playbackRate = r
                      appStore.updateSettings({ defaultPlaybackRate: r })
                    }}
                  />
                ))}
              </Menu>
              <Button
                title={danmakuOn ? "关闭弹幕" : "开启弹幕"}
                systemImage={danmakuOn ? "captions.bubble.fill" : "captions.bubble"}
                action={() => {
                  const next = !danmakuOn
                  setDanmakuOn(next)
                  controller.danmakuEnabled = next
                  appStore.updateSettings({ danmakuEnabled: next })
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
                title="画中画"
                systemImage="pip.enter"
                action={() => {
                  void controller.startPictureInPicture().catch(() => {})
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
                navigationTitle={sheetTab === "episodes" ? `选集 (${chapters.length})` : "弹幕设置"}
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
                    onChanged={(v: string) => setSheetTab(v === "danmaku" ? "danmaku" : "episodes")}
                    pickerStyle="segmented"
                  >
                    <Text tag="episodes">选集</Text>
                    <Text tag="danmaku">弹幕</Text>
                  </Picker>
                </Section>
                {sheetTab === "danmaku" ? <DanmakuSettingsSection controller={controller} /> : null}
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
              gestures={true}
              showFullscreenButton={true}
              videoGravity="resizeAspect"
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
            action={() => setShowEpisodesSheet(true)}
          />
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
