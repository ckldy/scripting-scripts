import {
  Button,
  GridItem,
  HStack,
  Image,
  LazyVGrid,
  Menu,
  NavigationLink,
  NavigationStack,
  ProgressView,
  ScrollView,
  Spacer,
  Text,
  VStack,
  useEffect,
  useRef,
  useState,
} from "scripting"
import { moduleManager } from "../core/moduleManager"
import { appStore } from "../core/store"
import type { Category, Drama, InstalledModuleInfo, RankingBoard, RankingItem } from "../core/types"
import { DetailView } from "./DetailView"
import { ModulesView } from "./ModulesView"
import { PosterCard } from "./PosterCard"
import { SearchView } from "./SearchView"

type ActiveTab =
  | { kind: "category"; id: string; name: string }
  | { kind: "ranking"; board: RankingBoard }

export function ExploreView() {
  const [modules, setModules] = useState<InstalledModuleInfo[]>(() => moduleManager.listEnabledModules())
  const [activeSourceId, setActiveSourceId] = useState(() => appStore.settings.activeSourceId)
  const [categories, setCategories] = useState<Category[]>([])
  const [activeTab, setActiveTab] = useState<ActiveTab>({ kind: "category", id: "", name: "全部" })
  const [dramas, setDramas] = useState<Drama[]>([])
  const [rankingItems, setRankingItems] = useState<RankingItem[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [blurMode, setBlurMode] = useState(appStore.settings.coverBlurMode)
  const [selectedDrama, setSelectedDrama] = useState<Drama | null>(null)
  const reqSeqRef = useRef(0)

  const currentMod = modules.find((m) => m.id === activeSourceId) || modules[0]

  useEffect(() => {
    return appStore.subscribe(() => {
      setModules(moduleManager.listEnabledModules())
      setActiveSourceId(appStore.settings.activeSourceId)
      setBlurMode(appStore.settings.coverBlurMode)
    })
  }, [])

  const loadCategoriesAndFirstPage = async (sourceId: string, force = false) => {
    const seq = ++reqSeqRef.current
    setLoading(true)
    setErrorMsg(null)
    setDramas([])
    setRankingItems([])
    try {
      const cats = await moduleManager.categories(sourceId, force)
      if (seq !== reqSeqRef.current) return
      setCategories(cats)
      const firstTab: ActiveTab =
        cats.length > 0
          ? { kind: "category", id: cats[0].id, name: cats[0].name }
          : { kind: "category", id: "", name: "全部" }
      setActiveTab(firstTab)
      const res = await moduleManager.catalogPage(sourceId, 1, firstTab.id)
      if (seq !== reqSeqRef.current) return
      setDramas(res.items || [])
      setPage(1)
      setHasMore(!!res.hasMore)
      if (res.warning) setErrorMsg(res.warning)
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      if (seq === reqSeqRef.current) setLoading(false)
    }
  }

  const loadTabPage = async (sourceId: string, tab: ActiveTab, targetPage: number) => {
    const seq = ++reqSeqRef.current
    setLoading(true)
    setErrorMsg(null)
    try {
      if (tab.kind === "category") {
        const res = await moduleManager.catalogPage(sourceId, targetPage, tab.id)
        if (seq !== reqSeqRef.current) return
        if (targetPage === 1) setDramas(res.items || [])
        else setDramas((prev) => [...prev, ...(res.items || [])])
        setRankingItems([])
        setHasMore(!!res.hasMore)
        if (res.warning) setErrorMsg(res.warning)
      } else {
        const res = await moduleManager.rankingPage(sourceId, tab.board.id, targetPage)
        if (seq !== reqSeqRef.current) return
        if (targetPage === 1) setRankingItems(res.items || [])
        else setRankingItems((prev) => [...prev, ...(res.items || [])])
        setDramas([])
        setHasMore(!!res.hasMore)
      }
      setPage(targetPage)
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      if (seq === reqSeqRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (currentMod) {
      if (currentMod.id !== activeSourceId) {
        appStore.setActiveSource(currentMod.id)
      }
      void loadCategoriesAndFirstPage(currentMod.id)
    }
  }, [currentMod?.id])

  const columns: GridItem[] = [
    { size: { type: "adaptive", min: 104, max: 164 }, spacing: 12, alignment: "top" },
  ]

  const blurred =
    blurMode === "all" || (blurMode === "adult" && !!currentMod?.manifest.adult)
  const rankings = currentMod?.manifest.rankings || []
  const canSearch = currentMod ? moduleManager.hasCapability(currentMod.id, "search") : false

  return (
    <NavigationStack>
      <ScrollView
        navigationTitle={currentMod ? currentMod.manifest.name : "小果影视"}
        navigationBarTitleDisplayMode="inline"
        navigationDestination={{
          isPresented: selectedDrama !== null,
          onChanged: (presented) => {
            if (!presented) setSelectedDrama(null)
          },
          content: selectedDrama ? <DetailView initialDrama={selectedDrama} /> : <VStack />,
        }}
        refreshable={async () => {
          if (currentMod) await loadTabPage(currentMod.id, activeTab, 1)
        }}
        toolbar={{
          topBarLeading: (
            <Menu title={currentMod ? currentMod.manifest.name : "选择站源"} systemImage="square.stack.3d.up">
              {modules.map((m) => (
                <Button
                  key={m.id}
                  title={m.id === currentMod?.id ? `✓ ${m.manifest.name}` : m.manifest.name}
                  action={() => {
                    appStore.setActiveSource(m.id)
                  }}
                />
              ))}
              <NavigationLink destination={<ModulesView />}>
                <Text>管理站源模块</Text>
              </NavigationLink>
            </Menu>
          ),
          topBarTrailing: (
            <HStack spacing={12}>
              {currentMod && canSearch ? (
                <NavigationLink destination={<SearchView sourceId={currentMod.id} />}>
                  <Image systemName="magnifyingglass" />
                </NavigationLink>
              ) : null}
              <Button
                title="刷新"
                systemImage="arrow.clockwise"
                action={() => {
                  if (currentMod) void loadCategoriesAndFirstPage(currentMod.id, true)
                }}
              />
            </HStack>
          ),
        }}
      >
        {!currentMod ? (
          <VStack spacing={14} padding={32}>
            <Image systemName="puzzlepiece.extension" font={40} foregroundStyle="secondaryLabel" />
            <Text font={16} bold>
              还没有可用的站源模块
            </Text>
            <Text font={13} foregroundStyle="secondaryLabel" multilineTextAlignment="center">
              前往站源模块中心安装在线仓库模块或本地 .zip 模块。
            </Text>
            <NavigationLink destination={<ModulesView />}>
              <Text foregroundStyle="systemBlue" bold>
                打开站源模块管理
              </Text>
            </NavigationLink>
          </VStack>
        ) : (
          <VStack alignment="leading" spacing={14} padding={16}>
            {appStore.incognitoActive() ? (
              <HStack
                spacing={8}
                padding={{ horizontal: 10, vertical: 8 }}
                background={{ style: "secondarySystemFill", shape: { type: "rect", cornerRadius: 8 } }}
              >
                <Image systemName="eyeglasses" font={13} foregroundStyle="systemOrange" />
                <Text font={12} foregroundStyle="secondaryLabel">
                  {appStore.isIncognito(currentMod.id)
                    ? "无痕浏览已生效：不记录观看记录与搜索历史"
                    : "无痕浏览已开启（仅限制级）：当前站源不在拦截范围"}
                </Text>
              </HStack>
            ) : null}
            {categories.length > 0 || rankings.length > 0 ? (
              <ScrollView axes="horizontal" scrollIndicator="hidden">
                <HStack spacing={8}>
                  {categories.map((cat) => {
                    const isSelected = activeTab.kind === "category" && activeTab.id === cat.id
                    return (
                      <Button
                        key={`cat_${cat.id}`}
                        title={cat.name}
                        buttonStyle={isSelected ? "borderedProminent" : "bordered"}
                        controlSize="small"
                        action={() => {
                          const next: ActiveTab = { kind: "category", id: cat.id, name: cat.name }
                          setActiveTab(next)
                          void loadTabPage(currentMod.id, next, 1)
                        }}
                      />
                    )
                  })}
                  {moduleManager.hasCapability(currentMod.id, "rankings")
                    ? rankings.map((board) => {
                        const isSelected = activeTab.kind === "ranking" && activeTab.board.id === board.id
                        return (
                          <Button
                            key={`rank_${board.id}`}
                            title={board.name}
                            buttonStyle={isSelected ? "borderedProminent" : "bordered"}
                            controlSize="small"
                            action={() => {
                              const next: ActiveTab = { kind: "ranking", board }
                              setActiveTab(next)
                              void loadTabPage(currentMod.id, next, 1)
                            }}
                          />
                        )
                      })
                    : null}
                </HStack>
              </ScrollView>
            ) : null}

            {errorMsg ? (
              <VStack alignment="leading" spacing={8} padding={10} background={{ style: "secondarySystemBackground", shape: { type: "rect", cornerRadius: 8 } }}>
                <Text font={13} foregroundStyle="systemOrange">
                  {errorMsg}
                </Text>
                <Button
                  title="重新加载"
                  buttonStyle="bordered"
                  controlSize="small"
                  action={() => void loadCategoriesAndFirstPage(currentMod.id, true)}
                />
              </VStack>
            ) : null}

            {loading && dramas.length === 0 && rankingItems.length === 0 ? (
              <HStack spacing={8} padding={{ vertical: 24 }}>
                <ProgressView />
                <Text font={13} foregroundStyle="secondaryLabel">
                  正在加载目录…
                </Text>
              </HStack>
            ) : null}

            {rankingItems.length > 0 ? (
              <LazyVGrid columns={columns} spacing={14} alignment="leading">
                {rankingItems.map((entry) => (
                  <Button
                    key={`${entry.rank}_${entry.drama.id}`}
                    buttonStyle="plain"
                    action={() => setSelectedDrama(entry.drama)}
                  >
                    <PosterCard
                      drama={entry.drama}
                      blurred={blurred}
                      rank={entry.rank}
                      badgeText={entry.metric}
                    />
                  </Button>
                ))}
              </LazyVGrid>
            ) : dramas.length > 0 ? (
              <LazyVGrid columns={columns} spacing={14} alignment="leading">
                {dramas.map((item) => (
                  <Button
                    key={item.id}
                    buttonStyle="plain"
                    action={() => setSelectedDrama(item)}
                  >
                    <PosterCard drama={item} blurred={blurred} />
                  </Button>
                ))}
              </LazyVGrid>
            ) : !loading ? (
              <VStack spacing={8} padding={24}>
                <Text font={14} foregroundStyle="secondaryLabel">
                  当前分类暂无剧集
                </Text>
                <Text font={12} foregroundStyle="tertiaryLabel" multilineTextAlignment="center">
                  若所有分类均为空，站源可能已失效、清空或更换域名
                </Text>
                <NavigationLink destination={<ModulesView />}>
                  <Text font={13} foregroundStyle="systemBlue" bold>
                    管理站源模块
                  </Text>
                </NavigationLink>
              </VStack>
            ) : null}

            {hasMore ? (
              <HStack>
                <Spacer />
                <Button
                  title={loading ? "加载中…" : "加载下一页"}
                  buttonStyle="bordered"
                  disabled={loading}
                  action={() => void loadTabPage(currentMod.id, activeTab, page + 1)}
                />
                <Spacer />
              </HStack>
            ) : null}
          </VStack>
        )}
      </ScrollView>
    </NavigationStack>
  )
}
