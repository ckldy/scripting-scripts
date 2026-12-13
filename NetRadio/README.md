# NetRadio（网络收音机）- Scripting 脚本版

基于 **[net-redio](https://github.com/yichuancq/net-redio)** 开源项目深度移植与适配的 iOS Scripting 原生网络收音机。

> **移植 / 维护**：[vcncv](https://github.com/ckldy) ｜ **原始项目**：[yichuancq/net-redio](https://github.com/yichuancq/net-redio)

---

## 致谢声明与原始仓库

- **原始项目仓库**：[https://github.com/yichuancq/net-redio](https://github.com/yichuancq/net-redio)
- **原始项目作者**：[yichuancq](https://github.com/yichuancq)
- **Scripting 移植与增强**：[vcncv](https://github.com/ckldy)
- **开源许可证**：遵循开源协议

**特别鸣谢**：
衷心感谢原作者 **yichuancq** 开发并开源的 **NetRadio（net-redio）** 项目！
原仓库设计了极具质感的黑胶唱机拟真动效、复古金属唱臂交互、矩阵式跳动示波器、多主题自适应色板，并悉心整理了全球各大洲数百家优质流媒体广播电台（涵盖 SomaFM、广播流、古典、爵士、电子等丰富品类）。

- 电台目录同步来源：[radiocast.co](https://radiocast.co)（作者 [prateekkeshari](https://prateekkeshari.com)）
- 底层电台数据库：[radio-browser.info](https://www.radio-browser.info)（开源社区共建）

在将其转换为 Scripting 脚本的过程中，我们完整保留了原项目的全部精致 UI、动效与功能 Tab，同时针对 iOS 移动端生态进行了深度原生增强，将其升级为一款体验丝滑、原生级后台保活的随身网络收音机。

---

## 核心特性

### 1. 完整保留原项目所有精致界面与交互
- **黑胶唱机舞台**：拟真黑胶唱片旋转动画、高光反射与沟槽纹理；可自定义 5 种唱片底色（黑、白、蓝、红、黄）与 3 档旋转速度（33⅓ RPM、慢速、快速）；复古金属机械唱臂随着播放/暂停平滑抬起与下落。
- **矩阵式电平示波器**：底部播放条内置 11 列 × 8 行动态跳动电平指示器（绿/黄/红三色阶梯），随音乐播放律动，静音时自适应压低。
- **丰富的主题调色盘**：内置 36 种设计师精选强调色色板，结合 Dark / Light 深浅双色主题，按钮高亮、边框、卡片阴影动态自适应。
- **全功能导航与分类**：
  - **所有电台**：按热度排序浏览全球电台。
  - **大洲与国家折叠列表**：亚洲、欧洲、北美、南美、大洋洲、非洲等按国家精准分类筛选。
  - **实时搜索**：支持电台名称、流派、国家、DJ、描述及正在播放曲目关键词毫秒级搜索。
  - **星标收藏夹**：一键收藏喜爱电台，带未读角标与独立展示视图。
  - **收听历史记录**：自动按时间线记录最近收听电台，支持一键回放与单独/批量清除。
  - **偏好设置与关于**：所有设置与开关（示波器显隐、唱臂显隐、配色、转速）均本地持久化保存。

### 2. iOS 原生音频引擎增强（Scripting Native Integration）
- **原生 `AVPlayer` 核心**：不再受限于浏览器后台音频休眠限制，直接调用 iOS 原生音视频管线播放 MP3、AAC 与 HLS 直链，低功耗、高保真。
- **后台常驻播放（`SharedAudioSession`）**：配置 `playback` 音频会话并激活，配合 `Script.minimize()` 最小化保活，锁屏或切换 App 后广播流依旧稳定不断流。
- **锁屏与控制中心控制（`MediaPlayer` / `NowPlayingInfo`）**：
  - 锁屏界面和 Dynamic Island / 灵动岛完整显示当前电台名称、简介与流派；
  - 标识 `isLiveStream: true`，完美适配电台无时长直播态；
  - 支持系统锁屏、控制中心与蓝牙耳机线控的播放、暂停与切台。
- **双向通信桥接**：Native 播放状态与 Web 动效严格同步，耳机一按，唱片旋转与示波器即刻联动。
- **退出与后台生命周期选项**：退出时提供优雅弹窗询问「后台继续收听」或「完全退出」，不打断听歌体验。

### 3. 电台数据
- 内置全球 **10650** 家公开流媒体电台清单（`stations.json`），覆盖中国（含央广/CRI/地方台）、港澳台、日韩、欧美、南美、大洋洲等 **209 个国家/地区**。
- 数据按国家/地区归类，前端支持按大洲 → 国家逐级筛选。
- 其中 **9553 家** 由 [radiocast.co](https://radiocast.co) 榜单同步而来（`source: "radiocast"`），榜单口径为 radio-browser.info 按点击量排序；后续可用 `tools/sync-radiocast.py` 一键增量刷新。

---

## Radiocast 皮肤（1.2.0）

播放器与全站视觉对齐 [radiocast.co](https://radiocast.co) 实测设计值（浅/深双主题）：

- **悬浮玻璃播放面板**：24px 圆角、`surface@96%` + 1px `edge` 描边 + 顶部 1px 高光，含时间码（tabular-nums）、凹槽式台名区（内含播放中榴弹）、拟物播放键（`key-face` 渐变 / 按下态 `key-face-down`）与音量条。
- **收起 / 展开两态**：默认展开，收起只保留时间码 + 工具行 + 台名凹槽；状态持久化到 `localStorage`。
- **全站换肤**：顶栏改悬浮胶囊搜索 + 圆形幽灵按钮，侧栏/卡片/弹层统一 `surface` / `edge` / `highlight` 体系，强调色换成 radiocast 薄荷绿（浅色 `#0f8f68`、深色 `#62cda8`），36 套自定义强调色仍可覆盖。
- **频谱保留**：11×8 电平榴弹移入台名凹槽右侧，底色跟随 `--spec-bg` 变量，深浅主题自动切换。

关键令牌（`web/index.html` 的 `:root` / `html.theme-light`）：

| Token | 浅色 | 深色 |
|---|---|---|
| `--bg-root` | `#e9ebee` | `#18191b` |
| `--bg-panel` | `#f5f6f8` | `#212326` |
| `--well` | `#eaecef` | `#1c1e21` |
| `--ink / --ink-muted / --ink-faint` | `#23262b` / `#5f6570` / `#626974` | `#eff0f2` / `#a9adb4` / `#858a92` |
| `--accent` | `#0f8f68` | `#62cda8` |
| `--edge / --highlight` | `rgba(28,32,40,.12)` / `rgba(255,255,255,.72)` | `rgba(255,255,255,.085)` / `rgba(255,255,255,.04)` |

自检：`python3 tools/lint-web.py`（CSS 变量覆盖、括号平衡、DOM id 引用、回调存在性）。

---

## 项目结构

```text
NetRadio/
├── script.json         # Scripting 脚本元数据配置（含署名、致谢、remoteResource）
├── README.md           # 项目说明、转换说明与致谢声明
├── index.tsx           # 入口：Navigation 全屏挂载 + 最小化后台保活
├── view.tsx            # 主视图：NavigationStack + WebView + 原生 AVPlayer/MediaPlayer 桥接
├── stations.json       # 全球 10650 家电台数据清单（5.2 MB，分块注入 WebView）
├── web/
│   ├── index.html      # 完整前端（含 radiocast 皮肤 + MapLibre 地球接线）
│   └── vendor/
│       ├── maplibre-gl.js  # MapLibre GL JS v5.24.1（BSD-3，加载时由 view.tsx 内联）
│       └── maplibre-gl.css
└── tools/
    ├── sync-radiocast.py   # 从 radiocast.co（radio-browser 榜单）增量同步电台 / 回填经纬度
    ├── gen-country-map.py  # 把国家码表同步进 web/index.html 的大洲/中文名映射
    ├── lint-web.py         # web/index.html 静态自检（变量 / 括号 / id / 回调）
    └── push_netradio.py    # 打包 + 原子提交到 ckldy/scripting-scripts（token 取自本机 Storage）
```

---

## 电台数据同步（radiocast.co）

radiocast.co 的目录完全来自 radio-browser.info 的 `order=clickcount` 榜单，本项目按同样的分批策略抓取并对齐本地字段：

```bash
python3 tools/sync-radiocast.py                # 全量同步（上限 10000 条）
python3 tools/sync-radiocast.py --limit 1200   # 只同步榜单前 1200 条候选
python3 tools/sync-radiocast.py --dry-run      # 只统计不写文件
python3 tools/sync-radiocast.py --codes-json   # 输出新增国家码（配合 gen-country-map.py）
python3 tools/gen-country-map.py               # 重建前端大洲/中文国家名映射
```

脚本只往 `stations.json` 的 `channels` 尾部追加，已有条目原样保留；按 `url_resolved` + 名称 + `stationuuid` 三重去重，写入使用临时文件 + `os.replace` 原子替换。

---

## 3D 地球（1.6.0，直接用原版）

不再自绘，直接跑 radiocast.co 同款方案：**MapLibre GL JS v5.24.1（球体投影）+ Carto 底图 + 同一套电台图层参数**。

- **底图**：`basemaps.cartocdn.com/gl/positron-gl-style/style.json`（浅色）/ `dark-matter-gl-style/style.json`（深色），与原站一字不差；矢量瓦片也是 Carto 官方（`tiles.basemaps.cartocdn.com`）。
- **球体**：`setProjection({ type:'globe' })` + `setSky({ 'atmosphere-blend': 0 })`，与源码完全一致。
- **地图参数**（照抄）：`center [0,20]`、`zoom 1.5`（本项目起始 `[12,22]/1.4`，适配 40vh 舞台）、`maxZoom 20 / minZoom 1`、`antialias:true`、`maxPitch:85`、`renderWorldCopies:true`、`fadeDuration:0`、`attributionControl:false`。
- **电台图层**（表达式逐项照抄）：
  - 颜色：收藏 `#FF3366`；当前台 `transparent`（由单独的选中圆点接管）；其余浅色 `#59636E`、深色 `#AAB1BA`
  - 半径：`zoom 0→2.15, 2→2.55, 5→3.6, 22→8`
  - 描边：`0→0.15, 5→0.45, 22→1`（当前台为 0），岛色 `#FFF`（深色 `#000`），不透明度 0.5
  - 点不透明度：`0→0.62, 5→0.70, 22→0.84`
- **当前台**：`selected-station` 圆点（半径 6、描边 2、薄荷绿）+ `selected-station-pulse` 光晕（半径 16→24、透明度 0.28→0.06、blur 0.5，2 秒正弦）。
- **电台点**：`stations.json` 里 **9697/10650** 条有经纬度；`view.tsx` 的 `RadioStationPayload` 必须同时带 `lat/lng`（1.6.2 前的漏字段导致真机 0 个点），前端的 `mapStationFeatures()` 再做 ±90/±180 校验后喂给 GeoJSON source。
- **联动**：点圆点开播；`playStation()` → `flyTo`（`curve 1.42`、1.6s、`padding 28`、目标 zoom `max(cur,2.2)+0.6`）。
- **空闲自转**：沿用原版 `center.lng += 0.02`、`zoom < 3.2`、5 秒无操作；本项目降到约 15fps（原版 60fps）并在有当前台时停转，脉冲循环降到约 20fps 省电。
- **主题**：切浅/深时 `setStyle` 换 Positron ↔ Dark Matter，保留相机（center/zoom/bearing/pitch）后重建图层。

依赖：`web/vendor/maplibre-gl.js`（1.06 MB）+ `.css`（70 KB）本地内置；底图 style/瓦片需联网。

> 注意：WebView 用 `loadHTML(html, "https://netradio.app/")` 加载（虚拟 origin），相对路径的 vendor 资源会 404。`view.tsx` 的 `inlineVendorAssets()` 在加载前把 JS/CSS 直接内联进 HTML 字符串（已转义 `</script`），所以 index.html 里保留的是 `<script src="vendor/...">`，便于 file:// 调试。

性能实测（1 万点）：建 GeoJSON 4 ms，`setData` 即时，`queryRenderedFeatures` 命中正常。

---

## 安装

导入仓库发布的安装包：`dist/NetRadio.zip`

```
https://raw.githubusercontent.com/ckldy/scripting-scripts/main/dist/NetRadio.zip
```

---

再次感谢原作者 **yichuancq** 的开源奉献！本项目由 **[vcncv](https://github.com/ckldy)** 移植与维护。
