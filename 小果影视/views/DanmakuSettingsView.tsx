import {
  Button,
  HStack,
  Picker,
  ScrollView,
  Section,
  Spacer,
  Text,
  TextField,
  Toggle,
  VStack,
  useEffect,
  useState,
} from "scripting"
import { normalizeDanmuApiBaseUrl } from "../core/danmakuApi"
import { appStore } from "../core/store"
import type { AppSettings, DanmakuCommentItem } from "../core/types"

const OPACITY_OPTIONS = [0.25, 0.5, 0.75, 1]
const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2]
const AREA_OPTIONS = [0.25, 0.5, 0.75, 1]

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return max
  return Math.min(Math.max(value, min), max)
}

/** 屏蔽词支持中英文逗号、分号、换行与空格分隔（不限制数量，自动去重） */
export function parseBlockedWords(raw: string): string[] {
  const seen = new Set<string>()
  const words: string[] = []
  for (const part of String(raw ?? "").split(/[,，;；\n\r\t ]+/)) {
    const word = part.trim()
    if (!word || seen.has(word)) continue
    seen.add(word)
    words.push(word)
  }
  return words
}

export function addBlockedWord(current: string, word: string): string {
  const next = parseBlockedWords(current)
  for (const part of parseBlockedWords(word)) {
    if (!next.includes(part)) next.push(part)
  }
  return next.join("\n")
}

export function removeBlockedWord(current: string, word: string): string {
  return parseBlockedWords(current)
    .filter((item) => item !== word)
    .join("\n")
}

/** 统计已加载弹幕中命中屏蔽词的数量 */
export function countBlockedDanmaku(comments: DanmakuCommentItem[], words: string[]): number {
  if (!comments || comments.length === 0 || words.length === 0) return 0
  let count = 0
  for (const comment of comments) {
    const text = String(comment?.text ?? "")
    if (!text) continue
    if (words.some((word) => word && text.includes(word))) count += 1
  }
  return count
}

const appliedStyleKeys = new WeakMap<object, string>()

/** 将持久化设置同步到当前播放器实例；样式无变化时不重复调用 setDanmakuStyle */
export function applyDanmakuSettings(controller: VideoPlaybackController): void {
  const settings = appStore.settings
  controller.danmakuOpacity = clamp(settings.danmakuOpacity ?? 1, 0.2, 1)
  const words = settings.danmakuBlockEnabled === false ? [] : parseBlockedWords(settings.danmakuBlockedWords || "")
  const speed = clamp(settings.danmakuSpeed ?? 1, 0.5, 2)
  const area = clamp(settings.danmakuArea ?? 1, 0.25, 1)
  const key = `${speed}|${area}|${words.join("\u0001")}`
  if (appliedStyleKeys.get(controller) === key) return
  appliedStyleKeys.set(controller, key)
  controller.setDanmakuStyle({ speed, area, blockedWords: words })
}

export interface DanmakuApiSectionState {
  loading: boolean
  message: string | null
  onLoadFromApi?: (episodeId: string, apiUrl: string) => void
}

/** 弹幕设置分组，可复用于设置页与播放器弹层 */
export function DanmakuSettingsSection({
  controller,
  comments,
  apiState,
}: {
  controller?: VideoPlaybackController
  comments?: DanmakuCommentItem[]
  apiState?: DanmakuApiSectionState
}) {
  const [settings, setSettings] = useState<AppSettings>(appStore.settings)
  const [newWord, setNewWord] = useState("")
  const [apiUrl, setApiUrl] = useState(() => appStore.settings.danmakuApiUrl || "")
  const [episodeId, setEpisodeId] = useState("")
  const [apiHint, setApiHint] = useState<string | null>(null)

  useEffect(() => {
    return appStore.subscribe(() => setSettings(appStore.settings))
  }, [])

  useEffect(() => {
    setApiUrl(appStore.settings.danmakuApiUrl || "")
  }, [settings.danmakuApiUrl])

  const saveApiUrl = () => {
    const raw = apiUrl.trim()
    if (!raw) {
      appStore.updateSettings({ danmakuApiUrl: "" })
      setApiUrl("")
      setApiHint("已清空弹幕 API 地址（不会自动请求）")
      return
    }
    const normalized = normalizeDanmuApiBaseUrl(raw)
    if (!normalized) {
      setApiHint("弹幕 API 地址无效（需为 http/https 地址）")
      return
    }
    appStore.updateSettings({ danmakuApiUrl: normalized })
    setApiUrl(normalized)
    setApiHint("弹幕 API 地址已保存")
  }

  const update = (patch: Partial<AppSettings>) => {
    appStore.updateSettings(patch)
    if (controller) applyDanmakuSettings(controller)
  }

  const words = parseBlockedWords(settings.danmakuBlockedWords || "")
  const blockEnabled = settings.danmakuBlockEnabled !== false
  const loadedComments = comments || []
  const blockedCount =
    blockEnabled && words.length > 0 ? countBlockedDanmaku(loadedComments, words) : 0

  const submitNewWord = () => {
    const trimmed = newWord.trim()
    if (!trimmed) return
    update({ danmakuBlockedWords: addBlockedWord(settings.danmakuBlockedWords || "", trimmed) })
    setNewWord("")
  }

  return (
    <>
      <Section header={<Text>弹幕</Text>}>
        <Toggle
          title="默认开启弹幕"
          value={settings.danmakuEnabled}
          onChanged={(v) => update({ danmakuEnabled: v })}
        />
        <Picker
          title="不透明度"
          value={String(settings.danmakuOpacity ?? 1)}
          onChanged={(v: string) => update({ danmakuOpacity: Number(v) })}
        >
          {OPACITY_OPTIONS.map((value) => (
            <Text key={value} tag={String(value)}>
              {`${Math.round(value * 100)}%`}
            </Text>
          ))}
        </Picker>
        <Picker
          title="滚动速度"
          value={String(settings.danmakuSpeed ?? 1)}
          onChanged={(v: string) => update({ danmakuSpeed: Number(v) })}
        >
          {SPEED_OPTIONS.map((value) => (
            <Text key={value} tag={String(value)}>
              {`${value}x`}
            </Text>
          ))}
        </Picker>
        <Picker
          title="显示区域"
          value={String(settings.danmakuArea ?? 1)}
          onChanged={(v: string) => update({ danmakuArea: Number(v) })}
        >
          {AREA_OPTIONS.map((value) => (
            <Text key={value} tag={String(value)}>
              {`${Math.round(value * 100)}%`}
            </Text>
          ))}
        </Picker>
      </Section>

      <Section
        header={<Text>弹幕屏蔽</Text>}
        footer={
          <VStack alignment="leading" spacing={2}>
            <Text>{`已设置 ${words.length} 个屏蔽词`}</Text>
            {controller && loadedComments.length > 0 && words.length > 0 && blockEnabled ? (
              <Text>{`当前已加载的弹幕中，屏蔽了 ${blockedCount} 条`}</Text>
            ) : null}
          </VStack>
        }
      >
        <Toggle
          title="屏蔽弹幕"
          value={blockEnabled}
          onChanged={(v) => update({ danmakuBlockEnabled: v })}
        />
        <Text font={12} foregroundStyle="secondaryLabel">
          {blockEnabled ? "隐藏含屏蔽词的弹幕，关闭后保留屏蔽词" : "屏蔽已关闭，屏蔽词仍会保留"}
        </Text>
        <HStack spacing={8}>
          <TextField
            title="添加屏蔽词"
            prompt="输入要屏蔽的词"
            value={newWord}
            onChanged={setNewWord}
            autocorrectionDisabled
            textInputAutocapitalization="never"
            onSubmit={submitNewWord}
          />
          <Button
            title="添加"
            controlSize="small"
            buttonStyle="bordered"
            disabled={!newWord.trim()}
            action={submitNewWord}
          />
        </HStack>
        {words.length === 0 ? (
          <Text font={12} foregroundStyle="secondaryLabel">
            {blockEnabled ? "添加屏蔽词后，含有这些词的弹幕将不再显示。" : "还没有屏蔽词"}
          </Text>
        ) : (
          <ScrollView frame={{ maxHeight: 180 }}>
            <VStack alignment="leading" spacing={6}>
              {words.map((word) => (
                <HStack key={word} spacing={8}>
                  <Text font={13} lineLimit={1} truncationMode="tail">
                    {word}
                  </Text>
                  <Spacer />
                  <Button
                    title="删除"
                    controlSize="small"
                    role="destructive"
                    action={() => update({ danmakuBlockedWords: removeBlockedWord(settings.danmakuBlockedWords || "", word) })}
                  />
                </HStack>
              ))}
            </VStack>
          </ScrollView>
        )}
      </Section>

      <Section
        header={<Text>弹幕 API（danmu_api）</Text>}
        footer={
          <VStack alignment="leading" spacing={2}>
            <Text>使用自建或第三方 danmu_api 服务按剧名/分集匹配弹幕；站源模块无弹幕时会自动尝试，也可手动指定分集 ID。</Text>
            {apiHint ? <Text foregroundStyle="systemOrange">{apiHint}</Text> : null}
            {apiState?.loading ? <Text>正在请求弹幕 API…</Text> : null}
            {apiState?.message ? <Text>{apiState.message}</Text> : null}
          </VStack>
        }
      >
        <TextField
          title="API 地址"
          prompt="https://example.com/dm"
          value={apiUrl}
          onChanged={setApiUrl}
          keyboardType="URL"
          textInputAutocapitalization="never"
          autocorrectionDisabled
          onSubmit={saveApiUrl}
        />
        <HStack spacing={8}>
          <Button title="保存地址" controlSize="small" buttonStyle="bordered" action={saveApiUrl} />
          <Text font={12} foregroundStyle="secondaryLabel" lineLimit={1}>
            {normalizeDanmuApiBaseUrl(apiUrl) || "地址未填写/无效"}
          </Text>
        </HStack>
        <Toggle
          title="自动从弹幕 API 加载"
          value={settings.danmakuApiAutoLoad !== false}
          onChanged={(v) => update({ danmakuApiAutoLoad: v })}
        />
        {apiState?.onLoadFromApi ? (
          <>
            <TextField
              title="分集 ID（可选）"
              prompt="留空则按剧名/集数自动匹配"
              value={episodeId}
              onChanged={setEpisodeId}
              autocorrectionDisabled
              textInputAutocapitalization="never"
            />
            <Button
              title={apiState.loading ? "加载中…" : "从弹幕 API 加载"}
              systemImage="arrow.down.circle"
              buttonStyle="bordered"
              disabled={apiState.loading}
              action={() => {
                saveApiUrl()
                apiState.onLoadFromApi?.(episodeId.trim(), apiUrl.trim())
              }}
            />
          </>
        ) : null}
      </Section>
    </>
  )
}
