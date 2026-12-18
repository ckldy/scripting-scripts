import { replaceDanmakuEmoji } from "./danmakuEmoji"
import type { DanmakuCommentItem } from "./types"

export interface DanmuApiResult {
  comments: VideoDanmakuComment[]
  report?: VideoDanmuAPIReport
  matchedTitle: string
  method: "episodeId" | "match" | "searchEpisodes" | "search" | "none"
}

/** 校验并规范化 danmu_api 部署地址（保留路径前缀与 token 路径，去掉末尾斜杠/查询） */
export function normalizeDanmuApiBaseUrl(raw: string): string | null {
  let value = String(raw ?? "").trim()
  if (!value) return null
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
    if (!/^https?:\/\//i.test(value)) return null
  } else {
    value = "https://" + value.replace(/^\/+/, "")
  }
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null
    if (!parsed.hostname) return null
    const path = parsed.pathname.replace(/\/+$/, "")
    return `${parsed.protocol}//${parsed.host}${path}`
  } catch {
    return null
  }
}

export function danmuApiService(raw: string): VideoDanmuAPIConfiguration | null {
  const baseURL = normalizeDanmuApiBaseUrl(raw)
  return baseURL ? { baseURL } : null
}

export function buildDanmuApiFileName(title: string, episode: number): string {
  const clean = String(title ?? "").replace(/\s+/g, " ").trim()
  const ep = Math.max(1, Math.floor(Number(episode) || 1))
  return `${clean} S01E${String(ep).padStart(2, "0")}.mp4`
}

function pickEpisode(
  episodes: readonly VideoDanmuAPIEpisode[],
  episode: number
): VideoDanmuAPIEpisode | undefined {
  if (!episodes || episodes.length === 0) return undefined
  const pattern = new RegExp(`(?:^|\\D)0*${episode}(?:\\D|$)`)
  const byTitle = episodes.find((item) => pattern.test(String(item.episodeTitle || "")))
  if (byTitle) return byTitle
  const index = episode - 1
  if (index >= 0 && index < episodes.length) return episodes[index]
  return undefined
}

function toResult(
  batch: VideoDanmuAPIBatch,
  matchedTitle: string,
  method: DanmuApiResult["method"]
): DanmuApiResult {
  return {
    comments: batch.comments.map((item) => ({ ...item })),
    report: {
      loaded: batch.loaded,
      skipped: batch.skipped,
      unsupportedModes: batch.unsupportedModes,
      segments: batch.segments,
      videoDuration: batch.videoDuration,
    },
    matchedTitle,
    method,
  }
}

/**
 * 通过 danmu_api 服务取弹幕：
 * 手动分集 ID → 文件名匹配 → 分集搜索 → 关键词搜索 + 番剧详情。
 * 返回空结果时不抛错（由调用方提示未匹配），只有网络/服务错误才抛错。
 */
export async function resolveDanmuApiComments(
  rawBaseUrl: string,
  options: { title: string; episode: number; episodeId?: string }
): Promise<DanmuApiResult> {
  const service = danmuApiService(rawBaseUrl)
  if (!service) throw new Error("弹幕 API 地址无效")
  const episodeId = String(options.episodeId ?? "").trim()
  if (episodeId) {
    const batch = await DanmuAPI.getComments(service, { episodeId })
    return toResult(batch, `分集 ${episodeId}`, "episodeId")
  }
  const title = String(options.title ?? "").replace(/\s+/g, " ").trim()
  if (!title) throw new Error("缺少剧名，无法匹配弹幕")
  const episode = Math.max(1, Math.floor(Number(options.episode) || 1))
  let lastError: unknown = null
  let responded = false

  // 1) 文件名匹配
  try {
    const matches = await DanmuAPI.match(service, buildDanmuApiFileName(title, episode))
    responded = true
    for (const match of matches) {
      if (!match || !match.episodeId) continue
      const batch = await DanmuAPI.getComments(service, { episodeId: match.episodeId })
      const label = `${match.animeTitle || title}${match.episodeTitle ? " · " + match.episodeTitle : ""}`
      return toResult(batch, label, "match")
    }
  } catch (err) {
    lastError = err
  }

  // 2) 分集搜索
  try {
    const items = await DanmuAPI.searchEpisodes(service, { anime: title, episode: String(episode) })
    responded = true
    for (const item of items) {
      const episodes = Array.isArray(item.episodes) ? item.episodes : []
      const chosen = pickEpisode(episodes, episode) || episodes[0]
      if (!chosen || !chosen.episodeId) continue
      const batch = await DanmuAPI.getComments(service, { episodeId: chosen.episodeId })
      const label = `${item.animeTitle || title}${chosen.episodeTitle ? " · " + chosen.episodeTitle : ""}`
      return toResult(batch, label, "searchEpisodes")
    }
  } catch (err) {
    lastError = err
  }

  // 3) 关键词搜索 + 番剧详情（最多前 2 个结果）
  try {
    const animes = await DanmuAPI.search(service, title)
    responded = true
    for (const anime of animes.slice(0, 2)) {
      if (!anime || !anime.animeId) continue
      try {
        const detail = await DanmuAPI.getBangumi(service, anime.animeId)
        const episodes = Array.isArray(detail.episodes) ? detail.episodes : []
        const chosen = pickEpisode(episodes, episode)
        if (!chosen || !chosen.episodeId) continue
        const batch = await DanmuAPI.getComments(service, { episodeId: chosen.episodeId })
        const label = `${detail.animeTitle || anime.animeTitle || title}${chosen.episodeTitle ? " · " + chosen.episodeTitle : ""}`
        return toResult(batch, label, "search")
      } catch (err) {
        lastError = err
      }
    }
  } catch (err) {
    lastError = err
  }

  if (!responded && lastError) throw lastError
  return { comments: [], report: undefined, matchedTitle: "", method: "none" }
}

/** 对弹幕 API 返回的文本套用红果表情映射 */
export function mapDanmuApiComments(comments: readonly VideoDanmakuComment[]): DanmakuCommentItem[] {
  return comments.map((item) => ({
    ...item,
    text: replaceDanmakuEmoji(String(item.text ?? "")),
  }))
}

export function describeDanmuApiResult(result: DanmuApiResult): string {
  if (result.comments.length === 0) {
    return "弹幕 API 未匹配到该剧/分集（服务返回 0 条）"
  }
  const parts: string[] = [`弹幕 API 已加载 ${result.comments.length} 条`]
  if (result.report?.skipped) parts.push(`跳过 ${result.report.skipped}`)
  if (result.report?.segments && result.report.segments > 1) parts.push(`分段 ${result.report.segments}`)
  const base = parts.join("，")
  return result.matchedTitle ? `${base}（${result.matchedTitle}）` : base
}
