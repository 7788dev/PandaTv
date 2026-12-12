# 同剪辑画面采样需要冻结解码时钟

ID: lesson-0001
Status: active
Scope: src/renderer/playback-alignment.ts、Player.tsx；WebKit、暂停换源、帧采样、seeked
Verified: 2026-12-12
Evidence: [生产媒体回归](../../e2e/mobile.spec.ts)、[十轮校准样本](../../.tmp/p2-optimization/budget-fixed-samples.json)、[最终移动全量：89 通过 / 13 平台跳过](../../.tmp/p2-optimization/mobile-all-final.log)
Review-when: 采样阶段、解码器、浏览器/WebView 或视频帧回调的回退策略改变时

## Symptom

WebKit 使用相同的 30 秒、24 fps 动态 MP4 换源，准备成功、采样仅约 60 ms，但相似度出现 0.828125，低于现有保护阈值，导致 `no-match` 并保留原线路。重复测试曾覆盖失败 JSON，必须先保留每轮样本才能区分匹配失败与采样超时。

## Cause

采样阶段在 seek 后再次 `play()`，会推进原本应冻结的候选时钟，动态画面因此偏离参考帧。记录同时显示 WebKit 可在准备阶段发出 `seeked` 时暂时保留旧时钟；单有该事件不能代表目标画面及时间均已就绪。媒体准备、解码和采样不能共用一个 1.2 秒窗口。

## Resolution

临时视频连接 DOM，保留原始解码尺寸。在现有 15 秒起播窗口内准备元数据并移动到参考位置，待解码后暂停；帧采样维持原 1,200 ms 上限，IPC 和准备时间另行计量。取样时保持暂停，支持视频帧回调时在 seek 前登记，旧浏览器使用动画帧回退。主播放器接管前还需确认目标位置、非 seeking 和有效解码数据；见[采样器](../../src/renderer/playback-alignment.ts)、[播放器](../../src/renderer/Player.tsx)与[校准说明](../../docs/playback-calibration.md)。

真实 HTTP 夹具延迟候选首个媒体响应 1,600 ms，Chromium/WebKit 各五轮全部通过，保持暂停与原位置；采样 p95 分别为 19 / 63 ms，已知偏移误差为 0。最终生产移动 bundle 全量也通过。未放宽匹配、时长或偏移保护；这些重复轮次是同一次排障验证，不能算作两个独立工作流。桌面 WebKit 结果不等同于 Apple 真机验收。
