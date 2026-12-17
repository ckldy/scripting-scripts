/**
 * src/egern-module.ts
 *
 * Egern 模块（YAML）解析与 Surge 规则转换
 * - 轻量 YAML 子集解析（映射 / 序列 / 引号 / 块标量 / 行内 [] {} / 注释）
 * - 识别 Egern 模块：scriptings / mitm / rules / url_rewrites / header_rewrites /
 *   body_rewrites / map_locals / compat_arguments / dns 等
 * - 转换到 LocalDNS 现有模块模型（DnsRule / HttpRule / GeneralSetting）
 */

import type { DnsRule, HttpRule, GeneralSetting, ModuleArgumentItem, DnsHostMapping, HttpCaptureConfig, EgernWidgetDef } from './surge-db';

export interface EgernParsedModule {
  name: string;
  desc?: string;
  system?: string;
  argumentsSchema: ModuleArgumentItem[];
  argumentsDesc: string;
  defaultArguments: Record<string, string>;
  dnsRules: DnsRule[];
  mitmHosts: string[];
  httpRules: HttpRule[];
  generalSettings: GeneralSetting[];
  /** Egern dns.hosts 映射（按声明顺序） */
  dnsHosts: DnsHostMapping[];
  /** Egern http_captures 抓包声明 */
  httpCaptures: HttpCaptureConfig;
  /** Egern widgets 小组件声明 */
  widgets: EgernWidgetDef[];
  /** 模块级 env（doc.env + env_schema 用户设置），优先于脚本 env */
  moduleEnv: Record<string, string>;
  format: 'egern';
}

function escapeRegExpLocal(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ==================== Egern domain_regex → Surge SCRIPT 规则 ====================

const EGERN_REGEX_PREFIX = 'EGERN-REGEX,';

/** 把 Egern domain_regex 编码为哨兵规则行，服务层异步生成 SCRIPT 规则脚本 */
export function encodeEgernRegexRule(pattern: string, policy: string): string {
  return `${EGERN_REGEX_PREFIX}${encodeURIComponent(pattern)},${policyToSurge(policy)}`;
}

/** 解码哨兵规则行；非 domain_regex 哨兵返回 null */
export function decodeEgernRegexRule(line: string): { pattern: string; policy: string } | null {
  const s = (line || '').trim();
  if (s.toUpperCase().indexOf(EGERN_REGEX_PREFIX) !== 0) return null;
  const rest = s.slice(EGERN_REGEX_PREFIX.length);
  const idx = rest.lastIndexOf(',');
  if (idx < 0) return null;
  const enc = rest.slice(0, idx);
  const policy = rest.slice(idx + 1).trim();
  if (!enc || !policy) return null;
  try {
    return { pattern: decodeURIComponent(enc), policy };
  } catch {
    return null;
  }
}

/**
 * 把 Egern（PCRE/ICU 风格）domain_regex 转为 JS RegExp 可接受的形式。
 * - 域名匹配默认大小写不敏感（自动加 i flag）
 * - 支持开头内联标志 (?i)(?m)(?s)
 * - 支持 \Q...\E 字面量块
 * - 其它 PCRE 专有语法由 new RegExp 校验，失败返回 null（调用方告警跳过）
 */
export function compileEgernDomainRegex(pattern: string): { source: string; flags: string } | null {
  let src = String(pattern || '').trim();
  if (!src) return null;
  let flags = 'i';
  let m = src.match(/^\(\?([ims]+)\)/);
  while (m) {
    if (m[1].includes('m') && !flags.includes('m')) flags += 'm';
    if (m[1].includes('s') && !flags.includes('s')) flags += 's';
    src = src.slice(m[0].length);
    m = src.match(/^\(\?([ims]+)\)/);
  }
  // PCRE 字面量块 \Q...\E → 转义后的普通文本
  src = src.replace(/\\Q([\s\S]*?)\\E/g, (_all, lit: string) =>
    String(lit).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  );
  if (!src) return null;
  try {
    // 在生成环境先验证一次，避免写出必崩的规则脚本
    new RegExp(src, flags);
    return { source: src, flags };
  } catch {
    return null;
  }
}

/** 生成 Surge type=rule 规则脚本（读取 $request.hostname → $done({matched})） */
export function buildEgernDomainRegexRuleScript(pattern: string): { source: string; flags: string; script: string } | null {
  const compiled = compileEgernDomainRegex(pattern);
  if (!compiled) return null;
  const script = [
    '// Auto-generated from Egern domain_regex by LocalDNS',
    '(function () {',
    '  try {',
    `    var __rx = new RegExp(${JSON.stringify(compiled.source)}, ${JSON.stringify(compiled.flags)});`,
    '    var __host = ($request && $request.hostname) ? String($request.hostname) : \'\';',
    '    $done({ matched: __rx.test(__host) });',
    '  } catch (e) {',
    '    $done({ matched: false });',
    '  }',
    '})();',
    '',
  ].join('\n');
  return { source: compiled.source, flags: compiled.flags, script };
}

function toStr(v: any): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function isTrue(v: any): boolean {
  return v === true || v === 'true' || v === 1 || v === '1';
}

// ==================== YAML 子集解析 ====================

function stripYamlComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && line[i + 1] === "'") {
          i++;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function findYamlKeyColon(text: string): number {
  let quote: string | null = null;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && text[i + 1] === "'") {
          i++;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '{') {
      depth++;
      continue;
    }
    if (ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (ch === ':' && depth === 0) {
      const next = text[i + 1];
      if (next === undefined || next === ' ' || next === '\t') {
        return i;
      }
    }
  }
  return -1;
}

function splitYamlKeyValue(text: string): { key: string; value: string } | null {
  const idx = findYamlKeyColon(text);
  if (idx < 0) return null;
  const key = text.slice(0, idx).trim();
  if (!key) return null;
  return { key, value: text.slice(idx + 1) };
}

function unquoteYamlKey(key: string): string {
  const k = key.trim();
  if (k.length >= 2 && k.startsWith('"') && k.endsWith('"')) {
    try {
      return String(JSON.parse(k));
    } catch {
      return k.slice(1, -1);
    }
  }
  if (k.length >= 2 && k.startsWith("'") && k.endsWith("'")) {
    return k.slice(1, -1).replace(/''/g, "'");
  }
  return k;
}

function unescapeDoubleQuoted(inner: string): string {
  let out = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\' || i + 1 >= inner.length) {
      out += ch;
      continue;
    }
    const next = inner[++i];
    switch (next) {
      case 'n': out += '\n'; break;
      case 't': out += '\t'; break;
      case 'r': out += '\r'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case '0': out += '\0'; break;
      case '"': out += '"'; break;
      case '\\': out += '\\'; break;
      case '/': out += '/'; break;
      case 'u': {
        const hex = inner.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        } else {
          out += 'u';
        }
        break;
      }
      default:
        out += next;
    }
  }
  return out;
}

function splitFlowItems(inner: string): string[] {
  const items: string[] = [];
  let quote: string | null = null;
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (quote === '"' && ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && inner[i + 1] === "'") {
          i++;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[' || ch === '{') {
      depth++;
      continue;
    }
    if (ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (ch === ',' && depth === 0) {
      items.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  items.push(inner.slice(start));
  return items;
}

function parseYamlScalar(raw: string): any {
  const s = raw.trim();
  if (!s) return null;
  if (s === '[]') return [];
  if (s === '{}') return {};
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    const inner = s.slice(1, -1);
    try {
      return JSON.parse(s);
    } catch {
      return unescapeDoubleQuoted(inner);
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitFlowItems(inner).map((it) => parseYamlScalar(it));
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return {};
    const obj: Record<string, any> = {};
    for (const part of splitFlowItems(inner)) {
      const kv = splitYamlKeyValue(part.trim());
      if (!kv) continue;
      obj[unquoteYamlKey(kv.key)] = parseYamlScalar(kv.value);
    }
    return obj;
  }
  if (/^(true|false)$/i.test(s)) return s.toLowerCase() === 'true';
  if (/^(null|~)$/i.test(s)) return null;
  if (/^[+-]?\d+$/.test(s)) return parseInt(s, 10);
  if (/^[+-]?\d*\.\d+$/.test(s)) return parseFloat(s);
  return s;
}

function isBlockScalarHeader(rest: string): boolean {
  return /^[|>][+-]?\d*$/.test(rest.trim());
}

class YamlSubsetParser {
  private lines: string[];
  private idx = 0;

  constructor(text: string) {
    this.lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  }

  private skipIgnored(): void {
    while (this.idx < this.lines.length) {
      const line = this.lines[this.idx];
      const content = stripYamlComment(line).trim();
      if (!content || content === '---' || content === '...') {
        this.idx++;
        continue;
      }
      break;
    }
  }

  private current(): { indent: number; content: string } | null {
    this.skipIgnored();
    if (this.idx >= this.lines.length) return null;
    const raw = this.lines[this.idx];
    const expanded = raw.replace(/^\t+/, (t) => '  '.repeat(t.length));
    const m = /^( *)(.*)$/.exec(expanded);
    if (!m) return null;
    return { indent: m[1].length, content: stripYamlComment(m[2]).replace(/\s+$/, '').trim() };
  }

  public parse(): any {
    const first = this.current();
    if (!first) return null;
    return this.parseNode(first.indent);
  }

  private parseNode(minIndent: number): any {
    const cur = this.current();
    if (!cur || cur.indent < minIndent) return null;
    if (cur.content === '-' || cur.content.startsWith('- ')) {
      return this.parseSequence(cur.indent);
    }
    return this.parseMapping(cur.indent);
  }

  private parseMapping(indent: number): Record<string, any> {
    const obj: Record<string, any> = {};
    while (true) {
      const cur = this.current();
      if (!cur || cur.indent < indent) break;
      if (cur.indent > indent) {
        // 缩进异常的游离行，跳过避免死循环
        this.idx++;
        continue;
      }
      if (cur.content === '-' || cur.content.startsWith('- ')) break;
      const kv = splitYamlKeyValue(cur.content);
      if (!kv) {
        this.idx++;
        continue;
      }
      this.idx++;
      const key = unquoteYamlKey(kv.key);
      const rest = kv.value.trim();
      if (rest === '') {
        const next = this.current();
        if (next && next.indent > indent) {
          obj[key] = this.parseNode(next.indent);
        } else if (next && next.indent === indent && (next.content === '-' || next.content.startsWith('- '))) {
          obj[key] = this.parseSequence(indent);
        } else {
          obj[key] = null;
        }
      } else if (isBlockScalarHeader(rest)) {
        obj[key] = this.parseBlockScalar(indent, rest);
      } else {
        obj[key] = parseYamlScalar(rest);
      }
    }
    return obj;
  }

  private parseSequence(indent: number): any[] {
    const arr: any[] = [];
    while (true) {
      const cur = this.current();
      if (!cur || cur.indent < indent) break;
      if (cur.indent > indent) {
        this.idx++;
        continue;
      }
      if (!(cur.content === '-' || cur.content.startsWith('- '))) break;
      const itemText = cur.content === '-' ? '' : cur.content.slice(2).trim();
      this.idx++;
      if (!itemText) {
        const next = this.current();
        if (next && next.indent > indent) {
          arr.push(this.parseNode(next.indent));
        } else {
          arr.push(null);
        }
        continue;
      }
      const kv = splitYamlKeyValue(itemText);
      if (kv) {
        const map: Record<string, any> = {};
        const key = unquoteYamlKey(kv.key);
        const rest = kv.value.trim();
        if (rest === '') {
          const next = this.current();
          if (next && next.indent > indent) {
            map[key] = this.parseNode(next.indent);
          } else {
            map[key] = null;
          }
        } else if (isBlockScalarHeader(rest)) {
          map[key] = this.parseBlockScalar(indent, rest);
        } else {
          map[key] = parseYamlScalar(rest);
        }
        const next = this.current();
        if (next && next.indent > indent) {
          const extra = this.parseMapping(next.indent);
          Object.assign(map, extra);
        }
        arr.push(map);
      } else {
        arr.push(parseYamlScalar(itemText));
      }
    }
    return arr;
  }

  private parseBlockScalar(parentIndent: number, header: string): string {
    const style = header.trim()[0] === '>' ? '>' : '|';
    const strip = header.includes('-');
    const keep = header.includes('+');
    const collected: string[] = [];
    let baseIndent = -1;
    while (this.idx < this.lines.length) {
      const raw = this.lines[this.idx];
      if (!raw.trim()) {
        collected.push('');
        this.idx++;
        continue;
      }
      const expanded = raw.replace(/^\t+/, (t) => '  '.repeat(t.length));
      const m = /^( *)(.*)$/.exec(expanded);
      const ind = m ? m[1].length : 0;
      if (ind <= parentIndent) break;
      if (baseIndent < 0) baseIndent = ind;
      collected.push(expanded.slice(Math.min(baseIndent, ind)));
      this.idx++;
    }
    while (collected.length && collected[collected.length - 1] === '') collected.pop();
    let text: string;
    if (style === '>') {
      text = collected
        .map((l) => l.trim())
        .join('\n')
        .replace(/([^\n])\n([^\n])/g, '$1 $2');
    } else {
      text = collected.join('\n');
    }
    if (strip) return text;
    if (keep) return text + '\n';
    return text;
  }
}

export function parseYamlSubset(text: string): any {
  return new YamlSubsetParser(text).parse();
}

// ==================== Egern 模块识别 ====================

const EGERN_SPECIFIC_KEYS = [
  'scriptings',
  'mitm',
  'url_rewrites',
  'header_rewrites',
  'body_rewrites',
  'map_locals',
  'compat_arguments',
  'env_schema',
  'widgets',
  'http_captures',
  'bypass_tunnel_proxy',
  'real_ip_domains',
];

export function isEgernModuleText(text: string): boolean {
  if (!text) return false;
  const trimmed = text.replace(/^\uFEFF/, '').trimStart();
  if (!trimmed) return false;
  // Surge 模块有 [Section] 段头，直接排除
  if (/^\[(General|Rule|MITM|Script|URL Rewrite|Header Rewrite|Body Rewrite|Map Local|Host|Proxy|Proxy Group|Panel)\]\s*$/mi.test(trimmed)) {
    return false;
  }
  if (!/^[A-Za-z_][\w-]*\s*:/m.test(trimmed)) return false;
  try {
    const doc = parseYamlSubset(trimmed);
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return false;
    const keys = Object.keys(doc).map((k) => k.toLowerCase());
    if (keys.some((k) => EGERN_SPECIFIC_KEYS.includes(k))) return true;
    // 只含 rules 的 Egern 模块：rules 必须是对象数组（Clash 的 rules 是字符串数组）
    if (Array.isArray(doc.rules)) {
      if (doc.rules.length === 0) {
        return keys.includes('name') || keys.includes('description');
      }
      return doc.rules.some((r: any) => r && typeof r === 'object' && !Array.isArray(r));
    }
    return false;
  } catch {
    return false;
  }
}

// ==================== 转换辅助 ====================

function renderEgernTemplate(rawContent: string, args: Record<string, string>): string {
  let rendered = rawContent;
  for (const [key, val] of Object.entries(args)) {
    if (!key) continue;
    const re = new RegExp(`\\{\\{\\{${escapeRegExpLocal(key)}\\}\\}\\}`, 'g');
    rendered = rendered.replace(re, val !== undefined && val !== null ? String(val) : '');
  }
  return rendered;
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

function hostMatchesExclude(host: string, exclude: string): boolean {
  const h = host.toLowerCase().replace(/^[-*]+\.?/, '');
  const e = exclude.toLowerCase().replace(/^-+/, '');
  if (!h || !e) return false;
  if (h === e) return true;
  if (e.startsWith('*.')) {
    const base = e.slice(2);
    return h === base || h.endsWith('.' + base);
  }
  if (e.includes('*') || e.includes('?')) return globToRegExp(e).test(h);
  return h.endsWith('.' + e);
}

function collectHostList(v: any): string[] {
  if (Array.isArray(v)) return v.map(toStr).map((s) => s.trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

function extractMitmHosts(doc: any): string[] {
  const mitm = doc?.mitm;
  if (!mitm || typeof mitm !== 'object') return [];
  const hn = mitm.hostnames !== undefined ? mitm.hostnames : mitm.hostname;
  let includes: string[] = [];
  let excludes: string[] = [];
  if (Array.isArray(hn) || typeof hn === 'string') {
    includes = collectHostList(hn);
  } else if (hn && typeof hn === 'object') {
    includes = collectHostList(hn.includes !== undefined ? hn.includes : hn.include !== undefined ? hn.include : hn.hostnames);
    excludes = collectHostList(hn.excludes !== undefined ? hn.excludes : hn.exclude);
  }
  if (mitm.excludes !== undefined) excludes = excludes.concat(collectHostList(mitm.excludes));
  const out: string[] = [];
  for (const h of includes) {
    if (!h) continue;
    if (excludes.some((ex) => hostMatchesExclude(h, ex))) continue;
    if (!out.includes(h)) out.push(h);
  }
  // Surge 的 [MITM] 未支持逐条排除（项目内实测 %APPEND% + -host 不生效），
  // 通配 include 会继续覆盖 excludes 里的主机，这里至少把无法生效的排除告警出来。
  for (const ex of excludes) {
    const bareEx = String(ex || '').trim().replace(/^-+/, '').toLowerCase();
    if (!bareEx) continue;
    if (out.some((h) => /[*?]/.test(h) && globToRegExp(h.replace(/^-+/, '')).test(bareEx))) {
      console.warn(`[egern] MITM excludes 无法在 Surge 中精确排除（被通配 include 覆盖）: ${ex}`);
    }
  }
  return out;
}

function resolveScriptUrl(raw: string, sourceUrl?: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('//')) return 'https:' + s;
  if (sourceUrl) {
    try {
      return new URL(s, sourceUrl).toString();
    } catch {}
  }
  return s;
}

function normalizeEnv(v: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, val] of Object.entries(v)) {
    if (!k) continue;
    out[k] = val === null || val === undefined ? '' : typeof val === 'string' ? val : String(val);
  }
  return out;
}

function buildScriptRule(
  moduleId: string,
  kind: string,
  cfg: any,
  idx: number,
  sourceUrl?: string
): HttpRule | null {
  if (!cfg || typeof cfg !== 'object') return null;
  if (isTrue(cfg.disabled)) return null;
  const scriptUrl = resolveScriptUrl(toStr(cfg.script_url !== undefined ? cfg.script_url : cfg.scriptUrl !== undefined ? cfg.scriptUrl : cfg.script_path), sourceUrl);
  if (!scriptUrl) return null;
  const name = toStr(cfg.name) || `${moduleId}_${kind}_${idx}`;
  let subType = 'http-response';
  let pattern = toStr(cfg.match);
  if (kind === 'http_request') {
    subType = 'http-request';
  } else if (kind === 'http_response') {
    subType = 'http-response';
  } else if (kind === 'schedule') {
    subType = 'cron';
    pattern = toStr(cfg.cron);
  } else if (kind === 'generic') {
    subType = 'generic';
    pattern = '';
  } else if (kind === 'network') {
    subType = 'event';
    pattern = 'network-changed';
  } else {
    return null;
  }
  if ((kind === 'http_request' || kind === 'http_response') && !pattern) return null;
  if (kind === 'schedule' && !pattern) return null;
  // 脚本自身 env 存入 argument；模块级 env 单独存 module_env，发布/运行阶段再合并（模块 > 小组件 > 脚本）
  const env = normalizeEnv(cfg.env);
  let maxSize = 1048576;
  if (cfg.max_size !== undefined && cfg.max_size !== null) {
    const n = Number(cfg.max_size);
    if (Number.isFinite(n)) maxSize = n;
  }
  let timeout: number | undefined;
  if (cfg.timeout !== undefined && cfg.timeout !== null) {
    const n = Number(cfg.timeout);
    if (Number.isFinite(n)) timeout = n;
  }
  return {
    module_id: moduleId,
    rule_type: 'script',
    sub_type: subType,
    pattern,
    target: scriptUrl,
    script_name: name,
    requires_body: isTrue(cfg.body_required),
    max_size: maxSize,
    binary_body: isTrue(cfg.binary_body),
    engine: undefined,
    argument: Object.keys(env).length ? JSON.stringify(env) : undefined,
    timeout,
    enabled: true,
    script_format: 'egern',
  };
}

function policyToSurge(p: any): string {
  const raw = toStr(p).trim();
  if (!raw) return 'DIRECT';
  const up = raw.toUpperCase();
  if (up === 'DIRECT' || up === 'REJECT' || up.startsWith('REJECT-')) return up;
  return raw;
}

function isEgernIpRuleType(type: string): boolean {
  return type === 'ip_cidr' || type === 'ip_cidr6' || type === 'geoip' || type === 'asn';
}

/** 把一行 Surge 规则按 LocalDNS 脱水约定分类：纯域名/纯 IP 的 REJECT 下沉 DNS，其余进 Hub [Rule] */
export function classifyEgernRuleLine(moduleId: string, line: string): HttpRule | DnsRule {
  const parts = line.split(',').map((p) => p.trim());
  const ptype = (parts[0] || '').toUpperCase();
  const action = (parts[2] || 'REJECT').toUpperCase();
  if (['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'IP-CIDR'].includes(ptype) && action.startsWith('REJECT')) {
    return {
      module_id: moduleId,
      type: ptype as any,
      pattern: parts[1],
      action: action as any,
      enabled: true,
    };
  }
  return {
    module_id: moduleId,
    rule_type: 'rule',
    sub_type: '',
    pattern: line,
    target: '',
    requires_body: false,
    max_size: 0,
    enabled: true,
  };
}

/** 解析 Egern 规则集 YAML（domain_set / domain_suffix_set / ip_cidr_set ...）为带类型的条目 */
export function parseEgernRuleSetEntries(text: string): Array<{ type: string; value: string; noResolve: boolean }> {
  let doc: any;
  try {
    doc = parseYamlSubset(text);
  } catch {
    return [];
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return [];
  const noResolve = isTrue(doc.no_resolve);
  const out: Array<{ type: string; value: string; noResolve: boolean }> = [];
  const valuesOf = (v: any): string[] => {
    if (Array.isArray(v)) return v.map((x) => toStr(x).trim()).filter(Boolean);
    if (v === null || v === undefined) return [];
    const s = toStr(v).trim();
    return s ? [s] : [];
  };
  const add = (type: string, raw: any, transform?: (v: string) => string) => {
    for (const v of valuesOf(raw)) {
      const value = transform ? transform(v) : v;
      if (value) out.push({ type, value, noResolve });
    }
  };
  add('DOMAIN', doc.domain_set);
  add('DOMAIN-SUFFIX', doc.domain_suffix_set);
  add('DOMAIN-KEYWORD', doc.domain_keyword_set);
  add('DOMAIN-WILDCARD', doc.domain_wildcard_set);
  add('GEOIP', doc.geoip_set);
  add('IP-CIDR', doc.ip_cidr_set);
  add('IP-CIDR6', doc.ip_cidr6_set);
  add('URL-REGEX', doc.url_regex_set);
  add('IP-ASN', doc.asn_set, (v) => v.replace(/^AS/i, ''));
  add('USER-AGENT', doc.user_agent_set);
  add('SUBNET', doc.ssid_set, (v) => `SSID:${v}`);
  add('SUBNET', doc.bssid_set, (v) => `BSSID:${v}`);
  add('SUBNET', doc.cellular_set, (v) => `TYPE:${v.toUpperCase()}`);
  add('PROTOCOL', doc.protocol_set, (v) => v.toUpperCase());
  add('DEST-PORT', doc.dest_port_set);
  return out;
}

function egernRuleToSurgeExpr(type: string, cfg: any): string | null {
  const match = toStr(cfg?.match !== undefined ? cfg.match : cfg?.value);
  switch (type) {
    case 'domain':
      return match ? `DOMAIN,${match}` : null;
    case 'domain_suffix':
      return match ? `DOMAIN-SUFFIX,${match}` : null;
    case 'domain_keyword':
      return match ? `DOMAIN-KEYWORD,${match}` : null;
    case 'domain_wildcard':
      return match ? `DOMAIN-WILDCARD,${match}` : null;
    case 'ip_cidr':
      return match ? `IP-CIDR,${match}` : null;
    case 'ip_cidr6':
      return match ? `IP-CIDR6,${match}` : null;
    case 'geoip':
      return match ? `GEOIP,${match}` : null;
    case 'asn': {
      const m = match.replace(/^AS/i, '');
      return m ? `IP-ASN,${m}` : null;
    }
    case 'url_regex':
      return match ? `URL-REGEX,${match}` : null;
    case 'user_agent':
      return match ? `USER-AGENT,${match}` : null;
    case 'dest_port':
      return match ? `DEST-PORT,${match}` : null;
    case 'protocol':
      return match ? `PROTOCOL,${match.toUpperCase()}` : null;
    case 'rule_set': {
      if (!match) return null;
      // Surge .list/.txt/.conf 规则集可直接交给 Surge RULE-SET；
      // Egern YAML 规则集（domain_set 等字段）不能直接交给 Surge，先打哨兵由服务层异步展开。
      const looksSurgeList = /\.(list|txt|conf|sgmodule)(\?|$)/i.test(match);
      return looksSurgeList ? `RULE-SET,${match}` : `EGERN-RULESET,${match}`;
    }
    case 'ssid':
      return match ? `SUBNET,SSID:${match}` : null;
    case 'bssid':
      return match ? `SUBNET,BSSID:${match}` : null;
    case 'cellular':
      return match ? `SUBNET,TYPE:${match.toUpperCase()}` : null;
    default:
      return null;
  }
}

function egernConditionToSurgeSubRule(item: any): string | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const keys = Object.keys(item);
  if (!keys.length) return null;
  const type = keys[0].toLowerCase();
  const cfg = item[keys[0]];
  if (!cfg || typeof cfg !== 'object') return null;
  if (type === 'and' || type === 'or' || type === 'not') {
    return egernLogicalToSurgeExpr(type, cfg);
  }
  const expr = egernRuleToSurgeExpr(type, cfg);
  if (!expr) return null;
  // 逻辑子规则无法异步展开 Egern 规则集，直接放弃整条逻辑规则
  if (expr.startsWith('EGERN-RULESET,')) return null;
  return isEgernIpRuleType(type) && isTrue(cfg.no_resolve) ? `${expr},no-resolve` : expr;
}

function egernLogicalToSurgeExpr(type: 'and' | 'or' | 'not', cfg: any): string | null {
  const raw = cfg?.match;
  const items = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  if (!items.length) return null;
  if (type === 'not') {
    const inner = egernConditionToSurgeSubRule(items[0]);
    return inner ? `NOT,((${inner}))` : null;
  }
  const parts: string[] = [];
  for (const item of items) {
    const sub = egernConditionToSurgeSubRule(item);
    // 任一子条件无法转换时放弃整条逻辑规则，避免语义被截断
    if (!sub) return null;
    parts.push(`(${sub})`);
  }
  if (!parts.length) return null;
  return `${type.toUpperCase()},(${parts.join(',')})`;
}

function buildMapLocalRule(moduleId: string, match: string, target: string): HttpRule {
  return {
    module_id: moduleId,
    rule_type: 'map-local',
    sub_type: '',
    pattern: match,
    target,
    requires_body: false,
    max_size: 1048576,
    enabled: true,
  };
}

function escapeQuotedParam(s: string): string {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function convertMapLocalEntry(moduleId: string, entry: any): HttpRule | null {
  if (!entry) return null;
  if (typeof entry === 'string') {
    const m = /^(\S+)\s+(.+)$/.exec(entry.trim());
    if (!m) return null;
    return buildMapLocalRule(moduleId, m[1], m[2]);
  }
  if (typeof entry !== 'object') return null;
  if (isTrue(entry.disabled)) return null;
  const match = toStr(entry.match !== undefined ? entry.match : entry.pattern);
  if (!match) return null;
  const params: string[] = [];
  const statusCode = entry.status_code !== undefined ? entry.status_code : entry.statusCode;
  const explicitType = toStr(entry.data_type !== undefined ? entry.data_type : entry['data-type']);
  if (explicitType) {
    params.push(`data-type=${explicitType}`);
    const data = entry.data !== undefined ? entry.data : entry.body;
    if (data !== undefined && data !== null) {
      const dataStr = typeof data === 'string' ? data : JSON.stringify(data);
      params.push(`data="${escapeQuotedParam(dataStr)}"`);
    }
    if (statusCode !== undefined && statusCode !== null) params.push(`status-code=${Number(statusCode) || 200}`);
  } else if (entry.file || entry.path || entry.url) {
    const file = toStr(entry.file || entry.path || entry.url);
    params.push('data-type=file');
    params.push(`data="${escapeQuotedParam(file)}"`);
    params.push(`status-code=${Number(statusCode) || 200}`);
  } else {
    const body = entry.body !== undefined ? entry.body : entry.data !== undefined ? entry.data : entry.content;
    if (body === undefined || body === null) return null;
    const bodyStr = typeof body === 'string' ? body : JSON.stringify(body);
    params.push('data-type=text');
    params.push(`data="${escapeQuotedParam(bodyStr)}"`);
    params.push(`status-code=${Number(statusCode) || 200}`);
  }
  const headers = entry.headers;
  if (headers && typeof headers === 'object' && !Array.isArray(headers)) {
    const headerStr = Object.entries(headers)
      .map(([k, v]) => `${k}:${Array.isArray(v) ? v.join(', ') : toStr(v)}`)
      .join('|');
    if (headerStr) params.push(`header="${escapeQuotedParam(headerStr)}"`);
  } else if (entry.header !== undefined) {
    params.push(`header="${escapeQuotedParam(toStr(entry.header))}"`);
  }
  if (!params.length) return null;
  return buildMapLocalRule(moduleId, match, params.join(' '));
}

const REJECT_SPECIALS: Record<string, { kind: 'reject' | 'map-local'; target?: string }> = {
  'http://reject/': { kind: 'reject' },
  'http://reject-200/': { kind: 'map-local', target: 'data-type=text data="" status-code=200' },
  'http://reject-dict/': {
    kind: 'map-local',
    target: 'data-type=text data="{}" status-code=200 header="Content-Type:application/json"',
  },
  'http://reject-array/': {
    kind: 'map-local',
    target: 'data-type=text data="[]" status-code=200 header="Content-Type:application/json"',
  },
  'http://reject-img/': { kind: 'map-local', target: 'data-type=tiny-gif status-code=200' },
  'http://reject-video/': {
    kind: 'map-local',
    target: 'data-type=text data="" status-code=200 header="Content-Type:video/mp4"',
  },
};

function normalizeRejectSpecial(location: string): string | null {
  const low = location.trim().toLowerCase();
  if (!/^http:\/\/reject[^/]*\/?$/.test(low)) return null;
  return low.endsWith('/') ? low : low + '/';
}

function mapSurgeRedirectCode(code: any): string {
  const n = Number(code);
  if (n === 307 || n === 308) return '307';
  if (n === 302 || n === 301) return '302';
  return '302';
}

// ==================== 主解析入口 ====================

export function parseEgernModule(
  rawText: string,
  moduleId: string,
  userArguments?: Record<string, string>,
  sourceUrl?: string
): EgernParsedModule | null {
  let doc: any;
  try {
    doc = parseYamlSubset(rawText);
  } catch {
    return null;
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;

  // compat_arguments 默认值 + 用户覆盖，先做 {{{KEY}}} 渲染再正式解析
  const compatArgs: Record<string, any> = doc.compat_arguments && typeof doc.compat_arguments === 'object' ? doc.compat_arguments : {};
  const defaultArguments: Record<string, string> = {};
  const argumentsSchema: ModuleArgumentItem[] = [];
  for (const [k, v] of Object.entries(compatArgs)) {
    const sv = v === null || v === undefined ? '' : typeof v === 'string' ? v : String(v);
    defaultArguments[k] = sv;
    argumentsSchema.push({ key: k, defaultValue: sv, source: 'compat' });
  }
  // env_schema：声明模块环境变量，Egern 会在模块设置页生成 UI；default_value 仅作占位提示，不自动写入 env
  const envSchemaDoc = doc.env_schema && typeof doc.env_schema === 'object' && !Array.isArray(doc.env_schema) ? doc.env_schema : {};
  const envSchemaKeys = new Set<string>();
  for (const [k, rawCfg] of Object.entries(envSchemaDoc)) {
    const cfg = rawCfg && typeof rawCfg === 'object' && !Array.isArray(rawCfg) ? (rawCfg as any) : {};
    const defaultValue = cfg.default_value !== undefined && cfg.default_value !== null ? String(cfg.default_value) : '';
    const options = Array.isArray(cfg.options) ? cfg.options.map((x: any) => String(x)) : undefined;
    const label = toStr(cfg.name) || undefined;
    const description = toStr(cfg.description) || undefined;
    const idxExisting = argumentsSchema.findIndex((it) => it.key === k);
    if (idxExisting >= 0) {
      argumentsSchema[idxExisting] = {
        ...argumentsSchema[idxExisting],
        label: label || argumentsSchema[idxExisting].label,
        description: description || argumentsSchema[idxExisting].description,
        options: options && options.length ? options : argumentsSchema[idxExisting].options,
      };
    } else {
      argumentsSchema.push({
        key: k,
        defaultValue,
        label,
        description,
        options: options && options.length ? options : undefined,
        source: 'env_schema',
      });
    }
    envSchemaKeys.add(k);
  }
  const effectiveArgs: Record<string, string> = { ...defaultArguments };
  if (userArguments) {
    for (const [k, v] of Object.entries(userArguments)) {
      if (v !== undefined && v !== null) effectiveArgs[k] = String(v);
    }
  }
  const renderedText = renderEgernTemplate(rawText, effectiveArgs);
  try {
    const renderedDoc = parseYamlSubset(renderedText);
    if (renderedDoc && typeof renderedDoc === 'object' && !Array.isArray(renderedDoc)) doc = renderedDoc;
  } catch {}

  // 模块级 env：模块文件 doc.env + 用户在 env_schema 中显式设置的非空值（优先于脚本自身 env）
  const effectiveModuleEnv: Record<string, string> = normalizeEnv(doc.env);
  for (const k of envSchemaKeys) {
    if (!userArguments || !Object.prototype.hasOwnProperty.call(userArguments, k)) continue;
    const val = userArguments[k];
    if (val !== undefined && val !== null && String(val) !== '') {
      effectiveModuleEnv[k] = String(val);
    }
  }


  const dnsRules: DnsRule[] = [];
  const httpRules: HttpRule[] = [];

  const name = toStr(doc.name) || moduleId;
  const desc = toStr(doc.description);
  const system = '';
  const argumentsDesc = toStr(doc.compat_arguments_desc);

  // ---- scriptings ----
  if (Array.isArray(doc.scriptings)) {
    let idx = 0;
    for (const item of doc.scriptings) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      for (const kind of Object.keys(item)) {
        const rule = buildScriptRule(moduleId, kind.toLowerCase(), item[kind], idx++, sourceUrl);
        if (rule) httpRules.push(rule);
      }
    }
  }

  // ---- rules ----
  if (Array.isArray(doc.rules)) {
    for (const item of doc.rules) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const keys = Object.keys(item);
      if (!keys.length) continue;
      const type = keys[0].toLowerCase();
      const cfg = item[keys[0]];
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
      if (isTrue(cfg.disabled)) continue;
      if (type === 'default') {
        const policy = policyToSurge(cfg.policy);
        httpRules.push({
          module_id: moduleId,
          rule_type: 'rule',
          sub_type: '',
          pattern: `FINAL,${policy}`,
          target: '',
          requires_body: false,
          max_size: 0,
          enabled: true,
        });
        continue;
      }
      if (type === 'domain_regex') {
        // Surge 无 DOMAIN-REGEX；打哨兵，由服务层编译为 type=rule 的 SCRIPT 规则脚本
        const pattern = toStr(cfg.match);
        if (!pattern) continue;
        const policy = policyToSurge(cfg.policy);
        httpRules.push({
          module_id: moduleId,
          rule_type: 'rule',
          sub_type: '',
          pattern: encodeEgernRegexRule(pattern, policy),
          target: '',
          requires_body: false,
          max_size: 0,
          enabled: true,
        });
        continue;
      }
      let expr: string | null = null;
      if (type === 'and' || type === 'or' || type === 'not') {
        expr = egernLogicalToSurgeExpr(type, cfg);
      } else {
        expr = egernRuleToSurgeExpr(type, cfg);
      }
      if (!expr) continue;
      const policy = policyToSurge(cfg.policy);
      let line = `${expr},${policy}`;
      if (isEgernIpRuleType(type) && isTrue(cfg.no_resolve)) line += ',no-resolve';
      const classified = classifyEgernRuleLine(moduleId, line);
      if ((classified as HttpRule).rule_type === 'rule') {
        httpRules.push(classified as HttpRule);
      } else {
        dnsRules.push(classified as DnsRule);
      }
    }
  }

  // ---- url_rewrites ----
  if (Array.isArray(doc.url_rewrites)) {
    for (const item of doc.url_rewrites) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (isTrue(item.disabled)) continue;
      const match = toStr(item.match);
      const location = toStr(item.location);
      if (!match || !location) continue;
      const specialKey = normalizeRejectSpecial(location);
      if (specialKey && REJECT_SPECIALS[specialKey]) {
        const sp = REJECT_SPECIALS[specialKey];
        if (sp.kind === 'reject') {
          httpRules.push({
            module_id: moduleId,
            rule_type: 'rewrite',
            sub_type: 'reject',
            pattern: match,
            target: '_ reject',
            requires_body: false,
            max_size: 1048576,
            enabled: true,
          });
        } else if (sp.target) {
          httpRules.push(buildMapLocalRule(moduleId, match, sp.target));
        }
        continue;
      }
      if (item.status_code !== undefined && item.status_code !== null) {
        const code = mapSurgeRedirectCode(item.status_code);
        httpRules.push({
          module_id: moduleId,
          rule_type: 'rewrite',
          sub_type: code,
          pattern: match,
          target: `${location} ${code}`,
          requires_body: false,
          max_size: 1048576,
          enabled: true,
        });
      } else {
        httpRules.push({
          module_id: moduleId,
          rule_type: 'rewrite',
          sub_type: 'header',
          pattern: match,
          target: `${location} header`,
          requires_body: false,
          max_size: 1048576,
          enabled: true,
        });
      }
    }
  }

  // ---- header_rewrites ----
  if (Array.isArray(doc.header_rewrites)) {
    for (const item of doc.header_rewrites) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      let action = '';
      let cfg: any = null;
      for (const k of ['add', 'replace', 'delete']) {
        if (item[k] !== undefined) {
          action = k;
          cfg = item[k];
          break;
        }
      }
      if (!cfg || typeof cfg !== 'object' || isTrue(cfg.disabled)) continue;
      const match = toStr(cfg.match);
      const headerName = toStr(cfg.name);
      if (!match || !headerName) continue;
      const direction = toStr(cfg.type).toLowerCase() === 'response' ? 'http-response' : 'http-request';
      if (action === 'delete') {
        httpRules.push({
          module_id: moduleId,
          rule_type: 'header',
          sub_type: 'header-del',
          pattern: direction,
          target: `${match} header-del ${headerName}`,
          requires_body: false,
          max_size: 1048576,
          enabled: true,
        });
      } else {
        const value = toStr(cfg.value);
        // Egern 的 add / replace 都是「已存在则替换，不存在则添加」，用 del + add 实现
        httpRules.push({
          module_id: moduleId,
          rule_type: 'header',
          sub_type: 'header-del',
          pattern: direction,
          target: `${match} header-del ${headerName}`,
          requires_body: false,
          max_size: 1048576,
          enabled: true,
        });
        httpRules.push({
          module_id: moduleId,
          rule_type: 'header',
          sub_type: 'header-add',
          pattern: direction,
          target: `${match} header-add ${headerName} ${value}`,
          requires_body: false,
          max_size: 1048576,
          enabled: true,
        });
      }
    }
  }

  // ---- body_rewrites ----
  if (Array.isArray(doc.body_rewrites)) {
    for (const item of doc.body_rewrites) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const kinds = ['request_regex', 'response_regex', 'request_jq', 'response_jq'];
      for (const kind of kinds) {
        const cfg = item[kind];
        if (!cfg || typeof cfg !== 'object' || isTrue(cfg.disabled)) continue;
        const match = toStr(cfg.match);
        if (!match) continue;
        if (kind === 'request_regex' || kind === 'response_regex') {
          const find = toStr(cfg.find);
          const replace = toStr(cfg.replace);
          if (!find) continue;
          httpRules.push({
            module_id: moduleId,
            rule_type: 'body-rewrite',
            sub_type: kind === 'request_regex' ? 'http-request' : 'http-response',
            pattern: match,
            target: `${find} ${replace}`,
            requires_body: true,
            max_size: 2097152,
            enabled: true,
          });
        } else {
          const filter = toStr(cfg.filter);
          if (!filter) continue;
          httpRules.push({
            module_id: moduleId,
            rule_type: 'body-rewrite',
            sub_type: kind === 'request_jq' ? 'http-request-jq' : 'http-response-jq',
            pattern: match,
            target: filter,
            requires_body: true,
            max_size: 2097152,
            enabled: true,
          });
        }
      }
    }
  }

  // ---- map_locals ----
  if (Array.isArray(doc.map_locals)) {
    for (const item of doc.map_locals) {
      const rule = convertMapLocalEntry(moduleId, item);
      if (rule) httpRules.push(rule);
    }
  }

  // ---- dns.hosts：本地主机映射（IP / 别名 / glob / 多值） ----
  const dnsHosts: DnsHostMapping[] = [];
  const hostsDoc = doc.dns && typeof doc.dns === 'object' && !Array.isArray(doc.dns) ? (doc.dns as any).hosts : null;
  if (hostsDoc && typeof hostsDoc === 'object' && !Array.isArray(hostsDoc)) {
    for (const [rawPattern, rawVal] of Object.entries(hostsDoc)) {
      const pattern = String(rawPattern || '').trim();
      if (!pattern) continue;
      const values: string[] = [];
      if (Array.isArray(rawVal)) {
        for (const v of rawVal) {
          const sv = toStr(v).trim();
          if (sv) values.push(sv);
        }
      } else if (rawVal !== null && rawVal !== undefined) {
        const sv = toStr(rawVal).trim();
        if (sv) values.push(sv);
      }
      if (values.length > 0) dnsHosts.push({ pattern, values });
    }
  }

  // ---- dns.forward reject ----
  const forward = doc.dns && typeof doc.dns === 'object' ? doc.dns.forward : null;
  if (Array.isArray(forward)) {
    for (const item of forward) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      for (const key of Object.keys(item)) {
        const cfg = item[key];
        if (!cfg || typeof cfg !== 'object' || isTrue(cfg.disabled)) continue;
        if (toStr(cfg.value).trim().toLowerCase() !== 'reject') continue;
        const match = toStr(cfg.match);
        if (!match) continue;
        let dtype: DnsRule['type'] | null = null;
        let pattern = match;
        const k = key.toLowerCase();
        if (k === 'domain') dtype = 'DOMAIN';
        else if (k === 'domain_suffix') dtype = 'DOMAIN-SUFFIX';
        else if (k === 'domain_keyword') dtype = 'DOMAIN-KEYWORD';
        else if (k === 'domain_wildcard' && match.startsWith('*.')) {
          dtype = 'DOMAIN-SUFFIX';
          pattern = match.slice(2);
        }
        if (dtype && pattern) {
          dnsRules.push({ module_id: moduleId, type: dtype, pattern, action: 'REJECT', enabled: true });
        }
      }
    }
  }

  // ---- http_captures：抓包范围声明（glob） ----
  const httpCaptures: HttpCaptureConfig = { includes: [], excludes: [] };
  const pushCapture = (target: string[], v: any) => {
    const s = toStr(v).trim();
    if (s && !target.includes(s)) target.push(s);
  };
  const rawCaptures = doc.http_captures;
  if (Array.isArray(rawCaptures)) {
    for (const item of rawCaptures) pushCapture(httpCaptures.includes, item);
  } else if (rawCaptures && typeof rawCaptures === 'object') {
    if (Array.isArray(rawCaptures.includes)) {
      for (const item of rawCaptures.includes) pushCapture(httpCaptures.includes, item);
    }
    if (Array.isArray(rawCaptures.excludes)) {
      for (const item of rawCaptures.excludes) pushCapture(httpCaptures.excludes, item);
    }
  }

  // ---- widgets：小组件声明（关联 generic 脚本） ----
  const widgets: EgernWidgetDef[] = [];
  if (Array.isArray(doc.widgets)) {
    for (const item of doc.widgets) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      if (isTrue(item.disabled)) continue;
      const wname = toStr(item.name).trim();
      if (!wname) continue;
      const scriptName = toStr(item.script_name !== undefined ? item.script_name : item.scriptName).trim() || wname;
      widgets.push({ name: wname, script_name: scriptName, env: normalizeEnv(item.env) });
    }
  }

  return {
    name,
    desc,
    system,
    argumentsSchema,
    argumentsDesc,
    defaultArguments,
    dnsRules,
    mitmHosts: extractMitmHosts(doc),
    httpRules,
    generalSettings: [],
    dnsHosts,
    httpCaptures,
    widgets,
    moduleEnv: effectiveModuleEnv,
    format: 'egern',
  };
}
