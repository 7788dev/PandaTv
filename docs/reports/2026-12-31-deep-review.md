# Panda 跨端审查与更新交付验收

2026-12-31 · Windows 工作区 · 起点 23004ce（v1.2.23），含接手时已有的源码、测试和 UI 修改。测试基线采用接手时的工作区。下文按本次实际修改和验证范围归因。原有工作区的其他修复不计入本轮收益。

## 版本与更新简要

发布批次取 versions.json 的 releaseVersion，安装包名继续使用各组的 version。当前本地批次 1.2.24。用户检查更新时，仅当匹配平台和架构的稳定安装包版本高于已安装版本才提示。新批次复用旧包时，已安装该包的用户看到已是最新。落后于该包的用户仍可升级。版本和构建号已更新到本地，远端发布待执行。

| 交付组 | 原版本 | 本轮版本 | 简要覆盖字段 |
| --- | --- | --- | --- |
| Windows / macOS / Linux | 1.2.23 | 1.2.24 | windows、macos、linux |
| Android 手机 / 平板 | 1.2.22 (22) | 1.2.23 (23) | androidPhone、androidTablet |
| iPhone / iPad | 1.2.22 (37) | 1.2.23 (38) | iphone、ipad |
| Android TV | 1.2.16 (37) | 1.2.17 (38) | tv |

维护流程如下。

1. 对比上次正式发布和本次代码，修改 versions.json。每次发布递增 releaseVersion。受影响的组递增 version，Android 和 TV 同时递增 versionCode，iOS 递增 buildNumber。桌面与发布批次可独立编号。
2. summaries.common 填一条通用简要。表内对应字段可选，已填写的覆盖通用内容。每条限一行、1 至 40 个 Unicode 码点，标点和空格计入，组合表情可能占多个码点。删去过时的覆盖项。未升版的包应保留描述该包的简要，以便旧用户检查更新时看到匹配内容。
3. 运行 npm run versions:sync、npm run versions:check、npm run test:release。提交后可运行 `git diff --no-renames --name-only v1.2.23 HEAD | node scripts/changed-targets.mjs --validate-release --allow-empty --base v1.2.23`，下次用上次正式发布标签替换示例标签。发布工作流也会执行检查。
4. 正式发布仍使用原审核与签名流程。发布脚本将各端简要作为隐藏注释附在发布详情和签名清单正文，保留人类可读的全文。客户端先读对应字段，再回退到 common。旧发布取第一条有效行，长文本截到 39 个码点加省略号。旧客户端要先安装支持新格式的版本才能使用这套展示规则。

### 影响分析的边界

脚本按路径和现有构建依赖规则保守估算。修改 src/renderer/Player.tsx 要求桌面、Android 和 iOS 同升。修改 src/shared/playback-rules.ts 还包含 TV。原生 Android 单独变更只影响 Android。TV 被 Android 引用的运行时文件会同时触发两组。测试、文档、普通 CI 编辑单独变动时不会要求客户端升版。共享目录内仅针对某一平台的分支仍可能触发多组，新增跨目录依赖需要同步维护映射。校验依赖可读的上一版标签和版本文件。

核心文件包括 versions.json、scripts/versions.mjs、scripts/versions.d.mts、scripts/changed-targets.mjs、scripts/ci-release.mjs、.github/workflows/{build,release}.yml、package*.json、ios/project.yml、src/shared/update-manifest.ts、src/main/updates.ts、src/mobile/updates.ts、src/renderer/styles/overlays.css、TV data/TvUpdates.kt。回归覆盖 scripts/ci-release.test.mjs、tests/{mobile-updates,updates}.test.ts、TV HomeAndUpdatesTest.kt、e2e/{quality-network,quality.fixture.spec,update-fixture}.ts。

## 问题、根因和修复

| 优先级 | 复现、影响与根因 | 方案与验证 |
| --- | --- | --- |
| 高 | 移动端用户状态的 GET 只返回头，或 PUT 一直挂起。所有读写共用串行队列，后面的收藏、进度、恢复操作无法继续。 | src/mobile/{cancellation,native-bridge}.ts 对请求和正文设置 15 秒期限，旧 WebView 忽略取消时也能退出等待。tests/mobile-storage-queue.test.ts 在修复前分别只发出 1/2、3/5 次预期请求。修复后重读成功、失败提交无通知、下一保存成功、无遗留定时器。超时后原生端可能已经写入，极端断连下仍需核对下一次冷启动。 |
| 高 | 移动端本地代理在返回头后停止传输，或 HLS 注册返回空对象。原生上游超时无法覆盖本地等待，队列可能一直等待读取，缺失 ID 会组成无效地址。 | 同一请求工具覆盖代理正文和 HLS 注册。上游时限加 2 秒，注册最长 15 秒，支持父任务取消。用永不完成的正文、预取消、缺失 ID 和后续有效清单验证。 |
| 高 | Android 下载启动返回另一个文件的 ready。原逻辑只在轮询时核对文件名，测试复现错误返回 true。挂起的单次轮询也会阻塞总超时检查。 | src/mobile/{updates,ipa-update}.ts 对初次和轮询快照统一校验，限制本地请求，异常后清理活动状态。覆盖错误包名、异常状态、卡住的 JSON 及再次下载。iOS 包校验单独保留 60 秒预算。 |
| 高 | 桌面 IPC 抛出带测试令牌的 URL。界面已有通用报错，主进程仍打印原文。 | src/main/{diagnostic,ipc,index}.ts、health/{config,store}.ts、playback/{drpy-routes,sources,proxy}.ts 记录受控类别和阶段。tests/diagnostic-privacy.test.ts 修复前日志包含 private-sentinel，修复后回复与日志均不含该值，ENOSPC 分类可用。保留内部重试判断。 |
| 中 | 反复保存同一集进度时每次过滤、组合、全表排序和裁剪，最多涉及一万条。 | src/shared/user-state.ts、TV state/UserStore.kt 复制有序表并定位插入。保留相同时间新条目优先、历史上限、旧快照和过期记录规则。tests/history-recovery.test.ts、TV UsageStateTest.kt 用排序结果和边界数据对照。 |
| 中 | 从统一发布详情提取多行，长文本需要内层滚动，其他客户端可能看到无关描述。原标签必须等于桌面版本，漏升共享客户端时用户无法获知更新。 | 采用上面的版本检查与简要规则。正常弹窗取消简介独立滚动，极小窗口保留对整窗操作的访问。桌面和移动端端到端验证长详情下摘要完整可见，按钮仍能暂停和恢复。 |

## 量化、真实操作和故障测试

- Node 24.14.0，使用 esbuild 将 src/shared/user-state.ts 打包为 .tmp/deep-state.cjs 后在仓库根目录运行证据目录的 history-benchmark.cjs。一万行、表首同一集连续更新一千次，预热一轮后七轮中位数从 223.4 ms 降到 5.6 ms，降低约 97.5%。这项微基准只测 reducer。序列化、原子写入、跨进程复制和 UI 重绘另计，TV 未单独计时。
- 使用 history-migration.cjs 从 Git 标签 v1.2.10 和 v1.2.22 提取原始 UserStore 写出测试档案。收藏、搜索、第 3 集进度 128 秒成功迁入，写入 205 秒后重开成功。截断主文件后恢复到 128 秒，备份符合前一提交语义。使用测试内容，无个人档案。
- Electron 生产入口与可控网络覆盖 403、无效响应、短时断网、持续卡顿、延迟及乱序线路、暂停拖动、解码故障、音轨、进度、连播、跨集切换、弹幕、详情、搜索、收藏、设置、键盘焦点和缩放。初版与首轮修复版各 64 项通过。两轮 FCP 中位数 636 / 602 ms，各用例输入到下一帧 p95 的中位数 13.5 / 15.9 ms。性能提示数 8 / 3。后台构建和并行负载存在差异，不能据此归因整体提速。
- Windows 实网通过拼音首字母、筛选分页和详情导航，以及起播、选集、切线、拖动、退出重进与媒体释放。首轮生产构建和打包可执行文件各 2 项通过。真实网络和受控媒体分开记录。
- Android 10 GLK-AL00 物理手机使用独立 QA 包与可控网络。早期两轮严格性能验收均为 0/4，单独功能验证 4/4。IPTV 点击频道后最长帧间隔 400 至 433 ms，邻近 waiting 和 loadstart。当前证据无法拆分解码、HLS 初始化和 WebView 合成成本。新版手机四项功能通过，启动 1269 至 1451 ms，进程 PSS 191066 至 220857 KB，交互 p95 为 34 至 76 ms，IPTV 最长帧 417 ms。性能仍待优化。
- Android 平板和 TV 用 MuMu Android 15 实例。平板更新、直播回看、全屏锁定和返回、频道筛选 4/4。TV 遥控焦点返回 1/1。真机手机通过更新下载、直播回看、锁屏与方向、原生返回和历史分页。Android、TV 单测 38 / 435 项通过。Release Lint 均零错误，分别有 12 / 45 条警告需继续核对。
- 完整单测 751 项、发行工具 80 项、类型检查、规则字面量检查通过。Windows NSIS、Android 未签名 Release APK 和 TV Release APK 成功生成。核验 Android 包内 306 个 Web 文件，iOS 同步检查 305 个资源。Windows ASAR、Android 和 TV 包按文件名查找密钥库、环境文件、用户数据、Cookie、日志与源码映射，命中 0。详见 packages.json。文件名检查覆盖有限。

## 界面证据

使用同一套生产组件与测试发布数据。原手机示例 313 字符，实际传入 300，390 × 844 视口中简介可见高度 90 px，内容 336 px。新版改用单条摘要。截图中的待升级版本和安装包大小取自网络夹具。

| 设备 | 改动前 | 改动后 |
| --- | --- | --- |
| Windows | [长说明](../evidence/deep-review-2026-12-31/windows-top.png) | [短简要](../evidence/deep-review-2026-12-31/after/desktop-available.png) |
| Android 真机 | [长说明](../evidence/deep-review-2026-12-31/mobile-available.png) | [短简要](../evidence/deep-review-2026-12-31/after/mobile-available.png) · [暂停](../evidence/deep-review-2026-12-31/after/mobile-paused.png) |
| 平板 | [浏览器模拟](../evidence/deep-review-2026-12-31/tablet-top.png) | [MuMu](../evidence/deep-review-2026-12-31/after/hd-available.png) |

## 最终回归和长时间稳定性

新版 Windows 完整受控回归 64/64，打包版实网 2/2。最终 64 例 FCP 中位数 690 ms、输入 p95 中位数 15.3 ms，6 例性能提示。移动端 Chromium 与 WebKit 共 300 例，265 通过、33 按平台跳过、2 失败。完整运行的单例总时限设为 60 秒。WebKit 在 e2e/mobile.spec.ts 第 543 行拖动后未及时观测到 22.5 秒，在第 443 行 AirPlay 前置等待控件隐藏超时。原时限独立复跑各三次，6/6 通过。保留间歇失败，详见 mobile.json 和 mobileRetry.json。初轮另有平板更新、旋转、投屏和连续搜索超时，最终完整运行这些项通过。平板模拟器最终 4/4，1 项性能提示。TV 模拟器 1/1。

| 组别 | 条件 | 结果 |
| --- | --- | --- |
| 首轮 | 在 e2e/quality.fixture.spec.ts 的 repeated actual playback 用例上延长循环，同一 Electron 页面交替播放第 1、2 集，返回详情、设置，再返回详情。等待 400 ms、两次 CDP 强制 GC、检查播放器和 video 的弱引用以及 window/document 监听器 | 1083 轮完成后第 1084 轮有弱引用仍可读取，首次断言失败。只证明该检查点存活。 |
| 减少监测 | 单独清理测试数组和资源计时，采样 DOM 计数。另一组在页面内驱动导航且不强制 GC | 前者 20 分钟 491 轮通过，后者 40 分钟 1077 轮通过，后者末次 Tab 工作集 1244288 KB。两组路径存在差异。 |
| 新版复测 | 同一操作循环。保留首个检查点，对仍可读取的节点追加每 250 ms 一次、最多 10 次的观测。Electron getAppMetrics、CDP 堆、DOM 和 Windows 进程采样 | 按用户要求提前停止，时长 96 分 51 秒，完成 2166 轮，共 97903 次夹具请求，页面错误、延迟节点、残留节点均为 0。手动关闭导致测试运行器显示中断失败，未达到原定两小时。 |

**高优先级待处理**。复测最初与最后各 50 轮的中间样本（排序后取第 26 个）中，Tab 工作集由 463668 增至 1515936 KB，JS 已用堆由 10831584 增至 24856508 字节，GPU 进程工作集由 324008 增至 340144 KB，单轮由 2231 增至 3047 ms。DOM 监听器 549，进程组句柄 3358–3511，线程 260–266，已建立 TCP 连接 5–8。工作集包括共享页，测试代码累计保留弱引用、媒体事件和采样记录，遍历成本随轮次增加。仅凭这些数据无法将增量归因到播放器或证明持续泄漏。需进一步按媒体解码、合成缓存、浏览器进程内存分类取样。进程 I/O 计数涵盖多类传输，不能直接当成物理磁盘读写。

[复测汇总与系统采样](../evidence/deep-review-2026-12-31/resample.json) · [首次样本](../evidence/deep-review-2026-12-31/soak.json) · [清理测试记录对照](../evidence/deep-review-2026-12-31/control.json) · [低干预对照，毫秒、轮次、Tab KB](../evidence/deep-review-2026-12-31/light.json)

## 验收边界

iOS / iPadOS 原生构建、Apple 真机、物理平板和物理 TV、macOS 和 Linux 实机、各平台干净安装/覆盖安装/卸载全流程、真实磁盘耗尽和强制断电、蜂窝网络切换、实测电量与 GPU 硬件负载、多日连续播放仍待验收。浏览器 WebKit 只提供引擎层证据。QA 更新用例使用网络边界夹具，未向用户设备推送正式更新。Android 清单关闭系统自动备份，私有存储仍按原设计保留上一份可恢复状态。没有验证全量敏感内容及所有外部服务。

[证据目录](../evidence/deep-review-2026-12-31/) · [测试汇总](../evidence/deep-review-2026-12-31/summary.json) · [包检查](../evidence/deep-review-2026-12-31/packages.json) · [长期采样](../evidence/deep-review-2026-12-31/soak.json)
