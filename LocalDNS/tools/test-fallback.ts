/**
 * tools/test-fallback.ts
 *
 * 上游回落与节点熔断测试（对照 smartdns 的 fallback 组 + prohibit 机制）
 * 运行：scripting-ts run _verify_fallback.ts（项目根 shim）
 */

import { Script } from 'scripting';
import { Store } from '../src/store';
import { DnsResolver } from '../src/resolver';
import { CacheManager } from '../src/cache';
import { SurgeService } from '../src/surge-service';
import { serializeDnsPacket } from '../src/dns-packet';
import { queryTcpDns } from '../src/upstream-tcp';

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
  const resolver: any = DnsResolver.get();
  const original = { ...store.getFallbackConfig() };

  console.log('— 1. 配置默认值与边界 —');
  check('默认策略 safe', original.policy === 'safe', original);
  const clamped = store.setFallbackConfig({ policy: 'bad' as any, nodeCooldownSec: 9999, domesticTtlCap: -5 });
  check('非法 policy 归一为 safe', clamped.policy === 'safe', clamped.policy);
  check('cooldown 上限 600', clamped.nodeCooldownSec === 600, clamped.nodeCooldownSec);
  check('ttlCap 下限 0', clamped.domesticTtlCap === 0, clamped.domesticTtlCap);

  console.log('— 2. 节点熔断 —');
  resolver.nodeHealth.clear();
  resolver.markNodeResult('t1', false);
  check('失败 1 次不熔断', resolver.isNodeCooling('t1') === false);
  resolver.markNodeResult('t1', false);
  check('连续 2 次触发冷却', resolver.isNodeCooling('t1') === true);
  resolver.markNodeResult('t1', true);
  check('成功后立即解除', resolver.isNodeCooling('t1') === false);

  console.log('— 3. 竞速候选过滤 —');
  const nodes = [{ tag: 'a' }, { tag: 'b' }];
  resolver.nodeHealth.clear();
  resolver.markNodeResult('a', false);
  resolver.markNodeResult('a', false);
  const picked = resolver.pickRacingNodes(nodes).map((n: any) => n.tag);
  check('冷却节点被剔除', picked.length === 1 && picked[0] === 'b', picked);
  resolver.markNodeResult('b', false);
  resolver.markNodeResult('b', false);
  check('全部冷却时回退全量（不空转）', resolver.pickRacingNodes(nodes).length === 2);

  console.log('— 3.5 解析器上游保护 —');
  const upstream = store.getUpstreamConfig();
  check('foreign 已迁移 IP 型备用节点 1.0.0.1', (upstream.foreign || []).some((n: any) => String(n.addr || '').includes('1.0.0.1')));
  const googleDoh = (upstream.foreign || []).find((n: any) => n.tag === 'google_doh');
  check('google_doh 已迁移为 IP 型 DoH（不依赖 dns.google）', Boolean(googleDoh && String(googleDoh.addr || '').includes('8.8.4.4')), googleDoh?.addr);
  check(
    'foreign_ecs 已迁移 IP 型备用节点 8.8.8.8 / 9.9.9.9',
    (upstream.foreign_ecs || []).some((n: any) => String(n.addr || '').includes('8.8.8.8')) &&
      (upstream.foreign_ecs || []).some((n: any) => String(n.addr || '').includes('9.9.9.9'))
  );
  const hub = await SurgeService.get().compileUnifiedHubModule();
  check('Hub 不再包含 dns.google REJECT', !/^DOMAIN,dns\.google,REJECT/m.test(hub));
  check('Hub 保留直连 DNS 通道规则', /^DEST-PORT,53,DIRECT$/m.test(hub) && /^DEST-PORT,853,DIRECT$/m.test(hub));
  check('8.8.8.8 映射为 IP 型 DoH', resolver.toDohUrl('8.8.8.8') === 'https://8.8.8.8/dns-query');
  check('9.9.9.9 映射为 IP 型 DoH', resolver.toDohUrl('9.9.9.9') === 'https://9.9.9.9/dns-query');

  console.log('— 4. 端到端：foreign 全不可达仍能解析 —');
  const cfg = JSON.parse(JSON.stringify(store.getUpstreamConfig()));
  try {
    const broken = JSON.parse(JSON.stringify(cfg));
    broken.foreign = (broken.foreign || []).map((n: any) => ({ ...n, addr: 'https://127.0.0.1:9/dns-query' }));
    store.setUpstreamConfig(broken);
    store.setFallbackConfig({ policy: 'safe', nodeCooldownSec: 5, domesticTtlCap: 60 });
    resolver.nodeHealth.clear();
    try { CacheManager.get().clearAll(); } catch {}

    const domain = 'www.google.com';
    const t0 = Date.now();
    const r = await resolver.resolveName(domain, 1, '127.0.0.1');
    const ms = Date.now() - t0;
    check('主组全挂仍返回 NOERROR', r.rcode === 'NOERROR' && r.addresses.length > 0, {
      rcode: r.rcode,
      addrs: r.addresses.slice(0, 2),
      ms,
    });
    check('耗时受控（含 2 段超时 < 9s）', ms < 9000, { ms });
  } finally {
    store.setUpstreamConfig(cfg);
    store.setFallbackConfig(original);
    resolver.nodeHealth.clear();
    try { CacheManager.get().clearAll(); } catch {}
  }
  check('配置已恢复', JSON.stringify(store.getUpstreamConfig().foreign) === JSON.stringify(cfg.foreign));

  console.log('— 5. 端到端：境外 DoH 全挂仍能静态引导与应急直连 TCP —');
  const cfg2 = JSON.parse(JSON.stringify(store.getUpstreamConfig()));
  try {
    const broken = JSON.parse(JSON.stringify(cfg2));
    broken.foreign = (broken.foreign || []).map((n: any) => ({ ...n, addr: 'https://127.0.0.1:9/dns-query' }));
    broken.foreign_ecs = (broken.foreign_ecs || []).map((n: any) => ({ ...n, addr: 'https://127.0.0.1:9/dns-query' }));
    store.setUpstreamConfig(broken);
    store.setFallbackConfig({ policy: 'safe', nodeCooldownSec: 5, domesticTtlCap: 60 });
    resolver.nodeHealth.clear();
    try { CacheManager.get().clearAll(); } catch {}

    const cp = await resolver.resolveName('cp.cloudflare.com', 1, '127.0.0.1');
    check('cp.cloudflare.com 静态引导解析', cp.rcode === 'NOERROR' && cp.addresses.includes('104.16.132.229'), {
      rcode: cp.rcode,
      addrs: cp.addresses,
    });

    const probeQuery = serializeDnsPacket({
      id: 0x4321, flags: 0x0100, qr: false, opcode: 0, aa: false, tc: false, rd: true, ra: false, rcode: 0, rcodeName: 'NOERROR',
      questions: [{ name: 'www.google.com', type: 1, typeName: 'A', class: 1 }],
      answers: [], authorities: [], additionals: [],
    } as any);
    let tcpDnsAvailable = false;
    try {
      const probe = await queryTcpDns('1.1.1.1', 53, probeQuery, 1500);
      tcpDnsAvailable = probe.length > 0;
    } catch {}

    const t0 = Date.now();
    const r = await resolver.resolveName('www.google.com', 1, '127.0.0.1');
    const ms = Date.now() - t0;
    if (tcpDnsAvailable) {
      check('境外组全挂仍返回 NOERROR（应急直连 TCP）', r.rcode === 'NOERROR' && r.addresses.length > 0, {
        rcode: r.rcode,
        addrs: r.addresses.slice(0, 2),
        ms,
      });
    } else {
      check('直连 TCP 53 不可用时快速 SERVFAIL（不挂死）', r.rcode === 'SERVFAIL', {
        rcode: r.rcode,
        ms,
        note: '当前网络阻断了明文 TCP 53，跳过应急 NOERROR 断言',
      });
    }
    check('应急回落耗时受控（< 12s）', ms < 12000, { ms });
  } finally {
    store.setUpstreamConfig(cfg2);
    store.setFallbackConfig(original);
    resolver.nodeHealth.clear();
    try { CacheManager.get().clearAll(); } catch {}
  }

  console.log('RESULT ' + JSON.stringify({ pass, fail }));
  Script.exit(fail > 0 ? 1 : 0);
}

void main();
