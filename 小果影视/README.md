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

### v1.0.1
- **多线路并发探活自动回退与手动切换**：播放前自动批量探测 `media.variants` 中真正可播的线路并跳过失效 CDN，支持在播放页工具栏「更多 › 线路」或错误页「换下一线路」随时切线；
- **豆瓣封面防盗链本地代理**：本地回环代理新增受随机 Token 与 SSRF 白名单保护的 `/img` 路由，为 `*.doubanio.com` 封面自动注入 `Referer` 并缓存，解决爱看机器人等源海报刷新不出问题；
- **站源兼容性修复**：保留响应头 `Set-Cookie` 原始大小写数组并正确拆分多条 Cookie（修复剧果凭证解析）；修正 `fc`/`fd` 前缀 CDN 域名被误判为内网 IPv6 的问题。

