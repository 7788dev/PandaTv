# TVBox 验收证据

完整范围、网络环境、插件指纹和限制见 [验收报告](../../tvbox-compatibility-20261210.md)。

- [playback.json](playback.json)：三组公开配置在 TV、桌面、Android 手机上的九组持续播放采样。
- [checks.json](checks.json)：本地最终单测、UI 回归、构建与原生渲染统计。
- [native-parser-validation.json](native-parser-validation.json)：原创 DEX 夹具通过生产 Json/Mix 原生反射解析。
- [tv-js-sync-validation.json](tv-js-sync-validation.json)：同步 VM 的六个冷上下文及详情、播放地址解析；夹具媒体上游 HTTP 403，未计入实播。
- [tv-first-enabled-playback.json](tv-first-enabled-playback.json)：多路线启用时，第一条启用路线的正常倍速持续播放。
- [tv-local-manager-order.json](tv-local-manager-order.json)：TV 遥控器启停和启用顺序。
- [tv-manager-after-exit.json](tv-manager-after-exit.json)：离开 TV 线路页面后，原管理网页继续切换与编辑。

截图从本轮实际生产实现的 QA 运行取得；TV 配对二维码和地址已遮盖。视频截图与 JSON 采样分别保存，不据单张画面证明持续播放。

| 配置 | TV | 桌面 |
| --- | --- | --- |
| 饭太硬 | [实际画面](tv-fantaiying.webp) | [实际画面](desktop-fantaiying.webp) |
| 肥猫 | [实际画面](tv-facat.webp) | [实际画面](desktop-facat.webp) |
| 王二小 | [实际画面](tv-wex.webp) | [实际画面](desktop-wex.webp) |

[TV 本地管理](tv-local-manager.webp) · [原网页离页后管理](tv-manager-after-exit.webp) · [Android 饭太硬画面](android-fantaiying.webp)
