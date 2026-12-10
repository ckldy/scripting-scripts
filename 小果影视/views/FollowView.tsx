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
import { coverUrlOf, displayTitle, type FollowEntry } from "../core/types"
import { DetailView } from "./DetailView"
import { HistoryView } from "./HistoryView"

export function FollowView() {
  const [follows, setFollows] = useState<FollowEntry[]>(appStore.follows)
  const [sourceFilter, setSourceFilter] = useState<string>("all")
  const [checking, setChecking] = useState(false)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [blurMode, setBlurMode] = useState(appStore.settings.coverBlurMode)

  useEffect(() => {
    return appStore.subscribe(() => {
      setFollows(appStore.follows)
      setBlurMode(appStore.settings.coverBlurMode)
    })
  }, [])

  const sources = Array.from(
    new Set(follows.map((f) => f.drama.source || f.drama.id.split(":")[0]))
  )

  const filtered =
    sourceFilter === "all"
      ? follows
      : follows.filter((f) => (f.drama.source || f.drama.id.split(":")[0]) === sourceFilter)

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
              disabled={checking || follows.length === 0}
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
          <Section header={<Text>{`共 ${filtered.length} 部`}</Text>}>
            {filtered.map((entry) => {
              const sid = entry.drama.source || entry.drama.id.split(":")[0]
              const mod = moduleManager.getModule(sid)
              const cover = streamProxy.imageUrlFor(coverUrlOf(entry.drama), sid)
              const blurred = blurMode === "all" || (blurMode === "adult" && !!mod?.manifest.adult)
              return (
                <NavigationLink
                  key={entry.drama.id}
                  destination={<DetailView initialDrama={entry.drama} />}
                  trailingSwipeActions={{
                    actions: [
                      <Button
                        key="unfollow"
                        title="取消追剧"
                        role="destructive"
                        action={() => appStore.removeFollows(new Set([entry.drama.id]))}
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
                        {displayTitle(entry.drama)}
                      </Text>
                      <Text font={12} foregroundStyle="secondaryLabel">
                        {mod?.manifest.name || sid}
                        {entry.latestEpisodeCount ? ` · 共 ${entry.latestEpisodeCount} 集` : ""}
                      </Text>
                      {entry.hasUpdate ? (
                        <Text font={12} foregroundStyle="systemRed" bold>
                          {entry.newSeasonCount
                            ? `有新一季 +${entry.newSeasonCount} 季`
                            : `有更新 +${entry.updatedCount || 1} 集`}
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
