import {
  Button,
  Device,
  HStack,
  Image,
  List,
  Navigation,
  NavigationStack,
  Section,
  Spacer,
  Tab,
  TabView,
  Text,
  VStack,
  modifiers,
  useEffect,
  useRef,
  useState,
} from "scripting"
import { appStore } from "../core/store"
import type { AppSettings } from "../core/types"
import { ExploreView } from "./ExploreView"
import { FollowView } from "./FollowView"
import { MineView } from "./MineView"

const TERMS_VERSION = 1

const DOCK_ITEMS = [
  { title: "发现", systemImage: "sparkles", value: 0 },
  { title: "追剧", systemImage: "heart.fill", value: 1 },
  { title: "我的", systemImage: "person.fill", value: 2 },
]

function isIOS26OrLater(): boolean {
  const major = parseInt(String(Device.systemVersion || "0").split(".")[0], 10)
  return Number.isFinite(major) && major >= 26
}

function CustomDock({
  tabIndex,
  onSelect,
  settings,
}: {
  tabIndex: number
  onSelect: (index: number) => void
  settings: AppSettings
}) {
  const material = settings.dockMaterial || "frosted"
  const opacity = Math.min(1, Math.max(0.4, settings.dockOpacity ?? 0.85))
  const glassAvailable = isIOS26OrLater()
  const useGlass = material === "glass" && glassAvailable
  const useFrosted = material === "frosted" || (material === "glass" && !glassAvailable)

  const rows = DOCK_ITEMS.map((item) => {
    const selected = tabIndex === item.value
    return (
      <Button key={item.value} buttonStyle="plain" action={() => onSelect(item.value)}>
        <VStack spacing={3} frame={{ maxWidth: "infinity" }} padding={{ vertical: 4 }}>
          <Image
            systemName={item.systemImage}
            font={18}
            foregroundStyle={selected ? "systemBlue" : "secondaryLabel"}
          />
          <Text font={10} bold={selected} foregroundStyle={selected ? "systemBlue" : "secondaryLabel"}>
            {item.title}
          </Text>
        </VStack>
      </Button>
    )
  })

  if (useGlass) {
    return (
      <HStack
        spacing={4}
        padding={{ horizontal: 8, vertical: 6 }}
        glassEffect={{ glass: UIGlass.regular().interactive(), shape: "capsule" }}
      >
        {rows}
      </HStack>
    )
  }

  if (useFrosted) {
    return (
      <HStack
        spacing={4}
        padding={{ horizontal: 8, vertical: 6 }}
        modifiers={modifiers()
          .background({ color: "systemBackground", opacity: 1 - opacity })
          .background({ style: "ultraThinMaterial", shape: "capsule" })
          .clipShape("capsule")}
      >
        {rows}
      </HStack>
    )
  }

  return (
    <HStack
      spacing={4}
      padding={{ horizontal: 8, vertical: 6 }}
      background={{ style: { color: "systemBackground", opacity }, shape: "capsule" }}
      clipShape="capsule"
    >
      {rows}
    </HStack>
  )
}

export function AppRoot() {
  const dismiss = Navigation.useDismiss()
  const [accepted, setAccepted] = useState(
    () => appStore.settings.termsAcceptedVersion >= TERMS_VERSION
  )
  const [tabIndex, setTabIndex] = useState(0)
  const [settings, setSettings] = useState<AppSettings>(appStore.settings)
  const [dockCollapsed, setDockCollapsed] = useState(false)
  const collapsedRef = useRef(false)

  useEffect(() => {
    return appStore.subscribe(() => {
      setSettings(appStore.settings)
      setAccepted(appStore.settings.termsAcceptedVersion >= TERMS_VERSION)
    })
  }, [])

  if (!accepted) {
    return (
      <NavigationStack>
        <List
          navigationTitle="使用须知"
          navigationBarTitleDisplayMode="inline"
          toolbar={{
            cancellationAction: <Button title="退出" action={() => dismiss()} />,
          }}
        >
          <Section header={<Text>免责声明与隐私说明</Text>}>
            <Text font={13} lineSpacing={4}>
              1. 本脚本为基于 Xanerix/guoapp 审计后迁移的 Scripting 开源框架，仅用于个人学习与技术研究，不存储、不分发任何影视内容。
            </Text>
            <Text font={13} lineSpacing={4}>
              2. 除内置演示模块外，站源模块均由用户自行在「站源模块」中安装，请仅安装可信来源模块。
            </Text>
            <Text font={13} lineSpacing={4}>
              3. 追剧、观看记录保存在本地，WebDAV 凭据加密保存于系统 Keychain；本版不包含任何遥测统计上报。
            </Text>
          </Section>
          <Section>
            <HStack>
              <Spacer />
              <Button
                title="同意并进入小果影视"
                buttonStyle="borderedProminent"
                action={() => {
                  appStore.updateSettings({ termsAcceptedVersion: TERMS_VERSION })
                  setAccepted(true)
                }}
              />
              <Spacer />
            </HStack>
          </Section>
        </List>
      </NavigationStack>
    )
  }

  const useCustomDock = settings.dockStyle === "floating"
  const autoCollapse = useCustomDock && settings.dockAutoCollapse !== false

  const selectTab = (index: number) => {
    if (index === tabIndex) return
    collapsedRef.current = false
    setDockCollapsed(false)
    void withAnimation(Animation.spring({ response: 0.28, dampingFraction: 0.86 }), () => {
      setTabIndex(index)
    })
  }

  const dockContent =
    useCustomDock && !dockCollapsed ? (
      <VStack alignment="center" padding={{ horizontal: 16, bottom: 6 }}>
        <CustomDock tabIndex={tabIndex} onSelect={selectTab} settings={settings} />
      </VStack>
    ) : (
      <VStack />
    )

  return (
    <TabView
      tabIndex={tabIndex}
      onTabIndexChanged={(value) => {
        collapsedRef.current = false
        setDockCollapsed(false)
        setTabIndex(value)
      }}
      tabBarVisibility={useCustomDock ? "hidden" : "visible"}
      safeAreaInset={useCustomDock ? { bottom: { alignment: "center", spacing: 0, content: dockContent } } : undefined}
      onScrollGeometryChange={
        autoCollapse
          ? {
              of: "geometry",
              onChanged: (oldValue, newValue) => {
                const oldY = oldValue?.contentOffset?.y ?? 0
                const newY = newValue?.contentOffset?.y ?? 0
                const dy = newY - oldY
                if (Math.abs(dy) < 1) return
                if (newY <= 8) {
                  if (collapsedRef.current) {
                    collapsedRef.current = false
                    setDockCollapsed(false)
                  }
                  return
                }
                if (dy > 0 && newY > 48 && !collapsedRef.current) {
                  collapsedRef.current = true
                  setDockCollapsed(true)
                } else if (dy < 0 && collapsedRef.current) {
                  collapsedRef.current = false
                  setDockCollapsed(false)
                }
              },
            }
          : undefined
      }
    >
      <Tab title="发现" systemImage="sparkles" value={0}>
        <ExploreView />
      </Tab>
      <Tab title="追剧" systemImage="heart.fill" value={1}>
        <FollowView />
      </Tab>
      <Tab title="我的" systemImage="person.fill" value={2}>
        <MineView />
      </Tab>
    </TabView>
  )
}
