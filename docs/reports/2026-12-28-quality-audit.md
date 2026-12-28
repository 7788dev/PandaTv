# Panda 跨端质量审计与修复

本次验证于 2026-12-28 在 Windows 上完成，以 `90e02e4` 为基线。桌面版本 1.2.20，Android 和 iOS 版本 1.2.19，TV 版本 1.2.13。高严重度表示可能中断播放、挡住整个入口或读到错误媒体。中严重度表示影响部分内容、操作、响应速度或恢复能力。低严重度表示额外开销或诊断缺失。

**结论**　下表记录 12 项基础问题和 13 项后续修复。历史快照读取明显加快，首播、滚动与全屏过渡仍有慢帧。iOS 原生壳和高端手机还需实机补测。桌面、手机和平板加入直播，管理入口只在「设置 → 管理直播源」。直播页可选择已启用的源，只有一个可用源时隐藏切换控件。

## 直播交互与预览

- 手机和平板先浏览 16∶9 频道封面，选台后才拉流。央视使用本地绘制的字标和频道号，卫视用地区名和不同字重的后缀，其他频道保留原名。没有外部台标依赖。平板浏览时保留侧栏，播放时让出侧栏空间，横屏右侧换台，竖屏在视频下方换台。桌面打开直播即进入观看与选台的双栏界面。
- 设置中可添加、编辑、刷新、启停、切换和删除自定义源。支持订阅链接、M3U、TXT 及 TVBox 的 `lives` 配置。内置 16 个央视和 13 个卫视频道。保存和刷新使用串行更新，记忆每个源的上次选台。桌面与各移动端独立保存。
- 直播回看受实际可定位范围限制。提供可识别的 `catchup-source` 模板时可选择最近已结束的半小时时段，最多 7 天，日期按设备当地时间显示。时段由时间计算，节目名称和节目表未接入。无可用时段会显示提示。没有验证全部运营商模板、所有公网频道及其长期可用性。

[平板频道墙](../screenshots/live-wide-wall-tablet.webp) · [横屏换台](../screenshots/live-wide-detail-tablet.webp) · [竖屏换台](../screenshots/live-detail-tablet.webp) · [手机央视](../screenshots/live-normal-phone.webp) · [手机卫视](../screenshots/live-stations-phone.webp) · [竖屏回放](../screenshots/live-inline-replay-phone.webp) · [桌面直播](../screenshots/live-desktop.webp)

截图取自生产构建的 Chromium 和 Electron 界面。播放画面采用本地测试视频，彩条用于观察解码、播放位置和切换。

## 问题、根因和验证

下表的文件路径均相对仓库根目录。单测使用真实实现。移动 UI 用例运行编译后的 Web 包，测试数据从网络和原生桥接边界注入。

| 编号 | 严重级别 | 问题、位置和复现证据 | 根因 | 已实施修复 | 验证结果 |
| --- | --- | --- | --- | --- | --- |
| 01 | 高 | 桌面媒体分片可能被旧下载覆盖。`src/main/playback/proxy.ts` 的 `share` 对同一地址先后创建两次下载，新下载先结束。修复前实际读到 `stale`，预期为 `current`。 | 被替换、失败的下载仍能写入并在结束时预热缓存，未校验已知长度。 | 标记关闭、清空缓冲和监听，只有持有当前条目的完整下载可写缓存。 | `tests/playback-admission.test.ts` 覆盖乱序、失败后结束、截断和关闭后写入，均通过。 |
| 02 | 高 | 拖动后播放器一直等待。`src/renderer/Player.tsx` 中开始播放后若 `seeking` 持续为真，原来每秒都重置超时。 | 将未完成定位与主动暂停合并处理，进度期限永远不到。 | 在 `player-model.ts` 分开判断暂停、结束、启动、定位和正常采样，超过现有停滞阈值走已有恢复逻辑，结束对应计时。 | `tests/renderer-startup.test.ts` 覆盖阈值、启动、暂停及结束。Electron 拖动、解码恢复、换线通过。永久定位由状态单测覆盖，未在真机强制造成硬件挂起。 |
| 03 | 高 | 单条损坏收藏阻断个人数据载入。`src/shared/user-state.ts` 读取包含有效 ID、空值和非法 ID 的收藏。 | 读取时逐项抛错，导致整个状态被判损坏。 | 载入时隔离非法项，保留有效收藏和历史。顶层结构损坏仍进入恢复流程，写入仍严格校验。 | `tests/mobile-shared.test.ts` 及移动端存储损坏、备份和失败写入用例通过。 |
| 04 | 中 | 重复历史一条有片名、另一条有新进度，重启后丢失片名，影响无本地缓存的条目。位置同 03。 | 解析只取时间较新的一行，未沿用同步合并逻辑。 | 用 `mergeProgress` 统一胜出记录、同时间决策和缺失目录信息补全。 | 新旧记录正序与逆序均保留新进度和有效片名，收藏也能恢复。 |
| 05 | 中 | 首次恢复旧收藏时，一个缓存查询失败会让其他成功项全部丢失。`src/shared/user-state.ts` 的 `restoreFavoriteListings`。 | 一次启动全部异步查询，任一拒绝会中止整批提交。 | 每批最多 32 条，每 256 条让出执行机会。分别收集失败，汇总日志，成功项统一提交并重新检查收藏归属。 | `tests/history-recovery.test.ts` 以 160 条注入 1 条失败，修复前整批拒绝，修复后恢复 159 条且并发受限。 |
| 06 | 中 | 读取大量历史时主线程忙，查询单个片名也复制整个资料库。`src/mobile/user-store.ts`、`src/mobile/bridge.ts`、`src/main/state.ts` 和 `src/main/index.ts`。 | 每次读取或通知订阅者都重新解析、验证、排序或深拷贝整个状态。 | 读取存储和更新状态时校验。移动端按字段复制可变对象，单条查询只返回该条副本，保留串行读写。 | 快照、订阅者、目录和屏蔽词隔离测试通过。真机 2,000 条历史读取中位数由 45.7 ms 降至 8.2 ms。 |
| 07 | 中 | 历史同步后一次补齐所有旧页，手机滑动翻页卡顿。`src/renderer/library.ts`、`pages.tsx`、`components.tsx` 和 `App.tsx`。在 5 条记录前合入 90 条，修复前找不到分页入口。 | 续页把批量新增误当局部插入，重复遍历全量 ID，页面一次挂载整页。 | 大批量变化重启分页，发布结果时停在下一页起点。手机按每帧最多 9 张逐批显示新卡片，复用稳定卡片和索引，恢复已有位置时保留所需布局。 | 移动端按 30、60、90、95 条顺序可达，二页编辑、撤销、回看锚点通过。真机三轮历史滚动交互后都没有长任务，仍有慢帧。 |
| 08 | 中 | 手机频道有时误报到底。`src/mobile/douban.ts` 的频道读取中，上游返回空数组但总数大于页起点。 | 临时空响应被缓存并推进到结束状态。 | 写入缓存前检查总数与偏移，矛盾时按已有次数上限重试原偏移，保留正常空页行为。 | `e2e/mobile.spec.ts` 中同一偏移先空后有内容，Chromium、WebKit 均恢复。 |
| 09 | 中 | 断网时海报加载失败，恢复网络后仍停留在占位图。`src/renderer/components.tsx` 的 `MediaImage`。 | 加载结果仅存布尔值，没有按资源地址隔离，原地址失败后也没有重试触发。 | 按地址记录结果、切换图片节点。失败期间监听网络恢复，成功或卸载时清理。 | 先中止图片请求，再恢复响应并派发上线事件，两种浏览器均在原页显示海报。 |
| 10 | 中 | 长剧集分段、找下一集和横向滑动会重复扫描整个目录。`src/contract/rules.ts`、`src/renderer/episode-ranges.ts`、`MobileEpisodes.tsx` 和 `pages.tsx`。 | 两端各自按每段全表扫描，虚拟列表移动时重新生成所有吸附点。 | 依据 `MediaItem.episodeNumbers` 的升序约定，单次顺序扫描分段，二分定位区间与下一集，复用分段结果和吸附点。 | 新增万集边界测试，800 个目录和 8,000 组查询与基线一致，TV 向量校验通过。长剧横滑、跳集和全屏选择通过。 |
| 11 | 低 | 同一视频帧收到多个事件时重复更新进度条，关闭的选择器也反复查找浮层容器。`src/renderer/Player.tsx`、`MobilePlayerPicker.tsx`。 | 每个事件都创建新的时间状态，菜单在关闭时仍查询 DOM。 | 位置、时长、缓冲区间都未变化时复用状态，菜单打开时才定位容器。 | 隐藏控件、轻触恢复、切线、锁屏、退出释放和弹幕回归通过。未对单项优化单独归因。 |
| 12 | 低 | Android 10 测试报告的 PSS 值为空。`e2e/android.device.spec.ts` 的 `recordAndroidMetrics`。 | 仅识别新版内存摘要。 | 兼容旧版总计行，加入真实滑动、翻页和历史读取采样。 | 同一台设备从无数据变为六次都能记录 PSS。 |

## 后续问题与修复

| 编号 | 严重级别 | 问题、位置和复现证据 | 根因 | 已实施修复 | 验证结果 |
| --- | --- | --- | --- | --- | --- |
| 13 | 高 | `src/main/playback/service.ts`、`proxy.ts` 中同时探测同一分片，旧请求被替换后仍可能占用线路和影响后续选源。 | 取消、超过缓存上限、真正的下载失败共用同一返回值，失效的探测可被判作慢源。 | 区分写入结果，接管时中止旧请求，排除已取消的测速和降权。超大无读者分片达到采样上限即终止，已接入的读者仍可继续收取。 | `tests/playback-admission.test.ts` 覆盖旧响应迟到、截断和超过缓存上限后悬挂，桌面联网切集、换线和退出通过。 |
| 14 | 中 | TV 重启读取重复历史时，后写入的进度缺少片名。`tv/app/src/main/java/app/panda/tv/state/UserStore.kt`。 | 排序后按 ID 去重会直接丢掉另一条的元数据。 | 逐 ID 使用同一进度合并规则，再排序和截取。 | `LanHistoryTest` 覆盖等时间、不同时间和两个输入顺序，历史与收藏都能恢复。 |
| 15 | 高 | 直播 HLS 播放旧清单后停住，或把无扩展名的子清单当视频。涉及 `src/main/playback/filter.ts`、`proxy.ts` 和 Android、iOS 的 `LocalProxyServer`。 | 直播清单会随时间滚动，主清单、音轨和分片的相对路径需要不同代理行为。 | 区分清单和媒体，保留直播时间轴，按最终响应地址重写相对路径并允许清单更新。播放器监测时钟进展，失败时尝试备用线路，离开时释放媒体与定时器。 | Electron 模拟首线不可用并验证滚动清单多次请求、画面解码和离页释放。Android 单测和真机通过。Swift 已加测试，待运行。 |
| 16 | 高 | `src/shared/live-playlist.ts`、`live-store.ts` 中一个子列表返回错误页，刷新后完整订阅被部分结果覆盖。 | 仅判断总频道数，无法识别单个远程子列表解析为空。 | 检查各远程子列表有效行数，校验成功并写盘后才替换内存状态。 | `tests/live.test.ts` 注入第二个子列表返回 HTML 和写盘失败，旧数据保持，后续写入仍可执行。 |
| 17 | 中 | `src/renderer/LivePage.tsx` 恢复到第 1,151 个频道时，创建前面全部封面会阻塞主线程，首次点台也需加载播放器。 | 按选中位置扩展首批列表，解码模块加载与首播竞争。 | 首次仅挂载目标附近的 80 项，支持向前补页和向后增量加载，复用卡片。Android 在浏览后延迟预加载本地 HLS 代码。 | 1,200 个频道实测恢复、搜索再退出和换源通过。自动化断言挂载不超过 160 张。连续向后浏览仍会追加卡片。首播仍有慢帧，见下表。 |
| 18 | 中 | `src/renderer/styles/live.css` 在 320 像素屏幕封面行重叠，窄平板和低高度横屏的换台区受压。 | 固定行高与实际封面比例不一致，横竖屏沿用同一阅读宽度。 | 行高由封面决定，依据宽度分列，平板横屏独立滚动换台。字标按可用宽度缩放，长台名限制两行，换台列表去重。 | Chromium、WebKit 断言行间分离、字标边界及长名不溢出。620、820、1180 像素宽分别为 2、3、5 列，另测 780×610 和 700×980 播放。 |
| 19 | 中 | `src/renderer/styles/live.css` 中手机竖屏点回放，第一个时段的可见比例实测为 0。 | 320×640 的屏幕上，面板高度受限于 180 像素高的视频，日期、拖动条挤掉时段。 | 非全屏时以视口定位，手机竖屏用底部面板，横屏、全屏靠右。 | 同一小屏在两种内核下首个时段与关闭键可见比例均至少 95%，拖动、选时段、回到直播和退出全屏通过。 |
| 20 | 中 | `src/renderer/styles/topbar.css` 新增导航后，720×480 窗口搜索提示被截断，导航与操作区争抢宽度。 | 导航间距和搜索框占宽固定。 | 收紧小窗间距，允许搜索框收缩，在窄窗隐藏快捷键提示，保留快捷键和输入。 | Electron 最小窗口直播入口、搜索框可达且输入宽度大于 44 像素。搜索、设置、缩放回归通过。 |
| 21 | 中 | `scripts/versions.mjs` 同时构建桌面与移动包时，出现 `Missing iOS MARKETING_VERSION`。 | 两个构建都原地重写相同文件，读者可看到截断中的文件，配置错误也可能造成前面文件被提前更新。 | 所有配置解析和替换完成后才写入，跳过相同内容，发生变化时通过同目录临时文件逐个替换。 | `scripts/ci-release.test.mjs` 验证错误配置不会先改包版本，重复同步不改变文件时间。并行构建与 77 项发布测试通过。 |
| 22 | 中 | `src/renderer/LiveReplay.tsx`、`LivePlayer.tsx`。CCTV-1 从 71 秒拖到 35.4 秒，松手后一帧滑块回到 71 秒，约 0.7 秒后才跟上视频。离线复现选中 4 秒后显示 7.8 秒。 | 每次移动都调用视频定位，松手时清空预览，控件重新显示上一次轮询的旧值。浏览器报告的可定位范围还可能包含已过期的直播片段。 | 按住时固定时间范围，只更新预览。松手时根据最新直播清单和媒体可定位范围校正目标，一次定位并保留该值。定位结束时立即同步媒体时间。 | Electron 实播三次拖动的 `seeking` 事件从 27 次降至 3 次，快速连续拖动和按住移出后松手也通过。`e2e/quality.fixture.spec.ts` 验证暂停拖动、松手首帧、键盘微调及滑动窗口，修复前失败，修复后三轮通过。 |
| 23 | 中 | 手机旋转全屏回放进度条能点按，按住后无法沿可见方向回拖。涉及 `src/renderer/LiveReplay.tsx`、`player-coordinates.ts`、`styles/live.css`。 | 旋转后原生滑块响应方向与画面不一致，页面滚动也能打断拖动。 | 捕获触摸指针，沿播放器实际方向换算比例，在滑块上禁用滚动手势。按住预览，松手提交，取消时恢复播放位置。 | Chromium 和华为 WebView 实测按住 550 ms，从 78% 拖至 25%。松手前视频未跟随跳转，松手后到达选定位置。 |
| 24 | 低 | 手机直播详情点「搜索频道」出现绿色矩形。华为 WebView 上输入框的 `outline` 为竹青色实线，宽 1.78 CSS 像素。 | 全局 `:focus-visible` 在编译后优先于单独加载的直播页规则。此前手动安装时遗漏 `-PpandaQa`，更新了普通包，QA 包仍在使用旧资源。 | 在 `src/renderer/styles/mobile.css` 主样式包中只覆盖移动端直播搜索输入框的焦点轮廓，保留文字插入光标。补充聚焦、输入、筛选和退出回归，核对实际安装包。 | 华为实播 CCTV-2 财经，首次打开、输入和再次打开均无绿色边框，键盘正常弹出，筛选及退出后频道数为 29 → 1 → 29。见下方对比图。 |
| 25 | 高 | 内置点播直链提前失效时，中途断流后显示「未找到可用片源」。见 `src/mobile/playback.ts` 和 `e2e/mobile.spec.ts` 中的 `renews an expired MP4`。 | 重新解析时仍命中最长缓存 5 分钟的剧集目录，继续探测已失效的地址。 | 首次中断时按原线路和唯一影片 ID 查询详情，限时 2 秒。核对影片、线路与剧集后尝试新地址。详情离线或记录不匹配时保留原有重试与备选线路。 | 正式版 1.2.19 的 Web 资源在相同断流下 34 秒内未查询新地址。测试包在 WebKit、Chromium 各两次从原位置恢复并继续播放。 |

第 22 项复测覆盖桌面实播、离线直播和移动端 Chromium、WebKit 的 6 项直播测试。桌面三轮各出现一次 53–59 ms 的长任务，均在点击直播导航后、打开回放前。WebKit 最长帧间隔 359 ms。下方三轮 Android 性能数据和 Release 构建数据均采自第 22 项调整前。

### 第 15 项 iOS 直播本地复测

Swift 将 CRLF 视为一个字符。原先按 LF 切分时，子清单和分片的相对地址没有经过代理，手机和平板都取不到首个分片。修复后，主清单、音轨及子清单使用带 `.m3u8` 后缀的代理地址，媒体分片沿用原路径。低延迟直播刷新时保留上游查询串，按需转发 `_HLS_msn`、`_HLS_part`、`_HLS_skip`。

- 在 Windows 和 WSL 本地构建并校验了 303 份 iOS Web 资源。类型检查、635 项单测通过。移动端直播和爱看专项回归 9 项通过，3 项按平台跳过。WebKit 直播交互最长帧间隔 369 ms。
- 在 Linux Swift 中提取生产代码并替换网络边界，4 项检查通过。用相同的 Swift 清单改写代码和本地滚动 HLS 测试流运行编译后的移动端，iPhone 和 iPad 布局都解出了 854×480 视频。播放时间从约 6 秒前进到 42 秒，期间各读取 19 次媒体清单。回看、回到直播和离开频道通过，退出 0.8 秒后再观察 4.2 秒，没有新增请求。
- 旧版 WebKit 并行测试有一次平板用例未结束，手机和平板串行各复测两轮通过。29 个内置频道均检查了地址生成，未逐台测试公网播放。滚动 HLS 解码使用 WebKit 的 hls.js 路径，未运行苹果原生网络栈、AVFoundation 或 iPadOS 15.3.1 真机。

### 第 23、24 项真机复测

[华为手机同一区域截图](../screenshots/live-search-phone.webp) 从上到下依次为修复前聚焦、修复后聚焦、输入 CCTV-2。三张截图均截自手机系统画面。修复前最长一行有 778 个绿色像素。修复后聚焦、输入、退出再打开时，同一区域的绿色像素数均为 0。三次采样中视频均在播放，输入框均持有焦点，内外层轮廓均为 `none 0px`。

重新构建的 `app.panda.mobile.qa` 1.2.19 已留在手机上。回读 APK 的 SHA-256 与本地一致，包内 303 个 Web 文件与构建目录逐一相符。Android 真机受控 HLS 测试通过，覆盖搜索、全屏拖动和返回。此轮交互后帧间隔 P95 为 33.3 ms，最大 416.7 ms，仍有慢帧。移动端 Chromium、WebKit 直播复测 7 项通过，WebKit 跳过 Android 专属的旋转拖动用例。WebKit 有 3 项性能提示。iOS 资源已同步，未运行 iOS 原生壳。

### 第 25 项点播回归

本地测试 IPA 1.2.20（27）使用官方 1.2.19（26）的原生可执行文件，保留应用标识 `app.panda.ios`，只在该测试包隐藏直播入口。校验了 arm64 真机平台、执行权限、未签名状态和 296 个 Web 资源。类型检查、614 项单测通过。另从该包解出 Web 资源执行 14 项 WebKit 回归，全部通过，6 项触发交互性能提示。旧地址断流用例使用真实 HTTP 服务，播放超过 3 秒后断开连接，旧地址不再可用，新地址仅通过原片详情返回。运行 `npm run build:mobile` 后可用 `npm run test:e2e:mobile -- --grep "renews an expired MP4"` 复测。

Windows 上的 WebKit 回归未覆盖 iOS 原生网络代理、解码器和后台生命周期。目前没有用户设备日志，不能确定原反馈一定来自地址过期。自签后可在同一部影片、同一条线路上先连续播放 30 分钟，再分别试锁屏恢复和切换网络，记录异常时间、影片集数、线路、iOS 版本及界面提示。

## 华为 GLK-AL00 真机

Android 10，华为 WebView 114.0.5.302，1080×2310，设备现有密度覆盖值 540。使用独立 QA 包运行真实 WebView 和原生全屏、系统返回操作。测试加载生成的视频，模拟网络和存储数据，历史包含 2,000 条记录，前 60 条提供缓存。测试后已卸载本次安装的 QA 包。

[逐轮脱敏数据](../evidence/2026-12-28-android-quality.json) 记录基线每场景 1 轮、最终 APK 每场景 3 轮。页面数据来自交互后的动画帧回调和长任务观察器。视频帧由播放器计数器按阶段取差值。两种口径不能相加。

| 指标 | 基线 | 最终 APK 三轮 | 解读 |
| --- | ---: | --- | --- |
| 每轮连续读 5 次用户快照，中位数 | 45.7 ms | 8.2 / 7.9 / 11.9 ms | 最终 15 次合并中位数 8.2 ms，降约 82%。只测已加载数据的读取。 |
| 历史滚动长任务次数 | 2 | 0 / 0 / 0 | 基线累计 159 ms。 |
| 历史滚动最长帧间隔 | 250.0 ms | 83.3 / 100.0 / 133.3 ms | 最坏停顿缩短，仍有慢帧。 |
| 历史滚动帧间隔 P95 | 16.7 ms | 33.3 / 33.3 / 16.7 ms | 有两轮超过项目的 25 ms 提示线，不能据此声称滚动持续达到 60 FPS。 |
| 播放交互帧间隔 P95 | 16.7 ms | 16.7 / 16.7 / 16.7 ms | 最长帧间隔分别为 100.0、66.7、66.7 ms。 |
| 进入全屏丢帧数 / 总视频帧数 | 4/14 | 4/14、0/10、0/10 | 阶段短，切换期间仍可能感到顿挫。 |
| 全屏锁定播放丢帧数 / 总视频帧数 | 0/75 | 0/76、0/74、0/74 | 三轮合计约 9 秒，未覆盖长时发热。 |
| 解锁及退出全屏丢帧数 | 0、1 | 解锁 1 / 0 / 1，退出 0 / 1 / 0 | 同一视频元素保持播放，退出后选集位置恢复。 |

Android `gfxinfo` 覆盖整个窗口。播放场景三轮分别记录 346/625、289/603、253/646 个慢帧，基线 254/642，未出现一致下降。六次 PSS 为 201,117 至 227,346 KB。不同冷启动的结束快照无法证明长期内存稳定性。把手机卡片批次降至 6 张的试验中出现约 150 ms 的最长帧间隔，未稳定优于 9 张，最终保留 9 张。

### 直播加入后的独立复测

[三轮真机数据](../evidence/2026-12-28-live-android.json) 使用同一台手机、独立 QA 包和受控的 HLS 流。用真实触摸选台，等待画面播放，进入全屏、打开回放，按系统返回键逐层关闭并检查媒体释放。测试结束后卸载了本次安装的 QA 包。点台到起播按 `pointerdown` 到视频 `playing` 事件计算，不包含启动应用和等待公网的时间。

| 指标 | 第一轮 | 第二轮 | 第三轮 |
| --- | ---: | ---: | ---: |
| 点台到起播 | 1008.7 ms | 762.8 ms | 674.5 ms |
| 输入到下一帧 P95 | 32.6 ms | 36.6 ms | 26.7 ms |
| 交互后帧间隔 P95 | 33.3 ms | 19.7 ms | 33.3 ms |
| 最大帧间隔 | 400.0 ms | 116.6 ms | 133.3 ms |
| 超过 50 ms 的帧间隔 | 4 | 3 | 2 |
| 长任务次数 | 3 | 3 | 3 |
| Android 整窗慢帧数 / 总帧数 | 154/246 | 198/278 | 146/254 |

首次实现的一轮点台到起播为 2.82 秒，最长帧间隔约 1,017 ms。优化后第一轮最慢帧仍在点台后约 158 ms 开始，附近有媒体等待与加载事件。两轮的 P95 超过项目 25 ms 提示线。样本量小，缓存和系统调度也会影响结果，无法把改善全部归因于预加载，仍需关注首播和旋转时的卡顿。

## 直播加入后的构建与回归

| 环境 | 实测结果 |
| --- | --- |
| Node 和打包 | 类型检查、规则、版本一致性、桌面与移动构建通过。53 个文件的 611 项单测及 77 项发布检查通过。首屏静态 JS 为 150,870 字节，HLS 仍是独立的大分块。 |
| Electron | 离线全量 48 项、联网 2 项通过。最小窗口与回放细节调整后复跑直播、设置和搜索 4 项通过。联网点播与离线直播分开测试。最后 4 项有 2 项性能提示，分别为 52 ms 长任务和 91.6 ms 帧间隔。 |
| 手机和平板 Web | 含设置、搜索、历史、频道、兼容性及直播的专项 47 项通过，WebKit 跳过 Android 键盘 1 项。最后复测直播 Chromium 和 WebKit 各 3 项全部通过。WebKit 的 3 项触发性能提示，最长帧间隔 336 ms。 |
| Android | 手机与平板壳单测 29 项通过，Release lint 0 错误、12 警告，Release 和 QA Debug 均构建成功。两份 APK 分别校验 303 份资源，含完整性清单。Release APK 未签名。 |
| TV / iOS | TV 向量一致，单测 387 项、Release lint 和构建通过，保留 46 项 lint 警告。已向 iOS 同步并验证 302 份 Web 资源，Swift 测试未运行。 |

以上批次存在重叠，不叠加计算。基础审计的全量移动测试早于直播改动。复现直播界面和测试时按下列顺序运行，先构建并生成离线测试媒体。截图在 `.tmp/live-*.png`。Android 复测需按文末设置设备环境变量，可使用 `-g IPTV` 只跑直播。

```powershell
$env:PANDA_LIVE_PREVIEW = '1'
npm run test:e2e:fixture -- -g IPTV
npm run test:e2e:mobile -- --timeout 45000 -g IPTV
Remove-Item Env:PANDA_LIVE_PREVIEW
```

## 基础审计阶段的运行结果

| 环境 | 验证范围与结果 |
| --- | --- |
| Node 24.14.0 | `npm run build` 含类型检查，`npm run check:rules`、`npm run versions:check` 均通过。Vitest 52 个文件 601 项通过，发布工具 76 项通过。 |
| 选集算法 | 以同一 Node 进程对比基线和当前规则。800 个有序稀疏目录，每个抽取 10 个区间。分段、区间、下一集和续播结果一致。万集样本保留 6,568 个有效集号，每轮 20 次分段，共 11 轮，单次中位数约 0.280 → 0.060 ms。该数据仅反映规则计算。 |
| Electron | 全量离线 47 项和真实网络 2 项通过，包括元数据、搜索、筛选、播放、拖动、换线、返回、重复退出、监听器与视频节点释放。全量测试期间分别有 10 和 2 个用例触发性能提示。 |
| 移动 Web | `npm run build:mobile` 通过，首屏静态 JS 150,870 字节。全量 Chromium 116 项、WebKit 102 项通过，按环境跳过 28 项。全量有 38 项性能提示，其中 WebKit 35 项。基线曾有时间轴定位及 iPad 换线超时，追踪复跑共 10 次通过，全量及最后专项也通过，尚不能排除偶发时序问题。 |
| Android 手机与平板 | JDK 21，单测 28 项通过，Release lint 0 错误、12 警告。Release 和 QA Debug 构建通过，两份 APK 各校验 295 个 Web 文件，含完整性清单。 |
| Android TV | `node scripts/export-tv-vectors.mjs` 和 `--check` 通过。TVBox 构建、386 项单测和 Release 构建通过。Release lint 0 错误、46 警告。 |
| Android 15 模拟器 | 手机 1080×1920 和平板 1440×2560 各 2 项，TV 1080×1920 遥控焦点 1 项，串行复测全部通过。手机并行负载下曾记录 650 ms 峰值，单独复测最大 33.3 ms。设备性能报告无新增提示，TV 遥控测试未采集 Web 帧时间。 |
| iOS 共享资源 | `npm run sync:mobile:ios` 校验 294 份资源。WebKit 已测 iPhone、iPad 视口和部分旧 API 缺失情形，未运行苹果原生壳。 |

全量 UI 回归后又调整了选集查找、收藏恢复和历史渲染。以下专项与全量有重叠，不累加计数。

- 最终移动包复跑 40 项通过、4 项按环境跳过。WebKit 有 6 项性能提示，涉及续播、选集、导入目录、换线及历史编辑。
- 最终桌面包复跑离线 10 项全部通过，未触发性能提示。真实网络 2 项通过，元数据测试有一次 84 ms 长任务，播放测试出现 137.5 ms 帧间隔。仅凭本轮数据无法确定这些峰值具体由哪个调用造成。

## 复测和范围限制

1. **复测基础功能**　在依赖准备好的仓库根目录运行 `npm run check:rules`、`npm test`、`npm run test:release`、`npm run build`、`npm run build:mobile`。若缺媒体，运行 `npm run test:media`。依次执行 `npm run test:e2e:fixture`、`npm run test:e2e` 和 `npm run test:e2e:mobile`。公网验收只覆盖当次可用来源，无法保证之后所有第三方线路。弱网、超时、空页和断网恢复主要由受控响应覆盖。
2. **复测高端机、旧版 WebView 及长时播放**　本轮可用物理手机仅一台。用以下命令指定另一台 ADB 设备。先退出其他重负载程序，在 60 Hz 与设备支持的高刷新率下分别跑 3 轮，对照 `.tmp/e2e-reports/android-mobile-quality.json`。另用可控片源连续播放 30 分钟，重复全屏、切集、切网和返回，检查 `adb -s $env:PANDA_QA_SERIAL shell dumpsys gfxinfo app.panda.mobile.qa` 和 `adb -s $env:PANDA_QA_SERIAL shell dumpsys meminfo app.panda.mobile.qa` 的趋势。TV 最低 API 21、手机最低 API 24 均未实机覆盖。

```powershell
npm run sync:mobile:android
Push-Location android
try {
  .\gradlew.bat testDebugUnitTest lintRelease assembleRelease
  if ($LASTEXITCODE) { throw 'Android release check failed' }
  .\gradlew.bat -PpandaQa assembleDebug
  if ($LASTEXITCODE) { throw 'QA build failed' }
} finally { Pop-Location }
$env:PANDA_QA_SERIAL = Read-Host '输入 adb devices 中目标手机的序列号'
$env:PANDA_QA_ADB = (Get-Command adb.exe).Source
$env:PANDA_QA_PROFILE = 'mobile'
$apkDir = 'android/app/build/outputs/apk/debug'
$metadata = Get-Content "$apkDir/output-metadata.json" -Raw | ConvertFrom-Json
if ($metadata.applicationId -ne 'app.panda.mobile.qa') { throw 'Expected the QA application ID' }
$apk = Join-Path $apkDir $metadata.elements[0].outputFile
adb -s $env:PANDA_QA_SERIAL install -r $apk
if ($LASTEXITCODE) { throw 'QA install failed' }
$installed = (adb -s $env:PANDA_QA_SERIAL shell pm path app.panda.mobile.qa | Select-Object -First 1) -replace '^package:', ''
if (-not $installed) { throw 'QA package missing' }
$onDevice = adb -s $env:PANDA_QA_SERIAL shell sha256sum $installed.Trim()
if ($LASTEXITCODE -or ($onDevice -split '\s+')[0] -ne (Get-FileHash $apk).Hash) { throw 'Installed QA APK mismatch' }
npm run test:e2e:mobile -- --repeat-each=3
```

3. **补测 iOS 原生壳**　当前主机为 Windows，无法直接验证 Swift 代理、WKWebView、AirPlay 和安全区。按仓库 CI 流程，在装有 Xcode 16、XcodeGen 和 iPhone、iPad 模拟器运行时的 macOS 上执行以下步骤。另在可用的 iOS 15 和当前系统实机验证全屏方向、锁定、切线、AirPlay 断开及回到本地播放。

```bash
set -e
npm run build:mobile
npm run sync:mobile:ios
results="$PWD/.tmp/ios-results"
mkdir -p "$results"
bash ios/ci/test.sh "$results" "$PWD/.tmp/ios-core-tests" unit
xcrun simctl list devices available -j > "$results/devices.json"
node scripts/ios-simulators.mjs < "$results/devices.json" > "$results/targets.tsv"
test -s "$results/targets.tsv"
bash ios/ci/test.sh "$results" "$PWD/.tmp/ios-sim-build" simulator
```

4. **保留的警告**　未批量升级依赖、改变系统返回策略、移除方向约束或关闭 lint。可查看两端 `app/build/reports/lint-results-release.html`。TV 的列表全量刷新和静态上下文提示值得在连续切页中进一步观察。桌面和移动端的质量报告位于 `.tmp/e2e-reports/`，同一平台后续重跑会覆盖该平台报告。
