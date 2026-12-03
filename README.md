<div align="center">

<img src="resources/app-icon.png" width="96" height="96" alt="Panda 应用图标" />

# Panda

**开源跨平台影音播放器框架 · 覆盖桌面端、电视端与平板端**

支持多维度片库筛选与拼音首字母快捷检索，桌面端内置多彩实时弹幕与屏蔽词引擎，Android TV 支持自定义 TVBox 路线、局域网扫码推送与多网盘账号挂载。收藏记录与观看进度均保存在本地设备。

[![Release](https://img.shields.io/github/v/release/7788dev/PandaTv?style=flat-square&color=2ea44f&label=Release)](https://github.com/7788dev/PandaTv/releases/latest)
[![License](https://img.shields.io/github/license/7788dev/PandaTv?style=flat-square&color=blue&label=License)](LICENSE)
[![Platforms](https://img.shields.io/badge/Platforms-Windows%20%7C%20macOS%20%7C%20Linux%20%7C%20Android%20TV%20%7C%20iPadOS-1f6feb?style=flat-square)](#下载与安装)
[![CI](https://img.shields.io/github/actions/workflow/status/7788dev/PandaTv/ci.yml?style=flat-square&label=CI)](https://github.com/7788dev/PandaTv/actions/workflows/ci.yml)

[下载安装](#下载与安装) · [核心特性](#核心特性) · [界面预览](#界面预览) · [支持本项目](#支持本项目) · [从源码构建](#从源码构建) · [免责声明](#免责声明)

</div>

<br />

![Panda 桌面端首页：顶部导航与全宽轮播剧照，下方展示横向浏览的内容推荐栏](docs/screenshots/windows-home.webp)

---

## 核心特性

- **全平台原生体验**：完整覆盖 **Windows、macOS（Apple Silicon / Intel）、Linux（AppImage / `.deb`）、Android TV（API 22+）与 iPadOS（15.0+）**，各端遵循原生交互规范、遥控焦点体系与系统快捷键习惯。
- **桌面端多彩弹幕引擎**：基于独立 Canvas 2D 高帧率渲染层，聚合多源弹幕；内置 **多彩 / 原色 / 纯白** 三种色彩模式、**自定义弹幕屏蔽词**（支持批量逗号添加与实时过滤计数），并支持开关、字号、不透明度、显示区域、滚动速度与弹幕源切换。
- **Android TV 自定义路线与扫码推送**：电视端「线路」页支持导入自定义 TVBox 单仓 / 多仓路线，提供同局域网手机扫码推送（远程推送路线配置、网盘凭证与检索关键词）；支持主流网盘扫码登录，已登录凭证自动同步给内置蜘蛛运行时。
- **高可用播放调度**：多线路并发探测与故障自动切源，内置 HLS 广告切片过滤、画质切换、片头片尾跳过以及二级频道超时重试与兜底机制。
- **全端应用内远程更新**：Windows、macOS、Linux 与 Android TV 均内置版本检测、多镜像加速下载与 **SHA-256** 完整性校验，开箱即享平滑升级。
- **纯本地数据持久化**：收藏列表、观看历史、搜索记录与个性化设置全部保存在用户本机，无云端账号强制绑定。

---

## 下载与安装

前往 [GitHub Releases](https://github.com/7788dev/PandaTv/releases/latest) 的 **Assets** 区域下载对应设备安装包（桌面端、Android TV 与 iPadOS 分别采用独立版本号）：

| 目标平台 | 安装包命名格式 | 安装说明 |
| :--- | :--- | :--- |
| **Windows x64** | `Panda-<版本>-Setup.exe` | 双击运行安装向导，按提示完成安装。 |
| **macOS (Apple Silicon)** | `Panda-<版本>-mac-arm64.dmg` | 打开 DMG 拖入「应用程序」；若遇未签名拦截，在终端执行 `xattr -cr /Applications/Panda.app`。 |
| **macOS (Intel)** | `Panda-<版本>-mac-x64.dmg` | 同上，适用于 Intel 芯片 Mac。 |
| **Linux x64 (通用)** | `Panda-<版本>-linux-x86_64.AppImage` | 执行 `chmod +x` 赋予可执行权限后直接运行。 |
| **Linux x64 (Debian / Ubuntu)** | `Panda-<版本>-linux-amd64.deb` | 执行 `sudo apt install ./Panda-<版本>-linux-amd64.deb` 或通过图形包管理器安装。 |
| **Android TV 5.1+ (API 22+)** | `Panda-TV-<版本>.apk` | 传输至电视或机顶盒，使用文件管理器或 `adb install` 安装。 |
| **iPadOS 15.0+** | `Panda-iPad-<版本>-unsigned.ipa` | 未签名真机安装包，需自行签名后侧载安装。 |

> [!TIP]
> - **完整性校验**：发布页同步提供 `SHA256SUMS.txt` 与 IPA 对应的 `.sha256` 校验文件，下载后可自行核对哈希值。
> - **应用内更新**：在 **设置 → 关于 → 检查更新** 中可直接拉取新版；Windows 自动退出并启动覆盖安装，Linux AppImage 支持原地替换重启，`.deb` / `.dmg` 与 Android TV 在校验完成后直接调起系统安装流程。
> - **开发预览版**：可从最新通过的 [CI 构建记录](https://github.com/7788dev/PandaTv/actions/workflows/ci.yml) 的 **Artifacts** 下载测试构建。

---

## 界面预览

> 点击任意预览图可查看高清原图。

### 桌面端（Windows / macOS / Linux）

按下 `Ctrl + K`（macOS 为 `Cmd + K`）可随时呼出全局搜索框，支持按片名及拼音首字母快速联想；详情页汇总作品简介、演职员与分集导航；播放界面内置多彩实时弹幕、屏蔽词过滤与多线路切换。

| 全局搜索与首字母联想 | 作品详情与分集选择 |
| :---: | :---: |
| [![桌面端搜索面板：按关键词或拼音首字母快速匹配作品列表](docs/screenshots/windows-search.webp)](docs/screenshots/windows-search.webp) | [![桌面端详情页：展示海报、简介、分集选择网格与演职人员列表](docs/screenshots/windows-detail.webp)](docs/screenshots/windows-detail.webp) |

| 多彩实时弹幕与屏蔽词设置 | 播放偏好与应用内远程更新 |
| :---: | :---: |
| [![桌面端播放器：画面上方展示多彩滚动弹幕，右下角展开弹幕设置面板，支持色彩模式、屏蔽词过滤与多源切换](docs/screenshots/windows-danmu.webp)](docs/screenshots/windows-danmu.webp) | [![桌面端设置页：提供自动跳过片头片尾、默认开启弹幕及应用内检查更新入口](docs/screenshots/windows-settings.webp)](docs/screenshots/windows-settings.webp) |

### Android TV

专为大屏与遥控器 D-Pad 导航打造，焦点移动清晰直观。顶部导航内置「线路」入口，支持配置自定义 TVBox 单仓 / 多仓接口、手机同局域网扫码推送以及网盘账号挂载。

| 频道浏览（含顶部「线路」入口） | 自定义 TVBox 路线与局域网扫码推送 |
| :---: | :---: |
| [![电视端频道页：横向海报行布局与绿色焦点边框，顶部导航栏提供线路配置入口](docs/screenshots/tv-movies.webp)](docs/screenshots/tv-movies.webp) | [![电视端播放线路配置页：左侧管理内置与自定义路线仓库，右侧展示同 Wi-Fi 手机扫码推送二维码](docs/screenshots/tv-routes.webp)](docs/screenshots/tv-routes.webp) |

| 大屏播放控制栏 |
| :---: |
| [![电视端播放控制界面：包含进度条、播放暂停、下一集、选集与倍速切换](docs/screenshots/tv-player.webp)](docs/screenshots/tv-player.webp) |

### iPadOS

采用原生侧边栏、触控手势与 AVKit 播放器，完整适配横竖屏切换与多任务分屏视图。

| 横屏首页 | 竖屏详情 |
| :---: | :---: |
| [![iPad 横屏首页：原生侧边栏、顶部剧照推荐与横向浏览卡片](docs/screenshots/ipad-home.webp)](docs/screenshots/ipad-home.webp) | [![iPad 竖屏详情页：全宽布局展示播放入口、分集按钮、简介与演职人员](docs/screenshots/ipad-detail.webp)](docs/screenshots/ipad-detail.webp) |

---

## 支持本项目

PandaTv 的日常功能迭代、跨平台适配与问题排查，依托 **[AgentRouter](https://agentrouter.org/register?aff=7Oga)** 公益站提供的 AI 算力持续维护。

**[AgentRouter](https://agentrouter.org/register?aff=7Oga)** 是一家**纯免费的大模型 API 公益站，全站无任何充值与付费入口**，面向开发者零门槛开放：

- **纯免费零套路**：平台不设任何充值入口，无隐藏付费门槛
- **持续免费额度**：注册即领 `$50` 体验额度，每日签到再送 `$25` 额度
- **主流前沿模型**：支持免费使用 GPT、Claude 等主流顶尖模型

> 立即体验：**[前往 AgentRouter 免费注册领取额度 →](https://agentrouter.org/register?aff=7Oga)**

通过上方入口注册无需任何费用，您可零成本获取稳定的大模型 API 额度，同时也能为 PandaTv 补充持续开发与维护所需的公益算力。衷心感谢每一位使用、反馈、Star 与支持本项目的朋友！

---

## 从源码构建

### 桌面端（Windows / macOS / Linux）

环境要求：**Node.js 24+** 与 **npm**。

```bash
# 安装锁定依赖
npm ci

# 启动开发模式
npm run dev

# 类型检查、单元测试与生产构建
npm run typecheck && npm test && npm run build
```

按平台打包安装包（不触发远端发布）：

```bash
npm run dist:win -- --publish never    # Windows x64 (.exe)
npm run dist:mac -- --publish never    # macOS arm64 + x64 (.dmg)
npm run dist:linux -- --publish never  # Linux x64 (.AppImage + .deb)
```

### Android TV

环境要求：**JDK 21**、**Android SDK Platform 37** 与 **Build Tools 37.0.0**。

```powershell
cd tv
.\gradlew.bat testDebugUnitTest lintRelease assembleDebug
```

生成的调试包位于 `tv/app/build/outputs/apk/debug/app-debug.apk`。

### 项目结构与验证

| 模块 | 目录与验证方式 |
| :--- | :--- |
| **桌面界面与弹幕** | [React 页面、Canvas 弹幕引擎与样式](src/renderer/)，通过 [Preload 桥接](src/preload/index.ts) 与主进程通信。构建后可通过 `npm run test:e2e:fixture` 运行离线端到端回归测试。 |
| **桌面主进程核心** | [主进程服务](src/main/) 负责片库规范化、弹幕聚合、本地状态持久化、片源探测、跨平台更新与媒体代理。使用 `npm test` 与 `npm run check:rules` 验证。 |
| **Android TV 客户端** | [Kotlin 原生客户端](tv/app/src/main/java/app/panda/tv/) 基于原生 Views、Leanback、Media3 与 TVBox 蜘蛛运行时。在 `tv/` 目录运行 `.\gradlew.bat testDebugUnitTest lintRelease assembleRelease`。 |
| **跨端共享规则** | 修改 [规则校准参数](resources/rule-calibration.json) 或 [共享规则](src/shared/rules/) 后，需执行 `node scripts/export-tv-vectors.mjs` 同步测试向量并运行两端测试。 |

构建签名与自动化发布流程请参阅 [发布说明](docs/ci-release.md)，历次版本验证记录见 [交付报告](docs/delivery-report.md)。

---

## 免责声明

> [!IMPORTANT]
> **请在使用或二次开发本项目前仔细阅读以下声明。下载、编译或运行本软件即视为您已充分理解并同意全部条款。**

1. **纯开源播放器框架定位**：本项目由作者独立开源开发，本质上仅为一款**跨平台影音播放器应用框架（播放器外壳与界面交互工程）**，专注于多端界面渲染、解码调度、弹幕引擎与本地记录管理等客户端技术实现。
2. **第三方接口来源声明**：项目中涉及、对接或默认配置的全部第三方数据接口、检索服务、弹幕接口及播放线路，**均收集整理自互联网公开资源，与本项目作者无任何从属、合作、授权、维护或利益关系**。接口的可用性、内容合法性与后续变更均由对应第三方服务方自行承担责任。
3. **不托管任何媒体内容**：本项目及作者**不搭建、不运维任何视频或资源服务器**，不存储、不缓存、不上传、不分发任何受版权保护的影视文件、海报素材或流媒体数据。
4. **合规使用与版权处理**：本项目仅面向开发者与技术爱好者用于编程学习、跨平台客户端架构研究及个人技术交流，**严禁将本项目用于任何商业用途、盈利性分发或违反所在国家/地区法律法规的场景**。如任何版权方或权利人认为本项目引用的公开接口涉及权益争议，请通过 [GitHub Issues](https://github.com/7788dev/PandaTv/issues) 提供书面说明，项目维护者将在核实后第一时间移除相关接口引用。

---

## 开源协议

- 原创代码采用 [MIT 许可证](LICENSE) 开源发布。
- 第三方依赖组件及复用代码的许可声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 友情链接

- [AgentRouter](https://agentrouter.org/register?aff=7Oga)
- [LINUX DO](https://linux.do/)
