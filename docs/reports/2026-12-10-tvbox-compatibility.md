# TVBox 兼容性验收（2026-12-10）

本轮补齐 TV、桌面、手机和平板的 TVBox 点播链路，并逐一验收饭太硬、肥猫、王二小三组公开配置。三组均完成导入、目录检索、选集、解析和持续播放。结论适用于本轮网络、配置指纹与所选影片；不能据此保证任意第三方插件、账号或影片永久可用。

## 版本与运行环境

- 桌面 1.2.8；Android 手机/平板 1.2.7（code 7）；TV 1.2.4（code 25）；iOS 1.2.7（正式 IPA build 14）。
- 桌面使用生产 Electron 构建、实际 React 播放器及同一局域网内 Panda TV 插件网关；Android JAR 没有在 Windows 本机执行。
- Android 手机和 TV 使用 MuMu Android 15 的 ARM 转译环境、生产 WebView/原生 Media3 实现和隔离 QA 包。该证据不是实体 ARM 手机、Huawei M6、Android 5.1 TV 或 iPhone/iPad 真机验收。
- 公共配置与媒体请求使用真实网络；离线 UI 用例只在网络/IPC 边界提供夹具，不替换生产播放器。

## 三组公开配置实播

| 配置 | 本轮入口 | TV | 桌面 | Android 手机 |
| --- | --- | --- | --- | --- |
| 饭太硬 | `http://www.xn--sss604efuw.cc/tv` | 《三体》第1集，奶酪秒播，02:31 → 03:07 / 42:44 | 115.310 → 174.487 秒，1280×546 | 536.450 → 591.455 秒，1280×546 |
| 肥猫 | `https://6296.kstore.vip/facat.json` | 《三体》第1集，行动 APP，00:44 → 01:19 / 43:36 | 36.869 → 58.395 秒，1920×818 | 605.731 → 893.764 秒，1280×546 |
| 王二小 | `https://9280.kstore.vip/newwex.json` | 《三体》第1集，独播，09:56 → 11:07 / 43:02，2×，采样间隔35.65秒 | 215.167 → 284.024 秒，1922×818 | 990.320 → 1058.468 秒，1922×818 |

桌面与手机采样均保持未暂停、媒体 readyState 4、解码帧数增长。手机三组采样的丢帧分别为 1、2、0；饭太硬一次冷启动首次探测失败，约20秒后有限重试自动恢复，随后持续播放55秒。TV 肥猫退出统计 rendered=2775、dropped=0；饭太硬 rendered=3448、dropped=0；王二小最终会话 rendered=23879、dropped=1。王二小的2×样本与正常倍速样本分别记录，不能把2×进度当成1×。

另补充手机前台实播与截图：王二小 1167.111 → 1201.751 秒、解码帧 1732 → 2598；肥猫 1280.895 → 1345.224 秒、解码帧 1928 → 3535，两个补充样本丢帧均为 0。单张截图不替代持续播放采样。

公开配置动态更新，初次读取与后续刷新可返回不同站点数量。文件内容按以下插件 SHA-256 识别，站点数量不是固定兼容指标：

| 配置 | Android JAR SHA-256 |
| --- | --- |
| 饭太硬 | `6c4298f75fd5b40d3942c1dbfe52c90e5e129d682c96f188f986b03263e5023f` |
| 肥猫 | `5697977730d653386d6f2b69096ebc4e19506aa0e0f80a0abc5553daa16b377e` |
| 王二小 | `6764f7b3ff24c51e12f2235bc2b53e4ea777b1fbb09ac5aa33564b04e0b4c08b` |

## 本轮实现与边界

| 能力 | 实现与验证范围 |
| --- | --- |
| 配置导入 | 单仓、多仓、相对路径、Base64、十六进制加密；保留 ext、站点/根 JAR、flags、parses 与请求头。共享解析器和 TV 解析器均有生产代码回归。 |
| XML/JSON CMS、HTTP Spider | type 0/1/4 的目录、详情、选集和播放，桌面/移动可直接访问。 |
| JavaScript Spider | type 3 的 ES module、class 与旧全局导出；QuickJS WASM 内运行，支持同步 req、常用 Cheerio/DOM、CryptoJS 与不透明播放 ID。TV 使用同步原生网络桥与同步 VM，桌面/移动使用 Asyncify；共用 Spider 实现，并等待模块及异步初始化完成。 |
| Android JAR Spider | TV 与 Android 手机在本机授权执行；桌面、iPhone/iPad 使用配对 Panda TV 网关。独立插件进程、来源和 SHA-256 授权；网盘访问单独授权。 |
| 根 JAR 的 Json/Mix | 实现 type 2/3 的 CatVod 反射入口，保留端点映射、ext、解析器名、flag 与 page。原创 DEX 夹具见 [tvbox-parsers](../../tests/fixtures/tvbox-parsers/README.md)。 |
| 嗅探与媒体转发 | 网页解析媒体嗅探；本地插件代理、带请求头媒体、HLS 清单/密钥/分片通过授权服务转发，媒体准入识别无扩展名的 HLS/MP4。 |
| 路线启停与顺序 | 默认线路关闭后只使用启用的自定义路线；多条路线按启用顺序优先；相同站点自动去重。TV 遥控器和管理网页均实测。 |

参考实现固定为 FongMi/TV 的 `fongmi` 分支提交 `cdc311120b03c310f8b475ae89108b6e178a052d`，对照 CatVod Spider、JarLoader、Json/Mix、QuickJS Loader/Spider/Module、Sniffer 与 Proxy 调用约定；相关许可和依赖原文随应用提供，可在「关于」阅读。

尚未支持 Python Spider、旧 XPath 规则引擎、任意原生插件 ABI、部分新式 JS API，以及 JS 二进制响应/自定义代理组合。第三方网盘登录、授权、DRM、专用编解码器和远端服务故障也可能限制可用性。上述边界保留明确错误，不把导入成功冒称为全部站点可播放。

原创 Json/Mix DEX 夹具通过生产 NativeHost 和独立插件进程执行，两个原生反射入口均返回正确的 MP4 地址、解析状态与请求头。JS 夹具通过真实原生网络桥读取已推送的脚本、初始化文本和 HTML；六个新沙箱的检索、后续详情和播放地址解析均成功。TV 旧 Asyncify 在 MuMu 的 ARM 转译与 x86_64 进程首次调用均发生 WASM 栈溢出，改用同步 VM 后复验通过。夹具的 Big Buck Bunny 媒体请求返回上游 HTTP 403，因此夹具只证明解析能力，不计入上述三组公开配置的持续播放结果。

## 反馈复验

- #18：实际 TV 遥控器关闭王二小，先开启肥猫、再开启饭太硬，状态顺序为“肥猫 → 饭太硬”；重新启用肥猫后顺序为“饭太硬 → 肥猫”。默认线路始终关闭。三组单独启用的实际播放记录见上表。
  最终 TV 运行代码另复验“饭太硬 → 肥猫”，实际选用饭太硬的奶酪秒播，29:06 → 29:41，采样间隔 35.83 秒，见 [最终优先路线实播](../evidence/tvbox-compatibility-20261210/tv-final-first-enabled-playback.json)。
- #17：在 TV「线路与直播」页打开生产管理网页，按返回退出 TV 页面后，原网页继续禁用/启用肥猫并编辑王二小名称；保存成功后恢复原名。浏览器配对保存在本机，固定端口9979，页面退出不终止服务。
- #16：Android 全屏保存原方向、请求横屏并在退出时恢复；iOS/iPadOS 全屏方向和原生 video 退出路径一起修复。自动化覆盖小屏、手机、平板与 WebKit；未做 Huawei M6/Android10 实机测试。附带系统输入法建议尚未实现。

v1.2.8 发布并完成安装包校验后，#18、#17、#16 已按主问题修复关闭，并在各 issue 留下实测范围和限制，见 [反馈关闭记录](../evidence/tvbox-compatibility-20261210/issue-verification.json)。#16 的 TV 系统/语音输入法建议没有在本轮实现。

## 自动化与安装包检查

| 检查 | 本轮本地最终结果 |
| --- | --- |
| TypeScript / 规则字面量 | 通过 |
| Vitest | 267 项，34 个文件，通过 |
| 发布工具 | 8 项通过 |
| 桌面离线 E2E | 36 项通过；生产 Electron，串行，隔离音频输出 |
| 移动离线 E2E | 77 项通过、9 项按平台跳过；Chromium/WebKit |
| Android 原生 | 16 项 JUnit，lintRelease、assembleRelease 通过 |
| TV 原生 | 226 项 JUnit，黄金向量、API22 lint、assembleRelease 通过 |
| 构建 | desktop、mobile、tvbox-js、Windows NSIS 通过 |
| Windows asar | 280 个条目，排除目录命中0；随包默认源与许可校验通过 |

[最终主分支 CI](https://github.com/7788dev/PandaTv/actions/runs/48395447857) 的各项任务全部通过，验证提交为 `21f2b773eda56ee3413bcf90c6a9eb312a94fd63`，也是 v1.2.8 标签对应的提交。iOS Simulator 实际执行 9 项原生用例，包含全屏方向与代理逻辑，全部通过；macOS 实际 Electron 的播放、弹幕与更新回归 2 项通过，见 [CI 验收记录](../evidence/tvbox-compatibility-20261210/ci-validation.json)。

本轮 CI 与 Release 使用 simulator 模式执行原生全屏方向用例。首次 Apple job 因 GitHub 托管 ARM runner 容量不足而在取得 runner 前被取消，后续改用 Intel runner，正式 Release 构建两种 macOS DMG 与 arm64 通用 iOS IPA。XcodeGen 固定使用官方 2.49.0 通用预编译包并校验 SHA-256，避免 Intel Homebrew 源码编译。未将 Windows 本地 WebKit 浏览器验收等同于 iOS 原生真机结果。

[正式 Release 工作流](https://github.com/7788dev/PandaTv/actions/runs/48399295658) 也全部通过，发布 [v1.2.8](https://github.com/7788dev/PandaTv/releases/tag/v1.2.8)。从 Release 实际下载的 8 个安装包均与 `SHA256SUMS.txt` 一致。TV APK 的 v1/v2 签名通过 API 22 校验，TV 与 Android 的发行证书均与上一版一致；TV 内含本轮验证的同步 QuickJS WASM。iOS IPA 确认 arm64、iPhone/iPad 通用、最低 iOS 15.0、build 14、未签名，见 [正式包校验记录](../evidence/tvbox-compatibility-20261210/release-verification.json)。

脱敏采样与截图统一保存在 [evidence/tvbox-compatibility-20261210](../evidence/tvbox-compatibility-20261210/)。记录不包含配对令牌、Cookie、Authorization、签名媒体地址或可扫码配对的二维码。
