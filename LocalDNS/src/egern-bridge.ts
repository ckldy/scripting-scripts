/**
 * src/egern-bridge.ts
 *
 * Egern 本地桥接：
 * - ctx.ssh → Scripting SSHClient（回环 + 令牌鉴权）
 * - Egern Widget DSL 渲染沙箱 → /api/v1/egern/widget/render
 * - 小组件列表与快照落盘
 */

import { Path, Script } from 'scripting';
import { SurgeDatabase } from './surge-db';
import { SurgeService } from './surge-service';
import { getEgernBridgeToken, isLoopbackAddress } from './egern-token';
import { normalizeEgernWidgetDsl } from './egern-widget';

// ==================== 通用 HTTP 辅助 ====================

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-LocalDNS-Bridge',
};

function jsonResp(data: any, status = 200): HttpResponse {
  const body = Data.fromRawString(JSON.stringify(data), 'utf-8');
  return HttpResponse.raw(status, status === 200 ? 'OK' : 'Error', { headers: JSON_HEADERS, body });
}

export interface EgernBridgeResult {
  status: number;
  data: any;
}

function br(data: any, status = 200): EgernBridgeResult {
  return { status, data };
}

function parseBody(req: HttpRequest): any {
  try {
    const raw = req.body ? req.body.toRawString('utf-8') : '';
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function getHeader(req: HttpRequest, name: string): string {
  const target = name.toLowerCase();
  const headers = (req && req.headers) || {};
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return String(v ?? '');
  }
  return '';
}

function parseQuery(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  const idx = path.indexOf('?');
  if (idx < 0) return out;
  const qs = path.slice(idx + 1);
  for (const part of qs.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const k = eq >= 0 ? part.slice(0, eq) : part;
    const v = eq >= 0 ? part.slice(eq + 1) : '';
    try {
      out[decodeURIComponent(k.replace(/\+/g, ' '))] = decodeURIComponent(v.replace(/\+/g, ' '));
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function getRequestQuery(req: HttpRequest, path: string): Record<string, string> {
  if (path.indexOf('?') >= 0) return parseQuery(path);
  const out: Record<string, string> = {};
  const target = req && typeof (req as any).target === 'string' ? String((req as any).target) : '';
  if (target.indexOf('?') >= 0) Object.assign(out, parseQuery(target));
  const qp = (req as any)?.queryParams;
  if (Array.isArray(qp)) {
    for (const item of qp) {
      if (!item || typeof item !== 'object') continue;
      const k = item.key !== undefined ? item.key : item.name;
      if (k !== undefined && k !== null && out[String(k)] === undefined) {
        out[String(k)] = String(item.value === undefined || item.value === null ? '' : item.value);
      }
    }
  }
  return out;
}

function randomId(prefix: string): string {
  const seed = `${Date.now()}-${Math.random()}-${Math.random()}`;
  try {
    return `${prefix}${Crypto.sha256(Data.fromRawString(seed, 'utf-8')).toHexString().slice(0, 20)}`;
  } catch {
    return `${prefix}${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
  }
}

// ==================== ctx.ssh 本地桥 ====================

export interface SshBridgeConnectOptions {
  host: string;
  port?: number;
  username: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  timeout?: number;
}

export interface SshConnector {
  connect(options: SshBridgeConnectOptions): Promise<any>;
}

function detectPrivateKeyKind(pem: string): 'ed25519' | 'rsa' {
  const text = String(pem || '');
  if (/BEGIN RSA PRIVATE KEY/i.test(text) || /ssh-rsa/.test(text)) return 'rsa';
  if (/BEGIN OPENSSH PRIVATE KEY/i.test(text)) {
    try {
      const b64 = text.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
      const bin = typeof atob === 'function' ? atob(b64) : '';
      if (bin.includes('ssh-rsa')) return 'rsa';
      if (bin.includes('ssh-ed25519')) return 'ed25519';
    } catch {}
  }
  return 'ed25519';
}

const defaultSshConnector: SshConnector = {
  async connect(o: SshBridgeConnectOptions): Promise<any> {
    const G: any = globalThis as any;
    const SSHCls = G.SSHClient;
    const Auth = G.SSHAuthenticationMethod;
    if (!SSHCls || !Auth) throw new Error('当前 Scripting 运行环境不支持 SSHClient');
    let method: any = null;
    if (o.password) {
      method = Auth.passwordBased(o.username, o.password);
    } else if (o.privateKey) {
      const keyData = Data.fromRawString(o.privateKey, 'utf-8');
      const passData = o.passphrase ? Data.fromRawString(o.passphrase, 'utf-8') : undefined;
      const kind = detectPrivateKeyKind(o.privateKey);
      if (kind === 'rsa') {
        method = Auth.rsa(o.username, keyData, passData) || Auth.ed25519(o.username, keyData, passData);
      } else {
        method = Auth.ed25519(o.username, keyData, passData) || Auth.rsa(o.username, keyData, passData);
      }
    }
    if (!method) throw new Error('缺少有效认证方式（password 或 privateKey）');
    const client = await SSHCls.connect({
      host: o.host,
      port: o.port || 22,
      authenticationMethod: method,
      reconnect: 'never',
    });
    return client;
  },
};

let sshConnector: SshConnector = defaultSshConnector;

/** 测试注入自定义 SSH 连接器；传 null 恢复默认 SSHClient */
export function setEgernSshConnector(connector: SshConnector | null): void {
  sshConnector = connector || defaultSshConnector;
}

interface SshBridgeSession {
  id: string;
  client: any;
  sftp: any | null;
  lastUsed: number;
}

const sshSessions = new Map<string, SshBridgeSession>();
const SSH_IDLE_MS = 5 * 60 * 1000;

async function closeBridgeSession(s: SshBridgeSession): Promise<void> {
  try {
    if (s.sftp && typeof s.sftp.close === 'function') await s.sftp.close();
  } catch {}
  try {
    if (s.client && typeof s.client.close === 'function') await s.client.close();
  } catch {}
}

async function sweepSshSessions(force = false): Promise<void> {
  const now = Date.now();
  const stale: SshBridgeSession[] = [];
  for (const s of sshSessions.values()) {
    if (force || now - s.lastUsed > SSH_IDLE_MS) stale.push(s);
  }
  for (const s of stale) {
    sshSessions.delete(s.id);
    await closeBridgeSession(s);
  }
}

export async function shutdownEgernSshSessions(): Promise<void> {
  await sweepSshSessions(true);
}

export function getEgernSshSessionCount(): number {
  return sshSessions.size;
}

function bytesToBase64(bytes: Uint8Array): string {
  const table = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += table.charAt(b0 >> 2);
    out += table.charAt(((b0 & 3) << 4) | (b1 >> 4));
    out += i + 1 < bytes.length ? table.charAt(((b1 & 15) << 2) | (b2 >> 6)) : '=';
    out += i + 2 < bytes.length ? table.charAt(b2 & 63) : '=';
  }
  return out;
}

function stringToBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 255;
  return out;
}

function dataToUtf8(data: any): string {
  try {
    if (data && typeof data.toUTF8 === 'function') return String(data.toUTF8());
  } catch {}
  try {
    if (data && typeof data.toRawString === 'function') return String(data.toRawString('utf-8'));
  } catch {}
  return data === undefined || data === null ? '' : String(data);
}

function dataToBase64(data: any): string {
  try {
    if (data && typeof data.toBase64 === 'function') {
      const b64 = String(data.toBase64());
      if (b64 && !b64.includes('[object')) return b64;
    }
  } catch {}
  try {
    if (data && typeof data.toUint8Array === 'function') {
      const u = data.toUint8Array();
      if (u instanceof Uint8Array) return bytesToBase64(u);
    }
  } catch {}
  try {
    return bytesToBase64(stringToBytes(dataToUtf8(data)));
  } catch {}
  return '';
}

function toData(value: any, encoding?: string): any {
  const enc = String(encoding || 'utf8').toLowerCase();
  if (enc === 'base64') return Data.fromBase64(String(value ?? ''));
  return Data.fromRawString(String(value ?? ''), 'utf-8');
}

async function handleSshSftp(session: SshBridgeSession, body: any): Promise<{ success: boolean; result?: any; error?: string }> {
  const op = String(body.op || '');
  const path = String(body.path || '');
  if (!op) return { success: false, error: 'Missing sftp op' };
  try {
    if (!session.sftp) session.sftp = await session.client.openSFTP();
    const sftp = session.sftp;
    if (op === 'readFile') {
      const f = await sftp.openFile(path, ['read']);
      try {
        const data = await f.readAll();
        const enc = String(body.encoding || '').toLowerCase();
        if (enc === 'utf8') return { success: true, result: { data: dataToUtf8(data) } };
        return { success: true, result: { base64: dataToBase64(data) } };
      } finally {
        try { await f.close(); } catch {}
      }
    }
    if (op === 'writeFile' || op === 'appendFile') {
      const f = await sftp.openFile(path, op === 'writeFile' ? ['write', 'create', 'truncate'] : ['write', 'append', 'create']);
      try {
        await f.write(toData(body.data, body.encoding));
      } finally {
        try { await f.close(); } catch {}
      }
      return { success: true };
    }
    if (op === 'readdir') {
      const entries = await sftp.readDirectory(path);
      const list = (Array.isArray(entries) ? entries : []).map((e: any) => {
        const isDir = /^d/.test(String(e.longname || ''));
        return {
          name: String(e.filename || ''),
          filename: String(e.filename || ''),
          isDirectory: isDir,
          isFile: !isDir,
          size: e.attributes && e.attributes.size !== undefined ? e.attributes.size : undefined,
          attributes: e.attributes,
        };
      });
      return { success: true, result: list };
    }
    if (op === 'mkdir') {
      await sftp.createDirectory(path);
      return { success: true };
    }
    if (op === 'rm') {
      try {
        await sftp.remove(path);
      } catch {
        await sftp.removeDirectory(path);
      }
      return { success: true };
    }
    if (op === 'rename') {
      await sftp.rename(path, String(body.newPath || ''));
      return { success: true };
    }
    if (op === 'close') {
      try { await sftp.close(); } catch {}
      session.sftp = null;
      return { success: true };
    }
    return { success: false, error: `Unsupported sftp op: ${op}` };
  } catch (e: any) {
    return { success: false, error: e && e.message ? String(e.message) : String(e) };
  }
}

async function handleSshRoute(
  req: HttpRequest,
  path: string,
  method: string,
  db: SurgeDatabase
): Promise<EgernBridgeResult | null> {
  if (!path.startsWith('/api/v1/egern/ssh/')) return null;
  const action = path.slice('/api/v1/egern/ssh/'.length).split('?')[0];
  if (method !== 'POST') return br({ success: false, error: 'Method not allowed' }, 405);
  if (!isLoopbackAddress(req.address)) {
    return br({ success: false, error: 'Forbidden: loopback only' }, 403);
  }
  const token = await getEgernBridgeToken(db);
  if (getHeader(req, 'x-localdns-bridge') !== token) {
    return br({ success: false, error: 'Forbidden: invalid bridge token' }, 403);
  }
  await sweepSshSessions(false);
  const body = parseBody(req);

  try {
    if (action === 'connect') {
      const host = String(body.host || '').trim();
      const username = String(body.username || '').trim();
      if (!host || !username) return br({ success: false, error: 'Missing host or username' }, 400);
      if (!body.password && !body.privateKey) return br({ success: false, error: 'Missing password or privateKey' }, 400);
      const port = body.port !== undefined && Number(body.port) > 0 ? Number(body.port) : 22;
      const client = await sshConnector.connect({
        host,
        port,
        username,
        password: body.password ? String(body.password) : undefined,
        privateKey: body.privateKey ? String(body.privateKey) : undefined,
        passphrase: body.passphrase ? String(body.passphrase) : undefined,
        timeout: body.timeout !== undefined ? Number(body.timeout) : undefined,
      });
      const id = randomId('egs_');
      sshSessions.set(id, { id, client, sftp: null, lastUsed: Date.now() });
      return br({ success: true, sessionId: id });
    }

    if (action === 'exec') {
      const session = sshSessions.get(String(body.sessionId || ''));
      if (!session) return br({ success: false, error: 'SSH session not found' }, 404);
      session.lastUsed = Date.now();
      const command = String(body.command || '');
      const encoding = String(body.encoding || 'utf8') === 'binary' ? 'binary' : 'utf8';
      try {
        const raw = await session.client.executeCommand(command, {
          includeStderr: true,
          inShell: body.inShell === true,
          encoding,
        });
        if (encoding === 'binary') {
          return br({
            success: true,
            result: { code: 0, stdout: dataToBase64(raw), stderr: '', encoding: 'binary' },
          });
        }
        return br({
          success: true,
          result: { code: 0, stdout: raw === undefined || raw === null ? '' : String(raw), stderr: '', encoding: 'utf8' },
        });
      } catch (e: any) {
        return br({
          success: true,
          result: {
            code: 1,
            stdout: '',
            stderr: e && e.message ? String(e.message) : String(e),
            encoding,
          },
        });
      }
    }

    if (action === 'sftp') {
      const session = sshSessions.get(String(body.sessionId || ''));
      if (!session) return br({ success: false, error: 'SSH session not found' }, 404);
      session.lastUsed = Date.now();
      const res = await handleSshSftp(session, body);
      return br(res, res.success ? 200 : 502);
    }

    if (action === 'close') {
      const session = sshSessions.get(String(body.sessionId || ''));
      if (session) {
        sshSessions.delete(session.id);
        await closeBridgeSession(session);
      }
      return br({ success: true });
    }

    return br({ success: false, error: 'Unknown SSH bridge endpoint' }, 404);
  } catch (e: any) {
    return br({ success: false, error: e && e.message ? String(e.message) : String(e) }, 502);
  }
}

// ==================== Widget 渲染沙箱 ====================

const WIDGET_STORAGE_PATH = () => Path.join(Script.directory, 'web', 'data', 'egern_widget_storage.json');
const WIDGET_SNAPSHOT_PATH = () => Path.join(Script.directory, 'web', 'data', 'egern_widget_snapshot.json');

async function loadWidgetStorage(): Promise<Record<string, string>> {
  try {
    const p = WIDGET_STORAGE_PATH();
    if (!FileManager.existsSync(p)) return {};
    const raw = await FileManager.readAsString(p);
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj)) out[k] = v === null || v === undefined ? '' : String(v);
      return out;
    }
  } catch {}
  return {};
}

async function saveWidgetStorage(map: Record<string, string>): Promise<void> {
  try {
    const p = WIDGET_STORAGE_PATH();
    const dir = Path.join(Script.directory, 'web', 'data');
    try { await FileManager.createDirectory(dir, true); } catch {}
    await FileManager.writeAsString(p, JSON.stringify(map));
  } catch {}
}

function makeWidgetHttpClient(): any {
  const request = (method: string, input: any, cb: any) => {
    const opts = typeof input === 'string' ? { url: input } : (input || {});
    const url = String(opts.url || '');
    const headers: Record<string, string> = {};
    if (opts.headers && typeof opts.headers === 'object') {
      for (const [k, v] of Object.entries(opts.headers)) headers[k] = String(v);
    }
    const init: any = { method: method.toUpperCase(), headers };
    if (opts.body !== undefined && opts.body !== null && method !== 'get' && method !== 'head') {
      init.body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body);
    }
    const ms = Number(opts.timeout) > 0 ? Number(opts.timeout) * 1000 : 0;
    let timer: any = null;
    const ctrl = typeof AbortController !== 'undefined' && ms > 0 ? new AbortController() : null;
    if (ctrl) {
      init.signal = ctrl.signal;
      timer = setTimeout(() => { try { ctrl.abort(); } catch {} }, ms);
    }
    fetch(url, init)
      .then(async (res: any) => {
        if (timer !== null) { try { clearTimeout(timer); } catch {} }
        const respHeaders: Record<string, string> = {};
        try {
          if (res.headers && typeof res.headers.forEach === 'function') {
            res.headers.forEach((v: string, k: string) => { respHeaders[k] = v; });
          }
        } catch {}
        let text = '';
        try { text = await res.text(); } catch {}
        cb(null, { status: res.status, headers: respHeaders }, text);
      })
      .catch((err: any) => {
        if (timer !== null) { try { clearTimeout(timer); } catch {} }
        cb(err && err.message ? err.message : String(err), null, null);
      });
  };
  const client: any = {};
  for (const m of ['get', 'post', 'put', 'delete', 'head', 'options', 'patch']) {
    client[m] = (input: any, cb: any) => request(m, input, cb);
  }
  return client;
}

async function executeWidgetCode(code: string, globals: Record<string, any>, timeoutMs = 15000): Promise<any> {
  const g: any = globalThis as any;
  const saved: Array<{ key: string; had: boolean; value: any }> = [];
  for (const [k, v] of Object.entries(globals)) {
    saved.push({ key: k, had: Object.prototype.hasOwnProperty.call(g, k), value: g[k] });
    g[k] = v;
  }
  let settled = false;
  let resolveDone: ((v: any) => void) | null = null;
  const donePromise = new Promise<any>((resolve) => { resolveDone = resolve; });
  g.$done = (obj: any) => {
    if (settled) return;
    settled = true;
    try { resolveDone!(obj); } catch {}
  };
  let timer: any = null;
  try {
    (0, eval)(code);
    const result = await Promise.race([
      donePromise,
      new Promise<any>((resolve) => {
        timer = setTimeout(() => resolve('__EGERN_WIDGET_TIMEOUT__'), timeoutMs);
      }),
    ]);
    if (result === '__EGERN_WIDGET_TIMEOUT__') throw new Error('Widget script timeout');
    return result;
  } finally {
    if (timer !== null) { try { clearTimeout(timer); } catch {} }
    for (const s of saved) {
      if (s.had) g[s.key] = s.value;
      else {
        try { delete g[s.key]; } catch { g[s.key] = undefined; }
      }
    }
  }
}

async function saveWidgetSnapshot(payload: any): Promise<void> {
  try {
    const dir = Path.join(Script.directory, 'web', 'data');
    try { await FileManager.createDirectory(dir, true); } catch {}
    await FileManager.writeAsString(WIDGET_SNAPSHOT_PATH(), JSON.stringify(payload));
  } catch {}
}

async function readActiveWidgetFlag(db: SurgeDatabase): Promise<{ moduleId: string; name: string } | null> {
  try {
    const raw = await db.getOptimizationFlag('egern_active_widget', '');
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (obj && typeof obj.moduleId === 'string' && typeof obj.name === 'string') return obj;
  } catch {}
  return null;
}

async function handleWidgetsRoute(
  req: HttpRequest,
  path: string,
  method: string,
  db: SurgeDatabase,
  service: SurgeService
): Promise<EgernBridgeResult | null> {
  const cleanPath = path.split('?')[0];
  if (!cleanPath.startsWith('/api/v1/egern/widget')) return null;
  if (!isLoopbackAddress(req.address)) {
    return br({ success: false, error: 'Forbidden: loopback only' }, 403);
  }

  if (cleanPath === '/api/v1/egern/widgets' && method === 'GET') {
    const widgets = await db.getActiveWidgets();
    let active = await readActiveWidgetFlag(db);
    if (active && !widgets.some((w) => w.module_id === active!.moduleId && w.name === active!.name)) {
      active = null;
    }
    let modules: any[] = [];
    try { modules = await db.getModules(); } catch {}
    const nameMap = new Map<string, string>();
    for (const m of modules) nameMap.set(m.id, m.name);
    return br({
      success: true,
      active,
      widgets: widgets.map((w) => ({
        ...w,
        moduleName: nameMap.get(w.module_id) || w.module_id,
        active: Boolean(active && active.moduleId === w.module_id && active.name === w.name),
      })),
    });
  }

  if (cleanPath === '/api/v1/egern/widget/render' && method === 'GET') {
    const query = getRequestQuery(req, path);
    const family = query.family || 'systemSmall';
    const explicitWidget = Boolean(query.moduleId || query.module || query.name || query.widget);
    let moduleId = query.moduleId || query.module || '';
    let wname = query.name || query.widget || '';
    if (!moduleId || !wname) {
      const active = await readActiveWidgetFlag(db);
      if (active) {
        moduleId = active.moduleId;
        wname = active.name;
      } else {
        const all = await db.getActiveWidgets();
        if (all.length > 0) {
          moduleId = all[0].module_id;
          wname = all[0].name;
        }
      }
    }
    if (!moduleId || !wname) return br({ success: false, error: '未配置任何 Egern 小组件' }, 404);
    let widgets = await db.listModuleWidgets(moduleId);
    let widget = widgets.find((w) => w.name === wname);
    if (!widget && !explicitWidget) {
      const all = await db.getActiveWidgets();
      for (const alt of all) {
        if (alt.module_id === moduleId && alt.name === wname) continue;
        const altWidgets = await db.listModuleWidgets(alt.module_id);
        const found = altWidgets.find((w) => w.name === alt.name);
        if (found) {
          moduleId = alt.module_id;
          wname = alt.name;
          widget = found;
          break;
        }
      }
    }
    if (!widget) return br({ success: false, error: 'Widget not found' }, 404);
    const rules = await db.listModuleHttpRules(moduleId);
    const scriptName = widget.script_name || widget.name;
    const rule = rules.find(
      (r) => r.rule_type === 'script' && r.sub_type === 'generic' && (r.script_name || '') === scriptName
    );
    if (!rule) return br({ success: false, error: `未找到关联的 generic 脚本: ${scriptName}` }, 404);

    let rel = await service.ensureEgernScriptPublished(moduleId, rule, false);
    let code = '';
    if (rel) {
      try {
        const abs = Path.join(Script.directory, 'web', 'scripts', rel);
        if (FileManager.existsSync(abs)) code = await FileManager.readAsString(abs);
      } catch {}
    }
    if (!code) {
      rel = await service.ensureEgernScriptPublished(moduleId, rule, true);
      if (rel) {
        try {
          const abs = Path.join(Script.directory, 'web', 'scripts', rel);
          if (FileManager.existsSync(abs)) code = await FileManager.readAsString(abs);
        } catch {}
      }
    }
    if (!code) return br({ success: false, error: '小组件脚本未发布或抓取失败' }, 502);

    const scriptEnv: Record<string, string> = {};
    try {
      if (rule.argument) {
        const obj = JSON.parse(rule.argument);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          for (const [k, v] of Object.entries(obj)) scriptEnv[k] = v === null || v === undefined ? '' : String(v);
        }
      }
    } catch {}
    const moduleEnv = await db.getModuleEnv(moduleId);
    // Egern 优先级：模块 > 小组件 > 脚本；模块 env 键已在转换脚本中固化，不被小组件覆盖
    const widgetOverrides: Record<string, string> = {};
    for (const [k, v] of Object.entries(widget.env || {})) {
      if (!Object.prototype.hasOwnProperty.call(moduleEnv, k)) widgetOverrides[k] = v;
    }
    const storage = await loadWidgetStorage();
    const storageProxy = {
      read: (k: string) => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null),
      write: (v: any, k: string) => {
        if (v === null || v === undefined) delete storage[k];
        else storage[k] = String(v);
        void saveWidgetStorage(storage);
        return true;
      },
    };
    const globals: Record<string, any> = {
      $httpClient: makeWidgetHttpClient(),
      $persistentStore: storageProxy,
      $notification: { post: () => {} },
      $network: { wifi: { ssid: null, bssid: null }, v4: {}, v6: {}, 'cellular-data': {}, dns: [] },
      $utils: { geoip: () => null, ipasn: () => null, ipaso: () => null },
      $environment: { 'surge-version': 'LocalDNS', language: 'zh-CN' },
      $script: { name: scriptName, startTime: Date.now() },
      $argument: JSON.stringify({ ...scriptEnv, ...widgetOverrides, ...moduleEnv }),
      __EGERN_WIDGET_FAMILY: family,
      __EGERN_WIDGET_ENV: widgetOverrides,
    };
    let dsl: any;
    try {
      dsl = await executeWidgetCode(code, globals, 15000);
    } catch (e: any) {
      return br({ success: false, error: `小组件脚本执行失败: ${e && e.message ? e.message : String(e)}` }, 502);
    }
    const normalized = normalizeEgernWidgetDsl(dsl, family);
    if (!normalized) {
      return br({ success: false, error: '小组件脚本未返回有效的 widget DSL' }, 502);
    }
    const payload = {
      success: true,
      moduleId,
      moduleName: (await db.getModule(moduleId))?.name || moduleId,
      name: wname,
      script_name: scriptName,
      family,
      updatedAt: Date.now(),
      dsl: normalized,
    };
    await saveWidgetSnapshot({ ...payload, success: undefined });
    await saveWidgetStorage(storage);
    return br(payload);
  }

  return br({ success: false, error: 'Unknown widget bridge endpoint' }, 404);
}

// ==================== 入口 ====================

export async function routeEgernBridge(
  req: HttpRequest,
  path: string,
  method: string
): Promise<EgernBridgeResult | null> {
  if (!path.startsWith('/api/v1/egern/')) return null;
  const db = SurgeDatabase.get();
  await db.init();
  if (path.startsWith('/api/v1/egern/ssh/')) {
    return await handleSshRoute(req, path, method, db);
  }
  const service = SurgeService.get();
  return await handleWidgetsRoute(req, path, method, db, service);
}

export async function handleEgernBridgeRequest(
  req: HttpRequest,
  path: string,
  method: string
): Promise<HttpResponse | null> {
  if (!path.startsWith('/api/v1/egern/')) return null;
  if (method === 'OPTIONS') {
    return HttpResponse.raw(204, 'No Content', { headers: JSON_HEADERS });
  }
  const result = await routeEgernBridge(req, path, method);
  if (!result) return jsonResp({ success: false, error: 'Unknown bridge endpoint' }, 404);
  return jsonResp(result.data, result.status);
}
