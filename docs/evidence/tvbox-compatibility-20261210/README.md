# TVBox 验收证据

完整范围、网络环境、插件指纹和限制见 [验收报告](../../reports/2026-12-10-tvbox-compatibility.md)。

- [playback.json](playback.json)：三组公开配置在 TV、桌面、Android 手机上的九组持续播放采样。
- [checks.json](checks.json)：本地最终单测、UI 回归、构建与原生渲染统计。
- [ci-validation.json](ci-validation.json)：v1.2.8 标签对应提交的最终 CI；各项任务通过，iOS Simulator 9 项原生测试及 macOS Electron 2 项回归通过。
- [release-verification.json](release-verification.json)：正式 Release 全绿，实际下载的 8 个安装包通过 SHA-256，TV/Android 证书、TV WASM 与 iOS 通用未签名包检查通过。
- [issue-verification.json](issue-verification.json)：#18、#17、#16 已按主问题修复关闭；#16 的附带输入法建议及 Huawei M6 实机验证范围单独保留。
- [native-parser-validation.json](native-parser-validation.json)：原创 DEX 夹具通过生产 Json/Mix 原生反射解析。
- [tv-js-sync-validation.json](tv-js-sync-validation.json)：同步 VM 的六个冷上下文及详情、播放地址解析；夹具媒体上游 HTTP 403，未计入实播。
- [tv-first-enabled-playback.json](tv-first-enabled-playback.json)：多路线启用时，第一条启用路线的正常倍速持续播放。
- [tv-final-first-enabled-playback.json](tv-final-first-enabled-playback.json)：最终 TV 运行代码复验，饭太硬优先、默认线路关闭，奶酪秒播 29:06 → 29:41。
- [android-facat-foreground-playback.json](android-facat-foreground-playback.json) 与 [android-wex-foreground-playback.json](android-wex-foreground-playback.json)：补充的手机前台持续播放，分别64秒和35秒，解码帧增长且丢帧为0。
- [tv-local-manager-order.json](tv-local-manager-order.json)：TV 遥控器启停和启用顺序。
- [tv-manager-after-exit.json](tv-manager-after-exit.json)：离开 TV 线路页面后，原管理网页继续切换与编辑。

截图从本轮实际生产实现的 QA 运行取得；TV 配对二维码和地址已遮盖。视频截图与 JSON 采样分别保存，不据单张画面证明持续播放。

| 配置 | TV | 桌面 | Android 手机 |
| --- | --- | --- | --- |
| 饭太硬 | [实际画面](tv-fantaiying.webp) | [实际画面](desktop-fantaiying.webp) | [实际画面](android-fantaiying.webp) |
| 肥猫 | [实际画面](tv-facat.webp) | [实际画面](desktop-facat.webp) | [前台实际画面](android-facat.webp) |
| 王二小 | [实际画面](tv-wex.webp) | [实际画面](desktop-wex.webp) | [前台实际画面](android-wex.webp) |

[TV 本地管理](tv-local-manager.webp) · [原网页离页后管理](tv-manager-after-exit.webp) · [Android 饭太硬画面](android-fantaiying.webp)
