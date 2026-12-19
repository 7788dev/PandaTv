# drpy 源模板与单文件线路配置

Windows、Linux、macOS 桌面端、Android 手机/平板、Android TV 和 iOS/iPadOS 共用 Panda 的 drpy 规则适配器。它支持本文列出的规则子集，不是完整 drpy2/drpy3 引擎。

想让 AI 根据网址生成文件？[复制 README 中的提示词](../README.md#让-ai-agent-生成线路)，附上站点网址，生成后按下方步骤上传。

## 内置清单与优先级

应用从 [official-routes.json](../resources/drpy/official-routes.json) 加载内置 DRPY 线路，目前只有「爱看（官方）」。自动播放默认先试爱看，其他目录可同时搜索。未匹配、缺集、超时或播放失败时才尝试其他已启用的片源。TV 上显式指定的首选顺序优先于默认顺序。

在播放器的「线路」中手动选定后，本次运行期间同一部作品的换集、重进和重试都沿用该选择。当前线路缺集或失效时，可重试、另选线路或点「自动选择」恢复默认策略。修改已启用的线路配置会刷新播放偏好。

- 桌面、手机、平板：打开「设置 → 线路 → 管理」，可启用或禁用内置 DRPY 线路。「查看」只显示站点和启用状态，不展示内置配置。关闭内置线路不影响用户上传的规则，也不会关闭「内置第三方片源」。
- Android TV：在「线路与直播」用遥控器启停或调整首选。**添加文件请用手机连接同一局域网，扫描电视上的二维码**，在手机管理页选择 DRPY 并上传 JSON；不需要在电视输入代码或选择文件。保存后确认线路已启用。只向受信任的手机开放配对链接。

### 上传自编规则

点击线路管理标题旁的「添加」，选择「DRPY 线路」。不支持常规线路的平台直接打开 DRPY 表单。

- 手机、平板：点「上传配置文件」选择本地 JSON，或在下方填写远程 JSON 地址，再点「添加」。选中文件后只显示文件名，改填地址会取消文件选择。
- 桌面：上传文件、粘贴 JSON 或填写远程地址，核对内容后点「添加 DRPY 线路」。

使用 UTF-8 JSON（不超过 2 MiB），支持单站或多站配置。远程地址应直接返回原始 JSON，推荐使用 HTTPS，不要用 GitHub 的 blob 页面。只导入受信任的规则，因为脚本会在爬虫运行时中执行。不要填写账号、Cookie 或临时播放凭据。

完整单站示例：[ikanpp-official.json](../resources/drpy/ikanpp-official.json)。文件沿用 TVBox 的 `sites`、`type`、`api`、`ext` 字段。Panda 内置适配器地址是 `assets://panda/drpy.js`，`ext.script` 需要包含完整的 `var rule` 脚本；普通采集站、JAR 和任意其他 assets 地址不是 DRPY 规则。下面只展示文件结构，实际编写可参考后面的两个模板。

```json
{
  "name": "我的线路",
  "sites": [{
    "key": "my-site",
    "name": "我的站点",
    "type": 3,
    "api": "assets://panda/drpy.js",
    "ext": { "script": "var rule = { /* 在这里放完整规则 */ };" }
  }]
}
```

同名本地配置再次上传会更新原分组；同一远程地址可在详情页手动「更新」，失败保留上次可用内容。站点开关依赖稳定的 key。用户配置不会发布到官方仓库。

### 存储与发布

- 桌面用户数据目录的 `drpy-routes-v1.json`、移动壳私有存储的 `drpy-routes` 保存开关、用户上传的 JSON 原文或远程地址及上次成功的快照。TV 在私有目录 `tvbox-routes.json` 保存配对上传的配置和线路顺序，内置条目只持久化开关和顺序。
- 内置清单随包分发，并按需从 [jsDelivr](https://cdn.jsdelivr.net/gh/7788dev/PandaTv@master/resources/drpy/official-routes.json) 刷新。播放先使用本机规则，后台检查更新；下载失败、校验不通过或版本过旧，继续使用可用缓存或随包版本。桌面和 TV 的独立缓存为 `default-drpy-v1.json`，移动端为 `default-drpy-v1`。不要直接编辑缓存。桌面和 TV 从私有目录读取同名 `official-routes.json` 作为本机覆盖（版本不能低于随包版本）。
- 维护者在清单里编辑 `sites`，保留稳定的 `key` 与 `groupId`；`enabled: false` 表示下线，`priority` 较大者排在前面。每次发布增加正整数 `version`。配置了 `scriptFile` 的站点要编辑对应 JS（例如 [ikanpp.js](../resources/drpy/ikanpp.js)），运行以下命令将脚本内联进清单并生成单站文件。发布清单后不需要另行下载 JS。

```powershell
npm run export:drpy
node scripts/export-drpy-routes.mjs --check
```

## 爱看规则的处理方式

爱看只保留 `sourceId` 为 `official:*`、播放入口为 `/api/play` 且携带 `exact=1` 的线路。选集保存解析入口，不保存过期的视频签名地址。会话 Cookie 只保存在当前爬虫 VM 内，不会写入线路 JSON。媒体请求使用解析接口返回的请求头，不额外携带站点登录凭据。若爱看没有官方播放地址，交给应用按优先级尝试其他线路。

## 从模板编写一个源

提供两个可改写模板：

- [`templates/html.js`](../resources/drpy/templates/html.js)：HTML 列表、详情、选集和异步解析。
- [`templates/api.js`](../resources/drpy/templates/api.js)：JSON 列表、详情和解析接口。

将模板中的示例域名、路径、字段和选择器改为你实际使用的站点。可以将 JS 放到 HTTPS 上作为 `type: 3` 的 `api`，也可以用内置 `assets://panda/drpy.js` 加 `ext.script` 打包进单文件 JSON。外部 JS 的相对导入按其最终地址解析；模板本身是经典 `var rule`，不需要 `export default`。

### 支持的规则字段

| 字段 | 含义 |
| --- | --- |
| `title`、`host`、`headers` | 源名称、HTTP(S) 站点、请求头 |
| `class_name`、`class_url` | 用 `&` 分隔的分类名称和 ID，一一对应 |
| `homeUrl`、`url`、`searchUrl`、`detailUrl` | 推荐、分类、搜索、详情地址模板 |
| `推荐`、`一级`、`搜索` | 五/七段列表选择器、异步函数，或 `js:` 片段 |
| `搜索: '*'` | 复用 `一级` 的列表解析 |
| `二级` | 详情选择器对象、异步函数、`js:` 或 `'*'` |
| `lazy` | 播放解析异步函数或 `js:` 片段 |
| `init(ext, ctx)` | 可选异步初始化；`ext.host` 可覆盖规则域名 |

URL 占位符：`fyclass` 是分类 ID，`fypage` 是页码，`**` 是搜索词，`fyid` 是详情 ID。分类、搜索词和详情 ID 会编码。`分页地址[第一页地址]` 可以为第一页指定不同路径。

列表选择器格式是 `列表;名称;图片;状态;链接`，可追加 `;年份;类型`。例如：

```javascript
一级: '.card;h2&&Text;img&&src;.status&&Text;a&&href'
// JSON 列表：先取 items 数组，再按字段路径提取。
一级: 'json:items;title;poster;status;id;year;kind'
```

`pdfa` 返回匹配的节点数组，`pdfh` 取文本或属性，`pd` 取绝对链接；选择器用 `&&` 表示逐段选择。选集列表使用 `.playlist:eq(#id)&&a`，其中 `#id` 是当前线路的下标。不要将它改写为 `.playlist:eq(#id) a`，两者在本适配器中的选择范围不同。

HTML 模板的预期节点是 `.card` 内含 `h2`、`img`、`.status` 和详情链接；详情含 `h1`、`.year` 等元信息，`.line-name` 为线路名称，每个 `.playlist` 包含该线路的选集链接。

JSON API 模板的列表响应形如：

```json
{ "items": [{ "id": "film-1", "title": "测试影片", "poster": "/poster.jpg", "status": "完结", "year": "2023", "kind": "电视剧" }] }
```

详情接口 `/api/detail/film-1` 预期返回 `title`、`year`、`kind`、`poster` 和 `lines`：

```json
{ "title": "测试影片", "year": "2023", "kind": "电视剧", "lines": [{ "name": "官方", "episodes": [{ "name": "第1集", "id": "episode-1" }] }] }
```

解析接口返回 `{ "url": "https://...", "type": "mp4", "headers": {} }`。`type` 可用 `mp4` 或 `hls`；没有后缀的 MP4 地址应提供类型提示。`parse: 0` 表示直接媒体，`parse: 1` 表示还需要网页/配置解析器。

### 函数与上下文

函数签名为 `async function(input, ctx)`。`input` 是当前请求地址（`lazy` 时是选集保存的入口），`ctx` 提供 `host`、`url`、`page`、`category`、`keyword`、`id`、`flag`、`ext`、`headers`：

```javascript
搜索: async function(input, ctx) {
  const data = await ctx.json(input);
  return { page: ctx.page, pagecount: data.hasMore ? ctx.page + 1 : ctx.page,
    list: data.items.map(item => ({ vod_id: item.id, vod_name: item.title })) };
}
```

`ctx.fetch` 返回 `{ code, content, headers, url }`，`ctx.request` 返回文本，`ctx.json` 返回 JSON；这三种便利方法对非成功 HTTP 状态抛错。全局 `req` 返回原始状态和响应体，可用于正常的签名更新、会话失效和访问错误处理。相对 URL 通过 `ctx.absolute` / `joinUrl` 转为完整地址。

全局还提供 `pdfa/pdfh/pd`、`request`、`CryptoJS` 和 `local.get/set/delete`。这些都是爬虫 VM 内的能力，不是应用页面的 DOM 或用户登录存储。跨源请求不会自动携带便利方法中的 Cookie/Authorization。

`js:` 片段可以使用 `input`、`MY_CATE`、`MY_PAGE`、`KEY`、`VOD`、`VODS`、`setResult`。列表片段写 `VODS` 或调用 `setResult`，详情写 `VOD`，播放片段将 `input` 改为播放结果。复杂的新规则推荐使用异步函数，便于明确返回值和处理错误。

尚未实现完整 drpy 的模板继承、任意宿主插件、外部 drpy 包依赖及全部预处理指令。需要这些能力的脚本应改写为本文子集，或直接提供 Panda 已支持的 JS Spider 导出接口。

## 验证改动

```powershell
npm run export:drpy
npm run typecheck
npx vitest run tests/drpy-routes.test.ts tests/drpy-spiders.test.ts tests/official-drpy-routes.test.ts tests/custom-routes.test.ts
```

回归使用生产 `JsSpiders`、DRPY 配置存储、普通 TVBox 线路导入器与播放解析器，只在 HTTP 边界提供测试响应；包含桌面/移动 Asyncify VM 和 Android TV 同步 VM。真实线路还需要在应用中搜索、选择官方线路并验证视频持续播放。不要把临时访问 Cookie、票据或带签名的视频 URL 放进配置和截图报告。
