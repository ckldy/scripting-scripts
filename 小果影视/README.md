# 小果影视 (Scripting 版)

基于开源项目 [Xanerix/guoapp](https://github.com/Xanerix/guoapp) 进行全面安全审计与架构重构后移植到 **Scripting (iOS / iPadOS)** 的多站源模块化影视浏览与播放器。

## 核心特性

- **原生内置 4K 硬件解码播放器**：
  - 基于 Scripting `VideoPlaybackController` + `VideoPlaybackPlayer`，默认启用 `native + hardware`（VideoToolbox 硬件加速），支持 4K HEVC / H.264 硬解与自动回退机制；
  - 集成 `SharedAudioSession` 音频会话管理、横竖屏自适应旋转、手势控制、倍速（0.75x–2.0x）、画中画（PiP）、弹幕同步加载与自动连播下一集，并实时展示分辨率、编码及硬件加速状态。
- **窗口自适应与等高封面网格**：
  - 发现页与搜索页采用 `GridItem.adaptive` 自适应列布局与统一 `3:4` 圆角裁剪封面卡片，支持 iPhone 竖屏/横屏、iPad 分屏及任意窗口宽度自动重排且行列严格对齐；
  - 支持成人/限制级站源封面自动模糊保护。
- **模块化 JS 站源生态兼容**：
  - 内置纯 JS AST 同步转异步引擎（`acorn`），自动将标准 `guoapp` 同步 CommonJS 模块转换为支持 `async/await` 的等价脚本；
  - 完整实现 `host` 加密与网络运行时（MD5/SHA256/SHA512、AES-CBC/GCM、HKDF-SHA256、NIST P-256 ECDH、gzip/gunzip、HTML 解析、`preserveIntegers`）；
  - 支持从 `guoapp-modules/index` 在线商店安装（SHA-256 校验）、本地 `.zip` 导入（`Archive.extractZip` 限制解压大小与条目）以及 HTTPS 远程地址安装，内置离线 `jsexample` 演示模块。
- **追剧、记录与云同步**：
  - 支持追剧收藏与批量检查更新、按「今天 / 昨天 / 更早」分组的观看记录与续播进度记忆、WebDAV 云同步与本地 JSON 备份导出/恢复。
- **安全审计加固**：
  - 修复原版 `fetchPlaylist` 与重定向 SSRF 风险：对初始请求、每一跳重定向及 M3U8 重写 URI 统一拦截内网/回环地址并校验 `hosts` 白名单；
  - 本地播放代理仅绑定 `127.0.0.1` 回环端口并使用随机 Session Token；
  - 禁用证书校验绕过（无 `InsecureSkipVerify`），远程导入强制 HTTPS，WebDAV 密码隔离保存于系统 **Keychain**。

## 更新日志

### v1.0.10（同步上游 `coverDecrypt` 封面解密能力）
- **模块声明式封面解密**（对齐上游 `#348`）：`api: 2` 模块声明 `coverDecrypt` 能力后可导出 `coverDecrypt(address)`，按封面地址返回单条或最多 4 条解密规则；支持 `aes-cbc`（16/24/32 字节 hex key + 16 字节 hex iv，`padding` 为 `pkcs7`/`none`，兼容可选 `Salted__` 头）、`aes-ecb`、多字节 `xor`（可 `limit` 限制加密字节数）与单字节 `text-xor`（默认前 4096 字节，解密 data URI 文本）；
- **严格校验与安全回退**：规则类型、key/iv 长度、padding、limit 均校验，任意非法规则整组丢弃；未命中时仍回退 v1.0.9 的内置启发式（AES-CBC 固定密钥、XOR-18 data URI、`2019ysapp7527`、单字节 XOR），因此**未声明该能力的旧模块行为完全不变**；
- **适配 Scripting crypto**：AES-ECB 需传零长度 IV（运行时拒绝 `null`），并对每条规则独立 try/catch，单条异常不影响整张封面与后续回退。

### v1.0.9（站源失效诊断）
- **重定向失败提示可读化**：当模块请求被跳转到清单未声明的站外域名时，不再笼统报「模块清单未声明访问域名」，而是提示「模块「X」请求被站外跳转拦截：域名（站点可能已更换域名或存在广告劫持）」；安全策略不变，仍拒绝跟随外域；
- **典型场景**：站点过期/被停放后，年龄门或内容页 302 到广告联盟（如 `go.mavrtracktor.com`），旧文案会让人误以为是应用限制，新文案直接指向站点侧问题。

### v1.0.8（追剧多季聚合 · 无痕浏览 · 弹幕设置）
- **追剧多季聚合**（对齐上游 `#319`）：同源同系列的分季条目自动合并为一张卡片，封面右上角显示「在看 S3 · 共 5 季」；卡片标题优先选最近观看的一季；新增「清除整系列更新」与「取消整系列追剧」滑动操作；分季目录在检查更新时自动采集并按季号排序去重（最多 200 季）；
- **无痕浏览**（对齐上游 `#311`）：设置 › 外观与隐私 新增「无痕浏览」（关闭 / 仅限制级站源 / 全部站源），命中时不写入观看记录与搜索历史、也不清除追剧更新标记；发现页顶部实时提示当前站源是否在拦截范围；
- **弹幕设置**（对齐上游 `#338`）：播放器「更多」菜单新增「弹幕设置」入口，选集弹层内可用分段控件在「选集 / 弹幕」间切换；支持不透明度（25%–100%）、滚动速度（0.5x–2x）、显示区域（25%–100%）、屏蔽词（逗号/空格分隔）与默认开启弹幕；设置 › 播放设置同步提供同一组控件，修改即时生效并持久化。

### v1.0.7（跟进上游 `Xanerix/guoapp` `v2.0.7+119` 后续 `38` 个提交）
- **模块接口 v2 与双档动态域名**（上游 `ed104a3d`）：支持 `api: 1/2` 双版本模块，`dynamicHosts` 提供 `discovered`（导航页发现背书）与 `script`（脚本注册）两种模式；新增 `host.setDynamicHosts / dynamicHosts / discoveredHosts`（仅 `api >= 2` 可见），动态域名强制公网域名、禁止 IP / 保留后缀 / 非标准端口 / 内嵌凭据，并按 `max`（默认 4、上限 8）与 `includeSubdomains` 生效；
- **动态域名持久化与展示**：已注册动态域名按策略指纹写入 `modules/.dynamic-hosts/<id>.json`（清单策略变更自动失效、卸载同步清理），模块页展示权限声明、安全警示与当前生效域名；
- **全版本重定向逐跳校验加固**：`host.fetch / fetchText / resolveRedirects` 统一校验请求与每一跳重定向（静态 `hosts` 或已激活动态域名），跨站重定向自动剥离 `Authorization / Cookie / Proxy-Authorization / X-Preview-Token`，未开启 `followRedirects` 时仅允许同站跳转；
- **`noRedirect` 与动态域名导航发现**（仅 `api >= 2`）：`host.fetch({ noRedirect: true })` 可将 3xx 原样返回；`discovered` 模式自动从 `Location`、最终地址与文本/JSON/JS/XML 响应体中收集公网候选域名；
- **在线商店 api v2 兼容与镜像竞速**（上游 `ed104a3d` / `528ae30a`）：索引同时接受 `api: 1/2`，同模块多条目按接口版本高优先、语义版本新优先去重；镜像改为「首镜像先发 + 250ms 阶梯追加」竞速，首个成功即返回（实测 `泰圈 taiquan` api:2 安装 / 浏览 / 详情 / 取流全链路通过）；
- **追剧主动刷新与分季提醒**（上游 `317e6974` / `13df39d8`）：追剧页新增原生下拉刷新与按站源筛选的「查更新」，检查时穿透模块自建的 `detail/seasons/book` 缓存；首次建立分季基线不误报，后续新增季标红提示；
- **WebDAV 跨主机 302 与 gzip 修复**（上游 `bec3088e`）：同步下载支持 Alist 等网盘网关的跨主机 302（读请求最多 5 跳、跨主机剥离 `Authorization / If-None-Match`），写请求禁止跨主机跳转；WebDAV 与媒体代理统一发送 `Accept-Encoding: identity`，避免压缩头透传导致解析失败；
- **剧集下架提示**（上游 `261c817b`）：模块抛出 `sourceUnavailable` 时详情页提示「剧集已下架或不存在」并隐藏无效重试；
- **播放列表重写缓存**（上游 `528ae30a`）：本地代理按 `过滤 HLS 插播广告` 开关状态缓存重写结果，同一会话不重复解析；最近搜索上限由 15 条提升至 100 条。

### v1.0.6
- **版本同步与打包发布**：对齐当前运行环境实测校验结果，更新发布包 `dist/小果影视.zip` 与版本元数据至 `1.0.6`（配合站源仓库最新模块如野果 `v1.0.2` 与免费专区兼容使用）。

### v1.0.5（跟进上游 `Xanerix/guoapp` `v2.0.6+118` ~ `v2.0.7+119`）
- **HLS 插播广告过滤**：移植上游 `FilterHLSAds` 算法（#312），在播放列表重写阶段自动剥离基于 `#EXT-X-DISCONTINUITY` 的片头外域广告与片中插播广告分片并正确恢复主片加密密钥/MAP；设置 › 播放设置新增「过滤 HLS 插播广告」开关（默认开启）；
- **播放进度防异常归零保护**：对齐上游 #312，防止 HLS 分片切换或缓冲瞬态将真实进度异常覆盖回 0 秒，同时保留主动回拖进度条的支持；
- **单字节 XOR 加密封面解密**：`streamProxy` 封面解码新增首字节为密钥的单字节 XOR 分支（#325，优先级在固定 AES/XOR 密钥之后）；同时补齐 HLS 播放列表 403 去 Referer 自动重试；
- **站源宿主能力扩展**：`host.fetch` 响应体新增最终地址 `url` 字段；新增并发重定向解析接口 `host.resolveRedirects(urls)`（最多 512 条、8 并发 `HEAD`、同主机最多 5 跳、跨主机校验后立即返回目标地址不穿透外域）并同步接入 `asyncifier`。

### v1.0.4
- **根治详情页偶发白屏**：将 `ExploreView` 与 `SearchView` 的详情跳转由 `LazyVGrid` 内嵌 `<NavigationLink destination={...}>` 替换为 `ScrollView` 上单一稳定的受控 `navigationDestination`，彻底避免懒加载网格回收或重渲染时丢失目标视图导致的白屏；
- **诊断日志订阅隔离**：`appStore` 拆分独立的 `subscribeDiagnostics()`（仅 `SettingsView` 监听），封面报错或代理警告不再触发发现页、追剧页、历史页整页重渲染；
- **详情页封面与分集加固**：`DetailView` 封面补齐 `resizable`、`aspectRatio(fill)`、`clipped` 与加载占位图，分集列表改用 `${absIdx}_${ch.id}` 防止重键冲突；
- **高清加密封面兼容提升**：`streamProxy` 封面代理上限提升至 `8 MB`（内存缓存保留 `≤ 2 MB` 条目以控内存）、上游超时升至 `20s`，并补充 `qnlycc.cn`、`lkkwip.cn` 加密图床域名（修复黄果 AI / 黄果旧版等高分辨率加密封面加载失败）。

### v1.0.3
- **播放器退出进度保存与重试缓存修复**：修复切集/自动连播后关闭播放器时因旧闭包捕获导致将进度写回初始集的 Bug；普通「重试」自动清空过期选线缓存并重新向站源取流；
- **全页面异步竞态防护**：`ExploreView`、`DetailView`、`SearchView` 统一接入请求序号，防止快速切源/切分类/搜索联想词晚归覆盖当前界面，搜索页明确区分「未搜索」与「无结果」；
- **模块启用状态实时同步**：`moduleManager` 启用/停用/安装/卸载变更即时通知 `appStore`，并在当前站源被停用或卸载时自动回退可用模块；
- **`hostBridge` & `streamProxy` 深度加固**：跨域重定向逐跳动态匹配 CF 会话与最终 `preferredSite`；`parseHtml` 补充 HTML 实体解码与 `<script>`/`<style>` 原始内容隔离；媒体/封面代理支持 `.hls` 识别并在遇 CF 拦截时主动清除失效凭证；
- **WebDAV 自动同步与超时/重定向安全**：设置页补齐「追剧/记录变更自动上传」开关，WebDAV 请求增加 20 秒超时与同源认证保护重定向；清理项目残留空目录。

### v1.0.2
- **Cloudflare Turnstile 验证与 HTTP/2 重定向修复**：内置原生模态验证页（`CfVerifyView`）自动采集与持久化 `cf_clearance`、UA 并拦截广告干扰脚本；`hostBridge`、`streamProxy` 与 `PlayerView` 统一改为安全手动逐跳重定向跟随，彻底解决 HTTP/2 301/302 跳转导致的「网络连接已中断。」；
- **大体积 MP4 真流式代理与 403/405 探测回退**：媒体代理改用 `upstream.body.getReader()` 实时流式透传，消除缓冲挂起与跨站 Cookie 泄漏；直链探活在 `HEAD` 被拒时自动回退 `Range: bytes=0-1` 探测；
- **三合一加密封面本地解码与 AST 精准异步化**：`streamProxy` 移植 AES-128-CBC / XOR-18 / `2019ysapp7527` 加密封面解码（修复野果等加密图源海报加载）；`asyncifier` 仅对真正导出的入口函数异步化，避免误伤内部同名同步辅助函数；
- **站源账号登录与滑块拼图验证**：新增 `AccountLoginView`（支持一键游客注册登录与账号密码登录 + WebView 指针轨迹滑块拼图验证），在「站源模块」页与播放器 `loginRequired` 错误页均提供「去登录 / 账号登录」入口并支持登录后自动重播（修复青空次元播放）；
- **相对路径 URL 解析对齐**：`host.parseUrl` 对相对路径与 `//` 协议相对路径对齐 Go `url.Parse` 行为返回 `scheme: ""`。

### v1.0.1
- **多线路并发探活自动回退与手动切换**：播放前自动批量探测 `media.variants` 中真正可播的线路并跳过失效 CDN，支持在播放页工具栏「更多 › 线路」或错误页「换下一线路」随时切线；
- **豆瓣封面防盗链本地代理**：本地回环代理新增受随机 Token 与 SSRF 白名单保护的 `/img` 路由，为 `*.doubanio.com` 封面自动注入 `Referer` 并缓存，解决爱看机器人等源海报刷新不出问题；
- **站源兼容性修复**：保留响应头 `Set-Cookie` 原始大小写数组并正确拆分多条 Cookie（修复剧果凭证解析）；修正 `fc`/`fd` 前缀 CDN 域名被误判为内网 IPv6 的问题。

