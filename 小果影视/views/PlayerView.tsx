import {
  Button,
  Device,
  HStack,
  List,
  Menu,
  Navigation,
  NavigationStack,
  ProgressView,
  ScrollView,
  Section,
  Spacer,
  Text,
  VStack,
  VideoPlaybackPlayer,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "scripting"
import { moduleManager } from "../core/moduleManager"
import { appStore } from "../core/store"
import { streamProxy } from "../core/streamProxy"
import { displayTitle, episodeNumberOf, type Chapter, type Drama, type PlayerDecodeMode } from "../core/types"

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
  const [rate, setRate] = useState(appStore.settings.defaultPlaybackRate || 1.0)
  const [danmakuOn, setDanmakuOn] = useState(appStore.settings.danmakuEnabled)
  const [decodeMode, setDecodeMode] = useState<PlayerDecodeMode>(
    appStore.settings.playerDecodeMode || "hardware4k"
  )
  const [mediaSummary, setMediaSummary] = useState<string>("")
  const [showEpisodesSheet, setShowEpisodesSheet] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)

  const controller = useMemo(() => new VideoPlaybackController(), [])
  const proxyTokenRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  const lastSavedRef = useRef(0)

  const currentChapter = chapters[currentIndex]
  const sourceId = drama.source || drama.id.split(":")[0]
  const dramaTitle = displayTitle(drama)

  const saveProgress = (chap: Chapter, idx: number, pos: number, dur: number) => {
    appStore.recordWatch({
      drama,
      chapterId: chap.id,
      chapterTitle: chap.title || `第 ${episodeNumberOf(chap, idx + 1)} 集`,
      episodeIndex: idx,
      positionSec: Math.max(0, Math.floor(pos)),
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
      if (currentChapter) {
        saveProgress(currentChapter, currentIndex, controller.position || 0, controller.duration || 0)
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
      setMediaSummary("")
      streamProxy.releaseSession(proxyTokenRef.current)
      proxyTokenRef.current = null
      try {
        await SharedAudioSession.setCategory("playback", ["defaultToSpeaker"]).catch(() => {})
        await SharedAudioSession.setActive(true).catch(() => {})
        await controller.stop().catch(() => {})

        const media = await moduleManager.resolveMedia(
          sourceId,
          drama,
          currentChapter,
          currentIndex + 1,
          chapters.length
        )
        if (cancelled) return

        const authProvider = moduleManager.getMediaAuthProvider(sourceId)
        const needProxy = streamProxy.needsProxy(media, !!authProvider)
        let playUrl = media.url
        let headers: Record<string, string> | undefined = media.headers

        if (needProxy) {
          const proxied = await streamProxy.openSession(sourceId, media, authProvider)
          if (cancelled) {
            streamProxy.releaseSession(proxied.token)
            return
          }
          proxyTokenRef.current = proxied.token
          playUrl = proxied.url
          headers = undefined
        }

        const startAt = currentIndex === initialIndex && initialPositionSec > 3 ? initialPositionSec : 0
        const info = await openWithConfiguredDecoder(playUrl, headers, startAt)
        if (cancelled) return

        setMediaSummary(formatMediaSummary(info))
        controller.playbackRate = rate
        controller.danmakuEnabled = danmakuOn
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
                navigationTitle={`选集 (${chapters.length})`}
                navigationBarTitleDisplayMode="inline"
                toolbar={{
                  cancellationAction: (
                    <Button title="完成" action={() => setShowEpisodesSheet(false)} />
                  ),
                }}
              >
                <Section>
                  {chapters.map((ch, idx) => (
                    <Button
                      key={ch.id}
                      action={() => {
                        setShowEpisodesSheet(false)
                        if (idx !== currentIndex) setCurrentIndex(idx)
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
              </List>
            </NavigationStack>
          ),
        }}
      >
        <VStack frame={{ height: 260 }} background="black">
          {errorMsg ? (
            <VStack spacing={12} padding={20}>
              <Text foregroundStyle="white" font={14} multilineTextAlignment="center">
                {errorMsg}
              </Text>
              <Button
                title="重试"
                buttonStyle="borderedProminent"
                action={() => setReloadNonce((n) => n + 1)}
              />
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
            action={() => setCurrentIndex((p) => Math.max(0, p - 1))}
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
            action={() => setCurrentIndex((p) => Math.min(chapters.length - 1, p + 1))}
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
