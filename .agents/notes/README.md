# Panda 项目记忆索引

Memory-Schema: 3

先读适用的项目指令，按模块、路径或关键词选读下表。`implemented` 是已落地决定，`accepted` 是已确认但尚未落地的方案，`active` 是有适用范围的经验。核对代码和配置，历史记录沿 `Superseded-by` 找继任者。索引不足时只在已有的 `.agents/notes/` 内定向检索。

查询和检查只读，发现冲突或断链时报告。明确要求记录、整理或项目指令已授权相关维护时，再读[维护规则](MAINTENANCE.md)。

## 项目资料入口

复用现有资料，配置和实现以相应源码为准；历史验收报告按当时的版本和验证范围解读。

| 用途 | 现有来源 |
|---|---|
| 架构、模块边界、贡献与验证规则 | [项目指令](../../AGENTS.md) |
| 产品能力、各端构建步骤与目录说明 | [项目说明](../../README.md) |
| 实际 npm 命令、依赖与桌面打包配置 | [package.json](../../package.json) |
| 各端版本定义 | [versions.json](../../versions.json) |
| CI 与正式发版流程 | [发布说明](../../docs/ci-release.md)、[构建工作流](../../.github/workflows/build.yml) |

## 现行与待定记录

| 主题 | 适用模块或路径、检索词 | 状态 | 记录 |
|---|---|---|---|
| 同剪辑帧采样与暂停换源 | src/renderer/playback-alignment.ts、Player.tsx；WebKit、解码时钟、seeked、采样预算 | active | [lesson-0001](lesson-0001-webkit-frame-sampling.md) |

## 工作流入口

| 适用场景 | 工作流 |
|---|---|

## 历史记录

| 主题 | 适用模块或路径、检索词 | 状态 | 记录 |
|---|---|---|---|
