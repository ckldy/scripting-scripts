import * as crypto from "node:crypto"
import { isPrivateOrReservedHost } from "./security"
import type { DynamicHostPolicy, ModuleManifest } from "./types"

export const DYNAMIC_HOST_MODE_DISCOVERED = "discovered"
export const DYNAMIC_HOST_MODE_SCRIPT = "script"
export const DYNAMIC_HOSTS_DEFAULT_MAX = 4
export const DYNAMIC_HOSTS_MAX_LIMIT = 8
export const DYNAMIC_DISCOVERY_MAX_HOSTS = 128
export const DYNAMIC_DISCOVERY_TTL_MS = 24 * 60 * 60 * 1000
export const DYNAMIC_DISCOVERY_SCAN_BYTES = 4 * 1024 * 1024
export const DYNAMIC_HOSTS_DIR = ".dynamic-hosts"
export const DYNAMIC_REDIRECT_HOP_LIMIT = 5

export const SENSITIVE_REDIRECT_HEADERS = new Set([
  "authorization",
  "cookie",
  "proxy-authorization",
  "x-preview-token",
])

const RESERVED_DYNAMIC_TLDS = new Set([
  "localhost",
  "local",
  "localdomain",
  "internal",
  "intranet",
  "corp",
  "home",
  "lan",
  "arpa",
  "invalid",
  "test",
  "example",
])

// 常见双标签公共后缀 / 托管平台多租户公共后缀，不允许直接作为动态域名注册（其子域名可注册）
const BARE_PUBLIC_SUFFIXES = new Set([
  "co.uk", "org.uk", "me.uk", "net.uk", "ac.uk", "gov.uk", "ltd.uk", "plc.uk",
  "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn",
  "com.hk", "org.hk", "net.hk", "edu.hk", "gov.hk", "idv.hk",
  "com.tw", "org.tw", "net.tw", "edu.tw", "gov.tw", "idv.tw",
  "com.au", "net.au", "org.au", "edu.au", "gov.au",
  "co.jp", "ne.jp", "or.jp", "ac.jp", "ad.jp", "ed.jp", "go.jp", "gr.jp",
  "co.kr", "ne.kr", "or.kr", "re.kr", "pe.kr", "go.kr", "ac.kr",
  "com.sg", "org.sg", "net.sg", "edu.sg", "gov.sg",
  "com.my", "net.my", "org.my", "edu.my", "gov.my",
  "com.br", "net.br", "org.br", "com.mx", "com.ar", "com.tr", "com.ru",
  "co.in", "net.in", "org.in", "co.nz", "co.za", "co.id", "co.th",
  "eu.org", "github.io", "gitlab.io", "pages.dev", "workers.dev", "r2.dev",
  "vercel.app", "netlify.app", "herokuapp.com", "appspot.com", "cloudfront.net",
  "trycloudflare.com", "ondigitalocean.app", "fly.dev", "railway.app", "glitch.me",
  "web.app", "firebaseapp.com", "azurewebsites.net", "blogspot.com", "wordpress.com",
  "s3.amazonaws.com",
])

const DYNAMIC_URL_PATTERN = /\b(https?):\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?(?:[/?#"'\\\s<>]|$)/gi

export interface DynamicHostEntry {
  host: string
  scope: string
}

export interface DynamicHostRecord {
  fingerprint: string
  hosts: string[]
  updatedAt?: string
}

export function effectiveDynamicHostsMax(cfg?: DynamicHostPolicy | null): number {
  if (!cfg || !cfg.max || cfg.max <= 0) return DYNAMIC_HOSTS_DEFAULT_MAX
  return cfg.max
}

export function isDynamicHostsHttpsOnly(cfg?: DynamicHostPolicy | null): boolean {
  return !cfg || cfg.httpsOnly !== false
}

export function dynamicHostPolicyFingerprint(cfg?: DynamicHostPolicy | null): string {
  if (!cfg) return ""
  const sources = [...(cfg.sources || [])].sort()
  const payload = JSON.stringify({
    mode: cfg.mode,
    sources,
    max: effectiveDynamicHostsMax(cfg),
    httpsOnly: isDynamicHostsHttpsOnly(cfg),
    includeSubdomains: cfg.includeSubdomains === true,
  })
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex")
}

export function isStandardPort(scheme: string, port: string): boolean {
  if (!port) return true
  const s = scheme.toLowerCase()
  return (s === "https" && port === "443") || (s === "http" && port === "80")
}

function hasDotPathSegment(rawPath: string): boolean {
  return rawPath.split("/").some((seg) => seg === "." || seg === "..")
}

export function staticHostsAllow(patterns: string[], host: string): boolean {
  const target = host.trim().toLowerCase().replace(/\.$/, "")
  if (!target) return false
  for (const raw of patterns) {
    const pattern = String(raw ?? "").trim().toLowerCase().replace(/\.$/, "")
    if (!pattern) continue
    if (pattern.startsWith("*")) {
      const suffix = pattern.slice(1)
      if (suffix.startsWith(".") && target.endsWith(suffix) && target.length > suffix.length) {
        return true
      }
    } else if (pattern === target) {
      return true
    }
  }
  return false
}

export function staticHostsCoverPattern(staticHosts: string[], sourcePattern: string): boolean {
  if (sourcePattern.startsWith("*")) {
    const suffix = sourcePattern.slice(1)
    if (!suffix.startsWith(".") || suffix.length <= 1 || suffix.includes("*")) {
      return false
    }
    for (const rawHost of staticHosts) {
      const hp = String(rawHost ?? "").trim().toLowerCase().replace(/\.$/, "")
      if (hp.startsWith("*")) {
        const hs = hp.slice(1)
        if (hs.startsWith(".") && (suffix === hs || suffix.endsWith(hs))) {
          return true
        }
      }
    }
    return false
  }
  return !sourcePattern.includes("*") && staticHostsAllow(staticHosts, sourcePattern)
}

function normalizeDynamicSource(raw: string, staticHosts: string[], httpsOnly: boolean): string {
  const trimmed = String(raw ?? "").trim()
  if (!trimmed) {
    throw new Error("dynamicHosts.sources 包含空项")
  }
  if (trimmed.includes("://")) {
    // URL 解析会自动消解 . / .. 路径段，因此先对原始字符串校验，避免规则被悄悄改写
    const afterScheme = trimmed.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "")
    const slashIndex = afterScheme.indexOf("/")
    const rawPath = slashIndex >= 0 ? afterScheme.slice(slashIndex).split("?")[0].split("#")[0] : ""
    if (hasDotPathSegment(rawPath)) {
      throw new Error(`dynamicHosts.sources 路径无效：${raw}`)
    }
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      throw new Error(`dynamicHosts.sources 地址无效：${raw}`)
    }
    if (parsed.username || parsed.password || !parsed.hostname || parsed.search || parsed.hash) {
      throw new Error(`dynamicHosts.sources 地址无效：${raw}`)
    }
    const scheme = parsed.protocol.replace(/:$/, "").toLowerCase()
    if (scheme !== "https" && (httpsOnly || scheme !== "http")) {
      throw new Error(`dynamicHosts.sources 协议不允许：${raw}`)
    }
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "")
    if (!staticHostsAllow(staticHosts, host)) {
      throw new Error(`dynamicHosts.sources 中的 ${host} 须同时声明在 hosts 中`)
    }
    if (parsed.port && !isStandardPort(scheme, parsed.port)) {
      throw new Error(`dynamicHosts.sources 不支持非标准端口：${raw}`)
    }
    if (hasDotPathSegment(parsed.pathname)) {
      throw new Error(`dynamicHosts.sources 路径无效：${raw}`)
    }
    const hasExplicitPath = trimmed.replace(/^[a-zA-Z]+:\/\/[^/]+/, "") !== ""
    return hasExplicitPath ? `${scheme}://${host}${parsed.pathname}` : `${scheme}://${host}`
  }
  const pattern = trimmed.toLowerCase().replace(/\.$/, "")
  if (/[/:?#\s]/.test(pattern)) {
    throw new Error(`dynamicHosts.sources 格式无效：${raw}`)
  }
  if (!staticHostsCoverPattern(staticHosts, pattern)) {
    throw new Error(`dynamicHosts.sources 中的 ${pattern} 须同时声明在 hosts 中`)
  }
  return pattern
}

export function validateDynamicHostsManifest(manifest: ModuleManifest): void {
  const cfg = manifest.dynamicHosts
  if (cfg == null) return
  if (typeof cfg !== "object" || Array.isArray(cfg)) {
    throw new Error("dynamicHosts 配置格式无效")
  }
  if (manifest.api < 2) {
    throw new Error("dynamicHosts 需要模块接口版本 2")
  }
  cfg.mode = String(cfg.mode ?? "").trim().toLowerCase()
  if (cfg.mode !== DYNAMIC_HOST_MODE_DISCOVERED && cfg.mode !== DYNAMIC_HOST_MODE_SCRIPT) {
    throw new Error(`不支持的 dynamicHosts.mode "${cfg.mode}"`)
  }
  if (cfg.max !== undefined) {
    if (typeof cfg.max !== "number" || !Number.isInteger(cfg.max) || cfg.max < 0 || cfg.max > DYNAMIC_HOSTS_MAX_LIMIT) {
      throw new Error(`dynamicHosts.max 须在 1 到 ${DYNAMIC_HOSTS_MAX_LIMIT} 之间`)
    }
  }
  if (cfg.mode === DYNAMIC_HOST_MODE_SCRIPT) {
    if (cfg.sources && cfg.sources.length > 0) {
      throw new Error("dynamicHosts 的 script 模式不能声明 sources")
    }
    return
  }
  if (!Array.isArray(cfg.sources) || cfg.sources.length === 0) {
    throw new Error("dynamicHosts 的 discovered 模式须声明至少一个 sources")
  }
  const httpsOnly = isDynamicHostsHttpsOnly(cfg)
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const raw of cfg.sources) {
    const entry = normalizeDynamicSource(raw, manifest.hosts || [], httpsOnly)
    if (!seen.has(entry)) {
      seen.add(entry)
      normalized.push(entry)
    }
  }
  cfg.sources = normalized
}

export function normalizeDynamicHost(raw: string): string {
  const host = String(raw ?? "").trim().toLowerCase().replace(/\.$/, "")
  if (!host || host.length > 253) {
    throw new Error("动态域名无效")
  }
  if (/[\s/:?#*@\[\]]/.test(host)) {
    throw new Error(`动态域名格式无效：${raw}`)
  }
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host) || /^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host) || host.includes(":")) {
    throw new Error(`动态域名不能使用 IP 地址：${raw}`)
  }
  if (isPrivateOrReservedHost(host)) {
    throw new Error(`动态域名不能使用保留地址：${raw}`)
  }
  const labels = host.split(".")
  if (labels.length < 2) {
    throw new Error(`动态域名须包含完整域名后缀：${raw}`)
  }
  for (const label of labels) {
    if (!label || label.length > 63 || label.startsWith("-") || label.endsWith("-") || !/^[a-z0-9-]+$/.test(label)) {
      throw new Error(`动态域名格式无效：${raw}`)
    }
  }
  if (RESERVED_DYNAMIC_TLDS.has(labels[labels.length - 1])) {
    throw new Error(`动态域名不能使用保留后缀：${raw}`)
  }
  if (BARE_PUBLIC_SUFFIXES.has(host)) {
    throw new Error(`动态域名不能是公共后缀：${raw}`)
  }
  return host
}

function dynamicHostScope(host: string, includeSubdomains: boolean): string {
  if (!includeSubdomains) return host
  if (host.startsWith("www.")) {
    const trimmed = host.slice(4)
    try {
      normalizeDynamicHost(trimmed)
      return trimmed
    } catch {
      return host
    }
  }
  return host
}

export function buildDynamicHostEntries(hosts: string[], includeSubdomains: boolean): DynamicHostEntry[] {
  return hosts.map((host) => ({
    host,
    scope: dynamicHostScope(host, includeSubdomains),
  }))
}

export function dynamicHostMatches(entries: DynamicHostEntry[], includeSubdomains: boolean, host: string): boolean {
  const target = String(host ?? "").trim().toLowerCase().replace(/\.$/, "")
  if (!target) return false
  for (const entry of entries) {
    if (target === entry.host || target === entry.scope) return true
    if (includeSubdomains && target.endsWith(`.${entry.scope}`)) return true
  }
  return false
}

export function sourceMatchesUrl(sources: string[], rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(String(rawUrl ?? "").trim())
  } catch {
    return false
  }
  if (!parsed.hostname) return false
  const scheme = parsed.protocol.replace(/:$/, "").toLowerCase()
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "")
  if (!isStandardPort(scheme, parsed.port)) return false

  let cleanTargetPath = parsed.pathname || "/"
  if (!cleanTargetPath.startsWith("/")) cleanTargetPath = `/${cleanTargetPath}`

  for (const source of sources) {
    if (source.includes("://")) {
      let rule: URL
      try {
        rule = new URL(source)
      } catch {
        continue
      }
      const ruleScheme = rule.protocol.replace(/:$/, "").toLowerCase()
      if (ruleScheme !== scheme || rule.hostname.toLowerCase() !== host) continue
      const hasRulePath = source.replace(/^[a-zA-Z]+:\/\/[^/]+/, "") !== ""
      if (!hasRulePath) return true
      if (rule.pathname.endsWith("/")) {
        if (cleanTargetPath.startsWith(rule.pathname)) return true
      } else if (cleanTargetPath === rule.pathname) {
        return true
      }
      continue
    }
    if (staticHostsAllow([source], host)) return true
  }
  return false
}

function isDiscoverableContentType(contentType: string): boolean {
  let trimmed = String(contentType ?? "").trim().toLowerCase()
  if (!trimmed) return true
  const semi = trimmed.indexOf(";")
  if (semi >= 0) trimmed = trimmed.slice(0, semi).trim()
  return (
    trimmed.startsWith("text/") ||
    trimmed === "application/json" ||
    trimmed === "application/javascript" ||
    trimmed === "application/x-javascript" ||
    trimmed === "application/xml" ||
    trimmed === "application/xhtml+xml" ||
    trimmed.endsWith("+json") ||
    trimmed.endsWith("+xml")
  )
}

export function extractDiscoveredHostFromUrl(baseUrl: string, rawRef: string, httpsOnly: boolean): string {
  const trimmed = String(rawRef ?? "").trim()
  if (!trimmed) return ""
  let target: URL
  try {
    target = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed)
  } catch {
    return ""
  }
  const scheme = target.protocol.replace(/:$/, "").toLowerCase()
  if (scheme !== "https" && (httpsOnly || scheme !== "http")) return ""
  if (target.username || target.password || !isStandardPort(scheme, target.port)) return ""
  try {
    return normalizeDynamicHost(target.hostname)
  } catch {
    return ""
  }
}

export function extractDiscoveredHosts(bodyText: string, contentType: string, httpsOnly: boolean): string[] {
  if (!bodyText || !isDiscoverableContentType(contentType)) return []
  const chunk = bodyText.length > DYNAMIC_DISCOVERY_SCAN_BYTES
    ? bodyText.slice(0, DYNAMIC_DISCOVERY_SCAN_BYTES)
    : bodyText
  const normalized = chunk.replace(/\\\//g, "/")
  const found: string[] = []
  const seen = new Set<string>()
  DYNAMIC_URL_PATTERN.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = DYNAMIC_URL_PATTERN.exec(normalized)) !== null) {
    const scheme = (m[1] || "").toLowerCase()
    const rawHost = m[2] || ""
    const port = m[3] || ""
    if (httpsOnly && scheme !== "https") continue
    if (!isStandardPort(scheme, port)) continue
    try {
      const host = normalizeDynamicHost(rawHost)
      if (!seen.has(host)) {
        seen.add(host)
        found.push(host)
        if (found.length >= DYNAMIC_DISCOVERY_MAX_HOSTS) break
      }
    } catch {
      continue
    }
  }
  return found
}

export function stripSensitiveCrossHostHeaders(headers: Record<string, string>, initialHost: string, nextHost: string): void {
  if (!initialHost || !nextHost) return
  if (initialHost.toLowerCase() === nextHost.toLowerCase()) return
  for (const key of Object.keys(headers)) {
    if (SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase())) {
      delete headers[key]
    }
  }
}

export function describeDynamicHostPolicy(manifest: Pick<ModuleManifest, "dynamicHosts" | "capabilities">): string {
  const policy = manifest.dynamicHosts
  if (!policy) return ""
  const max = effectiveDynamicHostsMax(policy)
  const protocol = isDynamicHostsHttpsOnly(policy) ? "HTTPS" : "HTTP / HTTPS"
  const sub = policy.includeSubdomains === true
  let summary: string
  if (policy.mode === DYNAMIC_HOST_MODE_SCRIPT) {
    summary = sub
      ? `模块可自行注册任意 ${protocol} 公网域名及子域名（最多 ${max} 个），请仅安装信任来源的模块`
      : `模块可自行注册任意 ${protocol} 公网域名（最多 ${max} 个），请仅安装信任来源的模块`
  } else {
    const srcText = (policy.sources || []).join("、") || "导航源"
    summary = sub
      ? `由 ${srcText} 动态发现的 ${protocol} 公网域名及子域名（最多 ${max} 个）`
      : `由 ${srcText} 动态发现的 ${protocol} 公网域名（最多 ${max} 个）`
  }
  if (manifest.capabilities?.includes("account")) {
    return `${summary}\n注意：该模块支持账号登录，账号凭证可能发往动态域名`
  }
  return summary
}

export function isDynamicHostWarning(manifest: Pick<ModuleManifest, "dynamicHosts" | "capabilities">): boolean {
  const policy = manifest.dynamicHosts
  if (!policy) return false
  return (
    policy.mode === DYNAMIC_HOST_MODE_SCRIPT ||
    !isDynamicHostsHttpsOnly(policy) ||
    Boolean(manifest.capabilities?.includes("account"))
  )
}
