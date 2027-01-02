# Panda 文档

安装、平台支持和本地构建见[项目首页](../README.md)。

## 使用与维护

| 我想做什么 | 入口 |
| --- | --- |
| 编写 DRPY 规则、上传 JS 文件、用手机扫码管理电视线路 | [DRPY 线路指南](drpy-source-guide.md) |
| 更新内置线路 | [DRPY 清单](../resources/drpy/official-routes.json) · [第三方片源清单](../resources/play-sources.json) |
| 选择测试范围、配置设备、复现失败和清理产物 | [测试指南](testing.md) |
| 排查起播慢、卡顿或换线失败 | [播放观测与校准](playback-calibration.md) |
| 获取构建产物、配置签名或发布版本 | [CI 与发布](ci-release.md) |

## 验收记录

报告反映当次版本、设备和网络条件。第三方线路的实播结果不代表当前可用性。

| 日期 | 报告 | 范围 |
| --- | --- | --- |
| 2027-01-03 | [长篇剧集与跨端播放验收](reports/2027-01-03-playback-and-clients.md) | 分季顺序、实播线路、全屏选集、提醒弹幕、快速拖动与电视遥控器 |
| 2027-01-02 | [找片、选集与续播易用性验收](reports/2027-01-02-user-journeys.md) | 搜索与收藏、跨频道筛选、长剧跳集、返回焦点、设置防误删、跨端操作次数与桌面耗时 |
| 2026-12-28 | [跨端质量审计与修复](reports/2026-12-28-quality-audit.md) | 直播与回放、平板布局和封面截图、播放恢复、历史与收藏、选集、真机帧时间和跨端回归 |
| 2026-12-18 | [网盘、播放线路与集数](reports/2026-12-18-playback-cloud.md) | Android 真机播放、未登录时的线路过滤、全屏切换 |
| 2026-12-16 | [v1.2.13 分支本地验收](reports/2026-12-16-release-audit.md) | TV 画面与弹幕、旧版 WebView、桌面安装包 |
| 2026-12-10 | [TVBox 兼容性](reports/2026-12-10-tvbox-compatibility.md) | 三组公开配置、插件兼容范围、v1.2.8 发布校验 |

11 月的原型、审计与交付记录可在[清理前的仓库快照](https://github.com/7788dev/PandaTv/tree/8189ac99826aed3436218c631caa9e2c78214b7e/docs)中查阅。

## 存放约定

- 长期维护的指南放在本目录。验收报告放在 [reports/](reports/)，文件名使用 `YYYY-MM-DD-主题.md`，写明版本、验证范围和未验证项。
- [screenshots/](screenshots/) 只保留项目首页引用的展示图。验收所需的脱敏样本放在 [evidence/](evidence/)，由报告链接。
- 原始日志、逐帧截图和控件树放在仓库根目录的 `.tmp/`。提交前检查截图和配置，去掉账号、Cookie、配对码和临时播放地址。
