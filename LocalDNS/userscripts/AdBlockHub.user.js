// ==UserScript==
// @name         AdBlock Hub (Core Dual-Engine Edition)
// @namespace    https://github.com/LocalDNS/AdBlockHub
// @version      4.32.0
// @description  原生 MAIN world 去广告引擎（Scripting 3.3.0+ / Safari 18.4+，免疫 YouTube CSP / Trusted Types）+ XHR/Shorts/预取端点补齐 + youtube-adb 原生 TouchEvent 秒跳
// @match        *://*/*
// @match        http://*/*
// @match        https://*/*
// @run-at       document-start
// @grant        none
// @inject-into page
// ==/UserScript==
// [4.32.0] 2026-12-17 修复「偶尔仍有网页广告」：对照 uBlock Origin 当前 uAssets 补齐数据路径与贴片边界：
//          1) 新增 XHR responseText/response 清洗，覆盖 responseType=json 与文本响应（player/next/playlist/resolve_url/reel 等）；
//          2) fetch/Response 端点白名单加入 playlist / resolve_url / reel_item_watch，允许 youtube.com 裸域，并用 WeakMap 记录 fetch URL 兜底 res.url 为空；
//          3) Shorts 广告识别 reelWatchEndpoint.adClientParams.isAd，移除对应条目，FEED_AD_KEYS_RE 同步加入 adClientParams；
//          4) 修复 ytInitialPlayerResponse / ytplayer.bootstrapPlayerResponse / ytInitialData 同对象二次污染被引用判断跳过的问题；
//             事件（DOMContentLoaded / yt-page-data-updated / yt-navigate-finish / yt-player-ready）强制重扫 + 启动早期快速重扫；
//          5) 播放器检测改为优先找真正带 ad-showing/ad-interrupting 的容器（兼容 ytm-player / #shorts-player 嵌套），观察全部候选播放器；
//          6) 贴片跳过增加「持续 500ms 无 UI 选择器也安全 seek」兜底、同源同长度 ad pod 重置重试、adSeeked 仅在实际 seek 时计数。
// [4.31.0] 2026-12-17 恢复 Safari 原生 MAIN world 注入（Scripting 3.3.0+ / Safari 18.4+）：
//          1) 恢复 @inject-into page：Scripting 3.3.0 起 page world 通过原生 scripting.executeScript 注入，
//             不再创建 DOM <script>，不被 YouTube strict-dynamic / require-trusted-types-for 'script' 拦截；
//          2) JSON.parse / Response.prototype.json|text / fetch / XMLHttpRequest / ytInitialPlayerResponse /
//             ytplayer.bootstrapPlayerResponse 钩子重新作用于页面真实主世界，修复「客户端去广告但网页端无效」；
//          3) 移除 6.5 的 Content Script -> Page World nonce 桥接（原生 MAIN world 下冗余，且可能触发 Trusted Types 报错/重复钩子）；
//          4) 保持播放优先、受保护字段护栏、50ms 贴片瞬跳、零 16x、零 window.ytplayer 劫持不变。
// [4.30.0] 2026-11-28 解决「网页插件根本没生效」：
//          1) 移除 @inject-into page：www.youtube.com 下发了严格 CSP (require-trusted-types-for 'script' + strict-dynamic)，
//             导致 @inject-into page 的 <script> 注入被 Safari 直接拦截、一行都不执行；
//             改用标准 Content Script 注入（免疫 CSP/Trusted Types），100% 保证 CSS 隐藏、DOM 清理、反广告墙与贴片秒跳稳定执行；
//          2) 新增轻量 nonce 桥接：自动提取页面 <script[nonce]> 尝试向 page-world 注入排期中和钩子（失败静默降级，绝不拖累主逻辑）；
//          3) 扩充桌面/移动端贴片判据（.ytp-ad-simple-ad-badge / .ytp-ad-text / .ytp-ad-visit-advertiser-button 等），确保 50ms 稳健秒跳；
//          4) 维持零 16x 快进、零 window.ytplayer 劫持、零移动端 muted 改动。
// [4.29.0] 2026-11-28 根治「*.googlevideo.com 已出 MITM 仍黑屏」死锁：
//          1) 抓包实证 19:00:49 视频流已正常下发 1.51MB，但同时 Surge/LocalDNS 拦截了 static.doubleclick.net (REJECT)，
//             因保留了 adPlacements 排期导致播放器等待广告脚本超时死锁黑屏；
//          2) 在保证 *.googlevideo.com 无 MITM、零 16x、零 window.ytplayer 劫持、零 Promise.then 劫持、零移动端 muted 改动的前提下，
//             恢复默认中和 adPlacements/playerAds/adSlots（严格保留 adBreakHeartbeatParams/streamingData/playabilityStatus）；
//          3) 对齐 youtube-adb：仅在真正出现贴片 UI（跳过按钮/倒计时/overlay）时才执行安全瞬跳，杜绝切流瞬间误跳正片。
// [4.28.0] 2026-11-28 对齐 GitHub 开源成熟方案（uBlockOrigin/uAssets + iamfugui/youtube-adb + AdGuard）：
//          1) 对齐 uAssets quick-fixes：拦截 YouTube 假流探针（googlevideo.com/videoplayback?expire=异常时间戳）；
//          2) 对齐 youtube-adb 移动端实践：跳过按钮同时派发原生 TouchEvent(touchstart/touchend) 提升 Safari 命中率；
//          3) 修复 youtube-adb 验证的「iOS 移动端改 muted 有 Bug」：在移动/Safari 触屏端不再强改 video.muted，杜绝 WebKit 切流卡死；
//          4) 维持零 16x 快进、零 Promise.prototype.then 劫持、默认播放优先策略，彻底与客户端解耦不依赖 MITM。
// [4.27.0] 2026-11-28 彻底根治「加载插件后任意视频均无法播放」并移除 16x 快进：
//          1) 彻底去掉 16x 倍速快进（全文件零 playbackRate 修改），避免触发 iOS WebKit 媒体管线卡死；
//          2) 彻底移除 Promise.prototype.then 全局劫持（防止把含 onAbnormalityDetected 字样的正常初始化 Promise 回调置空）；
//          3) 恢复「播放优先」为默认（isPlayerRawMode 默认 true，仅 #adhub-strict 时剥离 player 广告排期）：
//             默认保留 player 响应完整排期与签名防 YouTube 服务端断流禁播，仅清除 Feed/横幅/伴随/反广告墙与安全跳贴片；
//          4) 彻底移除 handleYouTubeAd 激进的自动 playVideo()/play()/静音抢占；
//          5) 通用广告 CSS 全量加上 :not(:has(video)) 护栏，SCROLL_FIX_CSS 仅限 .fixbody，绝不误伤任何非 YouTube 视频站。
// [4.26.1] 2026-11-28 修复网页端播放器黑屏/无法起播：
//          1) 彻底移除 Object.defineProperty(window, 'ytplayer', ...) 及 bootstrapPlayerResponse/config 属性描述符劫持，
//             保持 window.ytplayer 100% 原生纯净，杜绝破坏 Polymer 播放器 bootstrapping 状态机；
//          2) 改为 cleanYtPlayerInPlace() 活对象就地脱水，并在 DOMContentLoaded / yt-navigate-finish / 250ms 轮询自动执行；
//          3) 修复 duration 未就绪时硬写 currentTime = 99999 导致 Safari MSE 媒体管线卡死的问题，仅在 duration > 0.5 且有限时精确 seek 到 d - 0.1。
// [4.23.0] 2026-11-27 根治「无法访问此内容，请稍后再试」：
//          1) 移除可能导致 InnerTube 接口报 UNPLAYABLE 的强制 clientScreen="CHANNEL" 篡改；
//          2) 保障 Response 流单一消费完整性，不重写破坏 WebKit 原生 Response.json()/text()；
//          3) 保持 uBO 核心机制：在 Promise.prototype.then 代理中和 onAbnormalityDetected 异常侦测；
//          4) 对齐 uBO 官方白名单（#@##player-ads）：绝不通过 CSS 隐藏 #player-ads；
//          5) 注入强制保障样式解除 ytd-watch-flexy 对播放器容器的隐藏，并在 DOM 守卫中摘除 player-unavailable；
//          6) 维持 16x 纯加速与自动点击跳过按钮冲过贴片广告（零损坏 SABR 媒体流与对账）；
//          7) 全程保留 Feed/横幅/伴随/搜索置顶/推荐流/反广告弹窗的 100% 页面广告清理。
// [4.18.0] 2026-11-27 浏览器端与 YouTube Enhance 彻底分流：
//          1) 恢复 player 广告字段默认剥离（ADHUB_PLAYER_RAW=false，可通过 #adhub-raw 回退），
//             并修复 deleted.length==0 时误记 pruning 计数的问题；
//          2) 恢复 AD_AUTOSKIP=true（16x 快进 + 秒跳 + 自动点跳过兜底，可通过 #adhub-noskip 关）；
//          3) 扩展 feed/搜索/推荐流 adSlotRenderer / promoted* 清理（含 ytInitialData 与 /browse|/search|/next，仍严格排除 get_watch）；
//          4) 拦截页面内广告/反广告墙网络诱饵（doubleclick/pagead/stats/ads/imasdk），返回合成 200 OK，避免 DNS 0.0.0.0 触发反广告墙；
//          5) Response 钩子仅限 www/m/music.youtube.com，不再介入 App 专用的 youtubei.googleapis.com；
//          6) 关闭默认 nip.io 失败信标请求（需 #adhub-beacon 才发）。
// [4.17.2] 2026-11-10 贴片处理改为默认关闭（#adhub-skipads 开启）。seek 跳广告同样会被
//          “广告没看完”对账抓到，稳振播放优先。
// [4.17.1] 2026-11-10 修正 4.17.0 的回归：不给 seek 加上限会把正片 seek 到片尾（点了没得看）；
//         并且彻底不动 muted（iOS 脚本自动取消静音会暂停媒体）。
// [4.17.0] 2026-11-10 贴片：去掉“必须有倒计时元素”的硬前提；新增四个诊断计数（写进信标）。
// [4.16.0] 2026-11-10 参照 fadblock（GitHub 2.4k★）的 Safari 版重写贴片：100ms 轮询、
//         .video-stream 取元素、.ytp-ad-preview-text 作判据、seek 到片尾 + 静音 + 点跳过。
// [4.15.0] 2026-11-10 不删广告后的补位：广告期间反复压 16x（不再只设一次）+ 每条广告 seek 到片尾。
// [4.14.0] 2026-11-10 播放优先成为默认：不再删 player 响应里的广告位（删了必被 YouTube 判定
//         违规→反广告墙→禁播，已用 #adhub-off 对比实验坐实）。贴片改为 16 倍速 + 点跳过。
//         要回到严格剪枝：#adhub-strict。
// [4.13.5] 2026-11-10 修正 #adhub-off 的假 A/B：只改 hash 不会重载页面，脚本根本不重跑；
//         现在带该 hash 时强制整页重载一次（sessionStorage 防循环）。
// [4.13.4] 2026-11-09 回退 4.13.3：给 get_watch 脱水会把播放弄挂（媒体全 reset）。
//          能播优先，广告从别的层解决。
// [4.13.3] 2026-11-09 Response 钩子白名单加入 get_watch：新版播放数据走 fetch().json()，
//          之前只靠 JSON.parse 钩子洗首屏内联那份，贴片从 get_watch 漏进来。
// [4.13.2] 2026-11-09 删掉 4.13.0 的「被判定即退让 + 自动重载」：无痕对比证明
//          墙是会话级标记，退让治不了，只会白白把广告放回来。
// [4.13.0] 2026-11-09 反广告墙是服务端判定的：拆 DOM 无效（e=5 仍零出流）。
//          改成「被判定即退让」：本次会话停脱水 + 自动重载 + 30 分钟自动失效。
// [4.12.0] 2026-11-09 反反广告墙：ytd-enforcement-message-view-model 不再裸删，
//          改为关掉 yt.config_.openPopupConfig 的弹窗开关 + 拆节点 + 恢复播放。
// [4.11.1] 2026-11-09 信标恢复默认开启（#adhub-nobeacon 可关）：播放中断的真因
//          已确认是模块侧 auto-hd 脚本中止媒体请求，与信标无关。
// [4.11.0] 2026-11-09 紧急回归 4.10.0 基线（播放在先）：
//          ① 信标默认关闭（#adhub-beacon 才发），避开挂几十秒的 keepalive 连接；
//          ② 4.10.1 新增的 CSS 容器全部撤掉，CSS 回到 4.10.0 的已验证集合；
//          ③ 保留播放守卫（只会撒样式，不会碰页面数据）。
// [4.10.4] 2026-11-09 加播放守卫：连续两次检测到播放器报错/被隐藏，就自动、
//          且永久地撇下我们注入的广告样式（并在信标里计 cssPulled）。
//          原则：宁可出广告，绝不能出“视频无法播放”。
// [4.10.3] 2026-11-09 回滚播放器误伤：4.10.1 把 ytd-player-legacy-desktop-watch-ads-renderer
//          直接隐形，而它在部分页面版本里包着整个播放器 → “视频无法播放”。
//          现在所有“可能包含 video”的容器统一加 :not(:has(video)) 护栏。
// [4.10.2] 2026-11-09 补 SPA 盲区：换视频后的贴片发生在导航之后，旧信标（启动后
//          8s/25s）抓不到。现在导航完成 +10s 再报一次，并带三个数据钩子命中数
//          （j/q/n），能直接判定贴片是走 Response/JSON.parse 还是第四条路。
// [4.10.1] 2026-11-09 信标升级：带上“屏幕上可见的广告位”计数（浮层/列表位/伴随位/
//          促销条）与页面类型。数据侧已证伪（贴片键被删、无 ad-showing），
//          所以剩下的是 DOM 广告位，这个计数直接告诉我是哪一个。
// [4.10.0] 2026-11-09 加一条我可远程读的“插件日志”：
//          版本号 + hooked/pruned/retro/adSeen 编码进信标主机名，
//          Surge 日志里的 SNI 就能读出这台设备上的真实状态，不靠 MITM。
// [4.9.4] 2026-11-09 把“到底跑没跑”变成可见事实：
//         进 YouTube 自动亮 8 秒角标（不用敲 #adhub-diag，看不到就是没注入）；
//         一键停用时也在页面留 8 秒红条，避免静默停用被当成“去广告坏了”。
// [4.9.3] 2026-11-08 补“已完成赋值”的追溯脱水：
//         wrapPlayer 以前只装 setter、不管已存值——扩展不是 document-start 就位时
//         （或 window.ytplayer 已被页面创建），stored 已经带广告键，贴片照旧下发。
//         现在装钩子时先检一次，脏就就地剔。诊断浮层新增 retro 计数。
// [4.9.2] 2026-11-08 回滚错误，恢复到记忆里的既定方案：
//         1) 重新启用 window.ytplayer 的 bootstrapPlayerResponse setter（4.4.5 首屏脱水正解，
//            memory §K 实测过 ytPlayerPruned=1 / adPlacements=0 / streamingData 保留）；
//            4.8.0/4.9.0 把它默认关掉，是这次「贴片又回来」的真因；
//         2) 广告快进改回 playbackRate=16 + 点跳过（memory §B：禁止高频改 currentTime，
//            会反复请求未缓冲区间导致闪烁/转圈；§E：脚本 unmute = WebKit 断播）；
//         3) 不再推 /watch 整页 HTML 重写（违反 youtube-rules.ts 的内存红线）。
// [4.9.1] 2026-11-08 贴片秒跳（默认开）：广告一进 ad-showing 就静音 +
//         currentTime 直达片尾 + 点跳过按钮，每条广告只 seek 一次；
//         不做自动起播、不改 playbackRate。关掉： #adhub-noad。
//         补一句真相：uBlock 能做得比「体面」是因为它有 webRequest/declarativeNetRequest，
//         能在请求阶段动手；用户脚本只能看 DOM，所以首屏内联贴片只能「快速跳过」而非「不存在」。
// [4.9.0] 2026-11-08 恢复 uBlock 式脱水，只砍真凶：
//         1) 数据脱水全部开启（JSON.parse / Response 正文 / ytInitialPlayerResponse
//            与 getPlayerResponse() 删键）——实测不影响起播与播放；
//         2) 只把 window.ytplayer / bootstrapPlayerResponse 的属性描述符劫持默认关掉
//            ——它才是「网页端加载不出视频」的真凶（4.4.2 同症状）；
//         3) 要回旧行为：加 #adhub-full。
// [4.8.0] 2026-11-08 播放故障收口：YouTube 安全模式（默认开）——
//         只留网络数据层脱水（JSON.parse / Response 正文），不再碰播放器活对象：
//         不装 window.ytplayer 的 setter、不改 ytInitialPlayerResponse /
//         player.getPlayerResponse()。要恢复完整清洗加 #adhub-full。
// [4.7.3] 2026-11-08 播放故障应急（续）：主循环降耗——
//         200ms 那条定时器原来在 YouTube 上每秒做 3 次全文档选择器扇描
//         （7 类逗号选择器 / video / ytd-enforcement），长播放页上是主线程主要负担，
//         老机型会表现成“点播放转圈 / 掉帧”。现在后台标签页直接不干活，
//         YouTube 上的重扇描降到 ~800ms；主路径仍是数据脱水，不靠这个循环。
// [4.7.2] 2026-11-08 播放故障应急：
//         1) 新增一键停用：URL 带 #adhub-off，或 localStorage.adhub_disabled=1 → 整份脚本立即退出；
//         2) 停止用 1s 定时器持续改播放器正在用的活对象（getPlayerResponse），
//            改为只在站内换视频事件上跑两次 —— 持续删活对象的键会搅乱广告状态机，
//            表现就是“点了播放没反应 / 一直转圈”；
//         3) 播放干预仍默认关闭（#adhub-fast 开启）。
// [4.7.1] 2026-11-08 修复「启用后视频看不了」+ 收敛对 YouTube 的全局副作用：
//         1) 全局滚动/布局 CSS 拆出，只在非 YouTube 站点注入；
//         2) AdProvider / popunder / adsbygoogle 全局改写只在非 YouTube 站点执行，且改为可配置；
//         3) 播放干预（16x 快进 / 强制 play / 自动静音）默认关闭，需 #adhub-fast 或
//            localStorage.adhub_playback=1 才启用 —— 去广告靠数据脱水，不依赖快进；
//         4) cleanGenericVideoAds 在 YouTube 上不再运行。
// [4.4.5] 补首屏贴片：YouTube 在 HTML 内联脚本里把 ytInitialPlayerResponse 同步赋给
//         window.ytplayer.bootstrapPlayerResponse，随后立刻 createPlayer()。JSON.parse 看不到
//         这段 JS 对象字面量，10ms 轮询也赶不上同步赋值；改为在 window.ytplayer 上装 setter，
//         赋值瞬间就地剥离广告字段。
// [4.4.4] 收紧 YouTube 钩子：Response.json/text 只处理 /youtubei/ 接口；
//         ytInitialPlayerResponse 改为就地剥离 + 短时轮询（它是 var 全局，configurable:false，改 setter 必抛 TypeError，
//         这也是 4.4.2 那次「网页端加载不出视频」的同源问题）；遮罩不再删除 DOM 节点，只摘 opened / 关掉 pointer-events。
// [4.4.3] 回退 4.4.2 的 ytInitialData 钩子（会导致网页端视频加载不出来）
// [AdHunter 活跃合流生效: Surge 抓包会话 [2026-11-04-073506] · 2026-11-03]

// [AdHunter 活跃合流生效: Surge 抓包会话 [2026-11-04-071915] · 2026-11-03]

// [AdHunter 活跃合流生效: KanAV-免费高清中文AV在线看 · 自适应网页 · 2026-11-03]

// [AdHunter 活跃合流生效: Surge 抓包会话 [2026-11-04-070422] · 2026-11-03]

// [AdHunter 活跃合流生效: Surge 抓包会话 [2026-11-04-064026] · 2026-11-03]


(function () {
  'use strict';

  // 4.7.2 应急开关：不改扩展、不改模块就能把母核整体停掉，用来做 A/B。
  //   地址带 #adhub-off  → 本次不跑
  //   localStorage.setItem('adhub_disabled','1') → 以后都不跑（删掉即恢复）
  try {
    if (typeof location !== 'undefined') {
      if (String(location.hash || '').indexOf('adhub-off') !== -1) {
        // 4.13.5：地址栏只改 hash 不会重载文档，脚本不会重跑 → 上次的 A/B 结论是假的。
        // 这里强制重载一次，让 #adhub-off 真正生效（sessionStorage 防循环）。
        try {
          const OFF_KEY = 'adhub_off_reloaded';
          if (sessionStorage.getItem(OFF_KEY) !== '1') {
            sessionStorage.setItem(OFF_KEY, '1');
            location.reload();
            return;
          }
          sessionStorage.removeItem(OFF_KEY);
        } catch (_) {}
        return;
      }
      if (localStorage.getItem('adhub_disabled') === '1') {
        // 4.9.4：静默停用最容易被误判成“去广告坏了”（页面一切正常、就是有广告）。
        // 停用也要留可见凭据。
        try {
          if (location.hostname.indexOf('youtube.com') !== -1) {
            setTimeout(() => {
              try {
                const n = document.createElement('div');
                n.textContent = 'AdBlockHub 已停用（清除 localStorage.adhub_disabled 恢复）';
                n.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;padding:8px 10px;border-radius:8px;background:rgba(180,30,30,.92);color:#fff;font:12px/1.4 -apple-system;max-width:92vw';
                (document.body || document.documentElement).appendChild(n);
                setTimeout(() => { try { n.remove(); } catch (_) {} }, 8000);
              } catch (_) {}
            }, 1200);
          }
        } catch (_) {}
        return;
      }
    }
  } catch (_) {}

  // =========================================================================
  // 1. 全景 CSS 物理隐形 (Cosmetic Filter)
  // 只隐藏纯广告容器与浮层，绝不触碰播放器控件与跳过按钮
  // =========================================================================
  const PURE_AD_CSS = `
    /* YouTube 页面外围推广与横幅插槽 */
    ytd-watch-flexy #player-container.ytd-watch-flexy,
    ytd-watch-flexy #player-full-bleed-container.ytd-watch-flexy {
      visibility: visible !important;
    }

    ytd-ad-slot-renderer,
    ytm-ad-slot-renderer,
    ytd-companion-slot-renderer,
    ytm-companion-slot-renderer,
    #companion:not(:has(video)),
    ytd-ads-engagement-panel-content-renderer,
    ytd-brand-video-shelf-renderer,
    ytd-brand-video-singleton-renderer,
    ytd-video-masthead-ad-v3-renderer,
    ytd-primetime-promo-renderer,
    ytd-search-pyv-renderer,
    ytd-promoted-sparkles-web-renderer,
    ytd-promoted-sparkles-text-search-renderer,
    ytd-banner-promo-renderer,
    #masthead-ad:not(:has(video)),
    /* 对齐 uBlock Origin 官方白名单 youtube.com#@##player-ads：绝不通过 CSS 隐藏 #player-ads，避免触发 DOM 广告位被遮挡的反制 */
    ytd-promoted-video-renderer,
    ytd-display-ad-renderer,
    ytd-in-feed-ad-layout-renderer,
    ytd-statement-banner-renderer,
    ytd-rich-item-renderer:has(ytd-ad-slot-renderer):not(:has(video)),
    ytd-rich-section-renderer:has(ytd-ad-slot-renderer):not(:has(video)),
    ytd-item-section-renderer:has(> #contents > ytd-ad-slot-renderer):not(:has(video)),
    ytm-rich-item-renderer:has(ytm-ad-slot-renderer):not(:has(video)),
    ytm-item-section-renderer:has(ytm-promoted-sparkles-web-renderer):not(:has(video)),
    ytm-item-section-renderer:has(ytm-ad-slot-renderer):not(:has(video)),
    iframe[src*="googlesyndication"],
    iframe[src*="doubleclick"],
    ytd-mealbar-promo-renderer,
    ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"],
    ytm-promoted-sparkles-web-renderer,
    ytm-companion-ad-renderer,
    ytm-promoted-sparkles-text-search-web-renderer,
    .ytp-ad-image-overlay,
    .ytp-ad-text-overlay,
    .ad-showing .ytp-ad-preview-text,
    .ad-showing .ytp-ad-preview-text-modern,
    .ad-showing .ytp-ad-duration-remaining,
    .ad-showing .ytp-ad-hover-text,
    .ad-showing .ytp-ad-player-overlay-flyout-cta,
    .ad-showing .ytp-ad-action-interstitial,
    .ad-showing .ytp-ad-player-overlay,
    .ad-showing .ytp-ad-message-container,
    .ad-interrupting .ytp-ad-preview-text,
    .ad-interrupting .ytp-ad-player-overlay,
    ytd-merch-shelf-renderer,
    ytd-action-companion-ad-renderer,
    /* 4.12.0：反广告拦截墙（这里是“广告拦截器违反服务条款”那张卡）
       仅隐藏不删节点 —— 删了会被立刻重建，真正拆除在 ytKillEnforcement()。 */
    ytd-enforcement-message-view-model,
    ytm-enforcement-message-view-model,
    .ytp-adblock-detection-dialog,

    /* 通用网络广告联盟与常见插槽（全部加 :not(:has(video)) 护栏，绝不误伤播放器） */
    ins.adsbygoogle,
    .adsbygoogle:not(:has(video)),
    [class*="google-ad"]:not(:has(video)),
    [id*="google-ad"]:not(:has(video)),
    [id^="ad_"]:not(:has(video)),
    [class^="ad_"]:not(:has(video)),
    [class*="-ad-slot"]:not(:has(video)),
    [id*="-ad-slot"]:not(:has(video)),
    .ads_image:not(:has(video)),
    .ads_text:not(:has(video)),
    .ad-container:not(:has(video)),
    .ad-wrapper:not(:has(video)),
    .ad-box:not(:has(video)),
    .ad-banner:not(:has(video)),
    .banner-ad:not(:has(video)),
    .advertisement:not(:has(video)),
    .float-ad:not(:has(video)),
    .bottom-ad:not(:has(video)),
    .fixed-ad:not(:has(video)),
    .header-ad:not(:has(video)),
    .sidebar-ad:not(:has(video)),
    .pgx-slot,
    .component-advertises,
    .slider-banners,
    .swiper-banners-container,
    .ssp-placement,
    .video-item:has(a.pgx-card),
    .video-item:has(a[data-event="ad_click"]),
    a.pgx-card,
    [data-front-feature-placement],
    .front-feature-placement-player,

    /* DPlayer / HTML5 视频播放器贴片 */
    .dplayer-ad,
    .dplayer-ads,
    .dplayer-notice,
    .dplayer-video-wrap > div.tjtagmanager,
    .dplayer-video-wrap > div:has(.ads_image),
    .dplayer-video-wrap > div:has(.ads_text),
    div[class*="artplayer-ad"],
    div[class*="ckplayer-ad"],
    #age-gate,
    .age-gate,
    .age-gate-box,
    .age-gate-overlay,
    
    /* [AdHunter 自动合流: KanAV-免费高清中文AV在线看 · 自适应网页 (2026-11-03)] */
    .msg-native-widget,
    .exo-native-widget,
    .msg-native-widget-header,
    .exo-native-widget-header,
    .msg-native-widget-outer-container,
    .exo-native-widget-outer-container,
    .msg-native-widget-item-container,
    .exo-native-widget-item-container,
    .msg-native-widget-item,
    .exo-native-widget-item,
    .msg-native-widget-item-image-wrapper,
    .exo-native-widget-item-image-wrapper,
    .msg-native-widget-item-image,
    .exo-native-widget-item-image,
    .msg-native-widget-item-image-ratio,
    .exo-native-widget-item-image-ratio,
    .msg-native-widget-item-content,
    .exo-native-widget-item-content,
    .msg-native-widget-item-title,
    .exo-native-widget-item-title,
    .msg-native-widget-item-text,
    .exo-native-widget-item-text,
    .msg-native-widget-item-brand,
    .exo-native-widget-item-brand,
    #msg-native-widget-5335386-5StgE,

    /* [AdHunter: 通栏横幅广告 (Banners / 旗帜广告位 / QF 模式)] */
    .home-qf,
    .img-qf1,
    .img-qf2,
    .bottom-img-qf1,
    .bottom-img-qf2,
    [class*="img-qf"],
    [class*="home-qf"],
    img[src*="/images/qf/"],
    img[src*="845+"],
    img[src*="845x"],
    a:has(> img[src*="/images/qf/"]),
    div:has(> a > img[src*="/images/qf/"]),
    a.navFooter,
    iframe[src*="doubleclick"],
    iframe[src*="googleads"],
    iframe[src*="pos.baidu.com"],
    
    /* [AdHunter 自动合流: Surge 抓包会话 [2026-11-04-064026] (2026-11-03)] */
    iframe[src*="magsrv.com"],
    script[src*="magsrv.com"],
    iframe[src*="11yun.xyz"],
    script[src*="11yun.xyz"],
    iframe[src*="pemsrv.com"],
    script[src*="pemsrv.com"],
    iframe[src*="epidermispushupvariable.com"],
    script[src*="epidermispushupvariable.com"],
    
    /* [AdHunter 自动合流: Surge 抓包会话 [2026-11-04-071915] (2026-11-03)] */
    a[href^="http://101."],
    a[href^="https://101."],
    a[href^="http://157."],
    a[href^="https://157."],

    #limbo-ad-notice {
      display: none !important;
      visibility: hidden !important;
      height: 0 !important;
      width: 0 !important;
      opacity: 0 !important;
      pointer-events: none !important;
      z-index: -9999 !important;
    }

    /* 修复：被隐藏/已关闭的对话框会把 YouTube 全屏遮罩（iron-overlay-backdrop）
       留在 opened 状态，透明地盖住整页，导致"点不动任何东西"。这里一律不吞点击。 */
    tp-yt-iron-overlay-backdrop {
      pointer-events: none !important;
    }

  `;

  // 4.7.1：全局滚动/布局改写从母核 CSS 中拆出。
  // YouTube 的滚动容器是它自己的布局体系（ytd-app + 播放器尺寸计算），
  // 强行改 html/body 的 position/height/overflow 属于“看起来人畜无害、实际会打乱播放器”的一类改动，
  // 因此只在非 YouTube 站点注入。
  const SCROLL_FIX_CSS = `
    html.fixbody, body.fixbody {
      overflow: visible !important;
      overflow-y: auto !important;
      position: static !important;
      height: auto !important;
      min-height: 100% !important;
      max-height: none !important;
      touch-action: auto !important;
      -webkit-overflow-scrolling: touch !important;
    }
  `;

  // 4.10.4 播放守卫闱门：一旦判定“我们的 CSS 让播放器不见了/报错了”，
  //   就永久停用广告样式，宁可看广告也不允许看不了视频。
  let adCssPulled = false;
  function applyAdCSS() {
    if (adCssPulled) return;
    let style = document.getElementById('adblock-hub-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'adblock-hub-style';
      style.textContent = location.hostname.includes('youtube.com')
        ? PURE_AD_CSS
        : PURE_AD_CSS + SCROLL_FIX_CSS;
      const target = document.head || document.documentElement;
      if (target) target.appendChild(style);
    }
  }
  applyAdCSS();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyAdCSS);
  }

  // =========================================================================
  // 1.5 精准防劫持（只认广告域名，绝不误伤正常弹窗 / 模态框）
  // 旧版用 aff / chat / game / cid= 等宽泛子串判断，任何 window.open 都可能被吞；
  // 现改为「已知广告域名 + 极窄 popunder 指纹」，同站、空链接与普通外链一律放行。
  // =========================================================================
  const AD_HOST_SUFFIXES = [
    'magsrv.com', 'pemsrv.com', 'realsrv.com', 'exosrv.com', 'exoclick.com',
    'juicyads.com', 'trafficjunky.net', 'popads.net', 'popcash.net',
    'propellerads.com', 'onclickads.net', 'clickadu.com', 'adsterra.com',
    'hilltopads.net', 'popunder.net', 'adcash.com', 'clickaine.com',
    'mgid.com', 'revcontent.com', 'doubleclick.net', 'googlesyndication.com',
    'googleadservices.com', 'adnxs.com', 'rubiconproject.com', 'pubmatic.com',
    'criteo.com', 'adform.net', 'openx.net', 'trafficstars.com',
    'tsyndicate.com', 'adsrvr.org', 'amazon-adsystem.com', 'moatads.com',
    'yieldmo.com', 'clickhype.com', 'adnium.com', 'exdynsrv.com'
  ];
  const ADHUNTER_EXTRA_HOSTS = [
    // [ADHUNTER_HOSTS_BEGIN]
    // [ADHUNTER_HOSTS_END]
  ];

  const POPUNDER_FINGERPRINT = /(?:^|\/)(?:popunder|popunder2|adframe)(?:[\/.]|$)|[?&](?:popunder|popunder_id|clocid|cltgid|epidermispushup)=/i;

  function parseHttpUrl(raw) {
    try {
      const u = new URL(String(raw), location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      return u;
    } catch (_) {
      return null;
    }
  }

  function isAdHost(host) {
    if (!host) return false;
    const h = String(host).toLowerCase();
    for (const s of AD_HOST_SUFFIXES) if (h === s || h.endsWith('.' + s)) return true;
    for (const s of ADHUNTER_EXTRA_HOSTS) {
      if (s && (h === s || h.endsWith('.' + s))) return true;
    }
    return false;
  }

  // 只拦：已知广告域名，或「跨站 + 强 popunder 指纹」。普通 target=_blank 一律放行。
  function isBlockedPopup(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return false;
    const u = parseHttpUrl(rawUrl);
    if (!u) return false;
    if (u.hostname === location.hostname) return false;
    if (isAdHost(u.hostname)) return true;
    return POPUNDER_FINGERPRINT.test(u.pathname + u.search);
  }

  try {
    // 仅拦截广告引擎的点击劫持监听器；不再因为函数体里出现 window.open / location.href 就整段丢弃。
    const _rawAddEventListener = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (location.hostname.includes('youtube.com')) {
        return _rawAddEventListener.call(this, type, listener, options);
      }
      if (
        (type === 'click' || type === 'touchstart' || type === 'touchend' || type === 'mousedown' || type === 'pointerdown') &&
        (this === window || this === document || (this && (this.tagName === 'BODY' || this.tagName === 'HTML')))
      ) {
        const fnStr = String(listener || '');
        if (
          fnStr.includes('epidermispushup') ||
          fnStr.includes('clocid') ||
          fnStr.includes('cltgid') ||
          fnStr.includes('magsrv') ||
          fnStr.includes('pemsrv') ||
          fnStr.includes('popunder')
        ) {
          console.log('[AdBlockHub] 已阻断广告引擎点击劫持监听器:', type);
          return;
        }
      }
      return _rawAddEventListener.call(this, type, listener, options);
    };

    // 脚本模拟点击：只拦广告域名，绝不因为 href 里含 aff / cid= 就阻断
    const _rawAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      const href = String(this.href || '');
      if (isBlockedPopup(href)) {
        console.log('[AdBlockHub] 已阻断广告域名模拟点击:', href);
        return;
      }
      return _rawAnchorClick.call(this);
    };

    // window.open：保留原始语义（空 URL、相对路径、同站、普通外链全部放行）
    const _rawOpen = window.open;
    window.open = function (url, target, features) {
      if (isBlockedPopup(url)) {
        console.log('[AdBlockHub] 已阻断广告域名弹窗:', url);
        return null;
      }
      return _rawOpen.apply(window, arguments);
    };

    // 灭活 ExoClick 与通用商业广告引擎全局对象。
    // 4.7.1：YouTube 上跳过（它的全局命名空间归播放器所有），且 configurable 改为 true，
    // 避免某次定义后永久锁死，导致页面自己 defineProperty 时抛错。
    if (!location.hostname.includes('youtube.com')) {
      try { Object.defineProperty(window, 'AdProvider', { get: () => ({}), set: () => {}, configurable: true }); } catch (_) {}
      try { Object.defineProperty(window, 'popunder', { get: () => ({}), set: () => {}, configurable: true }); } catch (_) {}
      try { window.adsbygoogle = { push: function () {} }; } catch (_) {}
    }
  } catch (_) {}

  // 3. 动态广告节点物理拔除守卫 (MutationObserver)
  function cleanYouTubeDomAds() {
    if (!location.hostname.includes('youtube.com')) return;
    try {
      // 摘除 YouTube 因广告拦截异常挂在 watch-flexy 上的 player-unavailable 属性（防其 CSS 隐藏播放器）
      const wf = document.querySelector('ytd-watch-flexy[player-unavailable]');
      if (wf) {
        const pl = document.getElementById('movie_player');
        const v = document.querySelector('video');
        if (pl && !pl.classList.contains('ytp-error') && (!v || !v.error)) {
          try { wf.removeAttribute('player-unavailable'); } catch (_) {}
        }
      }

      const ytAds = document.querySelectorAll(
        'ytd-ad-slot-renderer, ytm-ad-slot-renderer, ytd-companion-slot-renderer, ytm-companion-slot-renderer, ' +
        'ytd-search-pyv-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-video-renderer, ytd-display-ad-renderer, ' +
        'ytd-banner-promo-renderer, ytd-brand-video-shelf-renderer, ytd-brand-video-singleton-renderer, ' +
        'ytd-video-masthead-ad-v3-renderer, ytd-promoted-sparkles-web-renderer, ytd-promoted-sparkles-text-search-renderer, ' +
        'ytm-promoted-sparkles-web-renderer, ytd-ads-engagement-panel-content-renderer, ' +
        'iframe[src*="tpc.googlesyndication"], iframe[src*="googlesyndication"], iframe[src*="doubleclick"]'
      );
      for (const el of ytAds) {
        if (el.querySelector && el.querySelector('video')) continue;
        const wrap = el.closest && el.closest('ytd-rich-item-renderer, ytm-rich-item-renderer, ytd-rich-section-renderer');
        if (wrap && !wrap.querySelector('video') && !wrap.querySelector('ytd-rich-grid-media, ytm-video-with-context-renderer')) {
          wrap.style.setProperty('display', 'none', 'important');
        }
        el.style.setProperty('display', 'none', 'important');
      }
    } catch (_) {}
  }

  function removeDynamicAds() {
    if (location.hostname.includes('youtube.com')) {
      cleanYouTubeDomAds();
      return;
    }

    // 只保留「明确的广告组件」选择器。
    // overlay / mask / iframe[src*=ad] 这类通用选择器会把正常模态框、登录框、播放器遮罩一起删除，
    // 已全部移除（这就是此前“所有弹窗都被拦截”的主因之一）。
    const targets = document.querySelectorAll(
      '.msg-native-widget, .exo-native-widget, [class*="exo-native"], .home-qf, .img-qf1, .img-qf2, ' +
      '[class*="img-qf"], img[src*="/images/qf/"], a[href*="guotiai4.cc"], ' +
      'iframe[src*="doubleclick"], iframe[src*="googleads"], iframe[src*="magsrv.com"], ' +
      'iframe[src*="pemsrv.com"], iframe[src*="11yun.xyz"], #age-gate'
    );
    for (const el of targets) {
      try { el.remove(); } catch (_) { el.style.display = 'none'; el.style.pointerEvents = 'none'; }
    }
  }
  if (typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver(removeDynamicAds);
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  // 3.1 YouTube 遮罩守卫：对话框已被隐藏/关闭但 backdrop 还 opened 时，页面会变成
  //    一层透明遮罩、什么都点不动。没有打开的对话时把残留 backdrop 摘掉 opened 并关掉命中。
  if (location.hostname.includes('youtube.com')) {
    const cleanOrphanBackdrop = () => {
      try {
        const visibleDialog = Array.from(document.querySelectorAll(
          'tp-yt-paper-dialog[opened], ytd-popup-container [opened], ytm-popup-container [opened], tp-yt-paper-toast[opened]'
        )).some((el) => el.getClientRects().length > 0);
        if (visibleDialog) return;
        // 绝不 el.remove()：iron-overlay-backdrop 是 Polymer IronOverlayManager 的单例，
        // 节点被拔掉后管理器仍持有旧引用，后续弹窗/播放器控件会彻底失联（页面看着正常但点不动）。
        // 只摘掉 opened 并关掉命中区域，既解决"透明遮罩吞点击"，也不会破坏播放器。
        document.querySelectorAll('tp-yt-iron-overlay-backdrop').forEach((el) => {
          if (el.hasAttribute('opened') || el.style.display !== 'none') {
            try { el.removeAttribute('opened'); } catch (_) {}
            el.style.pointerEvents = 'none';
            el.style.display = 'none';
          }
        });
      } catch (_) {}
    };
    cleanOrphanBackdrop();
    setInterval(cleanOrphanBackdrop, 1500);
  }

  // =========================================================================
  // 2. uBO 核心思想：JSON.parse 数据脱水（权威根治 YouTube 广告排期）
  // 拦截全局 JSON.parse，在数据被播放器接收前剥离广告元数据
  // =========================================================================
  const ADHUB_STATUS = {
    version: '4.32.0',
    ytPlayerHooked: false,
    ytPlayerPruned: 0,
    initialPruned: 0,
    jsonPruned: 0,
    responsePruned: 0,
    xhrPruned: 0,
    // 4.17.0 贴片诊断：四种识别途径各自命中多少次（写进信标，远程可读）
    adClassSeen: 0,
    adPreviewSeen: 0,
    adSkipClicked: 0,
    adSeeked: 0,
    // ---- 2026-11-07 增：可观测性 ----
    // 目的：能回答「母核到底有没有注入 / 有没有命中 / 删了哪些键」，
    // 而不是只能看到 Surge 侧笼统的「Response is modified by script」。
    injectedAt: null,          // 脚本首次执行时间（document-start）
    hostname: '',              // 当前页面域名
    jsonParsed: 0,             // JSON.parse 经过的次数（youtube.com 且带广告键）
    responseParsed: 0,         // Response.json() 经过的 /youtubei/v1/ 次数
    textPruned: 0,             // Response.text() 实际改写的次数
    bootstrapPruned: 0,        // ytplayer.bootstrapPlayerResponse setter 命中次数
    retroPruned: 0,            // 4.9.3：装钩子时对“已存在的脏值”补剔的次数
    adSeen: 0,                 // 4.10.0：页面上真见到过 ad-showing（贴片真的在放）
    cssPulled: 0,              // 4.10.4：播放守卫自动撤下广告样式的次数
    ytEnfKilled: 0,            // 4.12.0：拆掉反广告拦截墙的次数
    lastMatchedUrl: '',        // 最近一次命中的 URL（截断到 200 字符）
    lastDeletedKeys: [],       // 最近一次实际删除的键名
    lastPruneAt: null,         // 最近一次删除的时间
    lastError: null,           // 钩子内部异常（吞掉但记录）
    lastErrorAt: null,
    playbackGuardViolations: 0, // 受保护播放字段被改动次数（必须恒为 0）
  };
  const AD_KEYS = ['adPlacements', 'playerAds', 'adSlots'];
  const ENF_KEYS = ['adBlockMessageViewModel', 'adBlockMessagePopupViewModel', 'enforcementMessageViewModel', 'playbackEnforcementViewModel'];
  const FEED_AD_KEYS = [
    'adSlotRenderer', 'promotedSparklesWebRenderer', 'promotedSparklesTextSearchRenderer',
    'promotedVideoRenderer', 'compactPromotedVideoRenderer', 'displayAdRenderer',
    'inFeedAdLayoutRenderer', 'statementBannerRenderer', 'bannerPromoRenderer',
    'mealbarPromoRenderer', 'actionCompanionAdRenderer', 'playerLegacyDesktopWatchAdsRenderer',
    'brandVideoSingletonRenderer', 'brandVideoShelfRenderer', 'carouselAdRenderer',
    'sparklesTextSearchRenderer', 'primetimePromoRenderer', 'videoMastheadAdRenderer',
    'videoMastheadAdV3Renderer', 'searchPyvRenderer', 'backgroundPromoRenderer',
    'adSlotMetadata', 'feedAdMetadata'
  ];

  function hasReelAdMarker(node) {
    if (!node || typeof node !== 'object') return false;
    const acp = node.adClientParams;
    if (acp && typeof acp === 'object' && acp.isAd === true) return true;
    const rwe = node.reelWatchEndpoint;
    if (rwe && typeof rwe === 'object' && rwe.adClientParams && rwe.adClientParams.isAd === true) return true;
    const cmd = node.command;
    if (cmd && typeof cmd === 'object') {
      const cr = cmd.reelWatchEndpoint;
      if (cr && typeof cr === 'object' && cr.adClientParams && cr.adClientParams.isAd === true) return true;
    }
    return false;
  }

  function isFeedAdObject(node) {
    if (!node || typeof node !== 'object') return false;
    if (hasReelAdMarker(node)) return true;
    for (let i = 0; i < FEED_AD_KEYS.length; i++) {
      if (FEED_AD_KEYS[i] in node) return true;
    }
    if (node.richItemRenderer && node.richItemRenderer.content && typeof node.richItemRenderer.content === 'object') {
      for (let i = 0; i < FEED_AD_KEYS.length; i++) {
        if (FEED_AD_KEYS[i] in node.richItemRenderer.content) return true;
      }
    }
    if (node.itemSectionRenderer && Array.isArray(node.itemSectionRenderer.contents) && node.itemSectionRenderer.contents.length > 0) {
      let allAds = true;
      for (let j = 0; j < node.itemSectionRenderer.contents.length; j++) {
        const sub = node.itemSectionRenderer.contents[j];
        if (!sub || typeof sub !== 'object') { allAds = false; break; }
        let hit = false;
        for (let i = 0; i < FEED_AD_KEYS.length; i++) {
          if (FEED_AD_KEYS[i] in sub) { hit = true; break; }
        }
        if (!hit) { allAds = false; break; }
      }
      if (allAds) return true;
    }
    return false;
  }

  /**
   * 播放必需字段：任何清洗都不允许删除或改写。
   * 这是硬护栏（不在"约定"层面）：下面的 SAFE_AD_KEYS 会把任何误入 AD_KEYS 的受保护键
   * 过滤掉，并在诊断里计一次违规。这样"未来某人把 streamingData 加进 AD_KEYS"不会
   * 变成一次线上静默的播放故障。
   */
  const PROTECTED_KEYS = ['streamingData', 'playabilityStatus', 'videoDetails', 'microformat', 'playbackTracking', 'adBreakHeartbeatParams', 'adBreakParams'];
  const SAFE_AD_KEYS = AD_KEYS.filter((k) => PROTECTED_KEYS.indexOf(k) === -1);
  if (SAFE_AD_KEYS.length !== AD_KEYS.length) {
    try {
      ADHUB_STATUS.playbackGuardViolations += AD_KEYS.length - SAFE_AD_KEYS.length;
      ADHUB_STATUS.lastError = 'AD_KEYS contains protected playback field';
      ADHUB_STATUS.lastErrorAt = new Date().toISOString();
    } catch (_) {}
  }

  // 4.29.0：因 LocalDNS/Surge 侧拦截了 static.doubleclick.net，必须同步中和 player 的 adPlacements/playerAds/adSlots
  //（同时严格保留 PROTECTED_KEYS 中的 adBreakHeartbeatParams / streamingData / playabilityStatus），
  // 才能彻底解除播放器等不到广告响应导致的黑屏死锁；显式传入 #adhub-raw 可回退保留原始排期。
  function isPlayerRawMode() {
    try {
      const h = typeof location !== 'undefined' ? String(location.hash || '') : '';
      if (h.indexOf('adhub-raw') !== -1 || localStorage.getItem('adhub_raw') === '1') return true;
      return false;
    } catch (_) {}
    return false;
  }

  const ADHUB_PLAYER_RAW = isPlayerRawMode();

  /** 记录受保护字段的值，用于清洗后比对。 */
  function playbackSnapshot(obj) {
    const snap = {};
    if (!obj || typeof obj !== 'object') return snap;
    for (const k of PROTECTED_KEYS) {
      if (k in obj) snap[k] = obj[k];
    }
    return snap;
  }

  /** 清洗后校验：受保护字段必须仍然存在且同一引用。失败只记诊断，不抛。 */
  function verifyPlaybackIntact(obj, snap) {
    for (const k of PROTECTED_KEYS) {
      if (!(k in snap)) continue;
      if (!obj || obj[k] !== snap[k]) {
        try {
          ADHUB_STATUS.playbackGuardViolations++;
        } catch (_) {}
        noteError('playback-guard:' + k, new Error('protected playback field changed during prune'));
        return false;
      }
    }
    return true;
  }

  // 注入痕迹：用于区分「脚本没注入」与「注入了但没命中」。
  try {
    ADHUB_STATUS.injectedAt = new Date().toISOString();
    ADHUB_STATUS.hostname = location.hostname;
  } catch (_) {}

  function hasAdKeys(obj) {
    if (!obj || typeof obj !== 'object') return false;
    for (const k of AD_KEYS) {
      if (k in obj) return true;
    }
    if (obj.playerResponse && typeof obj.playerResponse === 'object') {
      for (const k of AD_KEYS) {
        if (k in obj.playerResponse) return true;
      }
    }
    return false;
  }

  // 递归删广告键；collect 非空时把「实际删掉的键名」记进去（供诊断用）。
  // 注意：在 isPlayerRawMode()（如已登录状态）下，即使在嵌套的 playerResponse / get_watch 对象中
  // 也绝不删除 SAFE_AD_KEYS（adPlacements/playerAds/adSlots 等），只清 ENF_KEYS 与 FEED_AD_KEYS，确保播放永不被拦截。
  function pruneAdKeys(obj, depth = 0, collect, options) {
    if (depth === 0 && adhubSafeMode()) return obj;
    if (!obj || typeof obj !== 'object' || depth > 24) return obj;
    const feedOnly = !!(options && options.feedOnly);
    const keepPlayerAds = feedOnly || isPlayerRawMode();
    if (Array.isArray(obj)) {
      let writeIdx = 0;
      for (let i = 0; i < obj.length; i++) {
        const item = obj[i];
        if (item && typeof item === 'object' && isFeedAdObject(item)) {
          if (options && options.onFeedRemoved) options.onFeedRemoved();
          continue;
        }
        obj[writeIdx++] = pruneAdKeys(item, depth + 1, collect, options);
      }
      if (writeIdx !== obj.length) obj.length = writeIdx;
      return obj;
    }
    if (!keepPlayerAds) {
      for (const key of SAFE_AD_KEYS) {
        if (key in obj) {
          try {
            delete obj[key];
            if (collect && collect.indexOf(key) === -1) collect.push(key);
          } catch (_) {}
        }
      }
    }
    for (const ek of ENF_KEYS) {
      if (ek in obj) {
        try {
          delete obj[ek];
          if (options && options.onFeedRemoved) options.onFeedRemoved();
        } catch (_) {}
      }
    }
    if (feedOnly || !(('streamingData' in obj) || ('playabilityStatus' in obj))) {
      for (const fk of FEED_AD_KEYS) {
        if (fk in obj) {
          try {
            delete obj[fk];
            if (options && options.onFeedRemoved) options.onFeedRemoved();
          } catch (_) {}
        }
      }
    }
    for (const k of Object.keys(obj)) {
      if (typeof obj[k] === 'object' && obj[k] !== null) {
        obj[k] = pruneAdKeys(obj[k], depth + 1, collect, options);
      }
    }
    return obj;
  }

  // 记录一次命中：URL（截断）+ 实际删掉的键名 + 时间。
  function notePrune(url, keys) {
    try {
      ADHUB_STATUS.lastMatchedUrl = String(url || '').slice(0, 200);
      ADHUB_STATUS.lastDeletedKeys = keys && keys.length ? keys.slice(0, 12) : [];
      ADHUB_STATUS.lastPruneAt = new Date().toISOString();
    } catch (_) {}
  }

  function noteError(where, err) {
    try {
      ADHUB_STATUS.lastError = where + ': ' + String(err && err.message ? err.message : err).slice(0, 160);
      ADHUB_STATUS.lastErrorAt = new Date().toISOString();
    } catch (_) {}
  }

  const _rawJsonParse = (typeof JSON === 'object' && typeof JSON.parse === 'function') ? JSON.parse : null;
  const _responseUrlMap = (typeof WeakMap === 'function') ? new WeakMap() : null;
  const AD_KEYS_RE = /"(?:adPlacements|playerAds|adSlots)"/;
  const FEED_AD_KEYS_RE = /"(?:adSlotRenderer|promotedSparklesWebRenderer|promotedSparklesTextSearchRenderer|promotedVideoRenderer|compactPromotedVideoRenderer|displayAdRenderer|inFeedAdLayoutRenderer|statementBannerRenderer|bannerPromoRenderer|mealbarPromoRenderer|actionCompanionAdRenderer|playerLegacyDesktopWatchAdsRenderer|brandVideoSingletonRenderer|brandVideoShelfRenderer|carouselAdRenderer|sparklesTextSearchRenderer|primetimePromoRenderer|videoMastheadAdRenderer|videoMastheadAdV3Renderer|searchPyvRenderer|backgroundPromoRenderer|adSlotMetadata|feedAdMetadata|adBlockMessageViewModel|adBlockMessagePopupViewModel|enforcementMessageViewModel|playbackEnforcementViewModel|adClientParams)"/;

  // 2.0 首屏贴片：保持 window.ytplayer 100% 原生纯净，绝不对 window.ytplayer 装属性描述符劫持！
  //     (在 window 上用 Object.defineProperty 劫持 ytplayer 会破坏 YouTube Polymer bootstrapping 状态机导致黑屏无法初始化)
  //     仅对已存在的活对象 bootstrapPlayerResponse 与 config.args 做安全就地脱水；
  //     同时严禁删除 adBreakHeartbeatParams（登录态 SABR 心跳对账凭据）。
  let lastBootstrapPruned = null;
  let lastConfigRawPruned = null;
  function cleanYtPlayerInPlace() {
    if (!location.hostname.includes('youtube.com') || adhubSafeMode()) return;
    try {
      const p = (typeof window !== 'undefined' && window.ytplayer) || (typeof globalThis !== 'undefined' && globalThis.ytplayer);
      if (!p || (typeof p !== 'object' && typeof p !== 'function')) return;
      ADHUB_STATUS.ytPlayerHooked = true;

      try {
        const bpr = p.bootstrapPlayerResponse;
        if (bpr && typeof bpr === 'object' && (bpr !== lastBootstrapPruned || hasAdKeys(bpr))) {
          lastBootstrapPruned = bpr;
          if (hasAdKeys(bpr)) {
            const deleted = [];
            const snap = playbackSnapshot(bpr);
            pruneAdKeys(bpr, 0, deleted);
            verifyPlaybackIntact(bpr, snap);
            if (deleted.length > 0) {
              ADHUB_STATUS.ytPlayerPruned++;
              ADHUB_STATUS.bootstrapPruned++;
              ADHUB_STATUS.retroPruned++;
              notePrune('ytplayer.bootstrapPlayerResponse', deleted);
            }
          }
        }
      } catch (err) {
        noteError('bootstrapPlayerResponse', err);
      }

      try {
        const cfg = p.config;
        if (cfg && cfg.args) {
          for (const argKey of ['raw_player_response', 'player_response']) {
            const raw = cfg.args[argKey];
            if (typeof raw === 'string' && raw.indexOf('{') !== -1 && (AD_KEYS_RE.test(raw) || FEED_AD_KEYS_RE.test(raw))) {
              try {
                const obj = _rawJsonParse ? _rawJsonParse.call(JSON, raw) : JSON.parse(raw);
                const deleted = [];
                const snap = playbackSnapshot(obj);
                pruneAdKeys(obj, 0, deleted);
                if (verifyPlaybackIntact(obj, snap) && deleted.length > 0) {
                  cfg.args[argKey] = JSON.stringify(obj);
                  ADHUB_STATUS.ytPlayerPruned++;
                  notePrune(`ytplayer.config.args.${argKey}`, deleted);
                }
              } catch (_) {}
            } else if (raw && typeof raw === 'object' && hasAdKeys(raw)) {
              lastConfigRawPruned = raw;
              const deleted = [];
              const snap = playbackSnapshot(raw);
              pruneAdKeys(raw, 0, deleted);
              verifyPlaybackIntact(raw, snap);
              if (deleted.length > 0) {
                ADHUB_STATUS.ytPlayerPruned++;
                notePrune(`ytplayer.config.args.${argKey}`, deleted);
              }
            }
          }
        }
      } catch (_) {}
    } catch (_) {}
  }
  cleanYtPlayerInPlace();

  // 4.13.0：YouTube 反广告墙是服务端判定的——拦得太干净就会触发，触发后播放器
  //   拒绝出流（实测 12:43 那次：e=5 拆了 5 次墙，videoplayback 一条都没发出去）。
  //   页内拆 DOM 治不了这个。所以策略改成“被判定即退让”：
  //   本次标签页停止一切脱水 → 自动重载一次 → 播放器拿到完整数据恢复出流，
  //   30 分钟后自动失效，再回到拦截状态。宁可偶有贴片，不能不能播。
  const ADHUB_SAFE_KEY = 'adhub_safe_until';
  function adhubSafeMode() {
    try {
      const until = Number(sessionStorage.getItem(ADHUB_SAFE_KEY) || 0);
      return until > Date.now();
    } catch (_) { return false; }
  }
  function adhubEnterSafeMode() {
    try { sessionStorage.setItem(ADHUB_SAFE_KEY, String(Date.now() + 30 * 60000)); } catch (_) {}
  }
  function adhubCanRemember() {
    try { sessionStorage.setItem('adhub_probe', '1'); sessionStorage.removeItem('adhub_probe'); return true; }
    catch (_) { return false; }
  }

  // 4.20.0：网络广告诱饵拦截（仅 youtube.com 页面内针对已被 DNS 0.0.0.0 阻断的外部广告域）。
  // 不拦同域 www/m/music/s.youtube.com 上报（本身可连通，拦截反而易被服务端对账判异常）；
  // 对外部被 DNS 阻断域返回合成 200 OK "{}" 空 JSON，既避免 .json() 报错，也消除网络层失败触发的反广告墙。
  function isYtAdBaitUrl(raw) {
    if (typeof raw !== 'string' || !raw) return false;
    try {
      const u = new URL(raw, location.href);
      const h = u.hostname.toLowerCase();
      if (
        h === 'ads.youtube.com' ||
        h === 'adservice.google.com' ||
        h === 'imasdk.googleapis.com' ||
        h === 'doubleclick.net' || h.endsWith('.doubleclick.net') ||
        h === 'googlesyndication.com' || h.endsWith('.googlesyndication.com') ||
        h === 'googleadservices.com' || h.endsWith('.googleadservices.com')
      ) return true;
      // 对齐 uAssets quick-fixes：拦截 YouTube 发出的假流诱饵探测（如 expire=4808488677 / 4015092356 等远超当前纪元的时间戳）
      if ((h === 'googlevideo.com' || h.endsWith('.googlevideo.com')) && u.pathname === '/videoplayback') {
        const exp = Number(u.searchParams.get('expire') || 0);
        if (exp > 0 && (exp < 1700000000 || exp > 2100000000)) return true;
      }
    } catch (_) {}
    return false;
  }

  if (location.hostname.includes('youtube.com')) {
    try { if (typeof window.google_ad_status === 'undefined') window.google_ad_status = 1; } catch (_) {}

    // 放行与合成被拦截的外部广告/统计探针（双重保障避免网络失败触发反广告墙）
    try {
      const _rawFetch = (typeof window !== 'undefined' && typeof window.fetch === 'function')
        ? window.fetch
        : (typeof fetch === 'function' ? fetch : null);
      if (_rawFetch) {
        const wrappedFetch = function (input, init) {
          let url = '';
          try {
            url = typeof input === 'string' ? input : (input && input.url) || '';
            if (isYtAdBaitUrl(url)) {
              if (typeof Response === 'function') {
                return Promise.resolve(new Response('{}', {
                  status: 200,
                  statusText: 'OK',
                  headers: { 'Content-Type': 'application/json' },
                }));
              }
              return Promise.resolve({
                ok: true, status: 200, statusText: 'OK',
                text: () => Promise.resolve('{}'),
                json: () => Promise.resolve({}),
              });
            }
          } catch (_) {}
          const p = _rawFetch.apply(this, arguments);
          try {
            if (url && _responseUrlMap && p && typeof p.then === 'function') {
              return p.then((res) => {
                try { if (res && typeof res === 'object') _responseUrlMap.set(res, url); } catch (_) {}
                return res;
              });
            }
          } catch (_) {}
          return p;
        };
        try { if (typeof window !== 'undefined') window.fetch = wrappedFetch; } catch (_) {}
        try { if (typeof globalThis !== 'undefined') globalThis.fetch = wrappedFetch; } catch (_) {}
      }
    } catch (_) {}

    try {
      if (typeof XMLHttpRequest === 'function' && XMLHttpRequest.prototype) {
        const _rawXhrOpen = XMLHttpRequest.prototype.open;
        const _rawXhrSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function (method, url) {
          const rawUrl = String(url || '');
          this._adhubUrl = rawUrl;
          this._adhubBait = isYtAdBaitUrl(rawUrl);
          return _rawXhrOpen.apply(this, arguments);
        };
        XMLHttpRequest.prototype.send = function () {
          if (this._adhubBait) {
            const self = this;
            setTimeout(() => {
              try {
                Object.defineProperty(self, 'readyState', { configurable: true, get: () => 4 });
                Object.defineProperty(self, 'status', { configurable: true, get: () => 200 });
                Object.defineProperty(self, 'statusText', { configurable: true, get: () => 'OK' });
                Object.defineProperty(self, 'responseText', { configurable: true, get: () => '{}' });
                Object.defineProperty(self, 'response', { configurable: true, get: () => '{}' });
                if (typeof self.onreadystatechange === 'function') self.onreadystatechange();
                if (typeof self.onload === 'function') self.onload();
                if (typeof self.dispatchEvent === 'function' && typeof Event === 'function') {
                  self.dispatchEvent(new Event('readystatechange'));
                  self.dispatchEvent(new Event('load'));
                  self.dispatchEvent(new Event('loadend'));
                }
              } catch (_) {}
            }, 0);
            return;
          }
          return _rawXhrSend.apply(this, arguments);
        };
      }
    } catch (_) {}

    try {
      if (typeof navigator === 'object' && navigator && typeof navigator.sendBeacon === 'function') {
        const _rawBeacon = navigator.sendBeacon.bind(navigator);
        navigator.sendBeacon = function (url) {
          if (isYtAdBaitUrl(String(url || ''))) return true;
          return _rawBeacon.apply(navigator, arguments);
        };
      }
    } catch (_) {}
  }

  // 2.1 仅在 YouTube 域才挂载 JSON.parse 与 Response 钩子，绝不污染非 YouTube 站点原生原型链
  if (_rawJsonParse && location.hostname.includes('youtube.com')) {
    JSON.parse = function (text, reviver) {
      const res = _rawJsonParse.call(this, text, reviver);
      ADHUB_STATUS.jsonParsed++;
      if (typeof text === 'string' && !adhubSafeMode()) {
        if ((!isPlayerRawMode() && AD_KEYS_RE.test(text)) || FEED_AD_KEYS_RE.test(text)) {
          const deleted = [];
          let feedRemoved = 0;
          const snap = playbackSnapshot(res);
          const pruned = pruneAdKeys(res, 0, deleted, { onFeedRemoved: () => { feedRemoved++; } });
          verifyPlaybackIntact(pruned, snap);
          if (deleted.length > 0 || feedRemoved > 0) {
            ADHUB_STATUS.jsonPruned++;
            if (deleted.length > 0) notePrune(location.href, deleted);
          }
          return pruned;
        }
      }
      return res;
    };
  }

  // 2.1.1 关键补丁：YouTube 新版播放器用 fetch(...).json() 取数据，
  // WebKit 原生 Response.json()/text() 不经过 JS 层的 JSON.parse，只钩 JSON.parse 会漏掉贴片广告。
  // 4.18.0 分流：仅处理浏览器域名 www.youtube.com / m.youtube.com / music.youtube.com，
  // 绝不介入 App 专用的 youtubei.googleapis.com；继续严格排除 get_watch（4.13.4 播放红线）。
  const YT_WEB_PLAYBACK_PATH_RE = /^\/youtubei\/v1\/(?:player|next|playlist|resolve_url|reel\/(?:reel_watch_sequence|reel_item_watch))$/;
  const YT_WEB_FEED_PATH_RE = /^\/youtubei\/v1\/(?:browse|search)$/;
  function responseUrlOf(res) {
    let u = '';
    try { u = String((res && res.url) || ''); } catch (_) {}
    if (!u && _responseUrlMap && res) {
      try { u = String(_responseUrlMap.get(res) || ''); } catch (_) {}
    }
    return u;
  }
  function classifyYtApiUrl(rawUrl) {
    if (adhubSafeMode()) return null;
    const u = String(rawUrl || '');
    if (!u) return null;
    try {
      const parsed = new URL(u, location.href);
      const host = parsed.hostname;
      const allowedHost = host === 'www.youtube.com' || host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com';
      if (!allowedHost) return null;
      // 中和 playback 接口广告排期（严格保留 adBreakHeartbeatParams / streamingData）与清理 feed 广告位
      if (!isPlayerRawMode() && YT_WEB_PLAYBACK_PATH_RE.test(parsed.pathname)) return 'playback';
      if (YT_WEB_FEED_PATH_RE.test(parsed.pathname)) return 'feed';
      return null;
    } catch (_) {
      return null;
    }
  }
  function classifyYtApiResponse(res) {
    if (adhubSafeMode()) return null;
    return classifyYtApiUrl(responseUrlOf(res));
  }
  function pruneXhrText(text, url) {
    const kind = classifyYtApiUrl(url);
    if (!kind || typeof text !== 'string') return text;
    if (!AD_KEYS_RE.test(text) && !FEED_AD_KEYS_RE.test(text)) return text;
    try {
      const data = _rawJsonParse ? _rawJsonParse.call(JSON, text) : JSON.parse(text);
      if (!data || typeof data !== 'object') return text;
      const snap = playbackSnapshot(data);
      const deleted = [];
      let feedRemoved = 0;
      const pruned = kind === 'playback'
        ? pruneAdKeys(data, 0, deleted, { onFeedRemoved: () => { feedRemoved++; } })
        : pruneAdKeys(data, 0, null, { feedOnly: true, onFeedRemoved: () => { feedRemoved++; } });
      if (!verifyPlaybackIntact(pruned, snap)) return text;
      if (deleted.length === 0 && feedRemoved === 0) return text;
      ADHUB_STATUS.xhrPruned++;
      if (deleted.length > 0) notePrune(url || location.href, deleted);
      return JSON.stringify(pruned);
    } catch (err) {
      noteError('XHR.text', err);
      return text;
    }
  }
  function pruneXhrObject(obj, url) {
    const kind = classifyYtApiUrl(url);
    if (!kind || !obj || typeof obj !== 'object') return obj;
    try {
      const snap = playbackSnapshot(obj);
      const deleted = [];
      let feedRemoved = 0;
      const pruned = kind === 'playback'
        ? pruneAdKeys(obj, 0, deleted, { onFeedRemoved: () => { feedRemoved++; } })
        : pruneAdKeys(obj, 0, null, { feedOnly: true, onFeedRemoved: () => { feedRemoved++; } });
      verifyPlaybackIntact(pruned, snap);
      if (deleted.length > 0 || feedRemoved > 0) {
        ADHUB_STATUS.xhrPruned++;
        if (deleted.length > 0) notePrune(url || location.href, deleted);
      }
    } catch (err) {
      noteError('XHR.json', err);
    }
    return obj;
  }
  if (location.hostname.includes('youtube.com') && typeof XMLHttpRequest === 'function' && XMLHttpRequest.prototype) {
    try {
      const xhrProto = XMLHttpRequest.prototype;
      const _respTextDesc = Object.getOwnPropertyDescriptor(xhrProto, 'responseText');
      const _respDesc = Object.getOwnPropertyDescriptor(xhrProto, 'response');
      if (_respTextDesc && typeof _respTextDesc.get === 'function') {
        Object.defineProperty(xhrProto, 'responseText', {
          configurable: true,
          enumerable: _respTextDesc.enumerable,
          get() {
            const value = _respTextDesc.get.call(this);
            try {
              if (this && this.readyState === 4 && this._adhubUrl && !this._adhubBait) {
                return pruneXhrText(value, this._adhubUrl);
              }
            } catch (_) {}
            return value;
          }
        });
      }
      if (_respDesc && typeof _respDesc.get === 'function') {
        Object.defineProperty(xhrProto, 'response', {
          configurable: true,
          enumerable: _respDesc.enumerable,
          get() {
            const value = _respDesc.get.call(this);
            try {
              if (this && this.readyState === 4 && this._adhubUrl && !this._adhubBait) {
                if (typeof value === 'string') return pruneXhrText(value, this._adhubUrl);
                if (value && typeof value === 'object') return pruneXhrObject(value, this._adhubUrl);
              }
            } catch (_) {}
            return value;
          }
        });
      }
    } catch (_) {}
  }
  if (location.hostname.includes('youtube.com') && typeof Response === 'function' && Response.prototype) {
    const _rawResJson = Response.prototype.json;
    if (typeof _rawResJson === 'function') {
      Response.prototype.json = function () {
        const p = _rawResJson.apply(this, arguments);
        const kind = classifyYtApiResponse(this);
        if (!kind) return p;
        ADHUB_STATUS.responseParsed++;
        return p.then((data) => {
          if (!data || typeof data !== 'object') return data;
          const snap = playbackSnapshot(data);
          const deleted = [];
          let feedRemoved = 0;
          if (kind === 'playback') {
            pruneAdKeys(data, 0, deleted, { onFeedRemoved: () => { feedRemoved++; } });
          } else {
            pruneAdKeys(data, 0, null, { feedOnly: true, onFeedRemoved: () => { feedRemoved++; } });
          }
          verifyPlaybackIntact(data, snap);
          if (deleted.length > 0 || feedRemoved > 0) {
            ADHUB_STATUS.responsePruned++;
            if (deleted.length > 0) notePrune(responseUrlOf(this) || location.href, deleted);
          }
          return data;
        });
      };
    }

    const _rawResText = Response.prototype.text;
    if (typeof _rawResText === 'function') {
      Response.prototype.text = function () {
        const p = _rawResText.apply(this, arguments);
        const kind = classifyYtApiResponse(this);
        if (!kind) return p;
        return p.then((text) => {
          if (typeof text !== 'string') return text;
          if (!AD_KEYS_RE.test(text) && !FEED_AD_KEYS_RE.test(text)) return text;
          try {
            const data = _rawJsonParse ? _rawJsonParse.call(JSON, text) : JSON.parse(text);
            if (!data || typeof data !== 'object') return text;
            const deleted = [];
            let feedRemoved = 0;
            const snap = playbackSnapshot(data);
            const pruned = kind === 'playback'
              ? pruneAdKeys(data, 0, deleted, { onFeedRemoved: () => { feedRemoved++; } })
              : pruneAdKeys(data, 0, null, { feedOnly: true, onFeedRemoved: () => { feedRemoved++; } });
            if (!verifyPlaybackIntact(pruned, snap)) return text;
            if (deleted.length === 0 && feedRemoved === 0) return text;
            ADHUB_STATUS.textPruned++;
            if (deleted.length > 0) notePrune(responseUrlOf(this) || location.href, deleted);
            return JSON.stringify(pruned);
          } catch (err) {
            noteError('Response.text', err);
            return text;
          }
        });
      };
    }
  }

  // 2.2 ytInitialPlayerResponse / ytInitialData 持续跟踪与就地剥离
  if (location.hostname.includes('youtube.com')) {
    let lastPruned = null;
    let lastDataPruned = null;
    const pruneCurrent = (force) => {
      if (adhubSafeMode()) return;
      cleanYtPlayerInPlace();
      try {
        const pr = window.ytInitialPlayerResponse;
        if (pr && typeof pr === 'object' && (force || pr !== lastPruned || hasAdKeys(pr))) {
          const deleted = [];
          const snap = playbackSnapshot(pr);
          try { pruneAdKeys(pr, 0, deleted); } catch (err) { noteError('initial', err); }
          verifyPlaybackIntact(pr, snap);
          lastPruned = pr;
          if (deleted.length > 0) {
            ADHUB_STATUS.initialPruned++;
            notePrune(location.href, deleted);
          }
        }
      } catch (_) {}
      try {
        const yd = window.ytInitialData;
        if (yd && typeof yd === 'object' && (force || yd !== lastDataPruned)) {
          let feedRemoved = 0;
          try { pruneAdKeys(yd, 0, null, { feedOnly: true, onFeedRemoved: () => { feedRemoved++; } }); } catch (_) {}
          lastDataPruned = yd;
          if (feedRemoved > 0) ADHUB_STATUS.initialPruned++;
        }
      } catch (_) {}
    };
    pruneCurrent(true);
    setInterval(() => pruneCurrent(false), 250);
    if (typeof document !== 'undefined') {
      document.addEventListener('DOMContentLoaded', () => pruneCurrent(true));
      window.addEventListener('yt-page-data-updated', () => pruneCurrent(true));
      window.addEventListener('yt-navigate-finish', () => pruneCurrent(true));
      window.addEventListener('yt-player-ready', () => pruneCurrent(true));
      [60, 150, 350, 700, 1200].forEach((ms) => setTimeout(() => pruneCurrent(false), ms));
    }

    // 第二条路径：播放器自己的响应对象（SPA 换视频时比全局变量可靠）。
    const prunePlayerApi = () => {
      const player = document.querySelector('#movie_player, #shorts-player, .html5-video-player, ytm-player');
      if (!player || typeof player.getPlayerResponse !== 'function') return;
      let res;
      try { res = player.getPlayerResponse(); } catch (_) { return; }
      if (!res || typeof res !== 'object' || !hasAdKeys(res)) return;
      const deleted = [];
      const snap = playbackSnapshot(res);
      try { pruneAdKeys(res, 0, deleted); } catch (err) { noteError('playerResponse', err); }
      verifyPlaybackIntact(res, snap);
      if (deleted.length > 0) {
        ADHUB_STATUS.initialPruned++;
        notePrune(location.href, deleted);
      }
    };
    [120, 300, 800, 1600].forEach((ms) => setTimeout(prunePlayerApi, ms));
    ['yt-navigate-finish', 'spfdone', 'popstate', 'yt-player-ready', 'yt-page-data-updated'].forEach((evt) => {
      window.addEventListener(evt, () => {
        setTimeout(prunePlayerApi, 300);
        setTimeout(prunePlayerApi, 1500);
      });
    });
  }

  // =========================================================================
  // 3. YouTube 视频贴片平滑秒跳（彻底杜绝强制 seek 导致的反复闪烁与中断）
  // =========================================================================
  // 4.7.1：播放干预（16x 快进 / 强制起播 / 自动静音）默认关闭。
  // 去广告的根因是「广告排期数据被剥离」，不依赖快进；而 16x + 强制 play + 静音切换
  // 是 iOS WebKit 上「视频看不了 / 画面疯跑 / 声音消失」最可能的一类来源。
  // 开启方式：URL 带 #adhub-fast，或 localStorage.setItem('adhub_playback','1')
  const PLAYBACK_INTERVENTION = (() => {
    try {
      if (typeof location.hash === 'string' && location.hash.indexOf('adhub-fast') !== -1) return true;
      return localStorage.getItem('adhub_playback') === '1';
    } catch (_) { return false; }
  })();

  let ytAutoPlayKey = '';
  let ytAutoPlayUntil = 0;
  let ytAutoPlayTries = 0;
  let ytUserPausedAt = 0;
  let ytMutedByAd = false;

  function ytVideoKey(v) {
    return `${location.href}|${v.currentSrc || v.src || ''}|${Math.round(v.duration || 0)}`;
  }

  function ytRestoreSound(v) {
    // iOS WebKit：非用户手势中直接 unmute 会被判为自动播放并暂停媒体。
    // 先在当前手势内恢复；否则挂一次性手势监听，由用户下一次点击恢复。
    ytMutedByAd = false;
    if (!v.muted) return;
    let active = false;
    try { active = !!(navigator.userActivation && navigator.userActivation.isActive); } catch (_) {}
    if (active) {
      try { v.muted = false; } catch (_) {}
      return;
    }
    const restore = () => {
      try { v.muted = false; } catch (_) {}
      window.removeEventListener('touchstart', restore, true);
      window.removeEventListener('touchend', restore, true);
      window.removeEventListener('click', restore, true);
    };
    window.addEventListener('touchstart', restore, { capture: true, once: true });
    window.addEventListener('touchend', restore, { capture: true, once: true });
    window.addEventListener('click', restore, { capture: true, once: true });
  }

  // 4.26.0 贴片秒跳默认开启（FadBlock 方案）：
  // - 广告一出现即刻静音 + currentTime 直达片尾 + 秒点跳过按钮，0.05 秒内瞬秒贴片；
  // - 可用 #adhub-noseek 或 localStorage.adhub_noseek='1' 关闭瞬跳；
  // - 可用 #adhub-noskip 或 localStorage.adhub_noskip='1' 关闭贴片自动处理。
  const AD_AUTOSKIP = (() => {
    try {
      if (typeof location !== 'undefined' && String(location.hash || '').indexOf('adhub-noskip') !== -1) return false;
      if (localStorage.getItem('adhub_noskip') === '1') return false;
      return true;
    } catch (_) { return true; }
  })();
  const AD_SEEK_END = (() => {
    try {
      if (typeof location !== 'undefined' && String(location.hash || '').indexOf('adhub-noseek') !== -1) return false;
      if (localStorage.getItem('adhub_noseek') === '1') return false;
      return true;
    } catch (_) { return true; }
  })();
  let adRateOwner = false;
  let adSeekKey = '';
  let adSeekTries = 0;
  function getYtPlayerVideo(container) {
    if (container && typeof container.querySelector === 'function') {
      const inner = container.querySelector('video.video-stream') || container.querySelector('video');
      if (inner) return inner;
    }
    return document.querySelector('video.video-stream') || document.querySelector('video');
  }
  const IS_MOBILE_YT = (() => {
    try {
      const ua = String(navigator.userAgent || '');
      return location.hostname === 'm.youtube.com' || /iPhone|iPad|iPod|Android|Mobile/i.test(ua);
    } catch (_) { return false; }
  })();
  function nativeTouch(el) {
    if (!el || typeof Touch === 'undefined' || typeof TouchEvent === 'undefined') return;
    try {
      const t = new Touch({
        identifier: Date.now(),
        target: el,
        clientX: 12,
        clientY: 34,
        radiusX: 20,
        radiusY: 20,
        rotationAngle: 0,
        force: 1,
      });
      el.dispatchEvent(new TouchEvent('touchstart', {
        bubbles: true, cancelable: true, view: window,
        touches: [t], targetTouches: [t], changedTouches: [t],
      }));
      el.dispatchEvent(new TouchEvent('touchend', {
        bubbles: true, cancelable: true, view: window,
        touches: [], targetTouches: [], changedTouches: [t],
      }));
    } catch (_) {}
  }
  function clickYtSkipButtons() {
    const btns = document.querySelectorAll(
      '.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, .ytm-skip-ad-button, ' +
      '.ytp-ad-skip-button-container button, .ytp-ad-skip-button-slot button, button[id^="skip-button"], ' +
      '.ytp-ad-overlay-close-button, [class*="ytp-ad-skip-button"], [class*="skip-button"], ' +
      'button[aria-label*="跳过"], button[aria-label*="Skip"], .ytp-ad-preview-container, ' +
      '.ytp-ad-action-interstitial, .ytp-ad-image-overlay button'
    );
    for (let i = 0; i < btns.length; i++) {
      const b = btns[i];
      if (!b) continue;
      try { b.click(); } catch (_) {}
      nativeTouch(b);
    }
  }
  function getYtPlayerContainer() {
    return document.querySelector('#movie_player, #shorts-player, .html5-video-player, ytm-player');
  }
  function isYtAdShowing(el) {
    return !!(el && el.classList && (el.classList.contains('ad-showing') || el.classList.contains('ad-interrupting')));
  }
  function findActiveAdContainer() {
    const active = document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting, #shorts-player.ad-showing, #shorts-player.ad-interrupting, .html5-video-player.ad-showing, .html5-video-player.ad-interrupting, ytm-player.ad-showing, ytm-player.ad-interrupting');
    if (active) return active;
    try {
      const any = document.querySelector('.ad-showing, .ad-interrupting');
      if (any && (any.id === 'movie_player' || any.id === 'shorts-player' || any.classList.contains('html5-video-player') || any.tagName === 'YTM-PLAYER' || (typeof any.querySelector === 'function' && any.querySelector('video')))) return any;
    } catch (_) {}
    return null;
  }
  function onAdState(isAd) {
    const container = findActiveAdContainer() || getYtPlayerContainer();
    const video = getYtPlayerVideo(container);
    if (!video) return;
    if (isAd || isYtAdShowing(container)) {
      clickYtSkipButtons();
      // 仅在桌面端静默广告，移动端/Safari 修改 video.muted 易触发 WebKit 暂停或卡流（对齐 youtube-adb 避坑）
      if (!IS_MOBILE_YT && !video.muted) {
        try { video.muted = true; } catch (_) {}
        ytMutedByAd = true;
      }
      ADHUB_STATUS.adSeen = true;
      if (AD_SEEK_END) {
        try {
          const d = video.duration;
          if (Number.isFinite(d) && d > 0.5 && d <= 600 && video.readyState >= 2) {
            video.currentTime = Math.max(0, d - 0.1);
          }
        } catch (_) {}
      }
      return;
    }
    if (ytMutedByAd) ytRestoreSound(video);
  }

  const adObserved = (typeof WeakSet === 'function') ? new WeakSet() : null;
  let adObsFallback = [];
  const AD_TICK_MS = 50;
  let adWatchTimer = 0;
  let adSeekedKey = '';
  let adFastTries = 0;
  let adNoUiSince = 0;

  function adFastTick() {
    const active = findActiveAdContainer();
    if (!active) {
      adSeekedKey = '';
      adFastTries = 0;
      adNoUiSince = 0;
      if (ytMutedByAd) {
        const vDone = getYtPlayerVideo(getYtPlayerContainer());
        if (vDone) ytRestoreSound(vDone);
      }
      return;
    }
    const container = active;
    const isAd = isYtAdShowing(container);
    if (!isAd) {
      adSeekedKey = '';
      adFastTries = 0;
      adNoUiSince = 0;
      if (ytMutedByAd) {
        const vDone = getYtPlayerVideo(container);
        if (vDone) ytRestoreSound(vDone);
      }
      return;
    }
    clickYtSkipButtons();

    const v = getYtPlayerVideo(container);
    if (!v) return;

    // 1. 仅桌面端自动静音广告（移动端改 muted 有 WebKit 断流 Bug，对齐 youtube-adb）
    if (!IS_MOBILE_YT && !v.muted) {
      try { v.muted = true; } catch (_) {}
      ytMutedByAd = true;
    }

    const countdown = document.querySelector('.ytp-ad-preview-text, .ytp-ad-preview-text-modern, .ytp-ad-duration-remaining');
    const skipBtn = document.querySelector('.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, .ytm-skip-ad-button, .ytp-ad-skip-button-container button, button[id^="skip-button"]');
    const adOverlay = document.querySelector('.video-ads.ytp-ad-module .ytp-ad-player-overlay, .ytp-ad-player-overlay-instream-info, .ytp-ad-simple-ad-badge, .ytp-ad-text, .ytp-ad-visit-advertiser-button, .ytp-ad-button-icon');
    if (countdown) ADHUB_STATUS.adPreviewSeen++;
    if (skipBtn) ADHUB_STATUS.adSkipClicked++;
    ADHUB_STATUS.adClassSeen++;
    ADHUB_STATUS.adSeen = true;

    const hasUi = !!(skipBtn || countdown || adOverlay);
    if (hasUi) adNoUiSince = 0;
    else if (!adNoUiSince) adNoUiSince = Date.now();
    const noUiFallback = !hasUi && adNoUiSince > 0 && (Date.now() - adNoUiSince > 500);

    // 2. 对齐 youtube-adb：优先在确认出现贴片 UI 时安全推至片尾；持续 500ms 无 UI 也兜底 seek
    if (AD_SEEK_END && (hasUi || noUiFallback)) {
      const d = v.duration;
      if (Number.isFinite(d) && d > 0.5 && d <= 600 && v.readyState >= 2) {
        const key = String(v.currentSrc || v.src || '') + '|' + Math.round(d);
        if (adSeekedKey !== key) { adSeekedKey = key; adFastTries = 0; }
        else if (adFastTries >= 6 && v.currentTime < 0.5) { adFastTries = 0; }
        if (v.currentTime < d - 0.25 && adFastTries < 6) {
          adFastTries++;
          try { v.currentTime = Math.max(0, d - 0.1); } catch (_) {}
          ADHUB_STATUS.adSeeked++;
        }
      }
    }
  }

  function installAdFastWatcher() {
    if (adWatchTimer || !AD_AUTOSKIP || !IS_YOUTUBE_HOST) return;
    adWatchTimer = setInterval(() => {
      try { if (document.hidden) return; adFastTick(); } catch (_) {}
    }, AD_TICK_MS);
  }
  function installAdSkipObserver() {
    if (!AD_AUTOSKIP || !location.hostname.includes('youtube.com') || typeof MutationObserver === 'undefined') return;
    const players = document.querySelectorAll('#movie_player, #shorts-player, .html5-video-player, ytm-player');
    for (let i = 0; i < players.length; i++) {
      const player = players[i];
      if (!player) continue;
      if (adObserved) {
        if (adObserved.has(player)) continue;
        adObserved.add(player);
      } else {
        if (adObsFallback.indexOf(player) !== -1) continue;
        adObsFallback.push(player);
      }
      try {
        const mo = new MutationObserver(() => {
          onAdState(isYtAdShowing(player) || !!findActiveAdContainer());
        });
        mo.observe(player, { attributes: true, attributeFilter: ['class'] });
      } catch (_) {}
    }
  }

  // 4.12.0：反反广告墙（“使用广告拦截器违反 YouTube 服务条款”）
  //   单纯 remove() 没用：YouTube 会把同一份数据重新挂回来，而且播放器已经被按在
  //   error/暂停态。正确顺序是 ① 关掉弹窗开关 ② 拆节点与遮罩 ③ 把播放恢复。
  function ytKillEnforcement() {
    if (!IS_YOUTUBE_HOST) return;
    const wall = document.querySelector('ytd-enforcement-message-view-model, ytm-enforcement-message-view-model');
    if (!wall) return;

    // ① 关掉开关：拿到 openPopupConfig.supportedPopups 后把这类弹窗置空，
    //    YouTube 后续再收到同一份数据也不会渲染（不关开关删了也会重建）。
    try {
      const cfg = window.yt && window.yt.config_;
      const pops = cfg && cfg.openPopupConfig && cfg.openPopupConfig.supportedPopups;
      if (pops) {
        pops.adBlockMessageViewModel = null;
        pops.adBlockMessagePopupViewModel = null;
        pops.enforcementMessageViewModel = null;
      }
    } catch (_) {}

    // ② 拆节点：只拆墙本身，若外层就是弹窗壳（dialog/overlay）连壳一起拆。
    let node = wall;
    const outer = wall.parentElement;
    const outerTag = outer ? String(outer.tagName || '') : '';
    if (outerTag === 'TP-YT-PAPER-DIALOG' || outerTag === 'TP-YT-IRON-OVERLAY') node = outer;
    try { if (node && node.parentNode) node.parentNode.removeChild(node); } catch (_) {}
    const backdrops = document.querySelectorAll('tp-yt-iron-overlay-backdrop.showing, tp-yt-iron-overlay-backdrop.opened');
    for (let i = 0; i < backdrops.length; i++) {
      try { if (backdrops[i].parentNode) backdrops[i].parentNode.removeChild(backdrops[i]); } catch (_) {}
    }

    // ③ 恢复播放：只在拆墙的这一刻做，且要求视频已缓冲好，不抢用户自己的暂停。
    const video = document.querySelector('video');
    if (video && video.paused && video.readyState >= 2) {
      try { const pr = video.play(); if (pr && pr.catch) pr.catch(() => {}); } catch (_) {}
    }
    ADHUB_STATUS.ytEnfKilled++;
  }

  function handleYouTubeAd() {
    if (!location.hostname.includes('youtube.com')) return;

    const player = findActiveAdContainer() || getYtPlayerContainer();
    const isAd = isYtAdShowing(player) || !!findActiveAdContainer();

    // 1. 原生跳过按钮
    const skipBtn = document.querySelector('.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, .ytm-skip-ad-button, .ytp-ad-skip-button-container button, .ytp-ad-skip-button-slot button, button[id^="skip-button"]');
    if (skipBtn && skipBtn.offsetParent !== null) {
      try { skipBtn.click(); } catch (_) {}
    }

    const video = getYtPlayerVideo(player);

    // 4.9.1：贴片秒跳（默认开）。扩展有 webRequest、能提前拦请求；
    // 用户脚本只能看见 DOM，那就把「广告真的在播」这一步做到足够快：
    // 静音 + 直接把 currentTime 拖到片尾 + 有跳过按钮就点。
    // 不做自动起播、不动 playbackRate，避免碰 iOS 的媒体手势规则。
    if (AD_AUTOSKIP) onAdState(isAd);

    // 2. 贴片处理统一由 adFastTick (50ms) 与 MutationObserver(onAdState) 执行，避免 800ms 循环重复硬写 currentTime
    if (isAd) {
      return;
    }

    if (!video) return;

    // 3. 正片：若之前静音过贴片，按安全手势恢复声音（绝不强改 playbackRate，也不强行自动起播抢占状态机）
    if (video && ytMutedByAd) ytRestoreSound(video);

    // 4. 清除反广告弹窗与页面广告 DOM 节点
    ytKillEnforcement();
    cleanYouTubeDomAds();

  }

  // 用户手势暂停 → 立刻停止自动起播，避免“暂停后又被播回去”
  if (typeof document !== 'undefined') {
    document.addEventListener('pause', (e) => {
      const t = e.target;
      if (!t || t.tagName !== 'VIDEO') return;
      let active = false;
      try { active = !!(navigator.userActivation && navigator.userActivation.isActive); } catch (_) {}
      if (active) {
        ytUserPausedAt = Date.now();
        ytAutoPlayUntil = 0;
      }
    }, true);
    document.addEventListener('playing', (e) => {
      const t = e.target;
      if (t && t.tagName === 'VIDEO') ytAutoPlayUntil = 0;
    }, true);
    // 用户点击页面任意位置时，如果因自动起播曾被设为静音，立刻恢复声音
    document.addEventListener('click', () => {
      if (ytMutedByAd) {
        const v = document.querySelector('video');
        if (v && v.muted) {
          try { v.muted = false; } catch (_) {}
          ytMutedByAd = false;
        }
      }
    }, { capture: true, passive: true });
  }

  // =========================================================================
  // 4. 通用播放器清洗 (DPlayer / 网页视频贴片)
  // =========================================================================
  function cleanGenericVideoAds() {
    // 4.7.1：YouTube 有自己的路由与播放器生命周期，不做通用清洗（含 body.fixbody 这类状态类）
    if (location.hostname.includes('youtube.com')) return;
    document.querySelectorAll('.dplayer[config]').forEach((dp) => {
      try {
        const raw = dp.getAttribute('config');
        if (raw && (raw.includes('pre_ads') || raw.includes('post_ads') || raw.includes('"ad"'))) {
          const cfg = JSON.parse(raw);
          if (Array.isArray(cfg.pre_ads)) cfg.pre_ads = [];
          if (Array.isArray(cfg.post_ads)) cfg.post_ads = [];
          if (cfg.ad) delete cfg.ad;
          dp.setAttribute('config', JSON.stringify(cfg));
        }
      } catch (_) {}
    });

    document.querySelectorAll('.dplayer-ad, .dplayer-ads, .dplayer-notice, .ads_image, .ads_text').forEach((el) => {
      try { el.remove(); } catch (_) {}
    });

    const gate = document.getElementById('age-gate');
    if (gate) {
      try {
        const now = new Date();
        const d = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
        localStorage.setItem('hlw_age_verify_date', d);
      } catch (_) {}
      gate.remove();
    }
    if (document.body && document.body.classList.contains('fixbody')) {
      document.body.classList.remove('fixbody');
    }
  }

  // 说明：恶意外链弹窗已在 1.5 节统一用「广告域名黑名单」处理，
  // 旧版的 sponsored|token=|affiliate 宽泛匹配会误杀正常弹窗，已删除。

  // =========================================================================
  // 5. 定时平稳巡检 (200ms)
  // =========================================================================
  // 诊断浮层：只在 URL 带 #adhub-diag 时显示，避免平时遮挡页面。
  // 用法：在 YouTube 播放页地址末尾加 #adhub-diag，左下角会显示各钩子命中次数。
  let diagOn =
    (typeof location.hash === 'string' && location.hash.indexOf('adhub-diag') !== -1) ||
    (typeof location.search === 'string' && location.search.indexOf('adhub-diag') !== -1);
  // 4.9.4：零操作自证。进 YouTube 自动亮 8 秒角标（每页一次），不用敲 hash：
  //   看不到角标 = 脚本根本没注入；角标里 pruned 0 = 注入了但没赶上首屏。
  if (!diagOn && location.hostname.indexOf('youtube.com') !== -1) {
    diagOn = true;
    setTimeout(() => {
      diagOn = false;
      const old = document.getElementById('adhub-diag');
      if (old && old.parentNode) old.parentNode.removeChild(old);
    }, 8000);
  }
  function renderDiag() {
    if (!diagOn || !document.documentElement) return;
    let el = document.getElementById('adhub-diag');
    if (!el) {
      el = document.createElement('div');
      el.id = 'adhub-diag';
      el.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;max-width:92vw;padding:8px 10px;border-radius:8px;background:rgba(0,0,0,.82);color:#0f0;font:11px/1.45 -apple-system,monospace;white-space:pre-wrap;pointer-events:none;';
      (document.body || document.documentElement).appendChild(el);
    }
    const jsonPatched = JSON.parse.toString().indexOf('[native code]') === -1;
    el.textContent = `AdBlockHub ${ADHUB_STATUS.version} (${isPlayerRawMode() ? 'play-first' : 'strict'})\n` +
      `ytplayer: ${ADHUB_STATUS.ytPlayerHooked ? 'clean' : 'no'} / pruned ${ADHUB_STATUS.ytPlayerPruned} / retro ${ADHUB_STATUS.retroPruned}\n` +
      `initial: ${ADHUB_STATUS.initialPruned}  json: ${ADHUB_STATUS.jsonPruned}  response: ${ADHUB_STATUS.responsePruned}\n` +
      `JSON.parse: ${jsonPatched ? 'patched' : 'native'}  adskip: ${AD_AUTOSKIP ? 'seek-only' : 'off'}`;
  }

  // 4.7.3：主循环降耗。原来这个 200ms 定时器在 YouTube 上每秒做 3 次全文档扇描：
  //        `#movie_player, .html5-video-player, ytm-player` / `video` / `ytd-enforcement-message-view-model`，
  //        长播放页（几万个节点）上这就是主线程的主要开销，老机型会表现成“点播放转圈 / 掉帧”。
  //        现在：1) 后台标签页直接不干活；2) YouTube 上的重扇描降到 ~800ms；
  //        CSS 与诊断浮层仍是 200ms（都是幂等轻量操作）。
  let lastHeavyTick = 0;
  const IS_YOUTUBE_HOST = location.hostname.includes('youtube.com');

  // 4.19.0 播放守卫：仅在 /watch 播放页且可见播放器真正出现 ytp-error + video.error 时撤下样式；
  // 绝不在首页/搜索/SPA 切页因隐藏 #movie_player rects===0 而误拔广告 CSS。
  let guardHits = 0;
  function playbackGuard() {
    if (adCssPulled || !IS_YOUTUBE_HOST) return;
    try {
      if (!location.pathname.startsWith('/watch')) { guardHits = 0; return; }
      const watchFlexy = document.querySelector('ytd-watch-flexy');
      if (watchFlexy && (watchFlexy.hasAttribute('hidden') || watchFlexy.hasAttribute('miniplayer'))) {
        guardHits = 0;
        return;
      }
      const pl = document.getElementById('movie_player');
      const v = document.querySelector('video');
      const err = !!(pl && pl.classList && pl.classList.contains('ytp-error') && v && v.error);
      if (err) {
        if (++guardHits < 3) return;
        adCssPulled = true;
        ADHUB_STATUS.cssPulled = 1;
        const st = document.getElementById('adblock-hub-style');
        if (st && st.parentNode) st.parentNode.removeChild(st);
        noteError('playback-guard', new Error('ad css pulled'));
      } else {
        guardHits = 0;
      }
    } catch (_) {}
  }
  const BOOT_TS = Date.now();
  let beacon1 = 0, beacon2 = 0;

  // 4.10.0 可远程读的“插件日志”：把版本与命中数编码进**主机名**。
  //   ① 不放 query：当前 MITM 关闭，Surge 只记 SNI/主机名，不记路径；
  //   ② 不用 GM.setValue：那需要 @grant，会把脚本踢出页面世界，
  //      反而摸不到页面自己的 window.ytplayer，等于把整张方案废掉；
  //   ③ 用 nip.io 通配域名解析到 TEST-NET 地址，握手不会成功，
  //      但 Client Hello 里的 SNI 已经是我们要的整段数据。
  function sendBeacon(stage) {
    // 4.18.0：默认关闭诊断信标，避免每次看视频都在 Surge 留下 nip.io 连接超时错误日志；
    // 调试需要时在 URL 加 #adhub-beacon 开启。
    let beaconOn = false;
    try { if (String(location.hash || '').indexOf('adhub-beacon') !== -1) beaconOn = true; } catch (_) {}
    if (!beaconOn) return;
    // vis：只算“真的在屏幕上占位”的元素。被 CSS 隐掉的 rects 为 0，不会计入，
    // 所以 d/c/m/o 就是用户眼前还看得见的广告位数。
    const vis = (sel) => {
      try {
        const els = document.querySelectorAll(sel);
        let n = 0;
        for (let i = 0; i < els.length && n < 9; i++) {
          if (els[i].getClientRects().length) n++;
        }
        return n;
      } catch (_) { return 0; }
    };
    let kind = 0;
    try {
      const pth = location.pathname;
      kind = pth.indexOf('/watch') === 0 ? 1 : (pth.indexOf('/shorts') === 0 ? 2 : 3);
    } catch (_) {}
    try {
      const tag = [
        'v' + String(ADHUB_STATUS.version).replace(/\./g, '-'),
        's' + stage,
        'h' + (ADHUB_STATUS.ytPlayerHooked ? 1 : 0),
        'p' + Math.min(ADHUB_STATUS.ytPlayerPruned, 9),
        'a' + (ADHUB_STATUS.adSeen ? 1 : 0),
        'e' + Math.min(ADHUB_STATUS.ytEnfKilled, 9),
        'f' + (adhubSafeMode() ? 1 : 0),
        'j' + Math.min(ADHUB_STATUS.responseParsed, 9),
        'q' + Math.min(ADHUB_STATUS.responsePruned, 9),
        'n' + Math.min(ADHUB_STATUS.jsonPruned, 9),
        'o' + vis('.ytp-ad-overlay-slot, .ytp-ad-overlay-container, .ytp-ad-image-overlay, .ytp-ad-text-overlay'),
        'd' + vis('ytd-ad-slot-renderer, ytd-display-ad-renderer, ytd-in-feed-ad-layout-renderer, ytd-promoted-video-renderer'),
        'c' + vis('#player-ads, ytd-companion-slot-renderer, ytd-action-companion-ad-renderer'),
        'm' + vis('ytd-mealbar-promo-renderer, ytd-statement-banner-renderer'),
        'w' + kind,
        'y' + Math.min(ADHUB_STATUS.adSkipClicked, 9),
        'z' + Math.min(ADHUB_STATUS.adPreviewSeen, 9),
        'k' + Math.min(ADHUB_STATUS.adClassSeen, 9),
        'x' + Math.min(ADHUB_STATUS.adSeeked, 9)
      ].join('-');
      const ac = new AbortController();
      const timer = setTimeout(() => { try { ac.abort(); } catch (_) {} }, 2500);
      fetch('https://' + tag + '.1.192.0.2.1.nip.io/', {
        mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: ac.signal
      }).catch(() => {}).finally(() => clearTimeout(timer));
    } catch (_) {}
  }
  setInterval(() => {
    if (document.hidden) return;
    applyAdCSS();
    renderDiag();
    const now = Date.now();
    if (IS_YOUTUBE_HOST) {
      installAdFastWatcher();
      const age = now - BOOT_TS;
      if (!ADHUB_STATUS.adSeen && age < 120000) {
        try {
          if (document.querySelector('#movie_player.ad-showing, .html5-video-player.ad-showing')) {
            ADHUB_STATUS.adSeen = 1;
          }
        } catch (_) {}
      }
      if (!beacon1 && age > 8000) { beacon1 = 1; sendBeacon(1); }
      if (!beacon2 && age > 25000) { beacon2 = 1; sendBeacon(2); }
    }
    if (!IS_YOUTUBE_HOST || now - lastHeavyTick >= 800) {
      lastHeavyTick = now;
      installAdSkipObserver();
      handleYouTubeAd();
      cleanGenericVideoAds();
      playbackGuard();
    }
  }, 200);

  // 4.10.2：SPA 换视频时广告是在导航之后才下发的，脚本启动后 8s/25s 的采样
  //   根本盖不住这一段——这也是“首屏干净、点下一个视频又有贴片”的原因。
  //   所以在「导航完成 + 10 秒」再报一次，并带上三个数据钩子的命中数：
  //   j=Response.json 走过几次 / q=删过几次 / n=JSON.parse 删过几次。
  //   若 a=1 但 j=q=n=0，就证明贴片数据根本没经过这三个钩子（SSAI 或第四条路）。
  try {
    let navBeaconTimer = 0;
    document.addEventListener('yt-navigate-finish', () => {
      try {
        clearTimeout(navBeaconTimer);
        navBeaconTimer = setTimeout(() => {
          try { sendBeacon(3); } catch (_) {}
          ADHUB_STATUS.adSeen = 0;
        }, 10000);
      } catch (_) {}
    }, true);
  } catch (_) {}

  // 6.1 诊断入口（只读）：
  //   window.__LOCALDNS_ADBLOCK_STATUS__  —— 父核标准化诊断（推荐，给 LocalDNS 核验用）
  //   window.__adblockHub                 —— 旧名称，保留兼容
  //
  // 判读指南：
  //   injectedAt 为空          -> 脚本根本没注入（站点权限/扩展未开）
  //   jsonParsed/responseParsed 全为 0 -> 页面没走这些 API（或注入太晚）
  //   jsonPruned/responsePruned/initialPruned 全为 0 但确实有广告
  //                                  -> 广告不在这些数据路径上（或键名已变）
  //   lastDeletedKeys 为空但计数 > 0 -> 深度超过 16 或键在更深层
  const readOnlyStatus = () => {
    // 返回浅拷贝，避免外部污染内部状态
    const snap = {
      version: ADHUB_STATUS.version,
      injectedAt: ADHUB_STATUS.injectedAt,
      hostname: ADHUB_STATUS.hostname || location.hostname,
      isYouTube: location.hostname.includes('youtube.com'),
      hooks: {
        ytPlayerHooked: ADHUB_STATUS.ytPlayerHooked,
        jsonPatched: (() => {
          try { return JSON.parse.toString().indexOf('[native code]') === -1; } catch (_) { return null; }
        })(),
      },
      counts: {
        jsonParsed: ADHUB_STATUS.jsonParsed,
        jsonPruned: ADHUB_STATUS.jsonPruned,
        responseParsed: ADHUB_STATUS.responseParsed,
        responsePruned: ADHUB_STATUS.responsePruned,
        xhrPruned: ADHUB_STATUS.xhrPruned,
        textPruned: ADHUB_STATUS.textPruned,
        initialPruned: ADHUB_STATUS.initialPruned,
        ytPlayerPruned: ADHUB_STATUS.ytPlayerPruned,
        bootstrapPruned: ADHUB_STATUS.bootstrapPruned,
      },
      last: {
        matchedUrl: ADHUB_STATUS.lastMatchedUrl,
        deletedKeys: ADHUB_STATUS.lastDeletedKeys.slice(),
        pruneAt: ADHUB_STATUS.lastPruneAt,
        error: ADHUB_STATUS.lastError,
        errorAt: ADHUB_STATUS.lastErrorAt,
      },
      // 受保护播放字段硬护标：任何非 0 值都意味着清洗碰到了播放必需数据。
      playbackGuardViolations: ADHUB_STATUS.playbackGuardViolations,
      protectedKeys: PROTECTED_KEYS.slice(),
      totalPruned:
        ADHUB_STATUS.jsonPruned +
        ADHUB_STATUS.responsePruned +
        ADHUB_STATUS.xhrPruned +
        ADHUB_STATUS.textPruned +
        ADHUB_STATUS.initialPruned +
        ADHUB_STATUS.ytPlayerPruned +
        ADHUB_STATUS.bootstrapPruned,
    };
    return snap;
  };

  try {
    Object.defineProperty(window, '__LOCALDNS_ADBLOCK_STATUS__', {
      configurable: true,
      enumerable: false,
      get: readOnlyStatus,
    });
  } catch (_) {}

  try {
    Object.defineProperty(window, '__adblockHub', {
      configurable: true,
      get: () => ADHUB_STATUS
    });
  } catch (_) {}

  // 6.5 原生 MAIN world 注入下不再需要 Content Script -> Page World 的 DOM <script nonce> 桥接；
  //     所有页面主世界钩子已在脚本顶部同步安装，避免重复挂钩子或触发 Trusted Types 报错。

  // 6. YouTube SPA 路由切换极速起播监听
  if (typeof window !== 'undefined') {
    ['yt-navigate-finish', 'spfdone', 'popstate'].forEach((evt) => {
      window.addEventListener(evt, () => {
        setTimeout(handleYouTubeAd, 50);
        setTimeout(handleYouTubeAd, 300);
      });
    });
  }

})();
