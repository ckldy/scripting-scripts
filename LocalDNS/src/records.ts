// Local record injection — port of SmartDNS hosts-file / txt-record / cname
import { Store } from './store';
import type { DnsRecord } from './types';

export interface LocalRecordResult {
  kind: 'answer' | 'cname';
  records: DnsRecord[];
  cnameTarget?: string;
}

interface ModuleHostRule {
  pattern: string;
  isIpKey: boolean;
  ipCanonical?: string;
  ips: string[];
  domains: string[];
  re?: RegExp;
}

function normalizeIpLiteral(raw: string): string | null {
  const s = String(raw || '').trim().replace(/^\[|\]$/g, '');
  if (!s) return null;
  const v4 = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const nums = v4.slice(1).map(Number);
    if (nums.some((n) => n > 255)) return null;
    return nums.join('.');
  }
  if (s.includes(':')) return s.toLowerCase();
  return null;
}

function globToRegExp(pattern: string, caseInsensitive = true): RegExp {
  let re = '^';
  for (const ch of pattern) {
    if (ch === '*') re += '.*';
    else if (ch === '?') re += '.';
    else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  re += '$';
  try {
    return new RegExp(re, caseInsensitive ? 'i' : '');
  } catch {
    return /^$/;
  }
}

/** 把 PTR 反查名（x.x.x.x.in-addr.arpa / ip6.arpa）转为 IP 字面量 */
function reverseArpaToIp(name: string): string | null {
  const d = String(name || '').toLowerCase().replace(/\.$/, '');
  if (d.endsWith('.in-addr.arpa')) {
    const parts = d.slice(0, -'.in-addr.arpa'.length).split('.').filter(Boolean);
    if (parts.length !== 4) return null;
    const ipv4 = parts.reverse().join('.');
    return normalizeIpLiteral(ipv4);
  }
  if (d.endsWith('.ip6.arpa')) {
    const nibbles = d.slice(0, -'.ip6.arpa'.length).split('.').filter(Boolean);
    if (nibbles.length !== 32) return null;
    let hex = nibbles.reverse().join('');
    const groups: string[] = [];
    for (let i = 0; i < 32; i += 4) groups.push(hex.slice(i, i + 4));
    return normalizeIpLiteral(groups.join(':'));
  }
  return null;
}

function ipv4ToInt(ip: string): number | null {
  const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const nums = m.slice(1).map(Number);
  if (nums.some(n => n > 255)) return null;
  return 1;
}

export class LocalRecordsEngine {
  private static instance: LocalRecordsEngine;

  private hosts = new Map<string, { v4: string[]; v6: string[] }>();
  private txt = new Map<string, string[]>();
  private cname = new Map<string, string>();
  /** 启用模块的 dns.hosts 映射（按模块/声明顺序，首条命中生效） */
  private moduleHosts: ModuleHostRule[] = [];

  static get(): LocalRecordsEngine {
    if (!LocalRecordsEngine.instance) LocalRecordsEngine.instance = new LocalRecordsEngine();
    return LocalRecordsEngine.instance;
  }

  /** 写入启用模块的 dns.hosts（不依赖 Store 规则，reload() 不会清空） */
  setModuleHosts(rows: Array<{ pattern: string; values: string[] }>): void {
    const list: ModuleHostRule[] = [];
    for (const row of rows || []) {
      const rawPattern = String(row?.pattern || '').trim().toLowerCase();
      if (!rawPattern) continue;
      const ipKey = normalizeIpLiteral(rawPattern);
      const ips: string[] = [];
      const domains: string[] = [];
      for (const rawVal of row.values || []) {
        const sv = String(rawVal || '').trim();
        if (!sv) continue;
        const ip = normalizeIpLiteral(sv);
        if (ip) ips.push(ip);
        else if (!/[*?]/.test(sv)) domains.push(sv.toLowerCase().replace(/\.$/, ''));
      }
      if (ips.length === 0 && domains.length === 0) continue;
      list.push({
        pattern: rawPattern,
        isIpKey: Boolean(ipKey),
        ipCanonical: ipKey || undefined,
        ips,
        domains,
        re: ipKey ? undefined : globToRegExp(rawPattern),
      });
    }
    this.moduleHosts = list;
  }

  reload(): void {
    const store = Store.get();
    this.hosts.clear();
    this.txt.clear();
    this.cname.clear();

    // hosts-file format: "1.2.3.4 host1 host2 ..." or "::1 host"
    for (let line of store.getRule('local_hosts').split('\n')) {
      line = line.trim();
      if (!line || line.startsWith('#')) continue;
      const parts = line.split(/\s+/);
      if (parts.length < 2) continue;
      const ip = parts[0];
      const isV6 = ip.includes(':');
      if (!isV6 && ipv4ToInt(ip) === null) continue;
      for (const host of parts.slice(1)) {
        const h = host.toLowerCase();
        if (!this.hosts.has(h)) this.hosts.set(h, { v4: [], v6: [] });
        const entry = this.hosts.get(h)!;
        (isV6 ? entry.v6 : entry.v4).push(ip);
      }
    }

    // txt-record: "domain text..."
    for (let line of store.getRule('txt_records').split('\n')) {
      line = line.trim();
      if (!line || line.startsWith('#')) continue;
      const idx = line.indexOf(' ');
      if (idx < 0) continue;
      const domain = line.slice(0, idx).toLowerCase();
      const text = line.slice(idx + 1);
      if (!this.txt.has(domain)) this.txt.set(domain, []);
      this.txt.get(domain)!.push(text);
    }

    // cname: "domain target"
    for (let line of store.getRule('cname_records').split('\n')) {
      line = line.trim();
      if (!line || line.startsWith('#')) continue;
      const parts = line.split(/\s+/);
      if (parts.length < 2) continue;
      this.cname.set(parts[0].toLowerCase(), parts[1].toLowerCase());
    }
  }

  lookup(domain: string, qtype: number): LocalRecordResult | null {
    const d = domain.toLowerCase().replace(/\.$/, '');

    // PTR 反查：模块 dns.hosts 的 IP 键 → 域名
    if (qtype === 12) {
      const ip = reverseArpaToIp(d) || normalizeIpLiteral(d);
      if (ip) {
        for (const r of this.moduleHosts) {
          if (!r.isIpKey || r.ipCanonical !== ip || r.domains.length === 0) continue;
          return {
            kind: 'answer',
            records: [{ name: d, type: 12, typeName: 'PTR', class: 1, ttl: 300, data: r.domains[0] }],
          };
        }
      }
      return null;
    }

    if (qtype === 16) {
      const txts = this.txt.get(d);
      if (txts && txts.length) {
        return {
          kind: 'answer',
          records: txts.map(t => ({ name: d, type: 16, typeName: 'TXT', class: 1, ttl: 300, data: t })),
        };
      }
    }

    if (qtype === 1 || qtype === 28) {
      const host = this.hosts.get(d);
      if (host) {
        const ips = qtype === 28 ? host.v6 : host.v4;
        if (ips.length) {
          return {
            kind: 'answer',
            records: ips.map(ip => ({
              name: d,
              type: qtype,
              typeName: qtype === 28 ? 'AAAA' : 'A',
              class: 1,
              ttl: 300,
              data: ip,
            })),
          };
        }
      }
      const target = this.cname.get(d);
      if (target) {
        return {
          kind: 'cname',
          cnameTarget: target,
          records: [{ name: d, type: 5, typeName: 'CNAME', class: 1, ttl: 300, data: target }],
        };
      }
      // 模块 dns.hosts：按声明顺序首条命中；全 IP 直接应答，含域名则走别名继续解析
      for (const r of this.moduleHosts) {
        if (r.isIpKey) continue;
        if (!r.re || !r.re.test(d)) continue;
        if (r.domains.length > 0) {
          const alias = r.domains[0];
          return {
            kind: 'cname',
            cnameTarget: alias,
            records: [{ name: d, type: 5, typeName: 'CNAME', class: 1, ttl: 300, data: alias }],
          };
        }
        const ips = qtype === 28 ? r.ips.filter((ip) => ip.includes(':')) : r.ips.filter((ip) => !ip.includes(':'));
        if (ips.length > 0) {
          return {
            kind: 'answer',
            records: ips.map((ip) => ({
              name: d,
              type: qtype,
              typeName: qtype === 28 ? 'AAAA' : 'A',
              class: 1,
              ttl: 300,
              data: ip,
            })),
          };
        }
        break;
      }
    }

    return null;
  }
}
