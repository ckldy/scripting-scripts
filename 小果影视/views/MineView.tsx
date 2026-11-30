import {
  HStack,
  Image,
  List,
  NavigationLink,
  NavigationStack,
  Section,
  Spacer,
  Text,
  VStack,
  useEffect,
  useState,
} from "scripting"
import { moduleManager } from "../core/moduleManager"
import { appStore } from "../core/store"
import { displayTitle } from "../core/types"
import { DetailView } from "./DetailView"
import { HistoryView } from "./HistoryView"
import { ModulesView } from "./ModulesView"
import { SettingsView } from "./SettingsView"

export function MineView() {
  const [followCount, setFollowCount] = useState(appStore.follows.length)
  const [history, setHistory] = useState(appStore.history)
  const [moduleCount, setModuleCount] = useState(moduleManager.listEnabledModules().length)
  const [activeId, setActiveId] = useState(appStore.settings.activeSourceId)

  useEffect(() => {
    return appStore.subscribe(() => {
      setFollowCount(appStore.follows.length)
      setHistory(appStore.history)
      setModuleCount(moduleManager.listEnabledModules().length)
      setActiveId(appStore.settings.activeSourceId)
    })
  }, [])

  const activeMod = moduleManager.getModule(activeId)
  const recent = history.slice(0, 3)

  return (
    <NavigationStack>
      <List navigationTitle="我的" navigationBarTitleDisplayMode="inline">
        <Section>
          <HStack spacing={12} padding={{ vertical: 4 }}>
            <Image systemName="play.tv.fill" font={30} foregroundStyle="systemRed" />
            <VStack alignment="leading" spacing={3}>
              <Text font={17} bold>
                小果影视 (Scripting 版)
              </Text>
              <Text font={12} foregroundStyle="secondaryLabel">
                {`当前站源: ${activeMod?.manifest.name || "未选择"} · 已启用 ${moduleCount} 个模块 · 追剧 ${followCount}`}
              </Text>
            </VStack>
          </HStack>
        </Section>

        <Section header={<Text>管理</Text>}>
          <NavigationLink destination={<ModulesView />}>
            <HStack spacing={10}>
              <Image systemName="puzzlepiece.extension.fill" foregroundStyle="systemBlue" />
              <Text>站源模块与商店</Text>
              <Spacer />
              <Text font={13} foregroundStyle="secondaryLabel">
                {`${moduleCount} 个可用`}
              </Text>
            </HStack>
          </NavigationLink>

          <NavigationLink destination={<HistoryView />}>
            <HStack spacing={10}>
              <Image systemName="clock.fill" foregroundStyle="systemOrange" />
              <Text>观看记录</Text>
              <Spacer />
              <Text font={13} foregroundStyle="secondaryLabel">
                {`${history.length} 条`}
              </Text>
            </HStack>
          </NavigationLink>

          <NavigationLink destination={<SettingsView />}>
            <HStack spacing={10}>
              <Image systemName="gearshape.fill" foregroundStyle="secondaryLabel" />
              <Text>设置、WebDAV 与备份</Text>
            </HStack>
          </NavigationLink>
        </Section>

        {recent.length > 0 ? (
          <Section header={<Text>最近观看</Text>}>
            {recent.map((entry) => (
              <NavigationLink key={entry.drama.id} destination={<DetailView initialDrama={entry.drama} />}>
                <HStack>
                  <VStack alignment="leading" spacing={2}>
                    <Text font={14} lineLimit={1}>
                      {displayTitle(entry.drama)}
                    </Text>
                    <Text font={12} foregroundStyle="secondaryLabel">
                      {entry.chapterTitle}
                    </Text>
                  </VStack>
                  <Spacer />
                </HStack>
              </NavigationLink>
            ))}
          </Section>
        ) : null}

        <Section header={<Text>关于与安全加固</Text>}>
          <VStack alignment="leading" spacing={4} padding={{ vertical: 2 }}>
            <Text font={12} foregroundStyle="secondaryLabel">
              基于 Xanerix/guoapp 开源架构审计重构：
            </Text>
            <Text font={11} foregroundStyle="tertiaryLabel">
              • 站源模块隔离执行并强制校验 hosts 白名单与重定向防 SSRF
            </Text>
            <Text font={11} foregroundStyle="tertiaryLabel">
              • 禁用内网/回环地址探测，禁止 TLS 证书绕过
            </Text>
            <Text font={11} foregroundStyle="tertiaryLabel">
              • WebDAV 凭据使用系统 Keychain 独立沙箱保存
            </Text>
            <Text font={11} foregroundStyle="tertiaryLabel">
              • 本地播放代理仅监听 127.0.0.1 回环地址并带随机 Session Token
            </Text>
          </VStack>
        </Section>
      </List>
    </NavigationStack>
  )
}
