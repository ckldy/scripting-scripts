import {
  Button,
  GridItem,
  HStack,
  Image,
  LazyVGrid,
  Navigation,
  ProgressView,
  ScrollView,
  Spacer,
  Text,
  VStack,
  useEffect,
  useRef,
  useState,
} from "scripting"
import { moduleManager } from "../core/moduleManager"
import { appStore } from "../core/store"
import { streamProxy } from "../core/streamProxy"
import {
  coverUrlOf,
  displayTitle,
  episodeNumberOf,
  sourceIdOf,
  type Chapter,
  type Drama,
} from "../core/types"
import { PlayerView } from "./PlayerView"

const EPISODES_PER_GROUP = 30

export function DetailView({ initialDrama }: { initialDrama: Drama }) {
  const [drama, setDrama] = useState<Drama>(initialDrama)
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [errorCode, setErrorCode] = useState("")
  const [groupIndex, setGroupIndex] = useState(0)
  const [followed, setFollowed] = useState(() => appStore.isFollowed(initialDrama.id))
  const [lastWatch, setLastWatch] = useState(() => appStore.lastWatchFor(initialDrama.id))
  const reqSeqRef = useRef(0)

  const modId = initialDrama.source || initialDrama.id.split(":")[0]
  const modInfo = moduleManager.getModule(modId)

  const loadDetail = async () => {
    const seq = ++reqSeqRef.current
    setLoading(true)
    setErrorMsg(null)
    setErrorCode("")
    try {
      const res = await moduleManager.detail(modId, sourceIdOf(initialDrama))
      if (seq !== reqSeqRef.current) return
      const merged = { ...initialDrama, ...res.drama }
      setDrama(merged)
      setChapters(res.chapters || [])
      const watch = appStore.lastWatchFor(merged.id)
      setLastWatch(watch)
      if (watch && res.chapters.length > 0) {
        const idx = Math.min(Math.max(watch.episodeIndex, 0), res.chapters.length - 1)
        setGroupIndex(Math.floor(idx / EPISODES_PER_GROUP))
      }
      appStore.clearFollowUpdateBadge(merged.id)
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      setErrorMsg(err instanceof Error ? err.message : String(err))
      setErrorCode((err as { sourceUnavailable?: boolean } | null)?.sourceUnavailable ? "source_unavailable" : "")
    } finally {
      if (seq === reqSeqRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    void loadDetail()
    return appStore.subscribe(() => {
      setFollowed(appStore.isFollowed(initialDrama.id))
      setLastWatch(appStore.lastWatchFor(initialDrama.id))
    })
  }, [initialDrama.id])

  const openPlayer = async (episodeIdx: number) => {
    if (chapters.length === 0) return
    const pos = lastWatch && lastWatch.episodeIndex === episodeIdx ? lastWatch.positionSec : 0
    await Navigation.present({
      element: (
        <PlayerView
          drama={drama}
          chapters={chapters}
          initialIndex={episodeIdx}
          initialPositionSec={pos}
        />
      ),
      modalPresentationStyle: "fullScreen",
    })
  }

  const cover = streamProxy.imageUrlFor(coverUrlOf(drama), modId)
  const title = displayTitle(drama)
  const blurMode = appStore.settings.coverBlurMode
  const blurred = blurMode === "all" || (blurMode === "adult" && !!modInfo?.manifest.adult)
  const groupCount = Math.max(1, Math.ceil(chapters.length / EPISODES_PER_GROUP))
  const visibleChapters = chapters.slice(
    groupIndex * EPISODES_PER_GROUP,
    (groupIndex + 1) * EPISODES_PER_GROUP
  )

  const columns: GridItem[] = [
    { size: { type: "adaptive", min: 76, max: 120 }, spacing: 8, alignment: "top" },
  ]

  return (
    <ScrollView navigationTitle={title} navigationBarTitleDisplayMode="inline">
      <VStack alignment="leading" spacing={16} padding={16}>
        <HStack alignment="top" spacing={14}>
          {cover ? (
            <Image
              imageUrl={cover}
              resizable={true}
              aspectRatio={{ contentMode: "fill" }}
              blur={blurred ? 18 : 0}
              frame={{ width: 108, height: 152 }}
              clipped={true}
              clipShape={{ type: "rect", cornerRadius: 10 }}
              background={{ style: "secondarySystemFill", shape: { type: "rect", cornerRadius: 10 } }}
              placeholder={
                <VStack
                  frame={{ width: 108, height: 152 }}
                  background={{ style: "secondarySystemFill", shape: { type: "rect", cornerRadius: 10 } }}
                >
                  <Image systemName="film" font={28} foregroundStyle="secondaryLabel" />
                </VStack>
              }
            />
          ) : (
            <VStack
              frame={{ width: 108, height: 152 }}
              background={{ style: "secondarySystemFill", shape: { type: "rect", cornerRadius: 10 } }}
            >
              <Image systemName="film" font={28} foregroundStyle="secondaryLabel" />
            </VStack>
          )}

          <VStack alignment="leading" spacing={6}>
            <Text font={18} bold lineLimit={2}>
              {title}
            </Text>
            <Text font={12} foregroundStyle="secondaryLabel">
              {modInfo?.manifest.name || modId}
              {drama.releaseStatus ? ` · ${drama.releaseStatus}` : ""}
              {chapters.length > 0 ? ` · ${chapters.length} 集` : ""}
            </Text>
            {drama.categoryName || drama.channelName ? (
              <Text font={12} foregroundStyle="secondaryLabel">
                {drama.categoryName || drama.channelName || ""}
              </Text>
            ) : null}
            {drama.tags && drama.tags.length > 0 ? (
              <Text font={12} foregroundStyle="systemBlue" lineLimit={2}>
                {drama.tags.slice(0, 6).join(" · ")}
              </Text>
            ) : null}
            <Spacer />
            <HStack spacing={10}>
              <Button
                title={lastWatch ? `续播 第${lastWatch.episodeIndex + 1}集` : "立即播放"}
                systemImage="play.fill"
                buttonStyle="borderedProminent"
                disabled={chapters.length === 0}
                action={() => {
                  void openPlayer(lastWatch ? lastWatch.episodeIndex : 0)
                }}
              />
              <Button
                title={followed ? "已追剧" : "追剧"}
                systemImage={followed ? "heart.fill" : "heart"}
                buttonStyle="bordered"
                tint={followed ? "systemRed" : undefined}
                action={() => {
                  appStore.toggleFollow(drama)
                }}
              />
            </HStack>
          </VStack>
        </HStack>

        {drama.desc || drama.intro ? (
          <VStack alignment="leading" spacing={4}>
            <Text font={14} bold>
              简介
            </Text>
            <Text font={13} foregroundStyle="secondaryLabel" lineSpacing={4}>
              {(drama.desc || drama.intro || "").trim()}
            </Text>
          </VStack>
        ) : null}

        {loading ? (
          <HStack spacing={8} padding={{ vertical: 12 }}>
            <ProgressView />
            <Text font={13} foregroundStyle="secondaryLabel">
              正在加载剧集详情…
            </Text>
          </HStack>
        ) : errorMsg ? (
          <VStack alignment="leading" spacing={8}>
            <Text font={15} bold foregroundStyle={errorCode === "source_unavailable" ? "secondaryLabel" : "systemRed"}>
              {errorCode === "source_unavailable" ? "剧集已下架或不存在" : "剧集信息暂时不可用"}
            </Text>
            <Text font={13} foregroundStyle="secondaryLabel">
              {errorCode === "source_unavailable" ? "该剧集可能已被下架或删除，可返回列表重新选择。" : errorMsg}
            </Text>
            {errorCode === "source_unavailable" ? null : (
              <Button title="重新加载" buttonStyle="bordered" action={() => void loadDetail()} />
            )}
          </VStack>
        ) : (
          <VStack alignment="leading" spacing={10}>
            <HStack>
              <Text font={15} bold>
                {`选集 (${chapters.length})`}
              </Text>
              <Spacer />
            </HStack>

            {groupCount > 1 ? (
              <ScrollView axes="horizontal" scrollIndicator="hidden">
                <HStack spacing={8}>
                  {Array.from({ length: groupCount }, (_, gi) => {
                    const start = gi * EPISODES_PER_GROUP + 1
                    const end = Math.min((gi + 1) * EPISODES_PER_GROUP, chapters.length)
                    const active = gi === groupIndex
                    return (
                      <Button
                        key={gi}
                        title={`${start}-${end}`}
                        buttonStyle={active ? "borderedProminent" : "bordered"}
                        controlSize="small"
                        action={() => setGroupIndex(gi)}
                      />
                    )
                  })}
                </HStack>
              </ScrollView>
            ) : null}

            <LazyVGrid columns={columns} spacing={8}>
              {visibleChapters.map((ch, localIdx) => {
                const absIdx = groupIndex * EPISODES_PER_GROUP + localIdx
                const isLast = lastWatch?.episodeIndex === absIdx
                const label = ch.title || `第 ${episodeNumberOf(ch, absIdx + 1)} 集`
                return (
                  <Button
                    key={`${absIdx}_${ch.id}`}
                    buttonStyle={isLast ? "borderedProminent" : "bordered"}
                    action={() => void openPlayer(absIdx)}
                  >
                    <HStack spacing={4} frame={{ maxWidth: "infinity" }}>
                      <Text font={12} lineLimit={1}>
                        {label}
                      </Text>
                      {ch.vip ? (
                        <Text font={10} foregroundStyle="systemOrange">
                          VIP
                        </Text>
                      ) : null}
                    </HStack>
                  </Button>
                )
              })}
            </LazyVGrid>
          </VStack>
        )}
      </VStack>
    </ScrollView>
  )
}
