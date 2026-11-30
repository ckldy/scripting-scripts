import {
  Button,
  HStack,
  List,
  Navigation,
  NavigationStack,
  Section,
  Spacer,
  Tab,
  TabView,
  Text,
  VStack,
  useState,
} from "scripting"
import { appStore } from "../core/store"
import { ExploreView } from "./ExploreView"
import { FollowView } from "./FollowView"
import { MineView } from "./MineView"

const TERMS_VERSION = 1

export function AppRoot() {
  const dismiss = Navigation.useDismiss()
  const [accepted, setAccepted] = useState(
    () => appStore.settings.termsAcceptedVersion >= TERMS_VERSION
  )
  const [tabIndex, setTabIndex] = useState(0)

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

  return (
    <TabView tabIndex={tabIndex} onTabIndexChanged={setTabIndex}>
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
