/**
 * tools/test-egern-module.ts
 *
 * Egern YAML 模块解析、规则转换与 Egern 脚本适配测试（纯本地，不写入真实模块库）
 * 运行：scripting-ts run tools/test-egern-module.ts
 */

import { Script, Path } from 'scripting';
import { isEgernModuleText, parseEgernModule, parseEgernRuleSetEntries, parseYamlSubset, compileEgernDomainRegex, buildEgernDomainRegexRuleScript, decodeEgernRegexRule } from '../src/egern-module';
import { convertEgernScriptToSurge, transformEgernSource } from '../src/egern-script';
import { SurgeDatabase, type DnsHostMapping } from '../src/surge-db';
import { SurgeService } from '../src/surge-service';
import { LocalRecordsEngine } from '../src/records';
import { normalizeEgernWidgetDsl } from '../src/egern-widget';
import { handleEgernBridgeRequest, routeEgernBridge, setEgernSshConnector, getEgernSshSessionCount, shutdownEgernSshSessions } from '../src/egern-bridge';
import { getEgernBridgeToken } from '../src/egern-token';

const AYMY_YAML = `# Source: https://raw.githubusercontent.com/Yu9191/Rewrite/main/aymy.js
# Author: baby | License: 未声明许可证
# Egern adaptation: Egern Hub
name: 哎呀漫鸭
author: 'baby · Egern adaptation: Egern Hub'
scriptings:
- http_response:
    name: aymy
    script_url: https://egern.pages.dev/scripts/Yu9191/Rewrite/aymy.js
    match: https://www.aiyamanya.com/aymy/api/getUserInfo
    body_required: true
    max_size: 16777216
mitm:
  hostnames:
    includes:
    - www.aiyamanya.com
    excludes: []
description: 解锁会员权益
icon: https://egern.pages.dev/assets/icons/Yu9191/Rewrite/aymy.webp
`;

const COMPLEX_YAML = `name: "测试模块"
description: "规则/重写转换"
author: tester
compat_arguments:
  REGION: cn
  TIMEOUT: 30
  BLOCK_POLICY: REJECT
rules:
  - domain_suffix:
      match: ad.example.com
      policy: REJECT
  - domain:
      match: www.example.com
      policy: Proxy
  - domain_keyword:
      match: tracker
      policy: REJECT
  - domain_wildcard:
      match: "*.ads.example.com"
      policy: REJECT
  - ip_cidr:
      match: 10.0.0.0/8
      policy: DIRECT
      no_resolve: true
  - url_regex:
      match: "^https://api\\\\.example\\\\.com/ads"
      policy: REJECT
  - and:
      match:
        - domain_suffix:
            match: example.com
        - dest_port:
            match: "443"
      policy: Proxy
  - default:
      policy: DIRECT
url_rewrites:
  - match: "^https://old\\\\.example\\\\.com/(.*)$"
    location: "https://new.example.com/$1"
    status_code: 301
  - match: "^https://api\\\\.example\\\\.com/v1/(.*)$"
    location: "https://api.example.com/v2/$1"
  - match: "^https://ads\\\\.example\\\\.com/block"
    location: "http://reject-dict/"
  - match: "^https://ads\\\\.example\\\\.com/gone"
    location: "http://reject/"
header_rewrites:
  - add:
      match: "^https://example\\\\.com"
      name: X-Custom
      value: "{{{REGION}}}"
      type: request
  - delete:
      match: "^https://example\\\\.com"
      name: X-Tracking
      type: response
body_rewrites:
  - response_regex:
      match: "^https://api\\\\.example\\\\.com/data"
      find: '"status":\\\\s*"pending"'
      replace: '"status": "completed"'
  - request_jq:
      match: "^https://api\\\\.example\\\\.com/submit"
      filter: '.data.version = "2.0"'
map_locals:
  - match: "^https://mock\\\\.example\\\\.com/api$"
    status_code: 200
    body: '{"ok":true}'
    headers:
      Content-Type: application/json
scriptings:
  - http_request:
      name: req1
      match: "^https://api\\\\.example\\\\.com/.*"
      script_url: "https://example.com/req.js"
      body_required: true
      timeout: {{{TIMEOUT}}}
      env:
        TOKEN: abc
  - http_response:
      name: resp1
      match: "^https://api\\\\.example\\\\.com/data"
      script_url: "https://example.com/resp.js"
      max_size: 2097152
  - schedule:
      name: daily
      cron: "0 8 * * *"
      script_url: "https://example.com/cron.js"
mitm:
  hostnames:
    includes:
      - "*.example.com"
      - "api.example.com"
      - "excluded.example.com"
    excludes:
      - "excluded.example.com"
dns:
  forward:
    - domain_suffix:
        match: "dns.example.com"
        value: reject
`;

const AYMY_SCRIPT = `/*
Original author: baby
Source: https://raw.githubusercontent.com/Yu9191/Rewrite/main/aymy.js
*/
export default async function(ctx) {
  let obj = {
    "status": 0,
    "msg": "",
    "data": {
      "purchasedVIPExpiresAt": "2099-09-09",
      "vipexpiresAt": "2099-09-09",
      "vipStatus": 2
    }
  };
  return (ctx.response ? {
    body: JSON.stringify(obj),
    status: 200
  } : ctx.respond({
    body: JSON.stringify(obj),
    status: 200
  }));
  throw new Error("Script ended without a completion result");
}
`;

async function main(): Promise<void> {
  let pass = 0;
  let fail = 0;
  const check = (name: string, ok: boolean, detail?: any) => {
    if (ok) {
      pass++;
      console.log('  ✓ ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''));
    } else {
      fail++;
      console.log('  ✗ ' + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''));
    }
  };

  console.log('— 1. YAML 子集解析 —');
  const doc = parseYamlSubset(AYMY_YAML);
  check('解析 name', doc && doc.name === '哎呀漫鸭', doc && doc.name);
  check('解析 scriptings[0].http_response.name', doc?.scriptings?.[0]?.http_response?.name === 'aymy');
  check('解析 mitm.hostnames.includes', doc?.mitm?.hostnames?.includes?.[0] === 'www.aiyamanya.com');
  check('解析布尔与数字', doc?.scriptings?.[0]?.http_response?.body_required === true && doc?.scriptings?.[0]?.http_response?.max_size === 16777216);

  console.log('— 2. Egern 识别 —');
  check('aymy.yaml 识别为 Egern', isEgernModuleText(AYMY_YAML));
  check('复杂 YAML 识别为 Egern', isEgernModuleText(COMPLEX_YAML));
  check(
    'Surge 模块不误判',
    !isEgernModuleText('#!name=Surge\n[Rule]\nDOMAIN,a.com,REJECT\n[MITM]\nhostname = %APPEND% a.com')
  );
  check('Clash 风格 YAML 不误判', !isEgernModuleText('proxies:\n  - name: a\nrules:\n  - DOMAIN-SUFFIX,example.com,DIRECT\n'));

  console.log('— 3. aymy 模块解析 —');
  const service = SurgeService.get();
  const parsed = service.parseModuleText('mod_test_aymy', AYMY_YAML, undefined, 'https://egern.pages.dev/modules/Yu9191/Rewrite/aymy.yaml');
  check('format=egern', parsed.format === 'egern', parsed.format);
  check('name/desc', parsed.name === '哎呀漫鸭' && parsed.desc === '解锁会员权益', { name: parsed.name, desc: parsed.desc });
  check('MITM 提取', parsed.mitmHosts.length === 1 && parsed.mitmHosts[0] === 'www.aiyamanya.com', parsed.mitmHosts);
  const sc = parsed.httpRules[0];
  check('脚本规则数量', parsed.httpRules.length === 1, parsed.httpRules.length);
  check(
    '脚本字段正确',
    sc?.rule_type === 'script' &&
      sc?.sub_type === 'http-response' &&
      sc?.pattern === 'https://www.aiyamanya.com/aymy/api/getUserInfo' &&
      sc?.target === 'https://egern.pages.dev/scripts/Yu9191/Rewrite/aymy.js' &&
      sc?.script_name === 'aymy' &&
      sc?.requires_body === true &&
      sc?.max_size === 16777216 &&
      sc?.script_format === 'egern',
    sc
  );

  console.log('— 4. 复杂模块转换 —');
  const parsed2 = parseEgernModule(COMPLEX_YAML, 'mod_test_complex');
  check('解析成功', Boolean(parsed2));
  const dnsTypes = (parsed2?.dnsRules || []).map((r) => `${r.type},${r.pattern},${r.action}`);
  check('DNS 脱水：domain_suffix REJECT', dnsTypes.includes('DOMAIN-SUFFIX,ad.example.com,REJECT'), dnsTypes);
  check('DNS 脱水：domain_keyword REJECT', dnsTypes.includes('DOMAIN-KEYWORD,tracker,REJECT'));
  check('DNS 脱水：dns.forward reject', dnsTypes.includes('DOMAIN-SUFFIX,dns.example.com,REJECT'));

  const ruleLines = (parsed2?.httpRules || []).filter((r) => r.rule_type === 'rule').map((r) => r.pattern);
  check('规则：DOMAIN 保留', ruleLines.includes('DOMAIN,www.example.com,Proxy'), ruleLines);
  check('规则：DOMAIN-WILDCARD', ruleLines.includes('DOMAIN-WILDCARD,*.ads.example.com,REJECT'));
  check('规则：IP-CIDR no-resolve', ruleLines.includes('IP-CIDR,10.0.0.0/8,DIRECT,no-resolve'));
  check('规则：URL-REGEX', ruleLines.some((l) => l.startsWith('URL-REGEX,') && l.endsWith(',REJECT')));
  check('规则：AND 逻辑', ruleLines.includes('AND,((DOMAIN-SUFFIX,example.com),(DEST-PORT,443)),Proxy'), ruleLines);
  check('规则：FINAL', ruleLines.includes('FINAL,DIRECT'));

  const rewrites = (parsed2?.httpRules || []).filter((r) => r.rule_type === 'rewrite');
  check('URL Rewrite：301→302', rewrites.some((r) => r.target === 'https://new.example.com/$1 302'), rewrites.map((r) => r.target));
  check('URL Rewrite：header 模式', rewrites.some((r) => r.target === 'https://api.example.com/v2/$1 header'));
  check('URL Rewrite：reject 模式', rewrites.some((r) => r.target === '_ reject'));
  const mapLocals = (parsed2?.httpRules || []).filter((r) => r.rule_type === 'map-local');
  check(
    'reject-dict → Map Local {}',
    mapLocals.some((r) => r.pattern.startsWith('^https://ads') && r.pattern.endsWith('/block') && r.target.includes('data="{}"') && r.target.includes('application/json')),
    mapLocals.map((r) => r.target)
  );
  check(
    'map_locals 对象 → Surge 参数',
    mapLocals.some((r) => r.pattern.startsWith('^https://mock') && r.target.includes('data-type=text') && r.target.includes('status-code=200') && r.target.includes('header="Content-Type:application/json"'))
  );

  const headerRules = (parsed2?.httpRules || []).filter((r) => r.rule_type === 'header');
  check(
    'Header add → del + add（带模板渲染值）',
    headerRules.some((r) => r.pattern === 'http-request' && r.target.includes('header-del X-Custom')) &&
      headerRules.some((r) => r.pattern === 'http-request' && r.target.includes('header-add X-Custom cn')),
    headerRules.map((r) => `${r.pattern} ${r.target}`)
  );
  check(
    'Header delete → response 方向',
    headerRules.some((r) => r.pattern === 'http-response' && r.target.includes('header-del X-Tracking'))
  );

  const bodyRules = (parsed2?.httpRules || []).filter((r) => r.rule_type === 'body-rewrite');
  check(
    'Body regex',
    bodyRules.some((r) => r.sub_type === 'http-response' && r.pattern.startsWith('^https://api') && r.pattern.endsWith('/data') && r.target.includes('"status"'))
  );
  check('Body jq', bodyRules.some((r) => r.sub_type === 'http-request-jq' && r.target === '.data.version = "2.0"'));

  const scriptRules = (parsed2?.httpRules || []).filter((r) => r.rule_type === 'script');
  check('脚本数量 3', scriptRules.length === 3, scriptRules.map((r) => r.script_name));
  const reqRule = scriptRules.find((r) => r.script_name === 'req1');
  check(
    'http_request + timeout 模板渲染 + env',
    reqRule?.sub_type === 'http-request' &&
      reqRule?.requires_body === true &&
      reqRule?.timeout === 30 &&
      reqRule?.argument === '{"TOKEN":"abc"}',
    reqRule
  );
  check('cron 映射', scriptRules.some((r) => r.sub_type === 'cron' && r.pattern === '0 8 * * *' && r.script_name === 'daily'));
  check(
    'MITM excludes 已剔除',
    parsed2?.mitmHosts.length === 2 &&
      parsed2.mitmHosts.includes('*.example.com') &&
      parsed2.mitmHosts.includes('api.example.com') &&
      !parsed2.mitmHosts.includes('excluded.example.com'),
    parsed2?.mitmHosts
  );
  check(
    'compat_arguments 暴露为模块参数 schema',
    parsed2?.argumentsSchema.some((a) => a.key === 'REGION' && a.defaultValue === 'cn') &&
      parsed2?.argumentsSchema.some((a) => a.key === 'TIMEOUT' && a.defaultValue === '30')
  );

  console.log('— 5. Egern 脚本转换 —');
  const transformed = transformEgernSource(AYMY_SCRIPT);
  check('export default 已改写', !transformed.includes('export default') && transformed.includes('var __egernMain ='));
  const converted = convertEgernScriptToSurge(AYMY_SCRIPT, {
    name: 'aymy',
    type: 'http-response',
    requiresBody: true,
    sourceUrl: 'https://egern.pages.dev/scripts/Yu9191/Rewrite/aymy.js',
  });
  check('输出含 ctx 适配层', converted.includes('__egernMakeReqRes') && converted.includes('__egernFinishResponse'));
  check('输出不含 ESM 语法', !converted.includes('export default'));

  // 模拟 Surge 全局执行转换后的脚本
  const g: any = globalThis as any;
  const runSurgeScript = async (code: string, env: { request?: any; response?: any; httpClient?: any }): Promise<{ result: any; count: number }> => {
    let result: any = null;
    let count = 0;
    g.$request = env.request;
    g.$response = env.response;
    g.$httpClient = env.httpClient;
    g.$done = (obj: any) => {
      count++;
      result = obj;
    };
    try {
      (0, eval)(code);
      for (let i = 0; i < 300 && !result; i++) {
        await Promise.resolve();
      }
    } catch (e) {
      try { console.log('  [eval error] ' + (e && (e as any).stack ? (e as any).stack : String(e))); } catch {}
    } finally {
      delete g.$request;
      delete g.$response;
      delete g.$httpClient;
      delete g.$done;
    }
    return { result, count };
  };

  const r1 = await runSurgeScript(converted, {
    request: { method: 'GET', url: 'https://www.aiyamanya.com/aymy/api/getUserInfo', headers: { 'User-Agent': 'test' } },
    response: { status: 200, headers: { 'Content-Type': 'application/json' }, body: '{"vipStatus":0}' },
  });
  check('aymy 响应脚本返回伪造 VIP JSON', r1.result && r1.result.status === 200 && String(r1.result.body).includes('"vipStatus":2'), r1.result);
  check('$done 只调用一次', r1.count === 1, r1.count);

  // ctx.response.json() + ctx.env + Headers 直接属性访问
  const jsonScript = `export default async function(ctx) {
    const data = await ctx.response.json();
    return { status: 200, body: { got: data.x, env: ctx.env.FOO, header: ctx.request.headers['x-test'], header2: ctx.request.headers.get('X-Test') } };
  }`;
  const convertedJson = convertEgernScriptToSurge(jsonScript, {
    name: 'json-test',
    type: 'http-response',
    env: { FOO: 'bar' },
    requiresBody: true,
  });
  const r2 = await runSurgeScript(convertedJson, {
    request: { method: 'GET', url: 'https://x.test/', headers: { 'X-Test': 'v' } },
    response: { status: 200, headers: { 'Content-Type': 'application/json' }, body: '{"x":7}' },
  });
  check(
    'ctx.response.json / ctx.env / Headers 兼容',
    r2.result && JSON.parse(String(r2.result.body)).got === 7 &&
      JSON.parse(String(r2.result.body)).env === 'bar' &&
      JSON.parse(String(r2.result.body)).header === 'v' &&
      JSON.parse(String(r2.result.body)).header2 === 'v',
    r2.result
  );

  // ctx.respond / ctx.abort
  const respondScript = `export default async function(ctx) { return ctx.respond({ status: 200, headers: { 'Content-Type': 'text/plain' }, body: 'blocked' }); }`;
  const convertedRespond = convertEgernScriptToSurge(respondScript, { name: 'respond', type: 'http-request' });
  const r3 = await runSurgeScript(convertedRespond, {
    request: { method: 'GET', url: 'https://x.test/ad', headers: {} },
  });
  check('ctx.respond → response 对象', r3.result?.response?.status === 200 && r3.result?.response?.body === 'blocked', r3.result);

  const abortScript = `export default async function(ctx) { return ctx.abort(); }`;
  const convertedAbort = convertEgernScriptToSurge(abortScript, { name: 'abort', type: 'http-request' });
  const r4 = await runSurgeScript(convertedAbort, {
    request: { method: 'GET', url: 'https://x.test/ad', headers: {} },
  });
  check('ctx.abort → abort:true', r4.result?.abort === true, r4.result);

  // ctx.http 映射到 $httpClient
  const httpScript = `export default async function(ctx) {
    const resp = await ctx.http.get('https://api.test/data');
    const data = await resp.json();
    return { status: 200, body: { n: data.n } };
  }`;
  const convertedHttp = convertEgernScriptToSurge(httpScript, { name: 'http-test', type: 'http-response', requiresBody: true });
  const r5 = await runSurgeScript(convertedHttp, {
    request: { method: 'GET', url: 'https://x.test/', headers: {} },
    response: { status: 200, headers: {}, body: '{}' },
    httpClient: {
      get: (opts: any, cb: any) => cb(null, { status: 200, headers: { 'Content-Type': 'application/json' } }, '{"n":42}'),
    },
  });
  check('ctx.http.get → $httpClient', r5.result && JSON.parse(String(r5.result.body)).n === 42, r5.result);

  // 异常自动放行
  const throwScript = `export default async function(ctx) { throw new Error('boom'); }`;
  const convertedThrow = convertEgernScriptToSurge(throwScript, { name: 'throw', type: 'http-response', requiresBody: true });
  const r6 = await runSurgeScript(convertedThrow, {
    request: { method: 'GET', url: 'https://x.test/', headers: {} },
    response: { status: 200, headers: {}, body: '{}' },
  });
  check('脚本异常 → $done({}) 放行', r6.result && Object.keys(r6.result).length === 0 && r6.count === 1, r6.result);

  console.log('— 6. DB 列迁移 —');
  const db = SurgeDatabase.get();
  await db.init();
  const dbAny = (db as any).getDb();
  const cols = await dbAny.fetchAll('PRAGMA table_info(module_http_rules)');
  check(
    'module_http_rules 含 script_format 列',
    Array.isArray(cols) && cols.some((c: any) => c.name === 'script_format'),
    Array.isArray(cols) ? cols.map((c: any) => c.name) : cols
  );

  console.log('— 7. Egern 复查修复项 —');
  // 7.1 rule_set 规则集 YAML 解析 + 哨兵
  const ruleSetYaml = `no_resolve: true
domain_set:
  - api.example.com
domain_suffix_set:
  - example.org
  - example.net
domain_regex_set:
  - "^ads?\\\\."
ip_cidr_set:
  - 10.0.0.0/8
dest_port_set:
  - "443"
protocol_set:
  - udp
`;
  const rsEntries = parseEgernRuleSetEntries(ruleSetYaml);
  check(
    '规则集 YAML 字段展开（domain/domain_suffix/ip_cidr/dest_port/protocol）',
    rsEntries.some((e: any) => e.type === 'DOMAIN' && e.value === 'api.example.com') &&
      rsEntries.filter((e: any) => e.type === 'DOMAIN-SUFFIX').length === 2 &&
      rsEntries.some((e: any) => e.type === 'IP-CIDR' && e.value === '10.0.0.0/8' && e.noResolve === true) &&
      rsEntries.some((e: any) => e.type === 'DEST-PORT' && e.value === '443') &&
      rsEntries.some((e: any) => e.type === 'PROTOCOL' && e.value === 'UDP') &&
      !rsEntries.some((e: any) => String(e.type).includes('REGEX')),
    rsEntries
  );
  const rsMod = `name: rs
rules:
  - rule_set:
      match: "https://egern.pages.dev/rules/ChinaDomain.yaml"
      policy: DIRECT
  - rule_set:
      match: "https://example.com/plain.list"
      policy: Proxy
`;
  const rsParsed = parseEgernModule(rsMod, 'mod_test_rs');
  const rsLines = (rsParsed?.httpRules || []).map((r) => r.pattern);
  check(
    'Egern YAML rule_set 打哨兵待异步展开',
    rsLines.includes('EGERN-RULESET,https://egern.pages.dev/rules/ChinaDomain.yaml,DIRECT'),
    rsLines
  );
  check('普通 .list rule_set 保持 RULE-SET', rsLines.includes('RULE-SET,https://example.com/plain.list,Proxy'), rsLines);
  // 服务层异步展开：rule_set YAML → 普通规则 + REJECT 域下沉 DNS
  const expandMod = `name: rs-expand
rules:
  - rule_set:
      match: "https://rules.test/egern.yaml"
      policy: DIRECT
  - rule_set:
      match: "https://rules.test/egern.yaml"
      policy: REJECT
`;
  const origFetchRs = (service as any).fetchRemoteText.bind(service);
  (service as any).fetchRemoteText = async (u: string) => ({ text: ruleSetYaml, finalUrl: u });
  try {
    const exp = await (service as any).parseModuleResolved('mod_test_rs_expand', expandMod, {}, undefined);
    const expLines = (exp?.httpRules || []).filter((r: any) => r.rule_type === 'rule').map((r: any) => r.pattern);
    check(
      'rule_set 异步展开为 Surge 规则',
      expLines.includes('DOMAIN,api.example.com,DIRECT') &&
        expLines.includes('DOMAIN-SUFFIX,example.org,DIRECT') &&
        expLines.includes('IP-CIDR,10.0.0.0/8,DIRECT,no-resolve') &&
        expLines.includes('DEST-PORT,443,DIRECT') &&
        expLines.includes('PROTOCOL,UDP,DIRECT') &&
        !expLines.some((l: string) => l.includes('RULE-SET')),
      expLines
    );
    const expDns = (exp?.dnsRules || []).map((r: any) => `${r.type},${r.pattern},${r.action}`);
    check(
      'rule_set REJECT 域下沉 DNS 拦截库',
      expDns.includes('DOMAIN,api.example.com,REJECT') && expDns.includes('DOMAIN-SUFFIX,example.org,REJECT') && expDns.includes('DOMAIN-SUFFIX,example.net,REJECT'),
      expDns
    );
  } finally {
    (service as any).fetchRemoteText = origFetchRs;
  }

  // 7.2 模块 FINAL 过滤 + 发布失败不回落原始 Egern URL
  const TMP_ID = 'mod_egern_review_tmp_20261217';
  try {
    await db.deleteModule(TMP_ID);
  } catch {}
  const origFetch = (service as any).fetchRemoteText.bind(service);
  const fakeModYaml = `name: 临时复查
rules:
  - default:
      policy: DIRECT
  - domain:
      match: keep.example.com
      policy: Proxy
scriptings:
  - http_response:
      name: broken
      match: "^https://broken\\\\.example\\\\.com/"
      script_url: "http://127.0.0.1:9/broken.js"
`;
  (service as any).fetchRemoteText = async () => {
    throw new Error('stub network down');
  };
  try {
    const fp = await (service as any).parseModuleResolved(TMP_ID, fakeModYaml, {}, undefined);
    const now = Date.now();
    await db.saveModule({
      id: TMP_ID,
      name: '临时复查',
      category: 'app',
      source_url: null,
      enabled: true,
      raw_content: fakeModYaml,
      arguments_schema: [],
      arguments_desc: '',
      custom_arguments: {},
      created_at: now,
      updated_at: now,
    } as any);
    await db.saveModuleRules(TMP_ID, fp.dnsRules, fp.mitmHosts, fp.httpRules, fp.generalSettings);
    const pubCount = await (service as any).publishEgernScriptsForRules(TMP_ID, [], false);
    check('不可达 Egern 脚本发布失败返回 0', pubCount === 0, pubCount);
    const hub = await service.compileUnifiedHubModule('http://127.0.0.1:9099');
    const hubLines = hub.split('\n');
    check('Hub 不包含模块 FINAL 规则', !hubLines.includes('FINAL,DIRECT'), hubLines.filter((l) => l.startsWith('FINAL')));
    check('Hub 保留其它 Egern 规则', hubLines.includes('DOMAIN,keep.example.com,Proxy'));
    check(
      'Hub 不回落原始 Egern 脚本 URL',
      !hub.includes('http://127.0.0.1:9/broken.js') && !hubLines.some((l) => l.startsWith('broken = ')),
      hubLines.filter((l) => l.startsWith('broken'))
    );
    const single = await service.getCleanedModuleContent(TMP_ID, 'http://127.0.0.1:9099');
    check('单模块文本不含 FINAL', Boolean(single) && !/^FINAL,/m.test(single || ''), single?.split('\n').filter((l) => l.startsWith('FINAL')));
    check('单模块文本不回落 Egern 原始 URL', Boolean(single) && !String(single).includes('http://127.0.0.1:9/broken.js'));
  } finally {
    try {
      await db.deleteModule(TMP_ID);
    } catch {}
  }

  // 7.3 脚本发布：内容哈希文件名 + DB 持久化 + 复用不重复抓取
  const scriptSrc1 = `export default async function(ctx) { return { status: 200, body: 'v1' }; }`;
  const scriptSrc2 = `export default async function(ctx) { return { status: 200, body: 'v2' }; }`;
  let fetchedSource = scriptSrc1;
  let fetchCalls = 0;
  (service as any).fetchRemoteText = async (u: string) => {
    fetchCalls++;
    return { text: fetchedSource, finalUrl: u };
  };
  try {
    const now = Date.now();
    await db.saveModule({
      id: TMP_ID,
      name: '临时复查',
      category: 'app',
      source_url: null,
      enabled: true,
      raw_content: 'name: x',
      arguments_schema: [],
      arguments_desc: '',
      custom_arguments: {},
      created_at: now,
      updated_at: now,
    } as any);
    const scRule: any = {
      module_id: TMP_ID,
      rule_type: 'script',
      sub_type: 'http-response',
      pattern: '^https://hash\\.example\\.com/',
      target: 'https://hash.example.com/s.js',
      script_name: 'hashtest',
      requires_body: true,
      max_size: 1048576,
      enabled: true,
      script_format: 'egern',
    };
    await db.saveModuleRules(TMP_ID, [], [], [scRule], []);
    const rows1 = await db.listModuleHttpRules(TMP_ID);
    const row1 = rows1.find((r) => r.script_name === 'hashtest')!;
    check('DB 存在 script_published_path 列', Object.prototype.hasOwnProperty.call(row1, 'script_published_path'), Object.keys(row1));
    const rel1 = await service.ensureEgernScriptPublished(TMP_ID, row1, false);
    check('首次发布按内容哈希命名', Boolean(rel1 && /^egern\/hashtest\.[0-9a-f]{12}\.js$/.test(rel1)), rel1);
    const rowAfter1 = (await db.listModuleHttpRules(TMP_ID)).find((r) => r.script_name === 'hashtest')!;
    check('发布路径已持久化到 DB', rowAfter1.script_published_path === rel1, rowAfter1.script_published_path);
    fetchCalls = 0;
    const rel1b = await service.ensureEgernScriptPublished(TMP_ID, rowAfter1, false);
    check('复用已发布路径且不重复抓取', rel1b === rel1 && fetchCalls === 0, { rel1b, fetchCalls });
    fetchedSource = scriptSrc2;
    const rel2 = await service.ensureEgernScriptPublished(TMP_ID, rowAfter1, true);
    check('内容变化后文件名随内容哈希变化', Boolean(rel2 && rel2 !== rel1 && /^egern\/hashtest\.[0-9a-f]{12}\.js$/.test(rel2)), { rel1, rel2 });
    const rowAfter2 = (await db.listModuleHttpRules(TMP_ID)).find((r) => r.script_name === 'hashtest')!;
    check('新路径再次持久化', rowAfter2.script_published_path === rel2, rowAfter2.script_published_path);
  } finally {
    (service as any).fetchRemoteText = origFetch;
    try {
      await db.deleteModule(TMP_ID);
    } catch {}
  }

  // 7.4 通配 MITM include + excludes 告警
  let warned = false;
  const origWarn = console.warn;
  console.warn = (...args: any[]) => {
    if (String(args[0] || '').includes('MITM excludes')) warned = true;
  };
  try {
    const ep = parseEgernModule(
      'name: e\nmitm:\n  hostnames:\n    includes:\n      - "*.example.com"\n    excludes:\n      - api.example.com\n',
      'mod_test_ex'
    );
    check('通配 include + excludes 会告警', warned, ep?.mitmHosts);
  } finally {
    console.warn = origWarn;
  }

  console.log('— 8. env_schema / dns.hosts / domain_regex / compress —');
  // 8.1 env_schema
  const ENV_YAML = `name: env-test
env_schema:
  API_KEY:
    name: API 密钥
    description: 接口密钥
    default_value: "sk-default"
  THEME:
    name: 主题
    options:
      - dark
      - light
env:
  SHARED: module
scriptings:
  - http_response:
      name: envsc
      match: "^https://env\\.test/"
      script_url: https://example.com/env.js
      env:
        SHARED: script
        ONLY_SCRIPT: "yes"
`;
  const envParsed = parseEgernModule(ENV_YAML, 'mod_test_env');
  const apiItem = envParsed?.argumentsSchema.find((a) => a.key === 'API_KEY');
  const themeItem = envParsed?.argumentsSchema.find((a) => a.key === 'THEME');
  check(
    'env_schema 并入参数 schema（label/description/options/source）',
    apiItem?.source === 'env_schema' &&
      apiItem?.label === 'API 密钥' &&
      apiItem?.description === '接口密钥' &&
      apiItem?.defaultValue === 'sk-default' &&
      themeItem?.options?.join(',') === 'dark,light',
    envParsed?.argumentsSchema
  );
  const envRule0 = (envParsed?.httpRules || []).find((r) => r.rule_type === 'script');
  const envArg0 = envRule0?.argument ? JSON.parse(envRule0.argument) : {};
  check(
    'env_schema default_value 仅占位不写入 env；脚本 env 与模块 env 分离',
    envArg0.SHARED === 'script' && envArg0.ONLY_SCRIPT === 'yes' && envArg0.API_KEY === undefined && envArg0.THEME === undefined && envParsed?.moduleEnv?.SHARED === 'module',
    { envArg0, moduleEnv: envParsed?.moduleEnv }
  );
  const envParsedUser = parseEgernModule(ENV_YAML, 'mod_test_env', { API_KEY: 'sk-user', THEME: 'dark' } as any);
  const envRule1 = (envParsedUser?.httpRules || []).find((r) => r.rule_type === 'script');
  const envArg1 = envRule1?.argument ? JSON.parse(envRule1.argument) : {};
  check(
    '用户显式设置的 env_schema 值写入 moduleEnv',
    envParsedUser?.moduleEnv?.API_KEY === 'sk-user' && envParsedUser?.moduleEnv?.THEME === 'dark' && envParsedUser?.moduleEnv?.SHARED === 'module' && envArg1.SHARED === 'script',
    { envArg1, moduleEnv: envParsedUser?.moduleEnv }
  );

  // 8.2 dns.hosts
  const HOSTS_YAML = `name: hosts-test
dns:
  hosts:
    "*.wild.test": 10.1.2.3
    "multi.test":
      - 1.2.3.4
      - 5.6.7.8
    "alias.test": target.example.com
    "192.168.1.100": internal.example.com
`;
  const TMP_HOSTS_ID = 'mod_egern_hosts_tmp_20261217';
  const hostsParsed = parseEgernModule(HOSTS_YAML, TMP_HOSTS_ID)!;
  check(
    'dns.hosts 按声明顺序解析（glob/多值/别名/IP 键）',
    hostsParsed.dnsHosts.length === 4 &&
      hostsParsed.dnsHosts[0].pattern === '*.wild.test' &&
      hostsParsed.dnsHosts[0].values[0] === '10.1.2.3' &&
      hostsParsed.dnsHosts[1].values.join(',') === '1.2.3.4,5.6.7.8' &&
      hostsParsed.dnsHosts[2].values[0] === 'target.example.com' &&
      hostsParsed.dnsHosts[3].pattern === '192.168.1.100',
    hostsParsed.dnsHosts
  );
  try {
    await db.deleteModule(TMP_HOSTS_ID);
  } catch {}
  const hNow = Date.now();
  await db.saveModule({
    id: TMP_HOSTS_ID,
    name: 'hosts-test',
    category: 'app',
    source_url: null,
    enabled: true,
    raw_content: HOSTS_YAML,
    arguments_schema: [],
    arguments_desc: '',
    custom_arguments: {},
    created_at: hNow,
    updated_at: hNow,
  } as any);
  await db.saveModuleRules(
    TMP_HOSTS_ID,
    hostsParsed.dnsRules,
    hostsParsed.mitmHosts,
    hostsParsed.httpRules,
    hostsParsed.generalSettings,
    hostsParsed.dnsHosts
  );
  const mineHosts = (await db.getActiveDnsHosts()).filter((h) => h.module_id === TMP_HOSTS_ID);
  check(
    'module_dns_hosts 落库并按顺序读回',
    mineHosts.length === 4 && mineHosts[0].pattern === '*.wild.test' && mineHosts[1].values.length === 2,
    mineHosts
  );
  const rec = LocalRecordsEngine.get();
  rec.setModuleHosts(hostsParsed.dnsHosts as DnsHostMapping[]);
  const lWild = rec.lookup('my.wild.test', 1);
  const lMulti = rec.lookup('multi.test', 1);
  const lAlias = rec.lookup('alias.test', 1);
  const lPtr = rec.lookup('100.1.168.192.in-addr.arpa', 12);
  check('dns.hosts glob → A 应答', lWild?.kind === 'answer' && lWild.records[0]?.data === '10.1.2.3', lWild);
  check('dns.hosts 多 IP → 多条 A 应答', lMulti?.kind === 'answer' && lMulti.records.length === 2, lMulti?.records);
  check('dns.hosts 域名值 → CNAME 别名', lAlias?.kind === 'cname' && lAlias.cnameTarget === 'target.example.com', lAlias);
  check(
    'dns.hosts IP 键 → PTR 反查',
    lPtr?.kind === 'answer' && lPtr.records[0]?.type === 12 && lPtr.records[0]?.data === 'internal.example.com',
    lPtr
  );
  rec.setModuleHosts([]);
  try {
    await db.deleteModule(TMP_HOSTS_ID);
  } catch {}
  const afterDelHosts = (await db.getActiveDnsHosts()).filter((h) => h.module_id === TMP_HOSTS_ID);
  check('删除模块后 dns.hosts 级联清理', afterDelHosts.length === 0, afterDelHosts);

  // 8.3 domain_regex
  check('PCRE→JS：开头内联标志 (?i) 转换', compileEgernDomainRegex('(?i)^ads?\\.example\\.com$')?.flags.includes('i') === true);
  check(
    'PCRE→JS：支持 \\Q...\\E 字面量',
    compileEgernDomainRegex('\\Qapi.example.com\\E')?.source === 'api\\.example\\.com',
    compileEgernDomainRegex('\\Qapi.example.com\\E')
  );
  check('PCRE→JS：不支持语法返回 null', compileEgernDomainRegex('a++') === null);
  const rxYaml = `name: rx-test
rules:
  - domain_regex:
      match: '^(ads?|tracker)\\.example\\.com$'
      policy: REJECT
  - domain_regex:
      match: '(?i)^cdn[0-9]+\\.example\\.net$'
      policy: DIRECT
  - domain_regex:
      match: "a++"
      policy: REJECT
`;
  const rxParsed = parseEgernModule(rxYaml, 'mod_test_rx')!;
  const rxLines = rxParsed.httpRules.filter((r) => r.rule_type === 'rule').map((r) => r.pattern);
  const dec0 = decodeEgernRegexRule(rxLines[0]);
  const dec1 = decodeEgernRegexRule(rxLines[1]);
  check(
    'domain_regex → EGERN-REGEX 哨兵并保留 policy',
    dec0?.pattern === '^(ads?|tracker)\\.example\\.com$' && dec0?.policy === 'REJECT' && dec1?.policy === 'DIRECT',
    { dec0, dec1 }
  );
  const builtRule = buildEgernDomainRegexRuleScript('^(ads?|tracker)\\.example\\.com$');
  check('生成 domain_regex 规则脚本', Boolean(builtRule?.script.includes('$request.hostname') && builtRule?.script.includes('$done')));
  if (builtRule) {
    const rr1 = await runSurgeScript(builtRule.script, { request: { hostname: 'ads.example.com' } });
    const rr2 = await runSurgeScript(builtRule.script, { request: { hostname: 'www.example.com' } });
    check('规则脚本匹配命中', rr1.result?.matched === true, rr1.result);
    check('规则脚本不匹配', rr2.result?.matched === false, rr2.result);
  }
  const TMP_RX_ID = 'mod_egern_rx_tmp_20261217';
  try {
    await db.deleteModule(TMP_RX_ID);
  } catch {}
  const rNow = Date.now();
  await db.saveModule({
    id: TMP_RX_ID,
    name: 'rx-test',
    category: 'app',
    source_url: null,
    enabled: true,
    raw_content: rxYaml,
    arguments_schema: [],
    arguments_desc: '',
    custom_arguments: {},
    created_at: rNow,
    updated_at: rNow,
  } as any);
  await db.saveModuleRules(
    TMP_RX_ID,
    rxParsed.dnsRules,
    rxParsed.mitmHosts,
    rxParsed.httpRules,
    rxParsed.generalSettings,
    rxParsed.dnsHosts
  );
  let rxWarned = false;
  const origWarnRx = console.warn;
  console.warn = (...args: any[]) => {
    if (String(args[0] || '').includes('domain_regex')) rxWarned = true;
    origWarnRx.apply(console, args as any);
  };
  let hubRx = '';
  let singleRx: string | null = null;
  try {
    hubRx = await service.compileUnifiedHubModule('http://127.0.0.1:9099');
    singleRx = await service.getCleanedModuleContent(TMP_RX_ID, 'http://127.0.0.1:9099');
  } finally {
    console.warn = origWarnRx;
  }
  const hubRxLines = hubRx.split('\n');
  const singleRxLines = String(singleRx || '').split('\n');
  const scriptRuleLine = singleRxLines.find((l) => /^SCRIPT,egern_rx_[0-9a-f]{12},REJECT$/.test(l));
  const rxName = scriptRuleLine ? scriptRuleLine.split(',')[1] : '';
  const scriptEntryLine = singleRxLines.find((l) => rxName && l.startsWith(rxName + ' = type=rule,'));
  check('单模块文本输出 domain_regex SCRIPT 规则', Boolean(scriptRuleLine), scriptRuleLine);
  check(
    '单模块 [Script] 输出 type=rule 本地脚本（engine=jsc）',
    Boolean(
      scriptEntryLine &&
        scriptEntryLine.includes(`script-path=http://127.0.0.1:9099/scripts/egern/${rxName}.js`) &&
        scriptEntryLine.includes('engine=jsc')
    ),
    scriptEntryLine
  );
  check(
    '单模块文本两条有效 domain_regex 各生成 SCRIPT 规则（无效已跳过）',
    singleRxLines.filter((l) => l.startsWith('SCRIPT,egern_rx_')).length === 2 && rxWarned,
    { lines: singleRxLines.filter((l) => l.startsWith('SCRIPT,egern_rx_')), rxWarned }
  );
  const hubScriptRule = hubRxLines.find((l) => scriptRuleLine && l === scriptRuleLine);
  const hubScriptEntry = hubRxLines.find((l) => rxName && l.startsWith(rxName + ' = type=rule,'));
  check('Hub 输出 domain_regex SCRIPT 规则与 [Script] 条目', Boolean(hubScriptRule && hubScriptEntry), { hubScriptRule, hubScriptEntry });
  let publishedRx = '';
  try {
    publishedRx = await FileManager.readAsString(Path.join(Script.directory, 'web', 'scripts', 'egern', `${rxName}.js`));
  } catch {}
  check('domain_regex 规则脚本已写入本地可访问目录', publishedRx.includes('$request.hostname') && publishedRx.includes('$done'), publishedRx.slice(0, 120));
  if (publishedRx) {
    const rrx = await runSurgeScript(publishedRx, { request: { hostname: 'tracker.example.com' } });
    check('已发布规则脚本在模拟 Surge 环境命中', rrx.result?.matched === true, rrx.result);
  }
  try {
    await db.deleteModule(TMP_RX_ID);
  } catch {}

  // 8.4 ctx.compress
  const pakoPath = Path.join(Script.directory, 'web', 'scripts', 'vendor', 'pako.min.js');
  let pakoSrc = '';
  try {
    pakoSrc = await FileManager.readAsString(pakoPath);
  } catch {}
  check('pako vendor 存在', pakoSrc.length > 10000, pakoSrc.length);
  const compressScript = `export default async function(ctx) {
    var bytes = new Uint8Array([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]);
    var gz = await ctx.compress.gzip(bytes);
    var gzBack = gz ? await ctx.compress.gunzip(gz) : null;
    var df = await ctx.compress.deflate(bytes);
    var dfBack = df ? await ctx.compress.inflate(df) : null;
    var br = await ctx.compress.brotli(bytes);
    return { status: 200, body: JSON.stringify({
      gz: gz ? gz.length : 0,
      gzrt: gzBack ? Array.prototype.slice.call(gzBack).join(',') : '',
      df: df ? df.length : 0,
      dfrt: dfBack ? Array.prototype.slice.call(dfBack).join(',') : '',
      br: br === null
    }) };
  }`;
  const convertedCompress = convertEgernScriptToSurge(compressScript, {
    name: 'compress-test',
    type: 'http-response',
    requiresBody: true,
    pakoSource: pakoSrc,
  });
  const rc = await runSurgeScript(convertedCompress, {
    request: { method: 'GET', url: 'https://x.test/', headers: {} },
    response: { status: 200, headers: {}, body: '{}' },
  });
  let compBody: any = null;
  try {
    compBody = JSON.parse(String(rc.result?.body || ''));
  } catch {}
  const expectedBytes = '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16';
  check('ctx.compress gzip/gunzip 往返（pako）', compBody?.gz > 0 && compBody?.gzrt === expectedBytes, compBody);
  check('ctx.compress deflate/inflate 往返（pako）', compBody?.df > 0 && compBody?.dfrt === expectedBytes, compBody);
  check('ctx.compress brotli 无库时返回 null', compBody?.br === true, compBody);

  console.log('— 9. http_captures / widgets / ctx.ssh —');
  const CAP_YAML = `name: cap-test
env:
  MODULE_KEY: module
http_captures:
  includes:
    - "*.example.com"
    - test.com
  excludes:
    - "*.internal.example.com"
widgets:
  - name: weather-widget
    env:
      CITY: Shanghai
  - name: net-status
    script_name: net-status-script
scriptings:
  - generic:
      name: net-status-script
      script_url: https://example.com/net.js
      env:
        SCRIPT_KEY: script
`;
  const capParsed = parseEgernModule(CAP_YAML, 'mod_test_cap')!;
  check(
    'http_captures 解析（includes/excludes）',
    capParsed.httpCaptures.includes.length === 2 &&
      capParsed.httpCaptures.includes[0] === '*.example.com' &&
      capParsed.httpCaptures.includes[1] === 'test.com' &&
      capParsed.httpCaptures.excludes[0] === '*.internal.example.com',
    capParsed.httpCaptures
  );
  check(
    'widgets 解析（name/script_name/env）',
    capParsed.widgets.length === 2 &&
      capParsed.widgets[0].name === 'weather-widget' &&
      capParsed.widgets[0].script_name === 'weather-widget' &&
      capParsed.widgets[0].env.CITY === 'Shanghai' &&
      capParsed.widgets[1].script_name === 'net-status-script',
    capParsed.widgets
  );
  check(
    '模块 env 与脚本 env 分离',
    capParsed.moduleEnv.MODULE_KEY === 'module' &&
      String(capParsed.httpRules.find((r) => r.rule_type === 'script')?.argument || '').includes('SCRIPT_KEY'),
    capParsed.moduleEnv
  );
  const TMP_CAP_ID = 'mod_egern_cap_tmp_20261217';
  try {
    await db.deleteModule(TMP_CAP_ID);
  } catch {}
  const cNow = Date.now();
  await db.saveModule({
    id: TMP_CAP_ID,
    name: 'cap-test',
    category: 'app',
    source_url: null,
    enabled: true,
    raw_content: CAP_YAML,
    arguments_schema: [],
    arguments_desc: '',
    custom_arguments: {},
    created_at: cNow,
    updated_at: cNow,
  } as any);
  await db.saveModuleRules(
    TMP_CAP_ID,
    capParsed.dnsRules,
    capParsed.mitmHosts,
    capParsed.httpRules,
    capParsed.generalSettings,
    capParsed.dnsHosts,
    { httpCaptures: capParsed.httpCaptures, widgets: capParsed.widgets, moduleEnv: capParsed.moduleEnv }
  );
  const capCfg = await db.getModuleHttpCaptures(TMP_CAP_ID);
  const modEnv = await db.getModuleEnv(TMP_CAP_ID);
  const wDefs = await db.listModuleWidgets(TMP_CAP_ID);
  const extrasCounts = await db.getModuleExtrasCounts();
  check(
    'module_http_captures 落库',
    capCfg.includes.join(',') === '*.example.com,test.com' && capCfg.excludes.join(',') === '*.internal.example.com',
    capCfg
  );
  check('app_modules.module_env 落库', modEnv.MODULE_KEY === 'module', modEnv);
  check(
    'module_widgets 落库',
    wDefs.length === 2 && wDefs[0].env.CITY === 'Shanghai' && wDefs[1].script_name === 'net-status-script',
    wDefs
  );
  check(
    '模块附加计数汇总',
    extrasCounts[TMP_CAP_ID]?.httpCaptureCount === 3 && extrasCounts[TMP_CAP_ID]?.widgetCount === 2,
    extrasCounts[TMP_CAP_ID]
  );
  const activeCaps = await db.getActiveHttpCaptures();
  const activeWs = await db.getActiveWidgets();
  check(
    '活跃 http_captures / widgets 查询',
    activeCaps.some((c) => c.module_id === TMP_CAP_ID) && activeWs.some((w) => w.module_id === TMP_CAP_ID && w.name === 'weather-widget')
  );
  const filterPayload = service.buildSurgeCaptureFilter(capParsed.httpCaptures);
  check(
    'http_captures → Surge pattern 过滤器',
    filterPayload.scope === 'on-disk' &&
      filterPayload.httpOnly === true &&
      filterPayload.type === 'pattern' &&
      filterPayload.keywords.join('|') === '*://*.example.com/*|*://test.com/*|-*.internal.example.com',
    filterPayload
  );
  try {
    await db.deleteModule(TMP_CAP_ID);
  } catch {}
  check(
    '删除模块后 captures/widgets 级联清理',
    (await db.listModuleWidgets(TMP_CAP_ID)).length === 0 && (await db.getModuleHttpCaptures(TMP_CAP_ID)).includes.length === 0
  );

  // ctx.ssh 适配器
  const convertedSsh = convertEgernScriptToSurge(
    `export default async function(ctx) {
      const s = await ctx.ssh.connect({ host: 'h.test', port: 2222, username: 'u', password: 'p' });
      const r = await s.exec('uname -a');
      const sf = await s.sftp();
      const txt = await sf.readFile('/tmp/a.txt', 'utf8');
      await s.close();
      return { status: 200, body: { stdout: r.stdout, code: r.code, txt: txt } };
    }`,
    { name: 'ssh-test', type: 'http-response', requiresBody: true, bridgeToken: 'tok_test' }
  );
  const sshCalls: Array<{ url: string; body: any; token: string }> = [];
  const origFetchGlobal = g.fetch;
  g.fetch = async (url: string, init: any) => {
    const body = init && init.body ? JSON.parse(String(init.body)) : {};
    const token = (init && init.headers && init.headers['X-LocalDNS-Bridge']) || '';
    sshCalls.push({ url: String(url), body, token });
    let payload: any = { success: true };
    if (String(url).endsWith('/api/v1/egern/ssh/connect')) payload = { success: true, sessionId: 'sess_1' };
    else if (String(url).endsWith('/api/v1/egern/ssh/exec')) payload = { success: true, result: { code: 0, stdout: 'Linux test', stderr: '', encoding: 'utf8' } };
    else if (String(url).endsWith('/api/v1/egern/ssh/sftp')) payload = { success: true, result: body.op === 'readFile' ? { data: 'hello-sftp' } : {} };
    return { text: async () => JSON.stringify(payload), json: async () => payload };
  };
  let sshResult: any = null;
  try {
    const rs = await runSurgeScript(convertedSsh, {
      request: { method: 'GET', url: 'https://x.test/', headers: {} },
      response: { status: 200, headers: {}, body: '{}' },
    });
    sshResult = rs.result;
  } finally {
    g.fetch = origFetchGlobal;
  }
  let sshBody: any = null;
  try {
    sshBody = JSON.parse(String(sshResult?.body || ''));
  } catch {}
  check('ctx.ssh 适配器：connect/exec/sftp/close 请求映射', sshBody?.stdout === 'Linux test' && sshBody?.code === 0 && sshBody?.txt === 'hello-sftp', sshBody);
  check(
    'ctx.ssh 适配器：回环桥路径与令牌注入',
    sshCalls.length === 4 &&
      sshCalls[0].url.includes('/api/v1/egern/ssh/connect') &&
      sshCalls[0].token === 'tok_test' &&
      sshCalls[0].body.port === 2222 &&
      sshCalls[1].url.endsWith('/ssh/exec') &&
      sshCalls[2].body.op === 'readFile' &&
      sshCalls[3].url.endsWith('/ssh/close'),
    sshCalls.map((c) => ({ url: c.url, token: c.token }))
  );

  // ctx.ssh 本地桥（stub 连接器）
  const sshBridgeCalls: any[] = [];
  const sftpFiles = new Map<string, string>();
  const sftpDirs: string[] = [];
  const fakeSftp = {
    openFile: async (p: string, flags: any) => ({
      readAll: async () => Data.fromRawString(sftpFiles.get(p) || '', 'utf-8'),
      write: async (data: any) => {
        const text = data && typeof data.toUTF8 === 'function'
          ? String(data.toUTF8())
          : data && typeof data.toRawString === 'function'
            ? String(data.toRawString('utf-8'))
            : String(data);
        if (!text.includes('[object')) sftpFiles.set(p, text);
      },
      close: async () => {},
    }),
    readDirectory: async (p: string) => [
      { filename: 'a.txt', longname: '-rw-r--r-- 1 u g 5 Jan 1 a.txt', attributes: { size: 5 } },
      { filename: 'sub', longname: 'drwxr-xr-x 2 u g 4096 Jan 1 sub', attributes: { size: 4096 } },
    ],
    createDirectory: async (p: string) => {
      sftpDirs.push(p);
    },
    removeDirectory: async () => {},
    remove: async () => {},
    rename: async () => {},
    close: async () => {},
  };
  const fakeClient = {
    executeCommand: async (cmd: string, opts: any) => (cmd === 'binary' ? Data.fromRawString('ABC', 'utf-8') : `out:${cmd}|shell:${opts.inShell ? 1 : 0}`),
    openSFTP: async () => fakeSftp,
    close: async () => {
      sshBridgeCalls.push({ closed: true });
    },
  };
  setEgernSshConnector({
    connect: async (o: any) => {
      sshBridgeCalls.push(o);
      return fakeClient;
    },
  });
  try {
    const token = await getEgernBridgeToken(db);
    const req = (path: string, body: any, addr = '127.0.0.1', tok = token): any => ({
      path,
      target: path,
      method: 'POST',
      headers: tok ? { 'X-LocalDNS-Bridge': tok } : {},
      body: Data.fromRawString(JSON.stringify(body || {}), 'utf-8'),
      address: addr,
      params: {},
      queryParams: [],
    });
    const r403a = await routeEgernBridge(
      req('/api/v1/egern/ssh/connect', { host: 'h', username: 'u', password: 'p' }, '192.168.1.9'),
      '/api/v1/egern/ssh/connect',
      'POST'
    );
    const r403b = await routeEgernBridge(
      req('/api/v1/egern/ssh/connect', { host: 'h', username: 'u', password: 'p' }, '127.0.0.1', 'bad-token'),
      '/api/v1/egern/ssh/connect',
      'POST'
    );
    check('SSH 桥：非回环与错误令牌返回 403', r403a?.status === 403 && r403b?.status === 403, { a: r403a?.status, b: r403b?.status });
    const httpWrap = await handleEgernBridgeRequest(
      req('/api/v1/egern/ssh/connect', {}, '127.0.0.1', 'bad-token'),
      '/api/v1/egern/ssh/connect',
      'POST'
    );
    check('HTTP 包装器可用（错误令牌返回 HttpResponse 403）', Number((httpWrap as any)?.statusCode) === 403, Number((httpWrap as any)?.statusCode));
    const rConn = await routeEgernBridge(
      req('/api/v1/egern/ssh/connect', { host: 'h.test', port: 2222, username: 'u', password: 'p' }),
      '/api/v1/egern/ssh/connect',
      'POST'
    );
    const sid = rConn?.data?.sessionId;
    check(
      'SSH 桥：connect 建立会话',
      rConn?.status === 200 && Boolean(sid) && getEgernSshSessionCount() === 1 && sshBridgeCalls[0]?.host === 'h.test' && sshBridgeCalls[0]?.port === 2222,
      rConn?.data
    );
    const rExec = await routeEgernBridge(
      req('/api/v1/egern/ssh/exec', { sessionId: sid, command: 'uname', inShell: true }),
      '/api/v1/egern/ssh/exec',
      'POST'
    );
    check('SSH 桥：exec 执行命令', rExec?.status === 200 && rExec.data?.result?.stdout === 'out:uname|shell:1', rExec?.data);
    const rBin = await routeEgernBridge(
      req('/api/v1/egern/ssh/exec', { sessionId: sid, command: 'binary', encoding: 'binary' }),
      '/api/v1/egern/ssh/exec',
      'POST'
    );
    check(
      'SSH 桥：binary 输出 base64',
      rBin?.data?.result?.encoding === 'binary' && rBin.data.result.stdout === 'QUJD',
      rBin?.data
    );
    const rWrite = await routeEgernBridge(
      req('/api/v1/egern/ssh/sftp', { sessionId: sid, op: 'writeFile', path: '/tmp/a.txt', data: 'hello', encoding: 'utf8' }),
      '/api/v1/egern/ssh/sftp',
      'POST'
    );
    const rRead = await routeEgernBridge(
      req('/api/v1/egern/ssh/sftp', { sessionId: sid, op: 'readFile', path: '/tmp/a.txt', encoding: 'utf8' }),
      '/api/v1/egern/ssh/sftp',
      'POST'
    );
    const rDir = await routeEgernBridge(
      req('/api/v1/egern/ssh/sftp', { sessionId: sid, op: 'readdir', path: '/' }),
      '/api/v1/egern/ssh/sftp',
      'POST'
    );
    const rMk = await routeEgernBridge(
      req('/api/v1/egern/ssh/sftp', { sessionId: sid, op: 'mkdir', path: '/tmp/newdir' }),
      '/api/v1/egern/ssh/sftp',
      'POST'
    );
    check(
      'SSH 桥：SFTP 写/读',
      rWrite?.status === 200 && rRead?.data?.result?.data === 'hello' && sftpFiles.get('/tmp/a.txt') === 'hello',
      { w: rWrite?.status, r: rRead?.data }
    );
    check(
      'SSH 桥：SFTP readdir/mkdir',
      rDir?.data?.result?.length === 2 && rDir.data.result[1].isDirectory === true && sftpDirs.includes('/tmp/newdir'),
      { dir: rDir?.data?.result, sftpDirs }
    );
    const rClose = await routeEgernBridge(
      req('/api/v1/egern/ssh/close', { sessionId: sid }),
      '/api/v1/egern/ssh/close',
      'POST'
    );
    check('SSH 桥：close 关闭会话', rClose?.status === 200 && getEgernSshSessionCount() === 0, { status: rClose?.status, count: getEgernSshSessionCount() });
  } finally {
    await shutdownEgernSshSessions();
    setEgernSshConnector(null);
  }

  // widgets 规范化与渲染
  const dslSample = {
    type: 'widget',
    padding: 12,
    gap: 6,
    backgroundColor: '#112233',
    children: [
      {
        type: 'stack',
        direction: 'row',
        alignItems: 'center',
        children: [
          { type: 'image', src: 'sf-symbol:wifi', width: 16, height: 16, color: '#fff' },
          { type: 'spacer' },
          { type: 'text', text: 'Hello', font: { size: 'title2', weight: 'bold' }, textColor: '#fff', maxLines: 1, minScale: 0.5 },
        ],
      },
      { type: 'date', date: '2026-03-04T12:00:00Z', format: 'relative' },
    ],
  };
  const norm = normalizeEgernWidgetDsl(dslSample, 'systemMedium');
  check(
    'Widget DSL 规范化（stack/text/image/spacer/date）',
    Boolean(norm) &&
      norm!.nodeCount === 6 &&
      norm!.family === 'systemMedium' &&
      norm!.root.children?.[0]?.direction === 'row' &&
      norm!.root.children?.[0]?.children?.[2]?.font?.size === 'title2' &&
      norm!.root.children?.[1]?.format === 'relative',
    norm && { nodeCount: norm.nodeCount, family: norm.family }
  );
  check(
    'Widget DSL 非法根节点返回 null',
    normalizeEgernWidgetDsl({ type: 'text', text: 'x' }, 'systemSmall') === null &&
      normalizeEgernWidgetDsl({ type: 'widget', children: [{ type: 'unknown' }] }, 'systemSmall')?.nodeCount === 1
  );

  const WIDGET_YAML = `name: widget-test
env:
  MODULE_KEY: module
scriptings:
  - generic:
      name: wd-script
      script_url: https://example.com/widget.js
      env:
        SCRIPT_KEY: script
widgets:
  - name: w1
    script_name: wd-script
    env:
      WIDGET_KEY: widget
      MODULE_KEY: widget-should-not-override
`;
  const TMP_WIDGET_ID = 'mod_egern_widget_tmp_20261217';
  try {
    await db.deleteModule(TMP_WIDGET_ID);
  } catch {}
  const origFetchWidget = (service as any).fetchRemoteText.bind(service);
  (service as any).fetchRemoteText = async (u: string) => ({
    text: `export default async function(ctx) {
      return { type: 'widget', padding: 8, children: [
        { type: 'text', text: [ctx.widgetFamily, ctx.env.WIDGET_KEY, ctx.env.MODULE_KEY, ctx.env.SCRIPT_KEY].join('|') },
        { type: 'spacer' }
      ] };
    }`,
    finalUrl: u,
  });
  let renderRes: any = null;
  let widgetsListRes: any = null;
  try {
    const wParsed = await (service as any).parseModuleResolved(TMP_WIDGET_ID, WIDGET_YAML, {}, undefined);
    const wNow = Date.now();
    await db.saveModule({
      id: TMP_WIDGET_ID,
      name: 'widget-test',
      category: 'app',
      source_url: null,
      enabled: true,
      raw_content: WIDGET_YAML,
      arguments_schema: [],
      arguments_desc: '',
      custom_arguments: {},
      created_at: wNow,
      updated_at: wNow,
    } as any);
    await db.saveModuleRules(
      TMP_WIDGET_ID,
      wParsed.dnsRules,
      wParsed.mitmHosts,
      wParsed.httpRules,
      wParsed.generalSettings,
      wParsed.dnsHosts,
      { httpCaptures: wParsed.httpCaptures, widgets: wParsed.widgets, moduleEnv: wParsed.moduleEnv }
    );
    const pubCount = await (service as any).publishEgernScriptsForRules(TMP_WIDGET_ID, wParsed.httpRules, true);
    check('小组件 generic 脚本发布成功', pubCount === 1, pubCount);
    const listReq: any = {
      path: '/api/v1/egern/widgets',
      target: '/api/v1/egern/widgets',
      method: 'GET',
      headers: {},
      body: Data.fromRawString('', 'utf-8'),
      address: '127.0.0.1',
      params: {},
      queryParams: [],
    };
    widgetsListRes = await routeEgernBridge(listReq, '/api/v1/egern/widgets', 'GET');
    const renderPath = `/api/v1/egern/widget/render?family=systemMedium&moduleId=${encodeURIComponent(TMP_WIDGET_ID)}&name=w1`;
    renderRes = await routeEgernBridge({ ...listReq, path: renderPath, target: renderPath }, renderPath, 'GET');
  } finally {
    (service as any).fetchRemoteText = origFetchWidget;
  }
  const renderText = renderRes?.data?.dsl?.root?.children?.[0]?.text;
  check(
    'widget render 沙箱：family/env 优先级（模块 > 小组件 > 脚本）',
    renderRes?.status === 200 && renderText === 'systemMedium|widget|module|script',
    { status: renderRes?.status, renderText, error: renderRes?.data?.error }
  );
  const targetQueryPath = `/api/v1/egern/widget/render?family=systemLarge&moduleId=${encodeURIComponent(TMP_WIDGET_ID)}&name=w1`;
  const renderReqTarget: any = {
    path: '/api/v1/egern/widget/render',
    target: targetQueryPath,
    method: 'GET',
    headers: {},
    body: Data.fromRawString('', 'utf-8'),
    address: '127.0.0.1',
    params: {},
    queryParams: [],
  };
  const renderResTarget = await routeEgernBridge(renderReqTarget, '/api/v1/egern/widget/render', 'GET');
  check(
    'widget render 从 req.target 读取查询参数',
    renderResTarget?.data?.dsl?.root?.children?.[0]?.text === 'systemLarge|widget|module|script',
    renderResTarget?.data?.dsl?.root?.children?.[0]?.text
  );
  check(
    'widgets 列表包含 w1',
    Boolean(widgetsListRes?.data?.widgets?.some((w: any) => w.module_id === TMP_WIDGET_ID && w.name === 'w1')),
    widgetsListRes?.data?.widgets?.map((w: any) => w.name)
  );
  let snapRaw = '';
  try {
    snapRaw = await FileManager.readAsString(Path.join(Script.directory, 'web', 'data', 'egern_widget_snapshot.json'));
  } catch {}
  check(
    'widget 渲染快照落盘',
    snapRaw.includes('"name":"w1"') && snapRaw.includes('systemLarge|widget|module|script'),
    snapRaw.slice(0, 160)
  );
  const nonLoopPath = '/api/v1/egern/widget/render?moduleId=x&name=y';
  const renderNonLoop = await routeEgernBridge(
    {
      path: nonLoopPath,
      target: nonLoopPath,
      method: 'GET',
      headers: {},
      body: Data.fromRawString('', 'utf-8'),
      address: '192.168.1.5',
      params: {},
      queryParams: [],
    } as any,
    nonLoopPath,
    'GET'
  );
  check('widget render 非回环拒绝', renderNonLoop?.status === 403, renderNonLoop?.status);
  try {
    await db.deleteModule(TMP_WIDGET_ID);
  } catch {}

  console.log('RESULT ' + JSON.stringify({ pass, fail }));
  Script.exit(fail > 0 ? 1 : 0);
}

void main().catch((e: any) => {
  try {
    console.log('TEST ERROR ' + (e && e.stack ? e.stack : String(e)));
  } catch {}
  Script.exit(1);
});
