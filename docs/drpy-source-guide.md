# Panda DRPY 源编写指南

**用 JavaScript 写规则，向 Panda 导入 UTF-8 JSON。** 一个站点对应 `sites` 中的一项。一个 JSON 可以收录多个站点，文件上限 2 MiB。

| 你手头的内容 | 从这里开始 |
| --- | --- |
| 已打包的线路 JSON | [直接导入](#导入与验证) · [完整单站示例](../resources/drpy/ikanpp-official.json) |
| 搜索结果是 HTML 页面 | [html.js](../resources/drpy/templates/html.js) 按 CSS 选择器提取影片和选集 |
| 搜索接口返回 JSON | [api.js](../resources/drpy/templates/api.js) 按字段路径取值，按接口组织选集 |

两个模板都使用示例域名。复制其中一个为 `my-site.js`，根据目标站点修改 `host`、请求路径和字段。Panda 各端共用下文列出的 DRPY 规则子集。依赖模板继承、预处理指令或第三方插件的规则需要先改写。

## 写通搜索、详情和播放

用同一部作品的两集验证整条链路。

| 阶段 | 输入 | 应得到的结果 |
| --- | --- | --- |
| `搜索` | `searchUrl` 中的 `**` 和 `fypage` | 每项至少有 `vod_id`、`vod_name`。补充 `vod_year` 和 `type_name` 有助于区分同名作品 |
| `二级` | `ctx.id` 为上一步的 `vod_id` | 影片名、线路名 `vod_play_from`、各线路选集 `vod_play_url` |
| `lazy` | `input` 为选集入口，`ctx.flag` 为线路名 | 当前集的媒体 URL、格式和必要的请求头 |

### 搜索

列表选择器按 `列表;名称;图片;状态;链接或ID;年份;类型` 排列。最后两段可省略，中间的空字段保留分号。`搜索: '*'` 复用 `一级` 的解析方式，地址仍取 `searchUrl`。

```js
// HTML 模板。每个 .card 对应一部影片，详情链接会补全为绝对地址。
一级: '.card;h2&&Text;img&&src;.status&&Text;a&&href'

// API 模板。items 必须是数组，嵌套字段可写成 data.items。
一级: 'json:items;title;poster;status;id;year;kind'
```

例如，API 模板从以下响应取出 `film-1`，再请求 `/api/detail/film-1`。

```json
{
  "items": [
    { "id": "film-1", "title": "模板影片", "year": "2023", "kind": "电视剧" }
  ]
}
```

### 详情和选集

HTML 模板用 `tabs` 找线路名，用 `lists: '.playlist:eq(#id)&&a'` 找各线路下的选集。`#id` 从 0 开始，`&&` 表示在上一步选中的节点内继续查找。`list_text` 取集名，`list_url` 取选集入口。

API 模板将以下响应转成一条线路、两集视频。

```json
{
  "title": "模板影片", "year": "2023", "kind": "电视剧",
  "lines": [{
    "name": "高清",
    "episodes": [{ "name": "第1集", "id": "ep-1" }, { "name": "第2集", "id": "ep-2" }]
  }]
}
```

```text
vod_play_from = 高清
vod_play_url  = 第1集$ep-1#第2集$ep-2
```

`$` 分隔集名和入口，`#` 分隔选集，`$$$` 分隔线路。多线路时两个字段按相同顺序拼接。清理名称中的 `$` 和 `#`，对含分隔符的 ID 先编码，到 `lazy` 再解码。

### 播放

选集保存稳定的 ID 或解析入口。用户点第 2 集时，API 模板请求 `/api/resolve?id=ep-2`，读取当前有效的播放地址。

```json
{ "url": "https://media.example.org/watch/ep-2", "type": "mp4", "headers": {} }
```

`lazy` 将响应映射为播放器需要的字段。

```js
return { parse: 0, url: media.url, type: media.type, header: media.headers || {} };
```

- `parse: 0` 表示直连媒体。类型用 `mp4` 或 `hls`。无后缀的 MP4 地址要明确写 `type: 'mp4'`。
- 选集入口本身就是媒体 URL 时，可直接返回 `{ parse: 0, url: input }`。`parse: 1` 表示还需进一步解析。

## 打包为单文件 JSON

在 `my-site.js` 同目录创建 `pack.mjs`。规则文件中定义 `var rule = { ... }`，由 `JSON.stringify` 处理换行和引号。

```js
import { readFileSync, writeFileSync } from 'node:fs'

const script = readFileSync('my-site.js', 'utf8')
const config = {
  name: '我的线路',
  sites: [{
    key: 'my-site',
    name: '我的站点',
    type: 3,
    api: 'assets://panda/drpy.js',
    ext: { script },
  }],
}
writeFileSync('my-site.json', JSON.stringify(config, null, 2), 'utf8')
```

在该目录运行以下命令，上传生成的 **`my-site.json`**。

```sh
node --check my-site.js
node pack.mjs
```

- `name` 是配置分组名，`sites[].name` 是站点名。多站点时为每项分配唯一、稳定的 `key`，更新时沿用原值以保留开关。
- `type: 3` 配合 `assets://panda/drpy.js` 时，`ext.script` 存完整脚本文本。若单独托管脚本，可把 `api` 改为直接返回 `.js` 或 `.mjs` 文件的 HTTPS 地址并省去 `ext.script`。导入入口仍接收 JSON。

## 导入与验证

- **桌面、手机和平板** 打开「设置 → 线路 → 管理 → 添加」，选择「DRPY 线路」，上传 JSON 或填写直接返回 JSON 的 HTTPS 地址。桌面端还可粘贴 JSON。
- **Android TV** 打开「设置 → 线路与直播」，用同一局域网的手机扫码，在手机管理页选择 DRPY 并上传 JSON。

确认分组和站点已启用。打开测试作品，在播放器的「线路」菜单手动选中新站点，检查集数、首帧、拖动进度和换集。切回「自动选择」可恢复默认选线。

| 现象 | 优先检查 |
| --- | --- |
| 导入失败 | 文件是否为 JSON，远程地址是否返回网页，`key` 是否重复，是否混入采集接口或 JAR |
| 搜不到目标影片 | 检查搜索词编码、列表路径、标题与 ID。`json:` 路径应指向数组 |
| 有影片但缺集或串线 | 对照每条线路的选集顺序，检查 `#id`、分隔符和空线路 |
| 能选集但播放失败 | 确认 `lazy` 返回当前集的媒体地址、`type` 和 `header`。在响应中排查过期地址或 HTML 错误页 |

桌面和移动端按分组名更新本地配置，按地址更新远程配置。远程更新失败时保留上次可用版本。只导入可信脚本，配置文件中应避免写入账号、Cookie 和临时凭据。

## 规则速查

| 字段或方法 | 用法 |
| --- | --- |
| `title`、`host`、`headers` | 站点名、HTTP(S) 根地址、默认请求头。`ext.host` 可覆盖 `host` |
| `homeUrl`、`url`、`searchUrl`、`detailUrl` | 推荐、分类、搜索、详情地址。`fyclass`、`fypage`、`**`、`fyid` 分别代表分类 ID、页码、搜索词、影片 ID。`分页地址[首页地址]` 为第一页指定单独路径 |
| `class_name`、`class_url` | 用 `&` 分隔的分类名称和 ID，顺序一一对应 |
| `推荐`、`一级`、`搜索` | 列表选择器或异步函数。函数返回影片数组或 `{ list, page, pagecount }` |
| `二级`、`lazy` | 详情可用选择器对象、函数或 `'*'`。播放解析用函数返回媒体信息 |
| `init(ext, ctx)` | 可选的异步初始化入口 |
| `async function(input, ctx)` | 除 `init` 外的函数签名。`ctx` 提供 `host`、`url`、`page`、`category`、`keyword`、`id`、`flag`、`ext`、`headers` |
| `ctx.fetch`、`ctx.request`、`ctx.json` | 依次返回 `{ code, content, headers, url }`、文本、解析后的 JSON。非 2xx 响应抛错 |
| `pdfa`、`pdfh`、`pd`、`ctx.absolute` | 取节点数组、取文本或属性、取绝对链接、补全相对地址 |
| `js:` 片段 | 列表写 `VODS` 或调用 `setResult`，详情写 `VOD`，播放结果赋给 `input` |

## 维护内置线路

内置「爱看（官方）」的规则见 [ikanpp.js](../resources/drpy/ikanpp.js)。修改 `scriptFile` 对应的源码，在 [official-routes.json](../resources/drpy/official-routes.json) 中递增 `version`，保留 `key` 和 `groupId`。在仓库根目录重新生成内联清单和单站 JSON，并运行回归测试。

```sh
npm run export:drpy
node scripts/export-drpy-routes.mjs --check
npx vitest run tests/drpy-routes.test.ts tests/drpy-spiders.test.ts tests/official-drpy-routes.test.ts
```
