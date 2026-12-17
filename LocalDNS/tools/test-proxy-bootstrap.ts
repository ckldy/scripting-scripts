/**
 * tools/test-proxy-bootstrap.ts
 *
 * 代理节点域名引导（proxy_bootstrap）回归测试：
 * 启动时 Surge API / 外部订阅拉取不完整，绝不能覆盖已持久化的节点域名。
 * 运行：scripting-ts run tools/test-proxy-bootstrap.ts
 */

import { Script } from 'scripting';
import { Store } from '../src/store';
import { SurgeService } from '../src/surge-service';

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

  const store = Store.get();
  const service: any = SurgeService.get();
  const originalHosts = store.getSurgeProxyHosts();
  const originalCall = service.callSurgeApi;
  const originalCached = [...(service.cachedPolicyPathHosts || [])];
  const originalLastFetch = service.lastPolicyPathFetchAt;
  const originalFetch = (globalThis as any).fetch;
  const flushCalls: string[] = [];

  let mode: 'subscription_fail' | 'proxies_fail' | 'subscription_ok' = 'subscription_fail';
  const resetMemory = () => {
    service.cachedPolicyPathHosts = [];
    service.lastPolicyPathFetchAt = 0;
  };

  service.callSurgeApi = async (path: string, method = 'GET') => {
    if (path === '/v1/proxies') {
      if (mode === 'proxies_fail') return { ok: false, status: 0, data: null, error: 'offline' };
      return { ok: true, status: 200, data: { proxies: {} } };
    }
    if (path.startsWith('/v1/profiles/current')) {
      if (mode === 'proxies_fail') {
        return {
          ok: true,
          status: 200,
          data: {
            profile:
              '[Proxy]\nLOCAL = ss, local-new.example.com, 443, encrypt-method=aes-128-gcm, password=x\n' +
              '[Proxy Group]\nPROXY = select, LOCAL, policy-path = http://sub.example.com/sub\n',
          },
        };
      }
      return {
        ok: true,
        status: 200,
        data: { profile: '[Proxy Group]\nPROXY = select, A, policy-path = http://sub.example.com/sub\n' },
      };
    }
    if (path === '/v1/policies') return { ok: true, status: 200, data: { proxies: [] } };
    if (path === '/v1/dns/flush') {
      flushCalls.push(method);
      return { ok: true, status: 200, data: {} };
    }
    return { ok: false, status: 404, data: null, error: 'unexpected ' + path };
  };
  (globalThis as any).fetch = async (_url: any) => {
    if (mode === 'subscription_ok') {
      return {
        ok: true,
        status: 200,
        text: async () =>
          '[Proxy]\nNODE1 = ss, fresh.example.com, 443, encrypt-method=aes-128-gcm, password=x\n',
      };
    }
    throw new Error('simulated startup network failure');
  };

  try {
    console.log('— 1. 订阅拉取失败：不得清空已保存的节点域名 —');
    resetMemory();
    store.setSurgeProxyHosts(['jp1.old-node.example.com', 'sub.example.com']);
    mode = 'subscription_fail';
    flushCalls.length = 0;
    const r1 = await service.refreshProxyBootstrapHosts();
    const h1 = store.getSurgeProxyHosts();
    check('接口返回 ok', r1.ok === true, r1);
    check('旧节点域名仍保留', h1.includes('jp1.old-node.example.com'), h1);
    check('未丢失订阅主机名', h1.includes('sub.example.com'), h1);
    check('列表完全未被覆盖', h1.length === 2, h1);
    check('列表未变化时不额外 flush', flushCalls.length === 0, flushCalls);

    console.log('— 2. Surge API 失败 + 订阅失败：旧值和新本地节点合并 —');
    resetMemory();
    mode = 'proxies_fail';
    const r2 = await service.refreshProxyBootstrapHosts();
    const h2 = store.getSurgeProxyHosts();
    check('旧节点域名仍保留', h2.includes('jp1.old-node.example.com'), h2);
    check('新学到的本地节点域名已加入', h2.includes('local-new.example.com'), h2);
    check('订阅链接主机名仍在', h2.includes('sub.example.com'), h2);
    check('结果包含 3 个域名', r2.hosts.includes('jp1.old-node.example.com') && h2.length === 3, h2);

    console.log('— 3. 完整刷新成功：允许替换过期节点域名 —');
    resetMemory();
    mode = 'subscription_ok';
    flushCalls.length = 0;
    const r3 = await service.refreshProxyBootstrapHosts();
    const h3 = store.getSurgeProxyHosts();
    check('完整刷新替换旧值', h3.includes('fresh.example.com') && !h3.includes('jp1.old-node.example.com'), h3);
    check('订阅主机名保留', h3.includes('sub.example.com'), h3);
    check('列表恰好为 fresh + sub', h3.length === 2, h3);
    check('变化后触发 Surge DNS flush', flushCalls.length === 1, flushCalls);
    check('返回 host 与存储一致', JSON.stringify(r3.hosts) === JSON.stringify(h3), r3.hosts);
  } finally {
    store.setSurgeProxyHosts(originalHosts);
    service.callSurgeApi = originalCall;
    service.cachedPolicyPathHosts = originalCached;
    service.lastPolicyPathFetchAt = originalLastFetch;
    (globalThis as any).fetch = originalFetch;
  }

  console.log('RESULT ' + JSON.stringify({ pass, fail }));
  Script.exit(fail > 0 ? 1 : 0);
}

void main();
