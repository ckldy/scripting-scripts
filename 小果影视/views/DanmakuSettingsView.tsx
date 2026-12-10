import {
  Picker,
  Section,
  Text,
  TextField,
  Toggle,
  useEffect,
  useState,
} from "scripting"
import { appStore } from "../core/store"
import type { AppSettings } from "../core/types"

const OPACITY_OPTIONS = [0.25, 0.5, 0.75, 1]
const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2]
const AREA_OPTIONS = [0.25, 0.5, 0.75, 1]

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return max
  return Math.min(Math.max(value, min), max)
}

/** 屏蔽词支持中英文逗号、分号、换行与空格分隔 */
export function parseBlockedWords(raw: string): string[] {
  return String(raw ?? "")
    .split(/[,，;；\n\r\t ]+/)
    .map((word) => word.trim())
    .filter((word) => word.length > 0)
    .slice(0, 200)
}

/** 将持久化设置同步到当前播放器实例 */
export function applyDanmakuSettings(controller: VideoPlaybackController): void {
  const settings = appStore.settings
  controller.danmakuOpacity = clamp(settings.danmakuOpacity ?? 1, 0.2, 1)
  controller.setDanmakuStyle({
    speed: clamp(settings.danmakuSpeed ?? 1, 0.5, 2),
    area: clamp(settings.danmakuArea ?? 1, 0.25, 1),
    blockedWords: parseBlockedWords(settings.danmakuBlockedWords || ""),
  })
}

/** 弹幕设置分组，可复用于设置页与播放器弹层 */
export function DanmakuSettingsSection({ controller }: { controller?: VideoPlaybackController }) {
  const [settings, setSettings] = useState<AppSettings>(appStore.settings)

  useEffect(() => {
    return appStore.subscribe(() => setSettings(appStore.settings))
  }, [])

  const update = (patch: Partial<AppSettings>) => {
    appStore.updateSettings(patch)
    if (controller) applyDanmakuSettings(controller)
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
        <TextField
          title="屏蔽词"
          prompt="用逗号或空格分隔"
          value={settings.danmakuBlockedWords ?? ""}
          onChanged={(v: string) => update({ danmakuBlockedWords: v })}
          autocorrectionDisabled
          textInputAutocapitalization="never"
        />
      </Section>
      <Section footer={<Text>屏蔽词仅过滤弹幕文本，可随时清空恢复全部弹幕。</Text>}>
        <Text font={12} foregroundStyle="secondaryLabel">
          {`已设置 ${parseBlockedWords(settings.danmakuBlockedWords || "").length} 个屏蔽词`}
        </Text>
      </Section>
    </>
  )
}
