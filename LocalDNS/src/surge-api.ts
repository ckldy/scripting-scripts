/**
 * src/surge-api.ts
 *
 * LocalDNS × Surge 联动 API 路由处理器
 * 1. 统一调度模块 (/surge/hub.sgmodule)
 * 2. 动态 RULE-SET 分流订阅 (/rules/:group.list)
 * 3. 模块管理接口 (/api/v1/surge/modules/*)
 * 4. 分流组与规则接口 (/api/v1/surge/diversion/*)
 * 5. Surge HTTP API 联动状态与控制 (/api/v1/surge/config, status, outbound, policies, sync)
 * 6. 动态 DNS 解析路径与拓扑数据 (/api/v1/topology/flow)
 */

import { SurgeDatabase, type AppModule, type DiversionGroup, type DiversionRule, type SurgeConfig } from './surge-db';
import { SurgeService } from './surge-service';
import { AuditManager } from './audit';
import { Store } from './store';

function parseJsonBody(req: HttpRequest): any {
  try {
    const raw = req.body.toRawString('utf-8');
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/** 从请求 Host 头推回环端口，默认 9099（本地 DoH / Web UI 主端口） */
function requestPort(req: HttpRequest): number {
  try {
    const hdrs: any = (req as any).headers || {};
    for (const k of Object.keys(hdrs)) {
      if (k.toLowerCase() === 'host') {
        const port = Number(String(hdrs[k]).split(':').pop());
        if (port > 0) return port;
      }
    }
  } catch {}
  return 9099;
}

function jsonResponse(data: any, status = 200): HttpResponse {
  const jsonStr = JSON.stringify(data);
  const bodyData = Data.fromRawString(jsonStr, 'utf-8');
  return HttpResponse.raw(status, 'OK', {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    },
    body: bodyData,
  });
}

function textResponse(
  text: string,
  status = 200,
  contentType = 'text/plain; charset=utf-8',
  extraHeaders?: Record<string, string>
): HttpResponse {
  const bodyData = Data.fromRawString(text, 'utf-8');
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    ...(extraHeaders || {}),
  };
  return HttpResponse.raw(status, 'OK', {
    headers,
    body: bodyData,
  });
}

export async function handleSurgeApiRequest(req: HttpRequest, path: string, method: string): Promise<HttpResponse | null> {
  const db = SurgeDatabase.get();
  const service = SurgeService.get();

  // 1.0 单个模块脱水订阅端点: /surge/modules/:id.sgmodule 或 /api/v1/surge/modules/:id.sgmodule
  // 严格保留原模块的全部元数据、参数表格声明 (#!arguments)、占位符 ({{{key}}}) 与全部七层功能，仅剥离纯域名 REJECT 规则
  if (
    (path.startsWith('/surge/modules/') || path.startsWith('/api/v1/surge/modules/')) &&
    path.endsWith('.sgmodule')
  ) {
    if (method === 'GET') {
      const prefix = path.startsWith('/surge/modules/') ? '/surge/modules/' : '/api/v1/surge/modules/';
      const rawId = path.slice(prefix.length).replace(/\.sgmodule$/, '').trim();
      const modId = decodeURIComponent(rawId);
      let host = '127.0.0.1:9099';
      try {
        const hdrs: any = req.headers || {};
        for (const k of Object.keys(hdrs)) {
          if (k.toLowerCase() === 'host' && hdrs[k]) { host = String(hdrs[k]); break; }
        }
      } catch {}
      const cleaned = await service.getCleanedModuleContent(modId, `http://${host}`);
      if (!cleaned) {
        return textResponse('# 404 Module Not Found\n', 404, 'text/plain; charset=utf-8');
      }
      return textResponse(cleaned, 200, 'text/plain; charset=utf-8', {
        'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0',
        'Pragma': 'no-cache',
        'Expires': '0',
        'ETag': `"${Date.now().toString(36)}"`,
        'Last-Modified': new Date().toUTCString(),
      });
    }
  }

  // 1. 统一调度模块端点: /surge/hub.sgmodule 或 /api/v1/surge/hub.sgmodule
  if (path === '/surge/hub.sgmodule' || path === '/api/v1/surge/hub.sgmodule') {
    if (method === 'GET') {
      // 以当前请求 Host 作为内置脚本的 script-path 基地址（默认回环 9099）
      let host = '127.0.0.1:9099';
      try {
        const hdrs: any = req.headers || {};
        for (const k of Object.keys(hdrs)) {
          if (k.toLowerCase() === 'host' && hdrs[k]) { host = String(hdrs[k]); break; }
        }
      } catch {}
      const moduleContent = await service.compileUnifiedHubModule(`http://${host}`);
      return textResponse(moduleContent, 200, 'text/plain; charset=utf-8', {
        'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0',
        'Pragma': 'no-cache',
        'Expires': '0',
        'ETag': `"${Date.now().toString(36)}"`,
        'Last-Modified': new Date().toUTCString(),
      });
    }
  }

  // 1.1 自动生成完整的 Surge 配置文件 (.conf): /surge/localdns.conf, /surge/profile.conf, /api/v1/surge/config.conf
  if (
    path === '/surge/localdns.conf' ||
    path === '/surge/profile.conf' ||
    path === '/api/v1/surge/config.conf' ||
    path === '/api/v1/surge/localdns.conf'
  ) {
    if (method === 'GET') {
      const getParam = (k: string) => req.queryParams?.find((p) => p.key === k)?.value;
      const getHeader = (name: string): string => {
        if (!req.headers) return '';
        const lower = name.toLowerCase();
        for (const [k, v] of Object.entries(req.headers)) {
          if (k.toLowerCase() === lower) return v;
        }
        return '';
      };
      const reqHost = getHeader('host') || '127.0.0.1:9053';
      const host = getParam('host') || reqHost;
      const mode = (getParam('mode') === 'inline' ? 'inline' : 'ruleset') as 'ruleset' | 'inline';
      const apiKey = getParam('api_key') || getParam('key');
      const isDownload = getParam('download') === '1' || getParam('download') === 'true';

      const conf = await service.generateSurgeConfig({
        host,
        mode,
        apiKey,
      });

      const extraHeaders: Record<string, string> = {};
      if (isDownload) {
        extraHeaders['Content-Disposition'] = 'attachment; filename="LocalDNS.conf"';
      }

      return textResponse(conf, 200, 'text/plain; charset=utf-8', extraHeaders);
    }
  }

  // 1.2 在线生成并定制 Surge 配置参数: /api/v1/surge/generate-conf
  if (path === '/api/v1/surge/generate-conf' && method === 'POST') {
    const body = parseJsonBody(req);
    const getHeader = (name: string): string => {
      if (!req.headers) return '';
      const lower = name.toLowerCase();
      for (const [k, v] of Object.entries(req.headers)) {
        if (k.toLowerCase() === lower) return v;
      }
      return '';
    };
    const reqHost = getHeader('host') || '127.0.0.1:9053';
    const host = body.host || reqHost;
    const mode = (body.mode === 'inline' ? 'inline' : 'ruleset') as 'ruleset' | 'inline';
    const apiKey = body.api_key || body.apiKey;

    const conf = await service.generateSurgeConfig({
      host,
      mode,
      apiKey,
      customProxyNode: body.custom_proxy_node,
    });

    const downloadUrl = `/surge/localdns.conf?host=${encodeURIComponent(host)}&mode=${mode}&download=1`;
    const installUrl = `surge:///install-config?url=${encodeURIComponent(`http://${host}/surge/localdns.conf?mode=${mode}`)}`;

    return jsonResponse({
      success: true,
      conf,
      host,
      mode,
      downloadUrl,
      installUrl,
    });
  }

  // 2. 动态分流 RULE-SET 导出: /rules/:group.list 或 /api/v1/rules/:group.list
  if (path.startsWith('/rules/') || path.startsWith('/api/v1/rules/')) {
    let group = path.replace('/api/v1/rules/', '').replace('/rules/', '').trim();
    if (group.endsWith('.list')) group = group.slice(0, -5);
    group = group.split('?')[0];

    if (method === 'GET') {
      const rules = await db.getActiveRulesByGroup(group);
      const lines: string[] = [
        `# LocalDNS 动态分流规则集 [${group}]`,
        `# 规则条数: ${rules.length} · 自动生成时间: ${new Date().toISOString()}`,
        '',
      ];
      const sanitizePattern = (type: string, pattern: string): string => {
        const raw = (pattern || '').trim();
        // 正则 / UA 规则里的 # 可能是合法字符（如 [?#]），不能当注释删
        if (/REGEX|USER-AGENT/i.test(type)) return raw;
        // 域名与 IP 类规则绝不允许带行尾注释：Surge 会把 "# 注释" 当成 pattern 的一部分，
        // 规则静默失效（历史库中 43% 的 block 规则、几乎全部 proxy 规则曾因此不生效）。
        return raw.split('#')[0].split(' //')[0].trim();
      };
      for (const r of rules) {
        // 关键性能与防污染保障：
        // 域名分流规则集（特别是置顶的 block.list）必须保持纯域名规则（DOMAIN / DOMAIN-SUFFIX / DOMAIN-KEYWORD）。
        // 若混入 IP-CIDR，Surge 在未配置 no-resolve 时会被迫对每一个经过的域名执行本地 DNS 解析以检查 IP 匹配，
        // 导致境外/流媒体域名（如 *.googlevideo.com）被国内上游返回 GFW 污染假 IP（Facebook/HostRoyale 等），直接引发播放中断与换源死循环。
        if (group === 'block' && (r.match_type.includes('IP') || r.match_type.includes('GEOIP'))) {
          continue;
        }
        const comment = r.comment ? ` // ${r.comment}` : '';
        const safePattern = sanitizePattern(r.match_type, r.pattern);
        if (!safePattern) continue;
        lines.push(`${r.match_type},${safePattern}${comment}`);
      }
      return textResponse(lines.join('\n'), 200, 'text/plain; charset=utf-8');
    }
  }

  // 3. Surge 模块管理 (/api/v1/surge/modules)
  if (path === '/api/v1/surge/modules' || path === '/api/v1/surge/modules/') {
    if (method === 'GET') {
      const modules = await db.getModules();
      const extras = await db.getModuleExtrasCounts();
      const enriched = modules.map((m) => {
        const ex = extras[m.id] || { httpCaptureCount: 0, widgetCount: 0 };
        return {
          ...m,
          httpCaptureCount: ex.httpCaptureCount,
          hasHttpCaptures: ex.httpCaptureCount > 0,
          widgetCount: ex.widgetCount,
          hasWidgets: ex.widgetCount > 0,
        };
      });
      const checkedAt = Number(await db.getOptimizationFlag('modules_update_checked_at', '0')) || 0;
      return jsonResponse({ success: true, modules: enriched, checked_at: checkedAt });
    }
    if (method === 'POST') {
      const body = parseJsonBody(req);
      if (!body.content) {
        return jsonResponse({ error: 'Missing module content' }, 400);
      }
      const id = (body.id || `mod_${Date.now()}`).toLowerCase().replace(/[^a-z0-9_-]/g, '_');
      const name = body.name || id;
      const category = body.category || 'app';
      const sourceUrl = body.source_url || null;

      const parsed = await service.importModule(id, name, category, sourceUrl, body.content);
      return jsonResponse({
        success: true,
        id,
        name,
        format: parsed.format || 'surge',
        dnsRulesCount: parsed.dnsRules.length,
        mitmCount: parsed.mitmHosts.length,
        httpRulesCount: parsed.httpRules.length,
      });
    }
  }

  // 3.0 模块上游更新巡检（只对比哈希，不改正文/不触发同步）
  if (path === '/api/v1/surge/modules/check-updates' && (method === 'POST' || method === 'GET')) {
    const body = method === 'POST' ? parseJsonBody(req) : ({} as any);
    try {
      const ids = Array.isArray(body?.ids) ? body.ids.map((x: any) => String(x)) : undefined;
      const res = await service.checkModuleUpdates(ids);
      return jsonResponse({ success: true, ...res });
    } catch (e: any) {
      return jsonResponse({ success: false, error: e?.message || 'check updates failed' }, 502);
    }
  }

  // 3.0.1 读取缓存的更新状态（纯本地，无网络请求）
  if (path === '/api/v1/surge/modules/updates' && method === 'GET') {
    const modules = await db.getModules();
    const remote = modules.filter((m) => Boolean(m.source_url));
    const pending = remote.filter((m) => m.update_available);
    const checkedAt = Number(await db.getOptimizationFlag('modules_update_checked_at', '0')) || 0;
    return jsonResponse({
      success: true,
      total: remote.length,
      count: pending.length,
      checked_at: checkedAt,
      modules: pending.map((m) => ({ id: m.id, name: m.name, remote_name: m.remote_name || null })),
    });
  }

  // 3.0.5 Surge HTTP Capture 状态（对应 Egern http_captures 手动抓包）
  if (path === '/api/v1/surge/http-capture/status' && method === 'GET') {
    const res = await service.getSurgeHttpCaptureStatus();
    return jsonResponse({ success: res.ok, ...res }, res.ok ? 200 : 502);
  }
  if (path === '/api/v1/surge/http-capture/stop' && method === 'POST') {
    const res = await service.stopSurgeHttpCapture();
    return jsonResponse({ success: res.ok, ...res }, res.ok ? 200 : 502);
  }

  // 3.1 单个模块操作: /api/v1/surge/modules/:id (GET, DELETE)
  // 或 /api/v1/surge/modules/:id/toggle (POST)
  if (path.startsWith('/api/v1/surge/modules/')) {
    const sub = path.replace('/api/v1/surge/modules/', '').trim();
    const parts = sub.split('/');
    const modId = decodeURIComponent(parts[0]);

    if (parts.length === 2 && parts[1] === 'toggle' && method === 'POST') {
      const body = parseJsonBody(req);
      await db.setModuleEnabled(modId, Boolean(body.enabled));
      await service.reloadDnsBlockCache();
      service.scheduleSurgeSync();
      return jsonResponse({ success: true, id: modId, enabled: Boolean(body.enabled) });
    }

    // 从远程源重新下载并脱水该模块
    if (parts.length === 2 && parts[1] === 'refresh' && method === 'POST') {
      const r = await service.refreshModule(modId);
      if (!r.updated) return jsonResponse({ success: false, id: modId, error: r.error }, 400);
      return jsonResponse({ success: true, id: modId, rules: r.rules, changed: r.changed, name: r.name });
    }

    // Egern http_captures 管理: GET /:id/http-captures  POST /:id/http-captures/start  POST /:id/http-captures/stop
    if (parts.length >= 2 && parts[1] === 'http-captures') {
      const mod = await db.getModule(modId);
      if (!mod) return jsonResponse({ success: false, error: 'Module not found' }, 404);
      const action = parts[2] || '';
      if (!action && method === 'GET') {
        const info = await service.getModuleHttpCaptureInfo(modId);
        return jsonResponse({
          success: true,
          moduleId: modId,
          includes: info.captures.includes,
          excludes: info.captures.excludes,
          filter: info.filter,
        });
      }
      if (action === 'start' && method === 'POST') {
        const res = await service.startSurgeHttpCapture(modId);
        return jsonResponse({ success: res.ok, ...res }, res.ok ? 200 : 502);
      }
      if (action === 'stop' && method === 'POST') {
        const res = await service.stopSurgeHttpCapture();
        return jsonResponse({ success: res.ok, ...res }, res.ok ? 200 : 502);
      }
      return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
    }

    // Egern widgets 管理: GET /:id/widgets  POST /:id/widgets/active
    if (parts.length >= 2 && parts[1] === 'widgets') {
      const mod = await db.getModule(modId);
      if (!mod) return jsonResponse({ success: false, error: 'Module not found' }, 404);
      const action = parts[2] || '';
      if (!action && method === 'GET') {
        const widgets = await db.listModuleWidgets(modId);
        let genericNames = new Set<string>();
        try {
          const rows = await db.listModuleHttpRules(modId);
          genericNames = new Set(
            rows.filter((r) => r.rule_type === 'script' && r.sub_type === 'generic' && r.script_name).map((r) => String(r.script_name))
          );
        } catch {}
        let active: any = null;
        try {
          const raw = await db.getOptimizationFlag('egern_active_widget', '');
          if (raw) active = JSON.parse(raw);
        } catch {}
        return jsonResponse({
          success: true,
          moduleId: modId,
          widgets: widgets.map((w) => ({
            ...w,
            scriptFound: genericNames.has(w.script_name),
            active: Boolean(active && active.moduleId === modId && active.name === w.name),
          })),
        });
      }
      if (action === 'active' && method === 'POST') {
        const body = parseJsonBody(req);
        const wname = String(body.name || '').trim();
        if (!wname) return jsonResponse({ success: false, error: 'Missing widget name' }, 400);
        const widgets = await db.listModuleWidgets(modId);
        if (!widgets.some((w) => w.name === wname)) return jsonResponse({ success: false, error: 'Widget not found' }, 404);
        const active = { moduleId: modId, name: wname };
        await db.setOptimizationFlag('egern_active_widget', JSON.stringify(active));
        return jsonResponse({ success: true, ...active });
      }
      return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
    }

    // 模块参数管理: GET /api/v1/surge/modules/:id/arguments
    // POST /api/v1/surge/modules/:id/arguments
    // POST /api/v1/surge/modules/:id/arguments/reset
    if (parts.length >= 2 && parts[1] === 'arguments') {
      const isReset = parts.length === 3 && parts[2] === 'reset';
      if (isReset && method === 'POST') {
        try {
          const parsed = await service.resetModuleArguments(modId);
          return jsonResponse({
            success: true,
            id: modId,
            dnsRulesCount: parsed.dnsRules.length,
            mitmCount: parsed.mitmHosts.length,
            httpRulesCount: parsed.httpRules.length,
          });
        } catch (e: any) {
          return jsonResponse({ success: false, error: e?.message || String(e) }, 400);
        }
      }

      if (method === 'GET') {
        const mod = await db.getModule(modId);
        if (!mod) return jsonResponse({ error: 'Module not found' }, 404);
        const hasSchema = Boolean(mod.arguments_schema && mod.arguments_schema.length > 0);
        return jsonResponse({
          success: true,
          id: modId,
          name: mod.name,
          hasArguments: hasSchema,
          schema: mod.arguments_schema || [],
          desc: mod.arguments_desc || '',
          customArguments: mod.custom_arguments || {},
        });
      }

      if (method === 'POST') {
        const body = parseJsonBody(req);
        const customArgs = body.arguments;
        if (!customArgs || typeof customArgs !== 'object') {
          return jsonResponse({ error: 'Missing arguments payload' }, 400);
        }
        try {
          const parsed = await service.applyModuleArguments(modId, customArgs);
          return jsonResponse({
            success: true,
            id: modId,
            dnsRulesCount: parsed.dnsRules.length,
            mitmCount: parsed.mitmHosts.length,
            httpRulesCount: parsed.httpRules.length,
          });
        } catch (e: any) {
          return jsonResponse({ success: false, error: e?.message || String(e) }, 400);
        }
      }
    }

    if (parts.length === 1) {
      if (method === 'GET') {
        const mod = await db.getModule(modId);
        if (!mod) return jsonResponse({ error: 'Module not found' }, 404);
        return jsonResponse({ success: true, module: mod });
      }
      if (method === 'PUT') {
        const body = parseJsonBody(req);
        if (!body.content) {
          return jsonResponse({ error: 'Missing content' }, 400);
        }
        const parsed = await service.updateModuleContent(modId, body.name || modId, body.content);
        return jsonResponse({
          success: true,
          id: modId,
          dnsRulesCount: parsed.dnsRules.length,
          mitmCount: parsed.mitmHosts.length,
          httpRulesCount: parsed.httpRules.length,
        });
      }
      if (method === 'DELETE') {
        await db.deleteModule(modId);
        try {
          const rawActive = await db.getOptimizationFlag('egern_active_widget', '');
          if (rawActive) {
            const parsedActive = JSON.parse(rawActive);
            if (parsedActive && parsedActive.moduleId === modId) {
              await db.setOptimizationFlag('egern_active_widget', '');
            }
          }
        } catch {}
        await service.reloadDnsBlockCache();
        service.scheduleSurgeSync();
        return jsonResponse({ success: true, id: modId, deleted: true });
      }
    }
  }

  // 3.2 远程模块导入: /api/v1/surge/modules/import-remote
  if (path === '/api/v1/surge/modules/import-remote' && method === 'POST') {
    const body = parseJsonBody(req);
    if (!body.url) {
      return jsonResponse({ error: 'Missing remote module url' }, 400);
    }
    try {
      const res = await service.importRemoteModule(body.url, body.name, body.category || 'app');
      return jsonResponse({
        success: true,
        module: res.module,
        format: res.parsed.format || 'surge',
        dnsRulesCount: res.parsed.dnsRules.length,
        mitmCount: res.parsed.mitmHosts.length,
        httpRulesCount: res.parsed.httpRules.length,
      });
    } catch (e: any) {
      return jsonResponse({ error: e?.message || 'Remote module import failed' }, 502);
    }
  }

  // 3.3 一键更新全部远程模块: /api/v1/surge/modules/refresh-all
  if (path === '/api/v1/surge/modules/refresh-all' && method === 'POST') {
    try {
      const res = await service.refreshAllModules();
      return jsonResponse({ success: true, ...res });
    } catch (e: any) {
      return jsonResponse({ error: e?.message || 'Refresh all modules failed' }, 502);
    }
  }

  // 3.4 远程分流规则集登记、导入、刷新与安全删除
  if (path === '/api/v1/surge/remote-rulesets' || path === '/api/v1/surge/remote-rulesets/') {
    if (method === 'GET') {
      const sets = await db.listRemoteRuleSets();
      return jsonResponse({ success: true, count: sets.length, rule_sets: sets });
    }
    if (method === 'POST') {
      const body = parseJsonBody(req);
      if (!body.url || !body.group_id) {
        return jsonResponse({ error: 'Missing url or group_id' }, 400);
      }
      try {
        const res = await service.importRemoteRules(body.group_id, body.url, 'append', body.name);
        return jsonResponse({ success: true, ...res });
      } catch (e: any) {
        return jsonResponse({ error: e?.message || 'Import failed' }, 502);
      }
    }
  }

  if (path === '/api/v1/surge/remote-rulesets/refresh' && method === 'POST') {
    const body = parseJsonBody(req);
    try {
      const res = await service.refreshRemoteRuleSets(body.url);
      return jsonResponse({ success: true, ...res });
    } catch (e: any) {
      return jsonResponse({ error: e?.message || 'Refresh remote rule sets failed' }, 502);
    }
  }

  if (path === '/api/v1/surge/remote-rulesets/delete' && (method === 'POST' || method === 'DELETE')) {
    const body = parseJsonBody(req);
    const getParam = (k: string) => req.queryParams?.find((p) => p.key === k)?.value;
    const url = body.url || getParam('url');
    if (!url) {
      return jsonResponse({ error: 'Missing url' }, 400);
    }
    try {
      const res = await service.safeDeleteRemoteRuleSet(url);
      return jsonResponse({ success: true, url, ...res });
    } catch (e: any) {
      return jsonResponse({ error: e?.message || 'Safe delete failed' }, 500);
    }
  }

  if (path === '/api/v1/surge/remote-rulesets/toggle' && method === 'POST') {
    const body = parseJsonBody(req);
    const getParam = (k: string) => req.queryParams?.find((p) => p.key === k)?.value;
    const url = body.url || getParam('url');
    if (!url) {
      return jsonResponse({ error: 'Missing url' }, 400);
    }
    const enabled = body.enabled !== undefined ? Boolean(body.enabled) : true;
    try {
      const res = await service.setRemoteRuleSetEnabled(url, enabled);
      return jsonResponse({ success: true, url, enabled, ...res });
    } catch (e: any) {
      return jsonResponse({ error: e?.message || 'Toggle failed' }, 500);
    }
  }

  // 4. 分流组管理: /api/v1/surge/diversion/groups
  if (path === '/api/v1/surge/diversion/groups' || path === '/api/v1/surge/diversion/groups/') {
    if (method === 'GET') {
      const groups = await db.getDiversionGroups();
      return jsonResponse({ success: true, groups });
    }
    if (method === 'POST') {
      const body = parseJsonBody(req);
      if (!body.id || !body.name || !body.surge_policy) {
        return jsonResponse({ error: 'Missing required group fields (id, name, surge_policy)' }, 400);
      }
      const group: DiversionGroup = {
        id: String(body.id).toLowerCase().trim(),
        name: String(body.name).trim(),
        surge_policy: String(body.surge_policy).trim(),
        enabled: body.enabled !== false,
        priority: Number(body.priority) || 0,
        description: body.description || null,
      };
      await db.saveDiversionGroup(group);
      service.scheduleSurgeSync();
      return jsonResponse({ success: true, group });
    }
  }

  // 4.1 分流组开关与删除: /api/v1/surge/diversion/groups/:id (toggle, delete)
  if (path.startsWith('/api/v1/surge/diversion/groups/')) {
    const sub = path.replace('/api/v1/surge/diversion/groups/', '').trim();
    const parts = sub.split('/');
    const groupId = decodeURIComponent(parts[0]);

    if (parts.length === 2 && parts[1] === 'toggle' && method === 'POST') {
      const body = parseJsonBody(req);
      await db.setDiversionGroupEnabled(groupId, Boolean(body.enabled));
      service.scheduleSurgeSync();
      return jsonResponse({ success: true, id: groupId, enabled: Boolean(body.enabled) });
    }

    if (parts.length === 1 && method === 'DELETE') {
      await db.deleteDiversionGroup(groupId);
      service.scheduleSurgeSync();
      return jsonResponse({ success: true, id: groupId, deleted: true });
    }
  }

  // 4.2 具体分流规则列表与新增: /api/v1/surge/diversion/rules
  if (path === '/api/v1/surge/diversion/rules' || path === '/api/v1/surge/diversion/rules/') {
    const getParam = (k: string) => req.queryParams?.find((p) => p.key === k)?.value;
    const groupId = getParam('group');
    const search = getParam('search') || getParam('q');
    const matchType = getParam('type') || getParam('match_type');
    const paged = getParam('paged') === '1' || getParam('paged') === 'true' || search !== undefined || getParam('limit') !== undefined;

    if (method === 'GET') {
      if (paged) {
        const limit = Number(getParam('limit')) || 50;
        const offset = Number(getParam('offset')) || 0;
        const res = await db.getDiversionRulesPaged({
          groupId: groupId || undefined,
          search: search || undefined,
          matchType: matchType || undefined,
          limit,
          offset,
        });
        return jsonResponse({
          success: true,
          total: res.total,
          limit,
          offset,
          rules: res.rules,
        });
      }

      const rules = await db.getDiversionRules(groupId);
      return jsonResponse({ success: true, count: rules.length, rules });
    }
    if (method === 'POST') {
      const body = parseJsonBody(req);
      if (!body.group_id || !body.pattern) {
        return jsonResponse({ error: 'Missing group_id or pattern' }, 400);
      }
      const rule: DiversionRule = {
        id: body.id ? Number(body.id) : undefined,
        group_id: body.group_id,
        match_type: body.match_type || 'DOMAIN-SUFFIX',
        pattern: String(body.pattern).trim().toLowerCase(),
        enabled: body.enabled !== false,
        comment: body.comment || null,
        is_auto_learned: Boolean(body.is_auto_learned),
      };
      const ruleId = await db.saveDiversionRule(rule);
      service.scheduleSurgeSync();
      return jsonResponse({ success: true, id: ruleId, rule: { ...rule, id: ruleId } });
    }
  }

  // 4.3 具体分流规则开关与删除: /api/v1/surge/diversion/rules/:id (toggle, delete)
  if (path.startsWith('/api/v1/surge/diversion/rules/')) {
    const sub = path.replace('/api/v1/surge/diversion/rules/', '').trim();
    const parts = sub.split('/');
    const ruleId = Number(parts[0]);

    if (parts.length === 2 && parts[1] === 'toggle' && method === 'POST') {
      const body = parseJsonBody(req);
      await db.setDiversionRuleEnabled(ruleId, Boolean(body.enabled));
      service.scheduleSurgeSync();
      return jsonResponse({ success: true, id: ruleId, enabled: Boolean(body.enabled) });
    }

    if (parts.length === 1 && method === 'DELETE') {
      await db.deleteDiversionRule(ruleId);
      service.scheduleSurgeSync();
      return jsonResponse({ success: true, id: ruleId, deleted: true });
    }
  }

  // 4.4 远程规则集导入: /api/v1/surge/diversion/rules/import-remote
  if (path === '/api/v1/surge/diversion/rules/import-remote' && method === 'POST') {
    const body = parseJsonBody(req);
    if (!body.group_id || !body.url) {
      return jsonResponse({ error: 'Missing group_id or url' }, 400);
    }
    try {
      const res = await service.importRemoteRules(body.group_id, body.url, body.mode || 'append');
      return jsonResponse({
        success: true,
        group_id: body.group_id,
        importedCount: res.importedCount,
        finalUrl: res.finalUrl,
      });
    } catch (e: any) {
      return jsonResponse({ error: e?.message || 'Remote rules import failed' }, 502);
    }
  }

  // 4.5 分流组规则多行文本导出与在线全量编辑: /api/v1/surge/diversion/rules/text
  if (path === '/api/v1/surge/diversion/rules/text') {
    const getParam = (k: string) => req.queryParams?.find((p) => p.key === k)?.value;
    const groupId = getParam('group') || '';
    if (method === 'GET') {
      if (!groupId) return jsonResponse({ error: 'Missing group param' }, 400);
      const rules = await db.getDiversionRules(groupId);
      const lines = rules.map((r) => `${r.match_type},${r.pattern}${r.comment ? ` // ${r.comment}` : ''}`);
      return jsonResponse({ success: true, group_id: groupId, count: rules.length, text: lines.join('\n') });
    }
    if (method === 'POST') {
      const body = parseJsonBody(req);
      const targetGroup = body.group_id || groupId;
      if (!targetGroup) return jsonResponse({ error: 'Missing group_id' }, 400);
      const text = typeof body.text === 'string' ? body.text : '';
      const count = await service.updateGroupRulesText(targetGroup, text);
      return jsonResponse({ success: true, group_id: targetGroup, count });
    }
  }

  // 4.6 批量导入与智能清洗 Surge 规则文本: /api/v1/surge/rules/batch-import
  if (path === '/api/v1/surge/rules/batch-import' && method === 'POST') {
    const body = parseJsonBody(req);
    if (!body.content) {
      return jsonResponse({ error: 'Missing content' }, 400);
    }
    try {
      const summary = await service.ingestSurgeRulesBlock(String(body.content), {
        downloadRuleSets: body.downloadRuleSets !== false,
        targetGroupOverride: body.targetGroupOverride || undefined,
      });
      return jsonResponse({ success: true, ...summary });
    } catch (e: any) {
      return jsonResponse({ error: e?.message || 'Batch import failed' }, 500);
    }
  }

  // 5. Surge 联动配置与状态 (/api/v1/surge/config, status, outbound, policies, sync)
  if (path === '/api/v1/surge/config') {
    if (method === 'GET') {
      const config = await db.getSurgeConfig();
      return jsonResponse(config);
    }
    if (method === 'POST') {
      const body = parseJsonBody(req);
      const saved = await db.saveSurgeConfig(body);
      if (saved.enabled) {
        service.scheduleSurgeSync();
      }
      return jsonResponse({ success: true, config: saved });
    }
  }

  if (path === '/api/v1/surge/status' && method === 'GET') {
    const status = await service.getSurgeStatus();
    return jsonResponse(status);
  }

  // 5.0.1 Hub 生效性自检（MITM 域名 + 脚本是否真的被 Surge 应用）
  if (path === '/api/v1/surge/hub-health' && method === 'GET') {
    const health = await service.checkHubHealth();
    const dns = await service.checkDohFailover(requestPort(req));
    return jsonResponse({ ...health, dns });
  }

  // 5.0.1b DoH 链路自检 + 公共回退判定（小组件解析依赖面）
  if (path === '/api/v1/surge/dns-failover' && method === 'GET') {
    const dns = await service.checkDohFailover(requestPort(req));
    return jsonResponse(dns);
  }

  // 5.0.1c 代理节点域名引导集：GET 看当前集；POST 重学（或 {"hosts":[...]} 手工补录）
  if (path === '/api/v1/surge/proxy-bootstrap') {
    if (method === 'GET') {
      return jsonResponse({ success: true, hosts: Store.get().getSurgeProxyHosts() });
    }
    if (method === 'POST') {
      // 可选：{"hosts":["node.example.com"]} 手工补录（名字里没带域名的节点用）
      const body = parseJsonBody(req) || {};
      const extra = Array.isArray(body.hosts) ? body.hosts : [];
      if (extra.length > 0) {
        await service.addProxyBootstrapHosts(extra);
      }
      const res = await service.refreshProxyBootstrapHosts();
      return jsonResponse({ ...res, hosts: Store.get().getSurgeProxyHosts() });
    }
  }

  // 5.0.2 Surge TF436 落盘抓包会话列表: /api/v1/surge/capture/sessions
  if (path === '/api/v1/surge/capture/sessions' && method === 'GET') {
    const res = await service.listCaptureSessions();
    return jsonResponse({ success: !res.error, ...res });
  }

  // 5.0.3 Surge TF436 抓包会话请求明细: /api/v1/surge/capture/requests?name=xxx&offset=0&limit=50
  if (path === '/api/v1/surge/capture/requests' && method === 'GET') {
    const getParam = (k: string) => req.queryParams?.find((p) => p.key === k)?.value;
    const name = getParam('name');
    if (!name) return jsonResponse({ error: 'Missing session name parameter' }, 400);
    const offset = Number(getParam('offset')) || 0;
    const limit = Number(getParam('limit')) || 50;
    const res = await service.listCaptureSessionRequests(name, offset, limit);
    return jsonResponse({ success: !res.error, session: name, ...res });
  }

  // 5.0.4 Surge TF436 抓包会话原始报文: /api/v1/surge/capture/data?name=xxx&key=yyy&type=request|response
  if (path === '/api/v1/surge/capture/data' && method === 'GET') {
    const getParam = (k: string) => req.queryParams?.find((p) => p.key === k)?.value;
    const name = getParam('name');
    const key = getParam('key');
    const type = (getParam('type') === 'request' ? 'request' : 'response') as 'request' | 'response';
    if (!name || !key) return jsonResponse({ error: 'Missing name or key parameter' }, 400);
    const res = await service.getCaptureSessionData(name, key, type);
    return jsonResponse({ success: !res.error, session: name, key, type, ...res });
  }

  // 5.0.5 Surge TF436 多维流量下钻拆解: /api/v1/surge/traffic/breakdown?primary=policy|device&key=xxx
  if (path === '/api/v1/surge/traffic/breakdown' && method === 'GET') {
    const getParam = (k: string) => req.queryParams?.find((p) => p.key === k)?.value;
    const primary = (getParam('primary') === 'device' ? 'device' : 'policy') as 'policy' | 'device';
    const key = getParam('key') || undefined;
    const breakdown = await service.getTrafficBreakdown(primary, key);
    return jsonResponse({ success: true, ...breakdown });
  }

  // 5.1 连通性主动测试: /api/v1/surge/test-connection
  if (path === '/api/v1/surge/test-connection' && method === 'POST') {
    const body = parseJsonBody(req);
    try {
      const result = await service.testSurgeConnectivity(body.api_url, body.api_key);
      return jsonResponse(result);
    } catch (e: any) {
      return jsonResponse({
        success: false,
        rttMs: 0,
        url: body.api_url || 'http://127.0.0.1:6171',
        error: e?.message || '探测执行异常',
        hint: 'LocalDNS 执行测试时抛出异常: ' + (e?.message || '未知错误'),
      });
    }
  }

  // 5.2 详细运行状态仪表盘: /api/v1/surge/runtime
  if (path === '/api/v1/surge/runtime' && method === 'GET') {
    const runtime = await service.getSurgeDetailedRuntime();
    return jsonResponse(runtime);
  }

  if (path === '/api/v1/surge/outbound' && method === 'POST') {
    const body = parseJsonBody(req);
    const mode = body.mode;
    if (!['direct', 'rule', 'proxy'].includes(mode)) {
      return jsonResponse({ error: 'Invalid mode' }, 400);
    }
    const ok = await service.setOutboundMode(mode);
    return jsonResponse({ success: ok, mode });
  }

  if (path === '/api/v1/surge/policies' && method === 'GET') {
    const groups = await service.getPolicyGroups();
    return jsonResponse({ success: true, groups });
  }

  if (path === '/api/v1/surge/policy/select' && method === 'POST') {
    const body = parseJsonBody(req);
    if (!body.group_name || !body.policy) {
      return jsonResponse({ error: 'Missing group_name or policy' }, 400);
    }
    const ok = await service.selectPolicy(body.group_name, body.policy);
    return jsonResponse({ success: ok });
  }

  if (path === '/api/v1/surge/sync' && method === 'POST') {
    service.scheduleSurgeSync();
    return jsonResponse({ success: true, message: 'Surge sync scheduled' });
  }

  // 6. 动态 DNS 解析路径与全链路拓扑数据: /api/v1/topology/flow
  if (path === '/api/v1/topology/flow' || path === '/api/v1/topology') {
    if (method === 'GET') {
      const surgeCfg = await db.getSurgeConfig();
      let surgeStatus: any = { online: false, mode: 'rule', activePolicy: 'DIRECT' };
      if (surgeCfg.enabled) {
        const s = await service.getSurgeStatus();
        surgeStatus = { online: s.online, mode: s.outbound || 'rule', activePolicy: 'PROXY' };
      }

      // 从数据库获取活跃模块与分流规则组，构建动态阶段
      const modules = await db.getModules();
      const enabledModules = modules.filter((m) => m.enabled);
      const groups = await db.getDiversionGroups();
      const enabledGroups = groups.filter((g) => g.enabled);

      const recentLinks = await db.getRecentTopologyLinks(20);
      const healedCount = recentLinks.filter((l) => l.is_self_healed).length;

      // 聚合全链路出站与回环清洗统计数据
      const detailedStats = AuditManager.get().getDetailedStats();
      const directQueries = detailedStats.domestic || 0;
      const proxyQueries = (detailedStats.foreign || 0) + (detailedStats.foreign_ecs || 0) + (detailedStats.proxy || 0);
      const blockedQueries = detailedStats.blocked || 0;
      const totalOutbound = directQueries + proxyQueries + blockedQueries;

      const directPct = totalOutbound > 0 ? ((directQueries / totalOutbound) * 100).toFixed(1) + '%' : '0.0%';
      const proxyPct = totalOutbound > 0 ? ((proxyQueries / totalOutbound) * 100).toFixed(1) + '%' : '0.0%';
      const blockPct = totalOutbound > 0 ? ((blockedQueries / totalOutbound) * 100).toFixed(1) + '%' : '0.0%';

      // 从本地数据库读取脱水规则统计（轻量聚合计数，秒级响应，避免全表实例化）
      const cleanedRulesCount = await db.getActiveDnsBlockRulesCount();

      // 拓扑数据
      return jsonResponse({
        success: true,
        surge: surgeStatus,
        outbound: {
          total: totalOutbound,
          direct: {
            count: directQueries,
            pct: directPct,
            status: '直连',
          },
          proxy: {
            count: proxyQueries,
            pct: proxyPct,
            status: surgeStatus.online ? '加速' : '就绪',
            node: surgeStatus.activePolicy || 'PROXY',
          },
          block: {
            count: blockedQueries,
            pct: blockPct,
            status: '阻断',
          },
          loopback: {
            cleaned_rules: cleanedRulesCount,
            healed_count: healedCount,
            active_cycles: detailedStats.total_queries || 0,
            status: '闭环运转中',
          },
        },
        modules: {
          total: modules.length,
          enabled: enabledModules.length,
          items: enabledModules.map((m) => ({ id: m.id, name: m.name, category: m.category })),
        },
        diversion: {
          groups: enabledGroups.map((g) => ({ id: g.id, name: g.name, policy: g.surge_policy })),
        },
        self_healing: {
          active: surgeCfg.auto_learn_unreachable,
          healed_recent_count: healedCount,
        },
        recent_flows: recentLinks.slice(0, 10),
      });
    }
  }

  return null;
}
