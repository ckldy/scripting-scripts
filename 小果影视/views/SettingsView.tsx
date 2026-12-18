import {
  Button,
  HStack,
  List,
  Picker,
  Section,
  SecureField,
  Spacer,
  Text,
  TextField,
  Toggle,
  VStack,
  useEffect,
  useState,
} from "scripting"
import { appStore } from "../core/store"
import type {
  CoverBlurMode,
  DiagnosticEntry,
  DockMaterial,
  DockStyle,
  IncognitoMode,
  PlayerDecodeMode,
  TopBarStyle,
} from "../core/types"
import { DanmakuSettingsSection } from "./DanmakuSettingsView"

const RATES = [0.75, 1.0, 1.25, 1.5, 2.0]
const SKIP_PRESETS = [0, 15, 30, 45, 60, 90]

export function SettingsView() {
  const [settings, setSettings] = useState(appStore.settings)
  const [wdUrl, setWdUrl] = useState(appStore.webdav.url)
  const [wdDir, setWdDir] = useState(appStore.webdav.directory)
  const [wdUser, setWdUser] = useState(appStore.webdav.username)
  const [wdPass, setWdPass] = useState(() => appStore.getWebDavPassword())
  const [wdAutoSync, setWdAutoSync] = useState(appStore.webdav.autoSync)
  const [wdBusy, setWdBusy] = useState(false)
  const [diagnostics, setDiagnostics] = useState<DiagnosticEntry[]>(appStore.diagnostics)

  useEffect(() => {
    const offStore = appStore.subscribe(() => {
      setSettings(appStore.settings)
      setWdAutoSync(appStore.webdav.autoSync)
    })
    const offDiag = appStore.subscribeDiagnostics(() => {
      setDiagnostics(appStore.diagnostics)
    })
    return () => {
      offStore()
      offDiag()
    }
  }, [])

  const saveWebDav = (nextAuto = wdAutoSync) => {
    appStore.saveWebDavConfig(
      {
        url: wdUrl,
        directory: wdDir,
        username: wdUser,
        autoSync: nextAuto,
      },
      wdPass
    )
  }

  const exportBackup = async () => {
    try {
      const json = appStore.exportBackupJson()
      await DocumentPicker.exportFiles({
        files: [
          {
            data: Data.fromString(json)!,
            name: `guoapp-backup-${new Date().toISOString().slice(0, 10)}.json`,
          },
        ],
      })
    } catch (err) {
      await Dialog.alert({
        title: "导出失败",
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const importBackup = async () => {
    try {
      const files = await DocumentPicker.pickFiles({
        allowsMultipleSelection: false,
        types: ["public.json"],
      })
      if (!files || files.length === 0) return
      const text = await FileManager.readAsString(files[0])
      appStore.importBackupJson(text)
      await Dialog.alert({ title: "导入成功", message: "追剧、观看记录与偏好设置已恢复。" })
    } catch (err) {
      await Dialog.alert({
        title: "导入失败",
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return (
    <List navigationTitle="设置与同步" navigationBarTitleDisplayMode="inline">
      <Section header={<Text>外观与隐私</Text>}>
        <Picker
          title="封面模糊保护"
          value={settings.coverBlurMode}
          onChanged={(v: string) => appStore.updateSettings({ coverBlurMode: v as CoverBlurMode })}
        >
          <Text tag="off">关闭</Text>
          <Text tag="adult">仅限制级站源</Text>
          <Text tag="all">全部封面</Text>
        </Picker>
        <Picker
          title="无痕浏览"
          value={settings.incognitoMode}
          onChanged={(v: string) => appStore.updateSettings({ incognitoMode: v as IncognitoMode })}
        >
          <Text tag="off">关闭</Text>
          <Text tag="adult">仅限制级站源</Text>
          <Text tag="all">全部站源</Text>
        </Picker>
        <Text font={11} foregroundStyle="tertiaryLabel">
          开启后命中的站源不写入观看记录与搜索历史，也不清除追剧更新标记。
        </Text>
      </Section>

      <Section header={<Text>顶栏与底栏外观</Text>}>
        <Picker
          title="追剧/历史顶栏样式"
          value={settings.topBarStyle || "frosted"}
          onChanged={(v: string) => appStore.updateSettings({ topBarStyle: v as TopBarStyle })}
        >
          <Text tag="default">默认</Text>
          <Text tag="frosted">渐变磨砂</Text>
        </Picker>
        <Picker
          title="顶栏不透明度"
          value={String(settings.topBarOpacity ?? 0.85)}
          onChanged={(v: string) => appStore.updateSettings({ topBarOpacity: Number(v) })}
        >
          {[0.6, 0.75, 0.85, 1].map((value) => (
            <Text key={value} tag={String(value)}>
              {`${Math.round(value * 100)}%`}
            </Text>
          ))}
        </Picker>
        <Picker
          title="底栏样式"
          value={settings.dockStyle || "traditional"}
          onChanged={(v: string) => appStore.updateSettings({ dockStyle: v as DockStyle })}
        >
          <Text tag="traditional">传统底栏</Text>
          <Text tag="floating">悬浮底栏</Text>
        </Picker>
        <Picker
          title="悬浮底栏材质"
          value={settings.dockMaterial || "frosted"}
          onChanged={(v: string) => appStore.updateSettings({ dockMaterial: v as DockMaterial })}
        >
          <Text tag="default">默认</Text>
          <Text tag="frosted">磨砂半透明</Text>
          <Text tag="glass">液态玻璃（iOS 26+）</Text>
        </Picker>
        <Picker
          title="悬浮底栏不透明度"
          value={String(settings.dockOpacity ?? 0.85)}
          onChanged={(v: string) => appStore.updateSettings({ dockOpacity: Number(v) })}
        >
          {[0.6, 0.75, 0.85, 1].map((value) => (
            <Text key={value} tag={String(value)}>
              {`${Math.round(value * 100)}%`}
            </Text>
          ))}
        </Picker>
        <Toggle
          title="悬浮底栏自动收起"
          value={settings.dockAutoCollapse !== false}
          onChanged={(v) => appStore.updateSettings({ dockAutoCollapse: v })}
        />
        <Text font={11} foregroundStyle="tertiaryLabel">
          悬浮底栏使用系统材质与动效；液态玻璃在 iOS 26 以下自动回退为磨砂。
        </Text>
      </Section>

      <Section header={<Text>播放设置</Text>}>
        <Picker
          title="视频解码引擎"
          value={settings.playerDecodeMode}
          onChanged={(v: string) => appStore.updateSettings({ playerDecodeMode: v as PlayerDecodeMode })}
        >
          <Text tag="hardware4k">优先硬解 4K（HLS 用系统）</Text>
          <Text tag="auto">智能自动 (Auto)</Text>
          <Text tag="system">系统原生 (System，失败回退)</Text>
        </Picker>
        <Text font={11} foregroundStyle="tertiaryLabel">
          HLS 流始终使用系统/自动后端（保留硬件解码且拖动更快）；在线 MP4/MOV 优先系统播放，失败自动回退原生。
        </Text>
        <Toggle
          title="播放器手势控制"
          value={settings.playerGestures === true}
          onChanged={(v) => appStore.updateSettings({ playerGestures: v })}
        />
        <Text font={11} foregroundStyle="tertiaryLabel">
          开启后支持双击快进快退、滑动跳转/亮度音量/长按 2 倍速；关闭后仍可点按画面显示控制层，避免与进度条/菜单抢手势。
        </Text>
        <Picker
          title="默认倍速"
          value={settings.defaultPlaybackRate}
          onChanged={(v: number) => appStore.updateSettings({ defaultPlaybackRate: Number(v) })}
        >
          {RATES.map((r) => (
            <Text key={r} tag={r}>
              {`${r}x`}
            </Text>
          ))}
        </Picker>
        <Toggle
          title="自动连播下一集"
          value={settings.autoNextEpisode}
          onChanged={(v) => appStore.updateSettings({ autoNextEpisode: v })}
        />
        <Toggle
          title="过滤 HLS 插播广告"
          value={settings.filterHlsAds}
          onChanged={(v) => appStore.updateSettings({ filterHlsAds: v })}
        />
        <Picker
          title="跳过片头"
          value={String(settings.skipIntroSec || 0)}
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
          value={String(settings.skipOutroSec || 0)}
          onChanged={(v: string) => appStore.updateSettings({ skipOutroSec: Number(v) })}
        >
          {SKIP_PRESETS.map((value) => (
            <Text key={value} tag={String(value)}>
              {value === 0 ? "关闭" : `${value} 秒`}
            </Text>
          ))}
        </Picker>
        <Toggle
          title="后台音频播放"
          value={settings.backgroundAudio}
          onChanged={(v) => appStore.updateSettings({ backgroundAudio: v })}
        />
        <Toggle
          title="单集循环"
          value={settings.loopSingle}
          onChanged={(v) => appStore.updateSettings({ loopSingle: v })}
        />
      </Section>

      <DanmakuSettingsSection />

      <Section
        header={<Text>WebDAV 云同步（密码存 Keychain）</Text>}
        footer={<Text>本版备份为压缩格式（Apple 压缩，自动兼容旧版明文 JSON），旧版本客户端可能无法读取压缩后的云端备份；WebDAV 密码隔离保存于系统 Keychain。自动同步按追剧/历史/搜索/按剧跳过合并，冲突时重拉合并一次。</Text>}
      >
        <TextField
          title="服务器地址"
          prompt="https://dav.jianguoyun.com/dav/"
          value={wdUrl}
          onChanged={setWdUrl}
          keyboardType="URL"
          textInputAutocapitalization="never"
          autocorrectionDisabled
        />
        <TextField
          title="远程目录"
          prompt="guoapp"
          value={wdDir}
          onChanged={setWdDir}
          textInputAutocapitalization="never"
          autocorrectionDisabled
        />
        <TextField
          title="用户名"
          prompt="选填"
          value={wdUser}
          onChanged={setWdUser}
          textInputAutocapitalization="never"
          autocorrectionDisabled
        />
        <SecureField
          title="密码 / 应用密码"
          prompt="安全保存在 Keychain"
          value={wdPass}
          onChanged={setWdPass}
        />
        <Toggle
          title="追剧/记录变更自动上传"
          value={wdAutoSync}
          onChanged={(v) => {
            setWdAutoSync(v)
            saveWebDav(v)
          }}
        />
        <HStack spacing={10}>
          <Button
            title="保存并测试"
            buttonStyle="bordered"
            disabled={wdBusy}
            action={async () => {
              saveWebDav()
              setWdBusy(true)
              try {
                await appStore.testWebDav()
                await Dialog.alert({ title: "连接成功", message: "WebDAV 服务器验证通过。" })
              } catch (err) {
                await Dialog.alert({
                  title: "连接失败",
                  message: err instanceof Error ? err.message : String(err),
                })
              } finally {
                setWdBusy(false)
              }
            }}
          />
          <Spacer />
          <Button
            title="上传"
            buttonStyle="bordered"
            disabled={wdBusy}
            action={async () => {
              saveWebDav()
              setWdBusy(true)
              try {
                await appStore.syncWebDavUpload()
                await Dialog.alert({ title: "上传成功", message: "已上传至 WebDAV。" })
              } catch (err) {
                await Dialog.alert({
                  title: "上传失败",
                  message: err instanceof Error ? err.message : String(err),
                })
              } finally {
                setWdBusy(false)
              }
            }}
          />
          <Button
            title="恢复"
            buttonStyle="bordered"
            disabled={wdBusy}
            action={async () => {
              saveWebDav()
              setWdBusy(true)
              try {
                await appStore.syncWebDavDownload()
                await Dialog.alert({ title: "恢复成功", message: "已从 WebDAV 恢复数据。" })
              } catch (err) {
                await Dialog.alert({
                  title: "恢复失败",
                  message: err instanceof Error ? err.message : String(err),
                })
              } finally {
                setWdBusy(false)
              }
            }}
          />
        </HStack>
      </Section>

      <Section header={<Text>本地 JSON 备份（不含密码）</Text>}>
        <Button title="导出备份文件" systemImage="square.and.arrow.up" action={() => void exportBackup()} />
        <Button title="从备份文件恢复" systemImage="square.and.arrow.down" action={() => void importBackup()} />
      </Section>

      <Section
        header={
          <HStack>
            <Text>{`诊断日志 (${diagnostics.length})`}</Text>
            <Spacer />
            {diagnostics.length > 0 ? (
              <Button title="清空" controlSize="small" action={() => appStore.clearDiagnostics()} />
            ) : null}
          </HStack>
        }
      >
        {diagnostics.length === 0 ? (
          <Text font={12} foregroundStyle="secondaryLabel">
            暂无诊断记录
          </Text>
        ) : (
          diagnostics.slice(0, 30).map((d) => (
            <VStack key={d.id} alignment="leading" spacing={2}>
              <Text font={11} foregroundStyle={d.level === "error" ? "systemRed" : "secondaryLabel"}>
                {`[${d.level.toUpperCase()}] ${d.source} · ${new Date(d.time).toLocaleTimeString()}`}
              </Text>
              <Text font={12}>{d.message}</Text>
            </VStack>
          ))
        )}
      </Section>
    </List>
  )
}
