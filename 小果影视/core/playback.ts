import type { PlayerDecodeMode } from "./types"

export type PlaybackAttemptKind = "nativeHardware" | "auto" | "system"

export function isHlsPlaybackUrl(raw: string): boolean {
  try {
    const path = new URL(raw).pathname.toLowerCase()
    return path.endsWith(".m3u8") || path.endsWith(".m3u") || path.endsWith(".hls")
  } catch {
    return /\.(m3u8|m3u|hls)(?:$|\?)/i.test(raw)
  }
}

export function isRemoteHttpUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw.trim())
}

/** 系统后端（AVPlayer）可高效 seek 的常见封装；MKV/FLV/TS/DASH 等仍交给原生/自动后端 */
export function isSystemFriendlyMediaUrl(raw: string): boolean {
  try {
    const path = new URL(raw).pathname.toLowerCase()
    if (/\.(mp4|m4v|mov)$/.test(path)) return true
    return !/\.(mkv|flv|avi|wmv|ts|m2ts|mpg|mpeg|webm|mpd|ism|m3u8|m3u|hls)$/.test(path)
  } catch {
    return false
  }
}

/**
 * 按媒体类型与用户解码设置给出后端尝试顺序：
 * - HLS 不再首选 native+hardware（避免 TLS/长时间准备与 seek 卡顿）
 * - 在线 MP4/MOV 等优先 system 后端（毫秒级 seek），失败再回退
 * - 本地文件/特殊封装保留 native 硬解
 */
export function playbackAttemptOrder(
  decodeMode: PlayerDecodeMode,
  rawUrl: string,
  hasHeaders: boolean
): PlaybackAttemptKind[] {
  const hls = isHlsPlaybackUrl(rawUrl)
  const remote = isRemoteHttpUrl(rawUrl)
  const systemFriendly = !hasHeaders && (hls || isSystemFriendlyMediaUrl(rawUrl))
  if (hls) {
    if (decodeMode === "system" && !hasHeaders) return ["system", "auto", "nativeHardware"]
    if (hasHeaders) return ["auto"]
    return ["auto", "nativeHardware"]
  }
  if (remote && systemFriendly) {
    return decodeMode === "hardware4k" ? ["system", "nativeHardware", "auto"] : ["system", "auto"]
  }
  if (decodeMode === "hardware4k") return ["nativeHardware", "auto"]
  if (decodeMode === "system") return hasHeaders ? ["auto"] : ["system", "auto"]
  return ["auto"]
}
