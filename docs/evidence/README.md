# 回归样本与验收附件

## 回归样本

- `manifest-*.m3u8` 是播放列表回归样本，不是临时下载缓存。[向量导出脚本](../../scripts/export-tv-vectors.ts)、[TV 一致性测试](../../tv/app/src/test/java/app/panda/tv/GoldenParityTest.kt) 和 [CI 稀疏检出](../../.github/workflows/build.yml) 依赖当前路径。保留 LF 换行，不要批量改写。
- [筛选词表](filter-vocabulary.json) 和 [演职员采样](people-audit.json) 分别记录[频道筛选](../../src/main/data/taxonomy.ts)与[演职员列表](../../src/main/data/normalize.ts)的取值依据。演职员采样可用 [probe-people.mjs](probe-people.mjs) 复查。
- [豆瓣接口采样](douban-audit.json) 记录当时的响应结构，可用 [probe-douban.mjs](probe-douban.mjs) 复查。两个采样脚本都会覆盖同目录下的对应 JSON，运行后先检查差异。

## 验收附件

| 样本 | 对应报告 |
| --- | --- |
| [搜索、频道与直播前后截图和实测数据](panda-polish-20270101/) | [跨端体验、性能与 Android 模拟器回归](../reports/2027-01-01-panda-polish.md) |
| [跨端操作与界面对比截图](walkthrough-2026-12-31/) | [搜索、播放与个人片库走查](../reports/2026-12-31-client-walkthrough.md) |
| [手机实测截图与统计](playback-cloud-2026-12-18/) | [网盘、播放线路与集数](../reports/2026-12-18-playback-cloud.md) |
| [TVBox 跨端实播与发布校验](tvbox-compatibility-20261210/README.md) | [TVBox 兼容性](../reports/2026-12-10-tvbox-compatibility.md) |
