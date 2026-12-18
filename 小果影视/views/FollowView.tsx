import {
  Button,
  HStack,
  Image,
  List,
  NavigationLink,
  NavigationStack,
  Picker,
  ProgressView,
  Section,
  Spacer,
  Text,
  VStack,
  useEffect,
  useState,
} from "scripting"
import { moduleManager } from "../core/moduleManager"
import { appStore } from "../core/store"
import { streamProxy } from "../core/streamProxy"
import { coverUrlOf, displayTitle, type FollowGroup } from "../core/types"
import { DetailView } from "./DetailView"
import { HistoryView } from "./HistoryView"

export function FollowView() {
  const [groups, setGroups] = useState<FollowGroup[]>(() => appStore.groupedFollows())
  const [sourceFilter, setSourceFilter] = useState<string>("all")
  const [checking, setChecking] = useState(false)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [blurMode, setBlurMode] = useState(appStore.settings.coverBlurMode)
  const [topBarStyle, setTopBarStyle] = useState(appStore.settings.topBarStyle || "frosted")
  const [topBarOpacity, setTopBarOpacity] = useState(appStore.settings.topBarOpacity ?? 0.85)

  useEffect(() => {
    return appStore.subscribe(() => {
      setGroups(appStore.groupedFollows())
      setBlurMode(appStore.settings.coverBlurMode)
      setTopBarStyle(appStore.settings.topBarStyle || "frosted")
      setTopBarOpacity(appStore.settings.topBarOpacity ?? 0.85)
    })
  }, [])

  const sourceOf = (group: FollowGroup) => group.display.source || group.display.id.split(":")[0]

  const sources = Array.from(new Set(groups.map(sourceOf)))

  const filtered = sourceFilter === "all" ? groups : groups.filter((group) => sourceOf(group) === sourceFilter)

  const seasonTotal = filtered.reduce((sum, group) => sum + (group.seasonCount > 1 ? group.seasonCount : 0), 0)

  const runCheckUpdates = async () => {
    if (checking) return
    setChecking(true)
    setStatusMsg(null)
    try {
      const scope = sourceFilter === "all" ? undefined : sourceFilter
      const result = await appStore.checkFollowUpdates(scope)
      const parts: string[] = []
      parts.push(result.updated > 0 ? `发现 ${result.updated} 部有新更新` : "暂无新更新")
      if (result.checked > 0) parts.push(`已检查 ${result.checked} 部`)
      if (result.failed > 0) parts.push(`${result.failed} 部检查失败`)
      setStatusMsg(parts.join("，"))
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setChecking(false)
    }
  }

  return (
    <NavigationStack>
      <List
        navigationTitle="追剧"
        navigationBarTitleDisplayMode="inline"
        toolbarBackground={
          topBarStyle === "frosted"
            ? "ultraThinMaterial"
            : { color: "systemBackground", opacity: topBarOpacity }
        }
        toolbarBackgroundVisibility="visible"
        refreshable={async () => {
          await runCheckUpdates()
        }}
        toolbar={{
          topBarLeading: (
            <NavigationLink destination={<HistoryView />}>
              <Text>观看记录</Text>
            </NavigationLink>
          ),
          topBarTrailing: (
            <Button
              title={checking ? "检查中" : "查更新"}
              systemImage="arrow.triangle.2.circlepath"
              disabled={checking || groups.length === 0}
              action={() => void runCheckUpdates()}
            />
          ),
        }}
      >
        {checking ? (
          <Section>
            <HStack spacing={8}>
              <ProgressView />
              <Text font={13} foregroundStyle="secondaryLabel">
                正在检查更新…
              </Text>
            </HStack>
          </Section>
        ) : null}

        {statusMsg ? (
          <Section>
            <Text font={13} foregroundStyle="systemBlue">
              {statusMsg}
            </Text>
          </Section>
        ) : null}

        {sources.length > 1 ? (
          <Section>
            <Picker title="按站源筛选" value={sourceFilter} onChanged={setSourceFilter}>
              <Text tag="all">全部站源</Text>
              {sources.map((sid) => (
                <Text key={sid} tag={sid}>
                  {moduleManager.getModule(sid)?.manifest.name || sid}
                </Text>
              ))}
            </Picker>
          </Section>
        ) : null}

        {filtered.length === 0 ? (
          <Section>
            <VStack spacing={8} padding={{ vertical: 24 }}>
              <Text font={15} foregroundStyle="secondaryLabel">
                还没有追剧内容
              </Text>
              <Text font={12} foregroundStyle="tertiaryLabel">
                在剧集详情页点击「追剧」即可收藏到此处
              </Text>
            </VStack>
          </Section>
        ) : (
          <Section
            header={
              <Text>
                {`共 ${filtered.length} 部${seasonTotal > 0 ? ` · ${seasonTotal} 季` : ""}`}
              </Text>
            }
          >
            {filtered.map((group) => {
              const sid = sourceOf(group)
              const mod = moduleManager.getModule(sid)
              const cover = streamProxy.imageUrlFor(coverUrlOf(group.display), sid)
              const blurred = blurMode === "all" || (blurMode === "adult" && !!mod?.manifest.adult)
              const followedIds = new Set(group.dramas.map((entry) => entry.drama.id))
              const episodeCount = group.dramas[0]?.latestEpisodeCount
              const seasonLabel =
                group.seasonCount > 1
                  ? `${group.watchingSeason ? `在看 S${group.watchingSeason} · ` : ""}共 ${group.seasonCount} 季`
                  : episodeCount
                    ? `共 ${episodeCount} 集`
                    : ""
              return (
                <NavigationLink
                  key={group.key}
                  destination={<DetailView initialDrama={group.display} />}
                  trailingSwipeActions={{
                    actions: [
                      ...(group.hasUpdate
                        ? [
                            <Button
                              key="read"
                              title="清除更新"
                              action={() => appStore.markFollowSeriesRead(followedIds)}
                            />,
                          ]
                        : []),
                      <Button
                        key="unfollow"
                        title={group.seasonCount > 1 ? "取消整系列" : "取消追剧"}
                        role="destructive"
                        action={() => appStore.removeFollowSeries(followedIds)}
                      />,
                    ],
                  }}
                >
                  <HStack spacing={12}>
                    {cover ? (
                      <Image
                        imageUrl={cover}
                        scaleToFill
                        blur={blurred ? 14 : 0}
                        frame={{ width: 52, height: 72 }}
                        clipShape={{ type: "rect", cornerRadius: 6 }}
                      />
                    ) : (
                      <VStack
                        frame={{ width: 52, height: 72 }}
                        background={{ style: "secondarySystemFill", shape: { type: "rect", cornerRadius: 6 } }}
                      >
                        <Image systemName="film" foregroundStyle="secondaryLabel" />
                      </VStack>
                    )}
                    <VStack alignment="leading" spacing={4}>
                      <Text font={15} bold lineLimit={1}>
                        {displayTitle(group.display)}
                      </Text>
                      <Text font={12} foregroundStyle="secondaryLabel">
                        {mod?.manifest.name || sid}
                        {seasonLabel ? ` · ${seasonLabel}` : ""}
                      </Text>
                      {group.hasUpdate ? (
                        <Text font={12} foregroundStyle="systemRed" bold>
                          {group.newSeasonCount
                            ? `有新一季 +${group.newSeasonCount} 季`
                            : `有更新 +${group.updatedCount || 1} 集`}
                        </Text>
                      ) : null}
                    </VStack>
                    <Spacer />
                  </HStack>
                </NavigationLink>
              )
            })}
          </Section>
        )}
      </List>
    </NavigationStack>
  )
}
