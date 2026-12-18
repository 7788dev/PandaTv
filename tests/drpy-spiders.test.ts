import { afterEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { newQuickJSAsyncWASMModuleFromVariant, newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import RELEASE_ASYNC from '@jitl/quickjs-wasmfile-release-asyncify'
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync'
import { parseRoute, type RouteRead } from '../src/shared/custom-routes'
import { customLines, readCustomCatalogue, readCustomDetail, resolveCustomEpisode } from '../src/shared/custom-catalogue'
import { JsSpiders } from '../src/shared/js-spiders'

const engines: JsSpiders[] = []
afterEach(() => engines.splice(0).forEach(engine => engine.dispose()))

for (const sync of [false, true]) test(`drpy rules execute search, detail and async lazy in the ${sync ? 'TV sync' : 'mobile/desktop async'} host`, async () => {
  const calls: string[] = []
  const script = `var rule = {
    title: '规则测试', host: 'https://catalog.example.org', class_name: '电影&剧集', class_url: '1&2',
    searchUrl: '/search?q=**&page=fypage', url: '/category/fyclass?page=fypage',
    一级: '.card;h2&&Text;img&&src;.status&&Text;a&&href', 搜索: '*',
    二级: { title: 'h1&&Text;.type&&Text', desc: '.status&&Text;.year&&Text', img: 'img&&src',
      tabs: '.line-name', lists: '.playlist:eq(#id)&&a', list_text: 'a&&Text', list_url: 'a&&href' },
    lazy: async function(input, ctx) {
      await Promise.resolve();
      return {parse: 0, url: (await ctx.json(input)).url, header: {Referer: ctx.host + '/'}};
    }
  };`
  const readSync = (url: URL) => {
    calls.push(url.href)
    const text = url.pathname.endsWith('.js') ? script : url.pathname === '/search'
      ? '<article class="card"><h2>测试影片</h2><img src="/poster.jpg"><span class="status">完结</span><a href="/detail/1">详情</a></article>'
      : url.pathname === '/detail/1'
        ? '<h1>测试影片</h1><span class="type">电视剧</span><span class="year">2023</span><span class="status">全2集</span><b class="line-name">高清</b><div class="playlist"><a href="/resolve/1">第1集</a><a href="/resolve/2">第2集</a></div>'
        : JSON.stringify({ url: 'https://media.example.org/episode.m3u8' })
    return { url, text, status: 200 }
  }
  const read: RouteRead = async url => readSync(url)
  const [source] = parseRoute(JSON.stringify({ sites: [{ key: 'drpy', type: 3, api: 'https://scripts.example.org/drpy.js' }] }), 'drpy').sources
  const engine = new JsSpiders(read, async () => sync
    ? (await newQuickJSWASMModuleFromVariant(RELEASE_SYNC)).newContext()
    : (await newQuickJSAsyncWASMModuleFromVariant(RELEASE_ASYNC)).newContext(), {}, sync ? readSync : undefined)
  engines.push(engine)
  const home = JSON.parse((await engine.run(source!, { action: 'home' })).text)
  expect(home.class).toEqual([{ type_id: '1', type_name: '电影' }, { type_id: '2', type_name: '剧集' }])
  const catalogue = await readCustomCatalogue(source!, read, { wd: '测试影片', pg: '1' }, undefined, engine)
  expect(catalogue.list[0]).toMatchObject({ vod_id: 'https://catalog.example.org/detail/1', vod_name: '测试影片' })
  const detail = await readCustomDetail(source!, read, catalogue.list[0]!, undefined, engine)
  expect(detail).toMatchObject({ vod_name: '测试影片', type_name: '电视剧', vod_year: '2023' })
  const [line] = customLines(source!, detail!)
  expect(line!.episodes).toHaveLength(2)
  expect((await resolveCustomEpisode(source!, line!.episodes[0]!, read, undefined, engine))).toMatchObject({
    url: 'https://media.example.org/episode.m3u8', headers: { referer: 'https://catalog.example.org/' },
  })
  expect(calls).toContain('https://catalog.example.org/search?q=%E6%B5%8B%E8%AF%95%E5%BD%B1%E7%89%87&page=1')
  expect(calls.filter(url => url.startsWith('assets://'))).toEqual([])
})

test('drpy JSON selectors and js snippets return a recognized empty catalogue and keep callbacks in the guest VM', async () => {
  const script = `var rule = {
    host: 'https://catalog.example.org', searchUrl: '/search?q=**',
    搜索: 'json:data.rows;title;poster;status;id',
    二级: 'js: const data = await request(input); VOD = JSON.parse(data);',
    lazy: 'js: input = {parse: 0, url: input};'
  };`
  const read: RouteRead = async url => ({ url, text: url.pathname.endsWith('.js') ? script : JSON.stringify({ data: { rows: [] } }), status: 200 })
  const [source] = parseRoute(JSON.stringify({ sites: [{ type: 3, api: 'https://scripts.example.org/snippets.js' }] }), 'snippets').sources
  const engine = new JsSpiders(read, async () => (await newQuickJSAsyncWASMModuleFromVariant(RELEASE_ASYNC)).newContext()); engines.push(engine)
  expect(await readCustomCatalogue(source!, read, { wd: '不存在', pg: '1' }, undefined, engine)).toMatchObject({ identified: true, empty: true, list: [] })
  expect(JSON.parse((await engine.run(source!, { action: 'player', flag: '', id: 'https://media.example.org/clip.mp4' })).text))
    .toMatchObject({ parse: 0, url: 'https://media.example.org/clip.mp4' })
})

for (const kind of ['html', 'api']) for (const sync of [false, true]) test(`published ${kind} template plays in the ${sync ? 'TV sync' : 'desktop/mobile async'} production engine`, async () => {
  const script = readFileSync(new URL('../resources/drpy/templates/' + kind + '.js', import.meta.url), 'utf8')
  const readSync = (url: URL) => {
    let text: string
    if (url.pathname.endsWith('.js')) text = script
    else if (kind === 'api') text = url.pathname === '/api/detail/film-1'
      ? JSON.stringify({ title: '模板影片', year: '2023', kind: '电视剧', poster: '/poster.jpg', lines: [{ name: '官方', episodes: [{ name: '第1集', id: 'ep-1' }, { name: '第2集', id: 'ep-2' }] }] })
      : url.pathname === '/api/resolve' ? JSON.stringify({ url: 'https://media.example.org/template.mp4', type: 'mp4' })
        : JSON.stringify({ items: [{ id: 'film-1', title: '模板影片', poster: '/poster.jpg', status: '全2集', year: '2023', kind: '电视剧' }] })
    else text = url.pathname === '/detail/film-1'
      ? '<h1>模板影片</h1><span class="type">电视剧</span><span class="year">2023</span><img class="poster" src="/poster.jpg"><span class="line-name">官方</span><div class="playlist"><a href="/resolve/ep-1">第1集</a><a href="/resolve/ep-2">第2集</a></div>'
      : url.pathname.startsWith('/resolve/') ? JSON.stringify({ url: 'https://media.example.org/template.mp4', type: 'mp4' })
        : '<article class="card"><h2>模板影片</h2><img src="/poster.jpg"><span class="status">全2集</span><a href="/detail/film-1">详情</a></article>'
    return { url, text, status: 200 }
  }
  const read: RouteRead = async url => readSync(url)
  const source = parseRoute(JSON.stringify({ sites: [{ type: 3, api: 'https://scripts.example.org/' + kind + '.js' }] }), 'template').sources[0]!
  const engine = new JsSpiders(read, async () => sync
    ? (await newQuickJSWASMModuleFromVariant(RELEASE_SYNC)).newContext()
    : (await newQuickJSAsyncWASMModuleFromVariant(RELEASE_ASYNC)).newContext(), {}, sync ? readSync : undefined)
  engines.push(engine)
  const home = JSON.parse((await engine.run(source, { action: 'home' })).text)
  expect(home.class).toEqual([{ type_id: 'movie', type_name: '电影' }, { type_id: 'series', type_name: '剧集' }])
  expect(home.list[0].vod_name).toBe('模板影片')
  const catalogue = await readCustomCatalogue(source, read, { wd: '模板影片', pg: '1' }, undefined, engine)
  const detail = await readCustomDetail(source, read, catalogue.list[0]!, undefined, engine)
  expect(detail).toMatchObject({ vod_name: '模板影片', vod_year: '2023', type_name: '电视剧' })
  const lines = customLines(source, detail!)
  expect(lines[0]!.episodes).toHaveLength(2)
  expect(await resolveCustomEpisode(source, lines[0]!.episodes[1]!, read, undefined, engine)).toMatchObject({ url: 'https://media.example.org/template.mp4', format: 'mp4' })
})
