/**
 * 版本更新提示（What's New）
 *
 * 规则：
 * - 只有「当前版本」的首次启动会展示一次更新内容；
 * - 展示后把版本号写入 Storage，同一个版本不再重复弹出；
 * - 换新版本（版本号变化）后的首次启动会再次展示，随后同样只弹一次；
 * - 版本号读取失败（v?）时不弹也不写入，避免误把提示永久吞掉。
 *
 * 文案只放在这里，index.tsx 只负责调用，新增版本时补一条 RELEASE_NOTES 即可。
 */

export interface ReleaseNote {
  /** 与 script.json 保持一致，不带前导 v */
  version: string;
  /** 构建日期，仅用于界面展示 */
  build: string;
  /** 本次更新的要点，每条会渲染成一行「• …」 */
  items: string[];
}

/** Storage 里记录「已看过提示」的版本号 */
export const UPDATE_NOTICE_SEEN_KEY = 'localdns_update_notice_seen_version';

/** 新的在前；只有 version 与当前版本一致的那一条会被展示 */
export const RELEASE_NOTES: ReleaseNote[] = [
  {
    version: '1.15.48',
    build: '20261219',
    items: [
      '修复位置后台保活不生效仍被系统挂起/终止：守护巡检改按本脚本 requestedMode / activeModes / modeStates 判定活性，不再用 App 级音频状态误判后每 6 秒用默认 audio 覆盖位置请求',
      '后台保活模式可在原生界面选择（音频 / 位置 / 音频 + 位置）并持久化；未显式选择时自动采用宿主当前模式，避免启动时覆盖宿主里选的位置',
      '位置模式自动在前台申请定位权限，并在原生状态与 Web 守护徽章显示实际模式、资源状态与失败原因（权限需在系统设置定位服务中设为「始终」）',
    ],
  },
  {
    version: '1.15.47',
    build: '20261217',
    items: [
      'Egern widgets 支持：解析 widgets（name/script_name/env）入 module_widgets 表；新增 app_modules.module_env 列，严格实现 模块 > 小组件 > 脚本 的 env 优先级',
      '新增 LocalDNS 小组件入口 widget.tsx 与 /api/v1/egern/widget/render 沙箱：执行已发布 generic 脚本（注入 $httpClient/$persistentStore/$notification/$network/$utils/$environment 与 widgetFamily/widget env），规范化并渲染 widget/stack/text/image/spacer/date DSL，支持 refreshAfter 与快照离线兜底',
      '模块工作台新增「🧩 小组件」弹窗：查看模块 widgets、关联脚本状态、设为当前 LocalDNS 小组件',
    ],
  },
  {
    version: '1.15.46',
    build: '20261217',
    items: [
      'Egern http_captures 支持：解析数组/includes+excludes 格式并落库 module_http_captures；映射为 Surge on-disk pattern 过滤器，新增启停/状态 API；模块卡片「🕸 HTTP 抓包」弹窗手动开启（不自动开启）',
      'Egern ctx.ssh 本地桥：新增 /api/v1/egern/ssh/*（回环 + X-LocalDNS-Bridge 令牌鉴权），基于 Scripting SSHClient 实现 password/ed25519/rsa 连接、exec 与 SFTP 读写/目录/删除/重命名；令牌持久化并写入转换脚本',
      '转换脚本适配器 v3：实现 ctx.ssh.connect()/exec()/sftp()/close()（fetch 优先、$httpClient 回退，binary 自动 base64 转 Uint8Array）；模块级 env 与脚本 env 分离保存，发布时按模块优先合并',
    ],
  },
  {
    version: '1.15.45',
    build: '20261217',
    items: [
      'Egern domain_regex 规则支持：不再跳过，编译为内容哈希托管的 Surge type=rule 规则脚本（engine=jsc），在 Unified Hub 与单模块文本输出 SCRIPT 规则；PCRE 常见写法（开头内联标志、\\Q...\\E）自动转 JS RegExp，不支持语法告警跳过',
      'Egern dns.hosts 支持：新增 module_dns_hosts 表，解析 glob 主机、多 IP、域名别名与 IP 反向映射，接入 LocalRecordsEngine（A/AAAA/CNAME/PTR），模块启停/删除即时生效',
      'Egern env_schema 支持：模块参数弹窗展示名称/说明/可选值下拉，default_value 仅作占位不自动写入 env；模块级 env / 用户设置优先于脚本 env；未设置项不写入 custom_arguments',
      'ctx.compress 实现 gzip/gunzip/deflate/inflate：按需内联 pako（仅使用 compress 的脚本），WebKit CompressionStream 与 $utils.ungzip 作回退；brotli/unbrotli 需可用 Brotli 库，缺失时返回 null 并告警',
      'Egern 转换脚本适配器升级 v2（含环境变量与压缩能力）；参数修改后强制重发脚本，旧版发布产物自动重新生成',
    ],
  },
  {
    version: '1.15.44',
    build: '20261217',
    items: [
      'Egern 兼容复查修复：模块自带的 FINAL 规则（Egern default）不再进入 Unified Hub 与单模块文本，避免覆盖用户主配置的兜底分流',
      'Egern rule_set 规则集 YAML（domain_set / domain_suffix_set / ip_cidr_set 等）改为导入/刷新时异步抓取并展开为普通 Surge 规则，REJECT 域下沉 LocalDNS DNS 拦截库；无法抓取时跳过并告警',
      'Egern 转换脚本文件名改为转换后内容哈希，发布路径持久化到 module_http_rules.script_published_path；内容变化自动换新 URL，绕开 Surge 缓存',
      'Egern 脚本发布失败时跳过该脚本行，不再回落原始 ESM 脚本 URL；通配 MITM include 覆盖 excludes 时输出告警',
    ],
  },
  {
    version: '1.15.43',
    build: '20261217',
    items: [
      '移除原生 UI 中已不适用的 Scripting 原生 VPN 与 Apple 加密 DNS 描述文件入口：删除「原生系统级零外挂纯净闭环」专区及详细指南中的方案 1 / 方案 2',
      '详细指南保留 Surge DoH、Shadowrocket、电脑/局域网设备接入，并重新编号为方案 1 / 2 / 3',
    ],
  },
  {
    version: '1.15.42',
    build: '20261217',
    items: [
      '修复启动脚本有概率出现境外上游 DNS 全部失败：代理节点域名引导刷新在 Surge API 失败或外部订阅拉取超时时改为与已持久化域名合并，不再被 policy-path 链接主机名单条覆盖',
      '启动首次代理域名引导完成后自动刷新一次 Surge DNS 缓存，清掉 LocalDNS 未就绪期间残留的回退解析/旧 SERVFAIL',
    ],
  },
  {
    version: '1.15.41',
    build: '20261217',
    items: [
      '修复境外上游 DNS 解析失败：当前网络屏蔽 1.1.1.1 / 1.0.0.1 / 8.8.8.8 / 8.8.4.4 / 9.9.9.9 等 IP 型 DoH（直连超时），默认与迁移将境外上游改为域名型 cloudflare-dns.com / dns.quad9.net',
      '修正 cloudflare-dns.com 的 bootstrap 静态地址：从被封的 1.1.1.1 / 1.0.0.1 改为真实 CDN IP 104.16.249.249 / 104.16.248.249（IPv6 同步补充）',
      '迁移会移除历史默认的 IP 型境外节点并去重，保留用户自定义节点；domestic / proxy 配置不受影响',
    ],
  },
  {
    version: '1.15.40',
    build: '20261217',
    items: [
      '兼容 Egern YAML 模块：自动识别 scriptings / mitm / rules / url_rewrites / header_rewrites / body_rewrites / map_locals / dns 等字段，转换为 LocalDNS 规则模型并进入 Unified Hub 输出',
      'Egern 的 ESM 脚本（export default async function(ctx)）自动适配为 Surge 脚本：注入 ctx 适配层（request/response/respond/abort/http/storage/notify/device 等），转换副本按内容哈希托管在 /scripts/egern/',
      '导入、刷新、上游更新巡检与单模块 .sgmodule 订阅端点全链路支持 Egern 模块，REJECT 域名规则继续下沉 LocalDNS DNS 拦截库',
    ],
  },
  {
    version: '1.15.39',
    build: '20261217',
    items: [
      '修复境外解析双点失效：Unified Hub 编译时保护解析器自身上游域名，过滤模块带入的 DOMAIN,dns.google,REJECT 规则；google_doh 改为 IP 型 8.8.4.4 端点，彻底摆脱 dns.google 域名依赖',
      '打破「境外 DNS 失败 → 代理节点测速全灭 → 境外 DoH 走代理也失败」死锁：cp.cloudflare.com 改为静态引导解析，节点测速不再依赖境外上游',
      '境外回落步超时提至 4s 并限制总预算，新增直连 TCP DNS（1.1.1.1 / 9.9.9.9:53）最后一级应急回落；补充 1.0.0.1 / 8.8.8.8 / 9.9.9.9 IP 型境外备用上游',
    ],
  },
  {
    version: '1.15.38',
    build: '20261206',
    items: [
      '修复 YouTube Enhance 模块完全不生效问题：上游 youtube-enhance.sgmodule 将脚本 argument 改为查询串格式（blockUpload=true&...），而旧版镜像脚本调用 JSON.parse($argument) 直接抛 SyntaxError 并静默调用 $done() 放行全部广告',
      '同步升级本地 web/scripts/yt/{response,ump,request,key}.js 镜像至上游最新版，完美兼容查询串与 JSON 双格式 $argument',
      '根治未来错位：在 importModule 与 refreshModule 刷新模块时自动联动调用 mirrorYouTubeScripts(true)，确保脚本镜像与模块参数模板始终一致',
    ],
  },
  {
    version: '1.15.37',
    build: '20261130',
    items: [
      '解决「运行中自己挂起、脚本未退出但无法解析」：ProcessGuardian 从仅判断内存布尔值改为校验 HttpServer/HTTPS 9443 真实运行状态 + /health 环回探活，异常时自动释放定时器并原地重启端口',
      '彻底解开「代理节点域名 ↔ 境外 DoH」死锁：SurgeService.refreshProxyBootstrapHosts 新增解析 [Proxy Group] 的 policy-path 外部节点订阅（兼容 Surge/Clash 格式），自动将全部代理节点服务器域名纳入 proxy_bootstrap 国内直连解析',
      '防永久挂死与并发打穿：DnsResolver 为 SingleFlight 增加 9.5s 硬超时兜底、CNAME 自环/深度保护，并收紧境外组超时；SpeedChecker 增加全局 12 并发信号量避免突破 32 socket 上限',
      '规范 /dns-query 协议响应头：显式返回准确 Content-Length 与 Connection: close，避免 HTTP 客户端连接池误判挂起',
    ],
  },
  {
    version: '1.15.36',
    build: '20261128',
    items: [
      '解决「网页插件根本没生效」：定位到 www.youtube.com 下发了严格 CSP（require-trusted-types-for \'script\' + strict-dynamic），导致 @inject-into page 被 Safari 直接拦截未执行；AdBlockHub 升级 v4.30.0 改为标准 Content Script 注入（免疫 CSP/Trusted Types）+ nonce 桥接，100% 稳定生效',
      '实证「为何客户端 MITM 能播、网页端 MITM 不能播」：Surge id=21658 抓包捕获即使 h2=false，Safari 媒体管线仍因证书钉扎在 *.googlevideo.com TLS 握手后立刻主动断连（MitM failed: Client closed connection just after TLS handshake）',
      '默认将 *.googlevideo.com 移出 Surge [MITM]（可通过 youtube_googlevideo_mitm=1 切回），网页媒体流 100% 原生直通可播；客户端保留 youtubei.googleapis.com 全套脚本（response.jsc / ad-break / key / log-event），刷新模块后重启一次 App 重建连接即可生效',
      '保持零 16x 快进、零 window.ytplayer 劫持与零移动端 muted 改动',
    ],
  },
  {
    version: '1.15.35',
    build: '20261128',
    items: [
      '解决「既要客户端去广告、又要 Safari 网页端正常播放」的双端兼顾问题：抓包实证 Safari 网页端在 *.googlevideo.com 开启 MITM 时，POST /videoplayback?sabr=1 会因 HTTP/2 转换断流导致 0 字节卡死',
      '默认将 *.googlevideo.com 移出 Surge [MITM] 与跳过 ump.jsc，网页媒体流 100% 原生 TLS 直通代理（可通过 youtube_googlevideo_mitm=1 随时切换）',
      '客户端 YouTube App 完整保留 youtubei.googleapis.com MITM（response.jsc / ad-break / key / log-event），核心去广告、后台播放、画中画全部完好',
      '浏览器插件 AdBlockHub 升级至 v4.28.0（对齐 uAssets + youtube-adb 无 MITM 方案）：移除 16x 快进与移动端 muted 冲突、增加 TouchEvent 原生跳过与假流 expire 探针屏蔽、默认播放优先',
    ],
  },
  {
    version: '1.15.34',
    build: '20261128',
    items: [
      '彻底解决视频播放报 403 Forbidden 无法起播问题：实测抓包锁定 01:29:19 的 videoplayback 失败，由于 auto-hd 强行改写媒体流 itag，破坏了 Google Video 对 sparams 的 HMAC 签名 (sig)，服务端直接报 HTTP 403 Forbidden',
      '彻底排除破坏签名的 auto-hd 与 init 脚本：auto-hd 完全无去广告功能，移除后 videoplayback 原生合法签名直通，Google Video 正常下发视频数据',
      '保留真正负责去广告的核心脚本：*.googlevideo.com 保持在 MITM，客户端通过 ump.jsc 解密 Onesie UMP 广告包，youtubei.googleapis.com (response.jsc) 负责全量去广告与增强，客户端功能 100% 完好',
      '浏览器端 AdBlockHub v4.26.0 保持 FadBlock 级 50ms 瞬跳秒杀贴片广告与心跳凭据保护',
    ],
  },
  {
    version: '1.15.33',
    build: '20261128',
    items: [
      '终极解决网页端贴片广告去不掉问题：此前 AD_SEEK_END 默认关闭仅靠 16x 纯倍速，而在 iOS WebKit 环境下倍速被系统严格封顶，导致贴片依旧按原速播放',
      '浏览器端 AdBlockHub 升级 v4.26.0：开启 FadBlock 级贴片秒杀标准（50ms 轮询 + 自动静音 + currentTime 直达片尾强制触发 ended 事件 + 2026 全套跳过按钮瞬点），0.05 秒瞬秒任何贴片广告',
      '视觉零闪现：.ad-showing 期间全面通过 CSS 隐藏广告倒计时、广告信息卡与浮层',
      '*.googlevideo.com 保持在 Surge MITM，客户端 Enhance 全功能去广告正常生效',
    ],
  },
  {
    version: '1.15.32',
    build: '20261128',
    items: [
      '彻底解答并解决「登录账号无法播放，退出账号又能播」：登录账号时 YouTube 服务端绑定 SABR 心跳凭据 adBreakHeartbeatParams 校验，此前插件将其误删导致 Google 服务端直接切断视频分片传输（s:444）；未登录账号无此心跳校验故能播',
      '浏览器端 AdBlockHub 升级 v4.25.0：将 adBreakHeartbeatParams 与 playbackTracking 永久列入 PROTECTED_KEYS 受保护字段绝不删除，登录状态与未登录状态均可秒开正片',
      '满足客户端去广告硬需求：*.googlevideo.com 恢复保留在 Surge MITM 解密名单中，配合 ump.js GZIP 流 polyfill 确保客户端 Onesie UMP 与全功能去广告彻底生效',
      '单测 42 项及全链路 okToShip 校验全部通过',
    ],
  },
  {
    version: '1.15.31',
    build: '20261127',
    items: [
      '彻底根治「黑屏无视频」：抓包实证定位到 Surge 的 auto-hd 篡改 POST /videoplayback 请求体导致 Google Video 报 HTTP 400 Bad Request 且断流',
      '媒体流彻底直通：将 *.googlevideo.com 彻底移出 MITM，排除 auto-hd / init / ump 等流内脚本，媒体数据 100% 代理直通，杜绝 400 报错与 0 字节断流',
      '客户端 Enhance 核心功能完好：客户端 95% 以上去广告与画中画、后台播放均由 youtubei.googleapis.com (response.jsc) 独占承载，不受任何影响',
      '浏览器端 AdBlockHub 升至 v4.24.1：彻底移出 window.ytplayer 原型劫持，恢复原生对象原型链，并默认剥离广告排期解除死锁，正片秒开',
    ],
  },
  {
    version: '1.15.30',
    build: '20261127',
    items: [
      '彻底终结 YouTube 网页「黑屏不播放」：深入 WebKit 现场定位黑屏两大元凶——未剥离广告排期导致播放器死锁于 DoubleClick 0.0.0.0 广告缓冲（s:444）+ iOS Safari 手势策略导致正片就绪后停滞在 unstarted-mode',
      '浏览器端 AdBlockHub 升级 v4.24.1：默认剥离 adPlacements 排期解除 s:444，激活起播保障并在 currentTime===0 时自动拉起，点击任意位置无缝恢复声音',
      'Surge Hub 媒体脚本严格限制 c=IOS，Safari c=WEB 媒体流纯净直通代理',
    ],
  },
  {
    version: '1.15.29',
    build: '20261127',
    items: [
      '终极根治「黑窗无视频」死锁（实测 statsForNerds 从 s:444 死锁转为 s:5 就绪）：查清黑窗死锁是由于保留 adPlacements 导致播放器尝试向已被 DNS 阻断至 0.0.0.0 的 DoubleClick 加载贴片，播放器因等不到广告而无限死锁在黑屏缓冲态（playerState: 3）',
      '浏览器插件 AdBlockHub 升级 v4.24.0：对齐 uBlock Origin 官方方案默认剥离/中和 player 广告排期（保证 streamingData 完好），播放器无广告排期自然秒开正片',
      'Surge Hub 媒体脚本 pattern 彻底收窄生效：auto-hd 与 ump 仅附着客户端 c=IOS，Safari c=WEB 媒体分片 100% 走代理直通绝不进脚本缓冲',
      '结合 onAbnormalityDetected 中和与 #player-ads 白名单，播放器容器 100% 可见并恢复正常播放',
    ],
  },
  {
    version: '1.15.28',
    build: '20261127',
    items: [
      '根治网页端「无法访问此内容，请稍后再试」：定位到 Surge 的 auto-hd 脚本因 includes 转义反斜杠缺陷依然在拦截 Safari 的 c=WEB 媒体流',
      '修复 pattern 替换逻辑：includes("googlevideo.com") 改为 includes("googlevideo")，成功将 auto-hd 与 ump pattern 严格限制为 c=IOS，Safari 媒体流彻底 100% 走代理直通绝不进脚本缓冲',
      '浏览器端 AdBlockHub 升级 v4.23.0：移除导致 InnerTube 接口返回 UNPLAYABLE 的 clientScreen 伪造，回归原生 Response 流，结合 uBO onAbnormalityDetected 中和与 16x 纯倍速秒跳冲刷贴片',
      '锁定代理节点至优质稳定的日本节点，消除节点 IP 被 Google 阻断 Sorry 报错',
    ],
  },
  {
    version: '1.15.27',
    build: '20261127',
    items: [
      '网页端深度融合 uBlock Origin 官方全套去广告与防反制方案：解决网页端「登入帳戶以確認你不是機器人」/「LOGIN_REQUIRED」/「UNPLAYABLE」导致视频无法起播的问题',
      'uBO trusted-edit-inbound-object：劫持 JSON.stringify，针对 WEB 端注入 clientScreen="CHANNEL" 与 isInlinePlaybackNoAd=true，免登录直接获取无广告流',
      'uBO 官方数据转置：fetch/XHR 收到 /player 与 /get_watch 时将 adPlacements 与 adSlots 转为 no_ads，零破坏消除贴片',
      'uBO 官方自愈逻辑：检测到 LOGIN_REQUIRED 或 UNPLAYABLE 时自动调用 player.loadVideoById 自愈恢复播放',
      '媒体流窄口径：Surge Hub 中 auto-hd / ump 的 pattern 严格限制 c=IOS，彻底避免对 Safari 浏览器 c=WEB 媒体流附加 requires-body 缓冲与断流',
      '浏览器插件 AdBlockHub 升至 v4.22.0，所有契约单测全数通过',
    ],
  },
  {
    version: '1.15.26',
    build: '20261127',
    items: [
      '双机制分流：*.googlevideo.com 恢复走代理 MITM 解密，配合 ump.js GZIP 流 polyfill 确保客户端 Onesie UMP 解密与去广告功能彻底生效',
      '网页端对齐 uBlock Origin 官方核心方案：代理 Promise.prototype.then 彻底中和 YouTube 内部异常侦测回调 onAbnormalityDetected，阻止触发 player-unavailable 与隐藏视频容器',
      '遵从 uBO 官方白名单（#@##player-ads）：从广告 CSS 中剔除 #player-ads，避免触发 YouTube DOM 高度为 0 反制侦测',
      '浏览器插件 AdBlockHub 升至 v4.21.0：默认安全模式防 SABR 封播、强制 player-container 保持 visible、动态摘除 player-unavailable，页面广告与反广告弹窗全量清除',
    ],
  },
  {
    version: '1.15.25',
    build: '20261127',
    items: [
      '媒体流防断连：*.googlevideo.com 保持代理直通不进 MITM，消除 Safari 网页端 Read stream EOF 0 字节断流与客户端证书钉扎报错，客户端核心去广告与后台播放等全量功能通过 youtubei.googleapis.com MITM 完整生效',
      '修：Surge JSC 引擎缺失 DecompressionStream/CompressionStream 导致 youtube.enhance.ump 处理 gzip UMP /initplayback 静默报错放行广告，现注入纯 JS RFC1951/1952 GZIP 流 polyfill',
      '修：isYoutubeWebAdRewrite 对转义斜杠正则兼容，彻底剔除残留的 s.youtube.com/api/stats/ads 规则',
      '浏览器插件 AdBlockHub 升至 v4.20.1：默认安全模式保留排期防封播、注入强制 visible 样式保障、动态检测并摘除 player-unavailable，页面广告与反广告弹窗全量清除',
    ],
  },
  {
    version: '1.15.24',
    build: '20261127',
    items: [
      '修：YouTube Enhance 在 Surge JSC 引擎报 TextEncoder ReferenceError 崩溃，现自动发布本地 JSC 兼容不可变脚本，毫秒级生效且不再 RST',
      '分流：YouTube Enhance 独占 youtubei.googleapis.com 与 *.googlevideo.com（带浏览器 UA/c=WEB 旁路守卫），www/m/s.youtube.com 彻底移出 Surge MITM 与内置脚本',
      '浏览器插件 AdBlockHub 升至 v4.18.0：恢复 player/feed 广告脱水与默认 16x/秒跳兜底，拦截广告诱饵探测防反广告墙',
      'hub-health 同步校验 App/浏览器分流边界及本地 JSC 兼容脚本状态',
    ],
  },
  {
    version: '1.15.23',
    build: '20261127',
    items: [
      '客户端优先：媒体流 *.googlevideo.com 恢复 MITM，YouTube Enhance 全功能生效',
      '网页端去广告交给 Safari 用户脚本 AdBlockHub（页面内 hook，不依赖 MITM）',
      '修：全部 YouTube 脚本 webview → jsc（webview 实测 7–9 秒，客户端 3 秒就 RST）',
      'YouTube Enhance 模块无需关闭，客户端与网页可同时使用',
    ],
  },
  {
    version: '1.15.22',
    build: '20261127',
    items: [
      '新：主组全失败不再直接 SERVFAIL——按 off/safe/aggressive 三档回落（默认 safe）',
      '新：单节点连续失败 2 次冷却 45 秒，不再每次白等 6 秒（熔断）',
      '新：aggressive 降级国内时结果不进境外缓存池、TTL ≤ 60 秒、日志与 metrics 标记',
      '新：工作台「联动与运行状态」新增回落策略下拉与节点冷却秒数',
    ],
  },
  {
    version: '1.15.21',
    build: '20261125',
    items: [
      '新：托管模块自动检测上游更新——后台每 6 小时巡检，模块卡片显示「🆕 有更新」与上游版本',
      '新：「🔍 检查更新」按钮（只对比不改内容），打开模块页首次会自动检查一次',
      '修：刷新模块时采用上游 #!name，毒奶这类「(2026年11月25日更新)」的日期名会跟着更新',
      '修：刷新后区分「已更新」与「已是最新」，不再把内容未变也报成更新',
    ],
  },
  {
    version: '1.15.20',
    build: '20261125',
    items: [
      '修复：概览「上游 DNS 健康」改用当前错误轮次口径，不再把一次启动抖动永久标红',
      '本地补丁版改名为 app-…-local.js，避开浏览器一年期 immutable 缓存继续用旧界面',
      '说明：重启后约 1 分钟内境外 DoH 超时属随道重连，不是解析链路改动',
    ],
  },
  {
    version: '1.15.19',
    build: '20261125',
    items: [
      '新增：版本更新后首次启动展示更新内容，仅提示一次',
      '界面已同步上游 FJO02 / UI 2026.11.21.1',
      '查询详情新增「缓存来源」：原始分流 / 原始上游尝试',
      '解析页按上游显示当前错误轮次与轮次成功率',
      '错误原因细分为超时 / TLS / 拒绝 / 中断等',
      '模块库已从备份恢复 7 个模块，YouTube Enhance 保持关闭',
    ],
  },
  {
    version: '1.15.18',
    build: '20261125',
    items: [
      '界面同步上游 FJO02 / UI 2026.11.21.1',
      '查询详情新增「缓存来源」：原始分流 / 原始上游尝试',
      '解析页按上游显示当前错误轮次与轮次成功率',
      '模块库从 11-07 备份恢复 7 个模块',
    ],
  },
  {
    version: '1.15.17',
    build: '20261116',
    items: [
      'Surge 联动状态条改为三态，探测失败自动重试一次',
      '停在配置页时每 30 秒重探，只重绘状态条不丢当前标签',
    ],
  },
  {
    version: '1.15.16',
    build: '20261116',
    items: ['精确同步上游 FJN8C / UI 2026.11.08.4（7 处 Surge 补丁零丢失）'],
  },
];

/** 把 "1.15.18" / "v1.15.18" / " 1.15.18 " 归一成 "1.15.18"；无法识别时返回空串 */
export function normalizeVersion(raw: unknown): string {
  const text = String(raw ?? '').trim();
  const m = /^v?(\d+(?:\.\d+)*)/i.exec(text);
  return m ? m[1] : '';
}

/** 取当前版本对应的更新说明；没有对应条目时返回 null */
export function releaseNoteFor(rawVersion: unknown): ReleaseNote | null {
  const version = normalizeVersion(rawVersion);
  if (!version) return null;
  return RELEASE_NOTES.find((note) => note.version === version) || null;
}

/** 是否需要展示：当前版本不为空、有对应说明、且记录的已看版本与之不同 */
export function shouldShowUpdateNotice(seenVersion: unknown, currentVersion: unknown): boolean {
  const current = normalizeVersion(currentVersion);
  if (!current) return false;
  if (!releaseNoteFor(current)) return false;
  return normalizeVersion(seenVersion) !== current;
}

/** 渲染成 Dialog.alert 的正文 */
export function renderReleaseNote(note: ReleaseNote): string {
  const head = `版本 ${note.version} · 构建 ${note.build}`;
  const body = note.items.map((item) => `• ${item}`).join('\n');
  const tail = '此提示每个版本只出现一次。';
  return [head, '', body, '', tail].join('\n');
}

// ---------------------------------------------------------------------------
// 展示层：依赖宿主全局 Storage / Dialog（两者都不需要也不应该从 'scripting' 导入）
// ---------------------------------------------------------------------------

/** 同一次进程只尝试一次，避免反复收起/展开页面时重复入队 */
let noticeAttempted = false;

/**
 * 当前版本首次启动时弹一次更新提示，返回是否真的弹了。
 * - 用户确认后才写已看版本；中途被杀掉下次仍会提示
 * - 版本未知（v?）或没有对应文案时不弹也不写
 * - 宿主没有 Dialog 时静默跳过（不影响主界面）
 */
export async function showUpdateNoticeOnce(currentVersion: unknown): Promise<boolean> {
  if (noticeAttempted) return false;
  noticeAttempted = true;

  const note = releaseNoteFor(currentVersion);
  if (!note) return false;

  let seen = '';
  try {
    if (typeof Storage !== 'undefined' && typeof Storage.get === 'function') {
      seen = String(Storage.get<string>(UPDATE_NOTICE_SEEN_KEY) || '');
    }
  } catch (e) {
    console.warn('[LocalDNS] 读取更新提示状态失败：', String(e));
  }
  if (!shouldShowUpdateNotice(seen, currentVersion)) return false;

  const dialog = (globalThis as any)?.Dialog;
  if (!dialog || typeof dialog.alert !== 'function') return false;

  try {
    await dialog.alert({
      title: `已更新到 v${note.version}`,
      message: renderReleaseNote(note),
      buttonLabel: '知道了',
    });
  } catch (e) {
    console.warn('[LocalDNS] 提示展示失败：', String(e));
    return false;
  }

  try {
    if (typeof Storage !== 'undefined' && typeof Storage.set === 'function') {
      Storage.set(UPDATE_NOTICE_SEEN_KEY, note.version);
    }
  } catch (e) {
    console.warn('[LocalDNS] 提示状态写入失败：', String(e));
  }
  return true;
}
