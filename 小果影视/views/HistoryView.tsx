import {
  Button,
  HStack,
  Image,
  List,
  NavigationLink,
  Picker,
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
import { coverUrlOf, displayTitle, type WatchEntry } from "../core/types"
import { DetailView } from "./DetailView"

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
}

function dayBucket(ts: number): "今天" | "昨天" | "更早" {
  const now = new Date()
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const yesterdayStart = todayStart - 24 * 3600 * 1000
  if (ts >= todayStart) return "今天"
  if (ts >= yesterdayStart) return "昨天"
  return "更早"
}

export function HistoryView() {
  const [history, setHistory] = useState<WatchEntry[]>(appStore.history)
  const [sourceFilter, setSourceFilter] = useState("all")
  const [blurMode, setBlurMode] = useState(appStore.settings.coverBlurMode)
  const [topBarStyle, setTopBarStyle] = useState(appStore.settings.topBarStyle || "frosted")
  const [topBarOpacity, setTopBarOpacity] = useState(appStore.settings.topBarOpacity ?? 0.85)

  useEffect(() => {
    return appStore.subscribe(() => {
      setHistory(appStore.history)
      setBlurMode(appStore.settings.coverBlurMode)
      setTopBarStyle(appStore.settings.topBarStyle || "frosted")
      setTopBarOpacity(appStore.settings.topBarOpacity ?? 0.85)
    })
  }, [])

  const sources = Array.from(
    new Set(history.map((h) => h.drama.source || h.drama.id.split(":")[0]))
  )

  const filtered =
    sourceFilter === "all"
      ? history
      : history.filter((h) => (h.drama.source || h.drama.id.split(":")[0]) === sourceFilter)

  const buckets: Array<"今天" | "昨天" | "更早"> = ["今天", "昨天", "更早"]
  const grouped = new Map<string, WatchEntry[]>()
  for (const b of buckets) grouped.set(b, [])
  for (const item of filtered) {
    const b = dayBucket(item.updatedAt)
    grouped.get(b)!.push(item)
  }

  return (
    <List
      navigationTitle="观看记录"
      navigationBarTitleDisplayMode="inline"
      toolbarBackground={
        topBarStyle === "frosted"
          ? "ultraThinMaterial"
          : { color: "systemBackground", opacity: topBarOpacity }
      }
      toolbarBackgroundVisibility="visible"
      toolbar={{
        topBarTrailing: (
          <Button
            title="清空"
            role="destructive"
            disabled={filtered.length === 0}
            action={async () => {
              const ok = await Dialog.confirm({
                title: "清空观看记录",
                message:
                  sourceFilter === "all"
                    ? "确定清空全部观看记录吗？"
                    : "确定清空当前筛选站源的观看记录吗？",
                confirmLabel: "清空",
                cancelLabel: "取消",
              })
              if (ok) {
                appStore.clearHistory(sourceFilter === "all" ? undefined : sourceFilter)
              }
            }}
          />
        ),
      }}
    >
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
              暂无观看记录
            </Text>
          </VStack>
        </Section>
      ) : (
        buckets.map((bucket) => {
          const rows = grouped.get(bucket) || []
          if (rows.length === 0) return null
          return (
            <Section key={bucket} header={<Text>{bucket}</Text>}>
              {rows.map((entry) => {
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
                          key="del"
                          title="删除"
                          role="destructive"
                          action={() => appStore.removeHistory(new Set([entry.drama.id]))}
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
                        <Text font={12} foregroundStyle="secondaryLabel" lineLimit={1}>
                          {`${entry.chapterTitle} · 已看 ${formatTime(entry.positionSec)}`}
                        </Text>
                        <Text font={11} foregroundStyle="tertiaryLabel">
                          {mod?.manifest.name || sid}
                        </Text>
                      </VStack>
                      <Spacer />
                    </HStack>
                  </NavigationLink>
                )
              })}
            </Section>
          )
        })
      )}
    </List>
  )
}
