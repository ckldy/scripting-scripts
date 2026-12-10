import {
  Button,
  HStack,
  List,
  Picker,
  ProgressView,
  Section,
  Spacer,
  Text,
  TextField,
  Toggle,
  VStack,
  useEffect,
  useState,
} from "scripting"
import { moduleManager } from "../core/moduleManager"
import { appStore } from "../core/store"
import { describeDynamicHostPolicy, isDynamicHostWarning } from "../core/dynamicHosts"
import type { InstalledModuleInfo, ModuleIndexEntry } from "../core/types"
import { presentAccountLogin } from "./AccountLoginView"

export function ModulesView() {
  const [tab, setTab] = useState<"installed" | "store" | "manual">("installed")
  const [installed, setInstalled] = useState<InstalledModuleInfo[]>(() => moduleManager.listModules())
  const [storeItems, setStoreItems] = useState<ModuleIndexEntry[]>([])
  const [mirrorIdx, setMirrorIdx] = useState(0)
  const [loadingStore, setLoadingStore] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [manualUrl, setManualUrl] = useState("")
  const [showAdult, setShowAdult] = useState(appStore.settings.showAdultModulesInStore)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)

  const refreshInstalled = () => {
    setInstalled(moduleManager.listModules())
  }

  useEffect(() => {
    refreshInstalled()
    return appStore.subscribe(() => {
      setShowAdult(appStore.settings.showAdultModulesInStore)
      refreshInstalled()
    })
  }, [])

  const loadStore = async () => {
    setLoadingStore(true)
    setStatusMsg(null)
    try {
      const res = await moduleManager.fetchOnlineIndex()
      setStoreItems(res.items)
      setMirrorIdx(res.mirrorIndex)
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err))
    } finally {
      setLoadingStore(false)
    }
  }

  useEffect(() => {
    if (tab === "store" && storeItems.length === 0 && !loadingStore) {
      void loadStore()
    }
  }, [tab])

  const installStoreEntry = async (entry: ModuleIndexEntry) => {
    setBusyId(entry.id)
    setStatusMsg(null)
    try {
      const mod = await moduleManager.installFromStore(entry, mirrorIdx)
      appStore.setActiveSource(mod.id)
      refreshInstalled()
      await Dialog.alert({
        title: "安装成功",
        message: `模块「${mod.manifest.name}」v${mod.manifest.version}（接口 v${mod.manifest.api}）已安装并经过 SHA-256 校验。\n允许访问域名：\n${mod.manifest.hosts.join(", ") || "无外部网络"}${mod.manifest.dynamicHosts ? `\n动态域名：${describeDynamicHostPolicy(mod.manifest)}` : ""}`,
      })
    } catch (err) {
      await Dialog.alert({
        title: "安装失败",
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setBusyId(null)
    }
  }

  const pickLocalZip = async () => {
    try {
      const files = await DocumentPicker.pickFiles({
        allowsMultipleSelection: false,
        types: ["public.zip-archive"],
      })
      if (!files || files.length === 0) return
      setBusyId("__local__")
      const mod = await moduleManager.installFromZipFile(files[0])
      appStore.setActiveSource(mod.id)
      refreshInstalled()
      await Dialog.alert({
        title: "安装成功",
        message: `已安装模块「${mod.manifest.name}」v${mod.manifest.version}\n允许域名：${mod.manifest.hosts.join(", ") || "无"}`,
      })
    } catch (err) {
      await Dialog.alert({
        title: "安装失败",
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setBusyId(null)
    }
  }

  const installFromUrl = async () => {
    const trimmed = manualUrl.trim()
    if (!trimmed) return
    const ok = await Dialog.confirm({
      title: "安全提示",
      message: `即将从外部 HTTPS 地址下载并安装未收录模块：\n${trimmed}\n请确认该来源可信。`,
      confirmLabel: "继续安装",
      cancelLabel: "取消",
    })
    if (!ok) return
    setBusyId("__url__")
    try {
      const mod = await moduleManager.installFromZipUrl(trimmed)
      setManualUrl("")
      appStore.setActiveSource(mod.id)
      refreshInstalled()
      await Dialog.alert({
        title: "安装成功",
        message: `已安装模块「${mod.manifest.name}」v${mod.manifest.version}`,
      })
    } catch (err) {
      await Dialog.alert({
        title: "安装失败",
        message: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setBusyId(null)
    }
  }

  const installedMap = new Map(installed.map((m) => [m.id, m]))
  const visibleStore = storeItems.filter((item) => showAdult || !item.adult)

  return (
    <List
      navigationTitle="站源模块"
      navigationBarTitleDisplayMode="inline"
      toolbar={{
        topBarTrailing:
          tab === "store" ? (
            <Button
              title="刷新仓库"
              systemImage="arrow.clockwise"
              disabled={loadingStore}
              action={() => void loadStore()}
            />
          ) : undefined,
      }}
    >
      <Section>
        <Picker title="视图" value={tab} onChanged={(v: string) => setTab(v as typeof tab)} pickerStyle="segmented">
          <Text tag="installed">已安装</Text>
          <Text tag="store">在线仓库</Text>
          <Text tag="manual">手动安装</Text>
        </Picker>
      </Section>

      {statusMsg ? (
        <Section>
          <Text font={13} foregroundStyle="systemOrange">
            {statusMsg}
          </Text>
        </Section>
      ) : null}

      {tab === "installed" ? (
        <Section header={<Text>{`已安装模块 (${installed.length})`}</Text>}>
          {installed.map((mod) => (
            <VStack key={mod.id} alignment="leading" spacing={6} padding={{ vertical: 4 }}>
              <HStack>
                <VStack alignment="leading" spacing={2}>
                  <Text font={15} bold>
                    {`${mod.manifest.name} (v${mod.manifest.version})`}
                  </Text>
                  <Text font={12} foregroundStyle="secondaryLabel">
                    {`标识: ${mod.id} · 接口 v${mod.manifest.api}${mod.manifest.adult ? " · 限制级" : ""}`}
                  </Text>
                </VStack>
                <Spacer />
                <Toggle
                  value={mod.enabled}
                  onChanged={async (val) => {
                    await moduleManager.setEnabled(mod.id, val)
                    refreshInstalled()
                  }}
                />
              </HStack>
              {mod.manifest.description ? (
                <Text font={12} foregroundStyle="secondaryLabel">
                  {mod.manifest.description}
                </Text>
              ) : null}
              <Text font={11} foregroundStyle="tertiaryLabel">
                {`允许域名: ${mod.manifest.hosts.length > 0 ? mod.manifest.hosts.join(", ") : "无网络权限"}`}
              </Text>
              {mod.manifest.dynamicHosts ? (
                <Text font={11} foregroundStyle={isDynamicHostWarning(mod.manifest) ? "systemOrange" : "tertiaryLabel"}>
                  {describeDynamicHostPolicy(mod.manifest)}
                </Text>
              ) : null}
              {mod.manifest.dynamicHosts ? (
                <Text font={11} foregroundStyle="tertiaryLabel">
                  {`当前动态域名: ${(() => {
                    const active = moduleManager.activeDynamicHosts(mod.id)
                    return active.length > 0 ? active.join(", ") : "尚未获取"
                  })()}`}
                </Text>
              ) : null}
              {mod.error ? (
                <Text font={12} foregroundStyle="systemRed">
                  {mod.error}
                </Text>
              ) : null}
              <HStack spacing={12}>
                <Button
                  title="设为当前站源"
                  controlSize="small"
                  buttonStyle="bordered"
                  disabled={!mod.enabled || !!mod.error}
                  action={() => {
                    appStore.setActiveSource(mod.id)
                  }}
                />
                {moduleManager.hasCapability(mod.id, "account") ? (
                  <Button
                    title="账号登录"
                    controlSize="small"
                    buttonStyle="bordered"
                    disabled={!mod.enabled || !!mod.error}
                    action={async () => {
                      await presentAccountLogin(mod.id, mod.manifest.name)
                      refreshInstalled()
                    }}
                  />
                ) : null}
                <Button
                  title="卸载"
                  controlSize="small"
                  role="destructive"
                  action={async () => {
                    const ok = await Dialog.confirm({
                      title: "卸载模块",
                      message: `确定卸载「${mod.manifest.name}」吗？追剧和观看记录会保留。`,
                      confirmLabel: "卸载",
                      cancelLabel: "取消",
                    })
                    if (ok) {
                      await moduleManager.uninstall(mod.id)
                      refreshInstalled()
                    }
                  }}
                />
              </HStack>
            </VStack>
          ))}
        </Section>
      ) : null}

      {tab === "store" ? (
        <>
          <Section>
            <Toggle
              title="显示限制级 (18+) 模块"
              value={showAdult}
              onChanged={(v) => {
                appStore.updateSettings({ showAdultModulesInStore: v })
              }}
            />
          </Section>

          <Section header={<Text>{`在线模块商店 (${visibleStore.length})`}</Text>}>
            {loadingStore ? (
              <HStack spacing={8}>
                <ProgressView />
                <Text font={13} foregroundStyle="secondaryLabel">
                  正在拉取 guoapp-modules 索引…
                </Text>
              </HStack>
            ) : (
              visibleStore.map((entry) => {
                const current = installedMap.get(entry.id)
                const isUpToDate = current && current.manifest.version === entry.version
                return (
                  <HStack key={entry.id} spacing={12}>
                    <VStack alignment="leading" spacing={3}>
                      <Text font={15} bold>
                        {`${entry.name} (${entry.version})`}
                      </Text>
                      <Text font={12} foregroundStyle="secondaryLabel" lineLimit={2}>
                        {entry.description}
                      </Text>
                      <Text font={11} foregroundStyle="tertiaryLabel">
                        {`${entry.repo} · 接口 v${entry.api}${entry.adult ? " · 限制级" : ""}`}
                      </Text>
                    </VStack>
                    <Spacer />
                    {busyId === entry.id ? (
                      <ProgressView />
                    ) : (
                      <Button
                        title={current ? (isUpToDate ? "重装" : "更新") : "安装"}
                        buttonStyle={isUpToDate ? "bordered" : "borderedProminent"}
                        controlSize="small"
                        disabled={busyId !== null}
                        action={() => void installStoreEntry(entry)}
                      />
                    )}
                  </HStack>
                )
              })
            )}
          </Section>
        </>
      ) : null}

      {tab === "manual" ? (
        <>
          <Section
            header={<Text>本地 .zip 安装</Text>}
            footer={<Text>使用系统 Archive.extractZip 安全解压，限制 8MB 且拦截路径遍历。</Text>}
          >
            <Button
              title={busyId === "__local__" ? "正在导入…" : "选择本地 .zip 模块包"}
              systemImage="doc.zipper"
              disabled={busyId !== null}
              action={() => void pickLocalZip()}
            />
          </Section>

          <Section
            header={<Text>从 HTTPS 地址安装</Text>}
            footer={<Text>出于安全审计加固策略，仅支持 HTTPS 远程地址且自动校验大小与清单。</Text>}
          >
            <TextField
              title="模块包地址"
              prompt="https://example.com/module.zip"
              value={manualUrl}
              onChanged={setManualUrl}
              keyboardType="URL"
              textInputAutocapitalization="never"
              autocorrectionDisabled
            />
            <Button
              title={busyId === "__url__" ? "正在下载安装…" : "下载并安装"}
              buttonStyle="borderedProminent"
              disabled={!manualUrl.trim() || busyId !== null}
              action={() => void installFromUrl()}
            />
          </Section>
        </>
      ) : null}
    </List>
  )
}
