import {
  Button,
  GridItem,
  HStack,
  LazyVGrid,
  ProgressView,
  ScrollView,
  Spacer,
  Text,
  TextField,
  VStack,
  useEffect,
  useRef,
  useState,
} from "scripting"
import { moduleManager } from "../core/moduleManager"
import { appStore } from "../core/store"
import type { Drama } from "../core/types"
import { DetailView } from "./DetailView"
import { PosterCard } from "./PosterCard"

export function SearchView({ sourceId }: { sourceId: string }) {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<Drama[]>([])
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [recent, setRecent] = useState<string[]>(appStore.settings.recentSearches)
  const [loading, setLoading] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [hasSearched, setHasSearched] = useState(false)
  const [selectedDrama, setSelectedDrama] = useState<Drama | null>(null)
  const [category, setCategory] = useState("")
  const searchSeqRef = useRef(0)

  const modInfo = moduleManager.getModule(sourceId)
  const searchCategories = modInfo?.manifest.searchCategories || []
  const blurMode = appStore.settings.coverBlurMode
  const blurred = blurMode === "all" || (blurMode === "adult" && !!modInfo?.manifest.adult)

  useEffect(() => {
    return appStore.subscribe(() => {
      setRecent(appStore.settings.recentSearches)
    })
  }, [])

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed || !moduleManager.hasCapability(sourceId, "suggestions")) {
      setSuggestions([])
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      moduleManager
        .suggestions(sourceId, trimmed)
        .then((items) => {
          if (!cancelled) setSuggestions(items)
        })
        .catch(() => {
          if (!cancelled) setSuggestions([])
        })
    }, 280)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, sourceId])

  const runSearch = async (kw: string, targetPage = 1, cat = category) => {
    const q = kw.trim()
    if (!q) return
    const seq = ++searchSeqRef.current
    setQuery(q)
    setLoading(true)
    setErrorMsg(null)
    setHasSearched(true)
    if (targetPage === 1) {
      setSuggestions([])
      appStore.addRecentSearch(q)
    }
    try {
      const res = await moduleManager.search(sourceId, targetPage, q, cat || undefined)
      if (seq !== searchSeqRef.current) return
      if (targetPage === 1) {
        setResults(res.items || [])
      } else {
        setResults((prev) => [...prev, ...(res.items || [])])
      }
      setPage(targetPage)
      setHasMore(!!res.hasMore)
      if (res.warning) setErrorMsg(res.warning)
    } catch (err) {
      if (seq !== searchSeqRef.current) return
      setErrorMsg(err instanceof Error ? err.message : String(err))
    } finally {
      if (seq === searchSeqRef.current) setLoading(false)
    }
  }

  const columns: GridItem[] = [
    { size: { type: "adaptive", min: 104, max: 164 }, spacing: 12, alignment: "top" },
  ]

  return (
    <ScrollView
      navigationTitle={`搜索 · ${modInfo?.manifest.name || sourceId}`}
      navigationBarTitleDisplayMode="inline"
      navigationDestination={{
        isPresented: selectedDrama !== null,
        onChanged: (presented) => {
          if (!presented) setSelectedDrama(null)
        },
        content: selectedDrama ? <DetailView initialDrama={selectedDrama} /> : <VStack />,
      }}
    >
      <VStack alignment="leading" spacing={14} padding={16}>
        <HStack spacing={8}>
          <TextField
            title="搜索关键词"
            prompt="输入剧名、演员或关键词"
            value={query}
            onChanged={setQuery}
            textFieldStyle="roundedBorder"
            submitLabel="search"
            onSubmit={() => void runSearch(query, 1)}
          />
          <Button
            title="搜索"
            buttonStyle="borderedProminent"
            action={() => void runSearch(query, 1)}
          />
        </HStack>

        {searchCategories.length > 0 ? (
          <VStack alignment="leading" spacing={6}>
            <Text font={13} bold foregroundStyle="secondaryLabel">
              搜索分类
            </Text>
            <ScrollView axes="horizontal" scrollIndicator="hidden">
              <HStack spacing={8}>
                <Button
                  title="全部"
                  buttonStyle={category === "" ? "borderedProminent" : "bordered"}
                  controlSize="small"
                  action={() => {
                    setCategory("")
                    if (query.trim() && hasSearched) void runSearch(query, 1, "")
                  }}
                />
                {searchCategories.map((cat) => (
                  <Button
                    key={cat.id}
                    title={cat.name}
                    buttonStyle={category === cat.id ? "borderedProminent" : "bordered"}
                    controlSize="small"
                    action={() => {
                      setCategory(cat.id)
                      if (query.trim() && hasSearched) void runSearch(query, 1, cat.id)
                    }}
                  />
                ))}
              </HStack>
            </ScrollView>
          </VStack>
        ) : null}

        {suggestions.length > 0 && results.length === 0 ? (
          <VStack alignment="leading" spacing={8}>
            <Text font={13} bold foregroundStyle="secondaryLabel">
              搜索联想
            </Text>
            <ScrollView axes="horizontal" scrollIndicator="hidden">
              <HStack spacing={8}>
                {suggestions.map((item) => (
                  <Button
                    key={item}
                    title={item}
                    buttonStyle="bordered"
                    controlSize="small"
                    action={() => void runSearch(item, 1)}
                  />
                ))}
              </HStack>
            </ScrollView>
          </VStack>
        ) : null}

        {recent.length > 0 && results.length === 0 ? (
          <VStack alignment="leading" spacing={8}>
            <HStack>
              <Text font={13} bold foregroundStyle="secondaryLabel">
                最近搜索
              </Text>
              <Spacer />
              <Button
                title="清空"
                controlSize="small"
                action={() => appStore.clearRecentSearches()}
              />
            </HStack>
            <ScrollView axes="horizontal" scrollIndicator="hidden">
              <HStack spacing={8}>
                {recent.map((item) => (
                  <Button
                    key={item}
                    title={item}
                    buttonStyle="bordered"
                    controlSize="small"
                    action={() => void runSearch(item, 1)}
                  />
                ))}
              </HStack>
            </ScrollView>
          </VStack>
        ) : null}

        {loading && results.length === 0 ? (
          <HStack spacing={8} padding={{ vertical: 20 }}>
            <ProgressView />
            <Text font={13} foregroundStyle="secondaryLabel">
              搜索中…
            </Text>
          </HStack>
        ) : null}

        {errorMsg ? (
          <Text font={13} foregroundStyle="systemOrange">
            {errorMsg}
          </Text>
        ) : null}

        {results.length > 0 ? (
          <VStack spacing={12}>
            <LazyVGrid columns={columns} spacing={14} alignment="leading">
              {results.map((item) => (
                <Button
                  key={item.id}
                  buttonStyle="plain"
                  action={() => setSelectedDrama(item)}
                >
                  <PosterCard drama={item} blurred={blurred} />
                </Button>
              ))}
            </LazyVGrid>

            {hasMore ? (
              <Button
                title={loading ? "加载中…" : "加载更多"}
                buttonStyle="bordered"
                disabled={loading}
                action={() => void runSearch(query, page + 1, category)}
              />
            ) : null}
          </VStack>
        ) : !loading && hasSearched ? (
          <Text font={13} foregroundStyle="secondaryLabel">
            未找到相关结果
          </Text>
        ) : !loading && query.trim() ? (
          <Text font={13} foregroundStyle="secondaryLabel">
            按回车或点击搜索查看结果
          </Text>
        ) : null}
      </VStack>
    </ScrollView>
  )
}
