import {
  Script,
  Navigation,
  NavigationStack,
  List,
  Section,
  HStack,
  VStack,
  Text,
  Button,
  Toggle,
  Picker,
  TextField,
  Spacer,
  Image,
  useState,
  useEffect,
  Toolbar,
  ToolbarItem,
} from 'scripting';

import { LocalDnsServer } from './src/server';
import { Store } from './src/store';
import { AuditManager } from './src/audit';
import { CacheManager } from './src/cache';
import { AdGuardEngine } from './src/adguard';
import { DiversionEngine } from './src/diversion';
import { DnsResolver, cleanDomain } from './src/resolver';
import { parseDnsPacket, serializeDnsPacket } from './src/dns-packet';
import type { DnsPacket } from './src/types';
import { ProcessGuardian, keepAliveModeLabel } from './src/guardian';
import type { KeepAliveMode } from './src/guardian';
import { showUpdateNoticeOnce } from './src/changelog';

// WebViewController global declaration for TypeScript
declare class WebViewController {
  constructor(options?: { ephemeral?: boolean });
  loadURL(url: string): Promise<boolean>;
  present(options?: { fullscreen?: boolean; navigationTitle?: string }): Promise<void>;
  dispose(): void;
}
declare namespace Pasteboard {
  function setString(text: string | null): Promise<void>;
}
declare namespace Safari {
  function openURL(url: string): Promise<void>;
}

// 版本号唯一真源：宿主解析的 script.json 清单（Script.metadata，无文件 IO）
// 曾有坑：直接 readAsStringSync(script.json) 在本次脚本运行无文件权限时会抛错，被 catch 吞掉后
// 一直落到写死的旧版本号（界面显示 1.14.1，清单其实已是 1.15.x）。
const APP_VERSION = (() => {
  const metaVersion = (Script.metadata as { version?: string } | undefined)?.version;
  if (typeof metaVersion === 'string' && metaVersion.trim()) return `v${metaVersion.trim()}`;
  try {
    const raw = FileManager.readAsStringSync(`${Script.directory}/script.json`);
    const v = JSON.parse(raw)?.version;
    if (typeof v === 'string' && v) return `v${v}`;
  } catch (e) {
    console.warn('[LocalDNS] 读取 script.json 失败，版本号显示为 v?：', String(e));
  }
  // 兜底不再写死任何版本号，避免再次出现「清单 1.15.x / 界面 1.14.x」的假版本
  return 'v?';
})();
const APP_BUILD = '20261219';
const APP_AUTHOR = 'vcncv';
const UPSTREAM_REPO = 'https://github.com/yyhoworks/LocalDNS';

function LocalDnsApp() {
  const server = LocalDnsServer.get();
  const store = Store.get();

  const handleExitScript = () => {
    ProcessGuardian.get().stop();
    server.stop();
    Script.exit();
  };

  // 本版首次启动展示一次更新内容（同一版本只弹一次）
  useEffect(() => {
    const timer = setTimeout(() => {
      void showUpdateNoticeOnce(APP_VERSION);
    }, 800);
    return () => clearTimeout(timer);
  }, []);

  // Server state
  const [isRunning, setIsRunning] = useState<boolean>(server.getIsRunning());
  const [port, setPort] = useState<number>(server.getPort());

  // 后台保活模式（音频 / 位置 / 音频+位置）与实时守护状态
  const [keepAliveMode, setKeepAliveModeState] = useState<string>(ProcessGuardian.get().getKeepAliveMode());
  const [guardianStatus, setGuardianStatus] = useState<any>(null);

  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      try {
        const s = await ProcessGuardian.get().getStatus();
        if (alive) setGuardianStatus(s);
      } catch {}
    };
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  // Stats state
  const [stats, setStats] = useState(AuditManager.get().getStats());
  const [lastRefreshed, setLastRefreshed] = useState<string>(
    new Date().toLocaleTimeString('zh-CN', { hour12: false })
  );

  // Switch states
  const initialSwitches = store.getSwitches();
  const [switchAdguard, setSwitchAdguard] = useState<boolean>(initialSwitches.switch7 === 'A');
  const [switchCache, setSwitchCache] = useState<boolean>(initialSwitches.switch13 === 'A');
  const [switchLazyCache, setSwitchLazyCache] = useState<boolean>(initialSwitches.switch4 === 'A');
  const [switchIpv6Block, setSwitchIpv6Block] = useState<boolean>(initialSwitches.switch6 === 'A');
  const [switchReqBlock, setSwitchReqBlock] = useState<boolean>(initialSwitches.switch1 === 'A');

  // SmartDNS-inspired advanced config
  const initialSpeed = store.getSpeedConfig();
  const [switchSpeed, setSwitchSpeed] = useState<boolean>(initialSpeed.enabled);
  const [switchDualstack, setSwitchDualstack] = useState<boolean>(initialSpeed.dualstackSelection);
  const initialDns64 = store.getDns64Config();
  const [switchDns64, setSwitchDns64] = useState<boolean>(initialDns64.enabled);

  // DNS Tester state
  const [testDomain, setTestDomain] = useState<string>('baidu.com');
  const [testResult, setTestResult] = useState<string>('');
  const [isTesting, setIsTesting] = useState<boolean>(false);

  // Status message
  const [statusMessage, setStatusMessage] = useState<string>('');

  const refreshStats = () => {
    setStats(AuditManager.get().getStats());
    setLastRefreshed(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
  };

  const handleToggleServer = async () => {
    if (isRunning) {
      ProcessGuardian.get().stop();
      server.stop();
      setIsRunning(false);
      setStatusMessage('LocalDNS 服务已暂停，后台进程守护已释放');
    } else {
      const res = server.start(port);
      if (res.success) {
        setIsRunning(true);
        setPort(res.port);
        ProcessGuardian.get().start();
        setStatusMessage(`LocalDNS 服务已在端口 ${res.port} 启动，后台进程守护看门狗已激活！`);
      } else {
        setStatusMessage(`启动失败: ${res.error}`);
      }
    }
  };

  const openGlassConsole = async () => {
    if (!isRunning) {
      const res = server.start(port);
      if (res.success) {
        setIsRunning(true);
        setPort(res.port);
      }
    }
    const currentPort = server.getPort();
    const proto = server.getProtocol();
    const webView = new WebViewController();
    try {
      await webView.loadURL(`${proto}://127.0.0.1:${currentPort}/ui/`);
      await webView.present({
        fullscreen: true,
        navigationTitle: 'LocalDNS 玻璃质感控制台',
      });
    } finally {
      webView.dispose();
      refreshStats();
    }
  };

  const openInSafari = async () => {
    if (!isRunning) {
      const res = server.start(port);
      if (res.success) {
        setIsRunning(true);
        setPort(res.port);
      }
    }
    const currentPort = server.getPort();
    const proto = server.getProtocol();
    try {
      if (typeof Safari !== 'undefined' && Safari.openURL) {
        await Safari.openURL(`${proto}://127.0.0.1:${currentPort}/ui/`);
      }
    } catch {}
  };

  const copyDohUrl = async () => {
    const dohUrl = `http://127.0.0.1:${port}/dns-query`;
    if (typeof Pasteboard !== 'undefined' && Pasteboard.setString) {
      await Pasteboard.setString(dohUrl);
      setStatusMessage(`已复制通用 DoH 地址到剪贴板: ${dohUrl}`);
    }
  };

  const installCaCert = async () => {
    if (!isRunning) {
      server.start(port);
      setIsRunning(true);
    }
    const certUrl = `http://127.0.0.1:${port}/ui/ca.crt`;
    if (typeof Safari !== 'undefined' && Safari.openURL) {
      await Safari.openURL(certUrl);
      setStatusMessage('正在下载 CA 根证书，请前往 iOS“设置”->“已下载描述文件”安装，并在“通用”->“关于本机”->“证书信任设置”开启完全信任！');
    }
  };

  const copySurgeDohConfig = async () => {
    const snippet = `[General]\nencrypted-dns-server = https://127.0.0.1:9443/dns-query\n# 回退链：本地 DoH 不可达时落到公共上游，避免 LocalDNS 被系统回收后全机解析全灭\ndns-server = 223.5.5.5, 119.29.29.29\nskip-proxy = 127.0.0.1, localhost, *.local, 192.168.0.0/16\n\n[Rule]\nIP-CIDR,223.5.5.5/32,DIRECT,no-resolve\nIP-CIDR,119.29.29.29/32,DIRECT,no-resolve`;
    if (typeof Pasteboard !== 'undefined' && Pasteboard.setString) {
      await Pasteboard.setString(snippet);
      setStatusMessage(`已复制 Surge 专属 DoH 配置：encrypted-dns-server = https://127.0.0.1:9443/dns-query！`);
    }
  };

  const handleReissueCert = async () => {
    setStatusMessage('正在重新加载并生效 TLS 证书...');
    const ok = server.reloadTlsServer();
    if (ok) {
      setStatusMessage('CA 证书与 TLS 服务端已重新热重载生效！请点击「安装 CA 根证书」重新下载并在系统中完全信任！');
    } else {
      setStatusMessage('TLS 服务端重新重载完成');
    }
  };

  const openUpstreamRepo = async () => {
    if (typeof Safari !== 'undefined' && Safari.openURL) {
      await Safari.openURL(UPSTREAM_REPO);
    }
  };

  const handleSwitchChange = (tag: any, val: boolean, setter: (v: boolean) => void) => {
    setter(val);
    store.setSwitch(tag, val ? 'A' : 'B');
    setStatusMessage(`设置已更新: ${tag} -> ${val ? '开启' : '关闭'}`);
  };

  const handleSpeedToggle = (val: boolean) => {
    setSwitchSpeed(val);
    store.setSpeedConfig({ enabled: val });
    setStatusMessage(`智能测速选优已${val ? '开启' : '关闭'}`);
  };

  const handleDualstackToggle = (val: boolean) => {
    setSwitchDualstack(val);
    store.setSpeedConfig({ dualstackSelection: val });
    setStatusMessage(`双栈优选已${val ? '开启' : '关闭'}`);
  };

  const handleDns64Toggle = (val: boolean) => {
    setSwitchDns64(val);
    store.setDns64Config({ enabled: val });
    setStatusMessage(`DNS64 已${val ? '开启' : '关闭'}`);
  };

  const handleClearCache = () => {
    CacheManager.get().clearAll();
    refreshStats();
    setStatusMessage('已清空全部本地 DNS 缓存池');
  };

  const handleTestDns = async () => {
    const rawDomain = testDomain.trim();
    if (!rawDomain) return;
    const pureDomain = cleanDomain(rawDomain);

    setIsTesting(true);
    setTestResult('正在通过本地引擎解析...');

    const start = Date.now();
    try {
      const dummyPacket: DnsPacket = {
        id: Math.floor(Math.random() * 65535),
        flags: 0x0100, // RD set
        qr: false,
        opcode: 0,
        aa: false,
        tc: false,
        rd: true,
        ra: false,
        rcode: 0,
        rcodeName: 'NOERROR',
        questions: [{ name: pureDomain, type: 1, typeName: 'A', class: 1 }],
        answers: [],
        authorities: [],
        additionals: [],
      };

      const queryBytes = serializeDnsPacket(dummyPacket);
      const respBytes = await DnsResolver.get().resolve(queryBytes, '127.0.0.1');
      const respPacket = parseDnsPacket(respBytes);
      const elapsed = Date.now() - start;

      const ips = respPacket.answers.map(a => String(a.data)).filter(Boolean);
      const diversion = DiversionEngine.get().match(pureDomain, '127.0.0.1');

      let summary = `查询域名: ${pureDomain}${rawDomain !== pureDomain ? ` (已自动过滤输入中的端口或协议)` : ''}\n`;
      summary += `状态: ${respPacket.rcodeName} (${elapsed}ms)\n`;
      summary += `命中策略: ${diversion.domainSet} (所属组: ${diversion.group})\n`;
      summary += `解析 IP (${ips.length}): ${ips.join(', ') || '无记录'}`;
      setTestResult(summary);
      refreshStats();
    } catch (e: any) {
      setTestResult(`解析出错: ${e.message || String(e)}`);
    } finally {
      setIsTesting(false);
    }
  };

  const dohAddress = `http://127.0.0.1:${port}/dns-query`;

  return (
    <NavigationStack>
      <List
        navigationTitle={`LocalDNS ${APP_VERSION}`}
        navigationBarTitleDisplayMode="inline"
        toolbar={
          <Toolbar>
            <ToolbarItem placement="primaryAction">
              <Button title="刷新" action={refreshStats} />
            </ToolbarItem>
          </Toolbar>
        }
      >
        {/* 系统黄色胶囊按键后台运行气泡提示 */}
        <Section>
          <HStack alignment="center">
            <Image systemName="info.circle.fill" tint="#f59e0b" />
            <Text bold font="subheadline" foregroundStyle="tintColor">
              请使用系统的黄色胶囊按键进入后台
            </Text>
          </HStack>
        </Section>

        {/* 服务核心状态 */}
        <Section header={<Text>服务状态与控制</Text>}>
          <HStack alignment="center">
            <Image
              systemName={isRunning ? 'checkmark.shield.fill' : 'xmark.shield.fill'}
              tint={isRunning ? '#10b981' : '#f59e0b'}
            />
            <VStack alignment="leading">
              <Text bold>{isRunning ? 'LocalDNS 服务运行中' : 'LocalDNS 服务已暂停'}</Text>
              <Text font="caption" foregroundStyle="secondaryLabel">
                控制台: {port} · DoH: 9443 · 后台保活: {isRunning
                  ? `${keepAliveModeLabel(keepAliveMode as KeepAliveMode)} · ${guardianStatus?.keeperActive ? '活跃' : `未激活(${guardianStatus?.keeperStatus ?? '检测中'})`}`
                  : '已挂起'}
              </Text>
            </VStack>
            <Spacer />
            <Button
              title={isRunning ? '暂停' : '启动'}
              action={handleToggleServer}
            />
          </HStack>

          <Picker
            title="后台保活模式"
            pickerStyle="menu"
            value={keepAliveMode}
            onChanged={(value) => {
              const mode = value as KeepAliveMode;
              setKeepAliveModeState(mode);
              ProcessGuardian.get().setKeepAliveMode(mode);
              setStatusMessage(
                mode === 'location' || mode === 'audioAndLocation'
                  ? `后台保活已切换为「${keepAliveModeLabel(mode)}」，请确认系统定位权限为「始终」`
                  : `后台保活已切换为「${keepAliveModeLabel(mode)}」`
              );
            }}
          >
            <Text tag="audio">音频（默认）</Text>
            <Text tag="location">位置（定位，抗音频打断）</Text>
            <Text tag="audioAndLocation">音频 + 位置（双保险）</Text>
          </Picker>

          {guardianStatus?.lastFailure ? (
            <Text font="caption" foregroundStyle="#f59e0b">
              保活异常: {guardianStatus.lastFailure}
            </Text>
          ) : null}

          <Button
            title="打开玻璃质感 Web 控制台"
            action={openGlassConsole}
          />

          <HStack>
            <Button title="复制 DoH 地址" action={copyDohUrl} />
            <Spacer />
            <Button title="Safari 打开" action={openInSafari} />
          </HStack>
        </Section>

        {/* 提示信息 */}
        {statusMessage ? (
          <Section>
            <Text font="caption" foregroundStyle="tintColor">
              {statusMessage}
            </Text>
          </Section>
        ) : null}

        {/* 实时数据概览 */}
        <Section
          header={<Text>运行指标统计</Text>}
          footer={<Text>最后更新时间: {lastRefreshed}</Text>}
        >
          <HStack>
            <Text>累计 DNS 查询</Text>
            <Spacer />
            <Text bold>{stats.total_queries} 次</Text>
          </HStack>

          <HStack>
            <Text>广告拦截数量</Text>
            <Spacer />
            <Text bold foregroundStyle="systemRed">{stats.blocked_queries} 次</Text>
          </HStack>

          <HStack>
            <Text>核心缓存命中率</Text>
            <Spacer />
            <Text bold foregroundStyle="systemGreen">{stats.cache_hit_rate}%</Text>
          </HStack>

          <HStack>
            <Text>平均查询延迟</Text>
            <Spacer />
            <Text bold>{stats.average_duration_ms} ms</Text>
          </HStack>

          <HStack>
            <Text>活跃客户端设备</Text>
            <Spacer />
            <Text>{stats.active_clients} 台</Text>
          </HStack>

          <HStack>
            <Text>追踪域名数量</Text>
            <Spacer />
            <Text>{stats.tracked_domains} 个</Text>
          </HStack>
        </Section>

        {/* 快捷功能开关 */}
        <Section header={<Text>核心功能策略开关</Text>}>
          <Toggle
            title="广告拦截 (AdGuard 过滤规则)"
            value={switchAdguard}
            onChanged={(val) => handleSwitchChange('switch7', val, setSwitchAdguard)}
          />

          <Toggle
            title="核心缓存池 (多级 DNS 缓存)"
            value={switchCache}
            onChanged={(val) => handleSwitchChange('switch13', val, setSwitchCache)}
          />

          <Toggle
            title="过期缓存 (允许过期响应极速回退)"
            value={switchLazyCache}
            onChanged={(val) => handleSwitchChange('switch4', val, setSwitchLazyCache)}
          />

          <Toggle
            title="IPv6 屏蔽 (拦截 AAAA 请求)"
            value={switchIpv6Block}
            onChanged={(val) => handleSwitchChange('switch6', val, setSwitchIpv6Block)}
          />

          <Toggle
            title="请求屏蔽 (无解析结果请求拦截)"
            value={switchReqBlock}
            onChanged={(val) => handleSwitchChange('switch1', val, setSwitchReqBlock)}
          />
        </Section>

        {/* 智能测速与高级解析 (参考 SmartDNS) */}
        <Section
          header={<Text>智能测速与高级解析</Text>}
          footer={<Text>测速选最快 IP：对上游返回的多个 A/AAAA 做 TCP 握手测速（tcp:443/80），返回访问最快的地址；关闭则透传上游顺序。</Text>}
        >
          <Toggle
            title="智能测速选优 (返回最快 IP)"
            value={switchSpeed}
            onChanged={handleSpeedToggle}
          />
          <Toggle
            title="双栈优选 (IPv4 明显更快时跳过 IPv6)"
            value={switchDualstack}
            onChanged={handleDualstackToggle}
          />
          <Toggle
            title="DNS64 (AAAA 无结果时由 A 合成)"
            value={switchDns64}
            onChanged={handleDns64Toggle}
          />
        </Section>

        {/* 本地 DNS 实时解析排障 */}
        <Section
          header={<Text>DNS 实时解析与广告拦截测试</Text>}
          footer={<Text>{`🛡️ AdGuard 引擎: ${AdGuardEngine.get().getRuleCount().toLocaleString()} 条过滤规则生效中 · 开关: ${switchAdguard ? '已开启' : '已关闭'}`}</Text>}
        >
          <HStack alignment="center">
            <TextField
              title="测试域名"
              prompt="输入待测试域名 (例如 baidu.com 或广告域名)"
              value={testDomain}
              onChanged={setTestDomain}
            />
            <Button
              title={isTesting ? '解析中...' : '测试'}
              action={handleTestDns}
            />
          </HStack>

          <HStack>
            <Button
              title="测试: 正常域名 (baidu.com)"
              action={() => { setTestDomain('baidu.com'); setTimeout(handleTestDns, 50); }}
            />
            <Spacer />
            <Button
              title="测试: 广告域名 (mobads.baidu.com)"
              action={() => { setTestDomain('mobads.baidu.com'); setTimeout(handleTestDns, 50); }}
            />
          </HStack>

          {testResult ? (
            <VStack alignment="leading">
              <Text font="caption" foregroundStyle="secondaryLabel">解析结果:</Text>
              <Text font="subheadline">{testResult}</Text>
            </VStack>
          ) : null}
        </Section>

        {/* 零外挂纯净闭环与引流详细指南 */}
        <Section
          header={<Text>零外挂纯净闭环与引流详细指南</Text>}
          footer={<Text>LocalDNS 支持 Surge / Loon 等专业代理工具通过本地 DoH 接管，也支持小火箭与局域网设备接入。</Text>}
        >
          {/* 方案 1：Surge 专属安全 DoH 接管 */}
          <VStack alignment="leading">
            <Text bold font="headline">⚡️ 方案 1：Surge 专属安全 DoH (稳定极速推荐)</Text>
            <Text font="caption" foregroundStyle="secondaryLabel">
              标准安全 DoH 接口：https://127.0.0.1:9443/dns-query，全手机 App DNS 毫秒级防污染解析与广告拦截：
            </Text>
            <Text font="caption">
              1. 确保已安装并信任 CA 根证书（下方按钮一键安装）；
            </Text>
            <Text font="caption">
              2. 点击下方「复制 Surge DoH 配置」，粘贴至 Surge 配置文件文本模式的 [General] 节点；
            </Text>
            <Text font="caption">
              3. 开启 Surge，全设备 DNS 查询瞬间由本地 18.5 万条 AdGuard 广告规则直接黑洞化！
            </Text>
          </VStack>

          <HStack>
            <Button
              title="安装 CA 根证书"
              action={installCaCert}
            />
            <Spacer />
            <Button
              title="复制 Surge DoH 配置"
              action={copySurgeDohConfig}
            />
          </HStack>

          {/* 方案 2：Shadowrocket (小火箭·免证书全局接管) */}
          <VStack alignment="leading">
            <Text bold font="headline">📱 方案 2：Shadowrocket (小火箭·免证书极速接管)</Text>
            <Text font="caption" foregroundStyle="secondaryLabel">
              小火箭原生支持明文 HTTP DoH，无需安装和信任任何证书，只需 3 步：
            </Text>
            <Text font="caption">
              1. 点击下方「复制通用 DoH 地址」，获得 http://127.0.0.1:9099/dns-query；
            </Text>
            <Text font="caption">
              2. 打开小火箭 ➔ 底部「设置」➔「DNS」➔「DNS 覆写」，粘贴该地址并保存；
            </Text>
            <Text font="caption">
              3. 返回小火箭首页开启开关，即可瞬间接管全手机所有 App 的 DNS 流量！
            </Text>
          </VStack>

          <Button
            title="复制通用 DoH 地址 (http://127.0.0.1:9099/dns-query)"
            action={copyDohUrl}
          />

          {/* 方案 3：电脑 / 局域网设备接入 (家庭 DNS 防火墙) */}
          <VStack alignment="leading">
            <Text bold font="headline">💻 方案 3：电脑 / 局域网设备接入 (家庭 DNS 防火墙)</Text>
            <Text font="caption" foregroundStyle="secondaryLabel">
              让局域网内的 Mac、Windows PC 或电视盒子通过当前手机进行过滤与加速：
            </Text>
            <Text font="caption">
              1. 确保手机与电脑处于同一个 Wi-Fi 网络，查看当前 iPhone 的局域网 IP；
            </Text>
            <Text font="caption">
              2. 在电脑的 Chrome/Edge 浏览器 ➔「设置」➔「安全」➔ 开启「使用安全 DNS」；
            </Text>
            <Text font="caption">
              3. 选择「自定义」，填入 http://当前手机IP:{port}/dns-query 即可全局生效！
            </Text>
          </VStack>
        </Section>

        {/* 运维与规则更新 */}
        <Section header={<Text>运维与规则更新</Text>}>
          <HStack>
            <Button
              title="清空所有 DNS 缓存"
              action={handleClearCache}
            />
            <Spacer />
            <Button
              title="更新 AdGuard 规则"
              action={async () => {
                setStatusMessage('正在更新 AdGuard 规则...');
                const r = await AdGuardEngine.get().updateAll();
                setStatusMessage(`AdGuard 规则更新完成: 更新 ${r.updated_sources} 个，失败 ${r.errors.length} 个`);
              }}
            />
          </HStack>
        </Section>

        {/* 版本信息与开源鸣谢 */}
        <Section
          header={<Text>版本与开源致敬</Text>}
          footer={<Text>LocalDNS for Scripting · 由 vcncv 移植构建</Text>}
        >
          <HStack>
            <Text>当前版本</Text>
            <Spacer />
            <Text bold>{APP_VERSION} (Build {APP_BUILD})</Text>
          </HStack>

          <HStack>
            <Text>移植作者</Text>
            <Spacer />
            <Text bold>{APP_AUTHOR}</Text>
          </HStack>

          <VStack alignment="leading">
            <Text bold font="subheadline">致敬上游开源项目</Text>
            <Text font="caption" foregroundStyle="secondaryLabel">
              原案来自 GitHub yyhoworks/LocalDNS 开源项目。特别感谢 R 大（折腾日记交流群，负责 Rust DNS 核心设计）与 yyhoworks（负责毛玻璃 UI 设计）！
            </Text>
          </VStack>

          <Button
            title="访问上游 GitHub 开源仓库"
            action={openUpstreamRepo}
          />

          <Button
            title="彻底退出并停止服务"
            role="destructive"
            action={handleExitScript}
          />
        </Section>
      </List>
    </NavigationStack>
  );
}

// Main execution entry point
async function run() {
  // 1. Enable minimize-on-swipe-dismiss so switching to other apps won't terminate LocalDNS!
  if (typeof Script.enableMinimize === 'function') {
    Script.enableMinimize(true);
  }

  // 2. Start dual-channel server (HTTP 9099 + HTTPS 9443)
  const server = LocalDnsServer.get();
  server.start(9099);

  // 3. 启动高可靠进程守护神（看门狗巡检 + 中断自愈 + 生命周期保活加固）
  ProcessGuardian.get().start();

  // 4. Permanent keepalive interval to maintain event loop references - NEVER CLEAR!
  // This ensures the JS runtime engine never marks the script as "completed" when UI is hidden.
  setInterval(() => {
    // Keepalive event loop tick
  }, 10000);

  // 5. Perpetual UI presentation loop:
  // When user taps "收起" or swipes down, the view is hidden, script stays alive in background!
  // When user taps the capsule or re-opens, the UI is seamlessly presented again.
  while (true) {
    await Navigation.present({
      element: <LocalDnsApp />,
      modalPresentationStyle: 'pageSheet',
    });

    // Ensure the system minimization state is invoked when sheet is dismissed
    if (typeof Script.minimize === 'function') {
      try {
        await Script.minimize();
      } catch {}
    }

    // Suspend and await next resume trigger from system capsule or user tap
    await new Promise<void>((resolve) => {
      let resolved = false;
      let removeListener: (() => void) | null = null;
      if (typeof Script.onResume === 'function') {
        removeListener = Script.onResume(() => {
          if (!resolved) {
            resolved = true;
            if (removeListener) {
              try { removeListener(); } catch {}
            }
            resolve();
          }
        });
      }
    });
  }
}

run();
