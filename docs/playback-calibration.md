# 播放观测与校准样本

桌面和移动端在进程内最多保留 256 条阶段观测。记录目录查询、解析、候选探测、首段、首帧、起播、seek、换源、对齐准备、帧采样和卡顿的耗时与结果。样本包含作品 ID、线路 key、格式、对齐时长和偏移；不会记录媒体地址、凭据或任意错误文本，也不会上传。

`window.panda.sources.metrics()` 读取服务端观测。桌面 renderer 的观测可从 `performance.getEntriesByName('panda.playback')` 读取；移动端的服务和 renderer 共用同一份缓冲。健康统计通过 `sources.health()` 获取。对于复用用户目录的样本，开始前保留 `healthBefore`，结束时保留 `health`，汇总只使用两者之差。

可复现流程：

```sh
npm run build
npm run build:mobile
npm run test:e2e:fixture
npm run test:e2e:mobile
npm run test:e2e
node scripts/playback-metrics.mjs .tmp/calibration.json SAMPLE.json ...
```

真实桌面测试把样本写到 `.tmp/quality-live/<run>/playback-metrics.json`，使用独立用户目录。移动浏览器测试把样本写到 `.tmp/playback-samples/<browser>/`，文件名包含重复轮次、重试次数和时间戳，并作为测试附件保留，避免后续轮次覆盖失败样本；网络边界使用离线夹具。汇总按平台、设备、网络和 `fixture/live` 分组，提供各阶段 p50/p95、候选可播放率、换源成功率、拒绝原因、播放/卡顿时长及已知偏移的误差。取消的候选和换源不计入成功率分母；格式分布保留在各阶段。

候选可播放率使用已完成的探测失败与首段成功/失败结果；准备成功但首段尚未完成或被取消的候选不计入分母。汇总保留候选和换源的有效尝试数，便于判断样本量。

移动回归包含相同剪辑、可缓存的已确认偏移、时长疑似不同的剪辑，以及媒体准备超过 1.2 秒而帧采样在预算内的场景。对齐准备使用播放器现有的 15 秒起播上限，采样使用校准文件的帧预算；IPC 时间与准备时间分别观测。原有时长与画面匹配保护仍生效。

临时采样视频保持连接并按原始画面尺寸解码，准备时先移动到参考位置；支持时等待 `requestVideoFrameCallback`，旧浏览器使用动画帧回退。采样时保持暂停，在 seek 前登记帧回调，避免错过唯一的解码帧或因再次播放越过目标位置。暂停时完成换源仍保留暂停意图。缺少 User Timing 元数据支持时只关闭 performance 时间线镜像，移动端的进程内快照继续可用。

少量样本的分位数用于描述本次运行。调整 `resources/rule-calibration.json` 前应收集多个作品、线路和设备，包括不同剪辑、缺失时长、慢网络及无有效帧的负样本，并复跑共享规则、移动与 TV 检查。不要用单作品的偶然结果直接放宽保护阈值。
