import { afterEach, expect, test } from 'vitest'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { newQuickJSAsyncWASMModuleFromVariant, newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import RELEASE_ASYNC from '@jitl/quickjs-wasmfile-release-asyncify'
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync'
import type { MediaItem } from '../src/contract/types'
import { MediaProxy } from '../src/main/playback/proxy'
import { PlaybackService } from '../src/main/playback/service'
import { matchesBundledIkan } from '../src/mobile/ios-ikan'
import { CustomRoutes, parseDrpyRoute, parseRoute, type RouteRead } from '../src/shared/custom-routes'
import { DrpyRoutes } from '../src/shared/drpy-routes'
import { customLines, drpyEditions, needsCustomDetail, readCustomCatalogue, readCustomDetail, resolveCustomEpisode } from '../src/shared/custom-catalogue'
import { JsSpiders, type SyncRouteRead } from '../src/shared/js-spiders'
import { matchRecord } from '../src/shared/playback-rules'

const config = readFileSync(new URL('../resources/drpy/official-routes.json', import.meta.url), 'utf8')
const engines: JsSpiders[] = []
afterEach(() => engines.splice(0).forEach(engine => engine.dispose()))

test('only the unchanged packaged official route uses the Apple worker', () => {
  const sites = parseDrpyRoute(config, 'official').sites
  const official = sites[0]!.source
  const uploaded = parseDrpyRoute(config, 'user').sites[0]!.source
  const call = { action: 'search', keyword: '三体', page: '1' } as const
  expect(matchesBundledIkan('ipados', official, call)).toBe(true)
  expect(matchesBundledIkan('ios', official, { action: 'detail', id: '1' })).toBe(true)
  expect(matchesBundledIkan('ios', official, { action: 'player', id: '1', flag: '4K' })).toBe(true)
  expect(matchesBundledIkan('android', official, call)).toBe(false)
  expect(matchesBundledIkan('ios', uploaded, call)).toBe(false)
  expect(matchesBundledIkan('ios', sites[1]!.source, call)).toBe(false)
  expect(matchesBundledIkan('ios', official, { action: 'home' })).toBe(false)
  const changed = JSON.parse(config)
  changed.sites[0].ext.script += '\n// updated'
  expect(matchesBundledIkan('ipados', parseDrpyRoute(JSON.stringify(changed), 'official').sites[0]!.source, call)).toBe(false)
})

async function engineFor(read: SyncRouteRead, sync: boolean) {
  const engine = new JsSpiders(async (url, options) => read(url, options), async () => sync
    ? (await newQuickJSWASMModuleFromVariant(RELEASE_SYNC)).newContext()
    : (await newQuickJSAsyncWASMModuleFromVariant(RELEASE_ASYNC)).newContext(), {}, sync ? read : undefined)
  engines.push(engine)
  return engine
}

test('TV sync engine preserves the HTTP status of a rejected official catalogue and can search again', async () => {
  const source = parseDrpyRoute(config, 'official').sites[0]!.source
  const network = officialNetwork()
  let blocked = true
  const engine = await engineFor((url, options) => {
    if (blocked) return { url, status: 403, text: '<html>Forbidden</html>' }
    return network.read(url, options)
  }, true)
  const search = () => engine.run(source, { action: 'search', keyword: '狂飙', page: '1', quick: true })
  await expect(search()).rejects.toThrow('站点请求失败（HTTP 403）')
  blocked = false
  expect(JSON.parse((await search()).text).list).toHaveLength(1)
})

function officialNetwork(options: {
  noOfficial?: boolean; wrongProvider?: boolean
  sessionUnavailableOnReuse?: boolean; unavailableOnce?: boolean
} = {}) {
  const calls: Array<{ url: URL; method: string; headers: Record<string, string>; body?: string }> = []
  let sessions = 0, usedSession = 0, ikanPlays = 0, ikanLists = 0
  let unavailablePending = Boolean(options.unavailableOnce)
  const read: SyncRouteRead = (url, request) => {
    const headers = Object.fromEntries(Object.entries(request?.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]))
    const method = request?.method ?? 'GET'
    calls.push({ url, method, headers, body: request?.body })
    let payload: unknown, text: string | undefined, status = 200, responseHeaders = {}
    if (url.origin === 'https://www.ikanpp.com') {
      if (url.pathname === '/search') text = '<a href="/title/ik005617-%E7%8B%82%E9%A3%99"><img src="/poster.jpg" alt="狂飙"></a>'
      else if (url.pathname === '/title/ik005617') text = '<h1>狂飙</h1><script type="application/ld+json">' + JSON.stringify({ '@type': 'TVSeries', name: '狂飙', datePublished: '2023-01-14', genre: ['电视剧'], countryOfOrigin: { name: '中国大陆' } }) + '</script>'
      else if (url.pathname === '/api/lines') {
        expect(headers.referer).toBe('https://www.ikanpp.com/title/ik005617')
        const ordinary = { sourceId: 'hongniu', sourceName: '普通采集', season: 1, episodes: [{ name: '第1集', url: 'https://cdn.example.org/collected.m3u8' }] }
        payload = ++ikanLists === 1 ? { pending: true, lines: [ordinary] } : { pending: false, defaultSeason: 1, lines: [ordinary, ...options.noOfficial ? [] : [
          ...['s', 'b'].map((id, index) => ({ sourceId: 'official:' + id, sourceName: index ? '蓝光专线' : '4K极速', season: 1, episodes: [1, 2].map(number => ({
            name: '第' + number + '集', url: '/api/play?id=bytevod%3Afixture&ep=' + number + '&line=official%3A' + id + '&exact=1',
          })).concat([{ name: '错误入口', url: '/api/play?id=bytevod%3Afixture&line=official%3A' + id }]) })),
          { sourceId: 'official:r', sourceName: '另一个季', season: 2, episodes: [{ name: '第1集', url: '/api/play?id=bytevod%3Afixture&line=official%3Ar&exact=1' }] },
        ]] }
        if (ikanLists > 1) expect(url.searchParams.get('wait')).toBe('1')
      } else if (url.pathname === '/__fortress/play-session') {
        expect(method).toBe('POST')
        expect(headers).not.toHaveProperty('cookie')
        expect(JSON.parse(request!.body!)).toMatchObject({ wd: false })
        payload = { ok: true, expiresIn: 600 }
        responseHeaders = { 'Set-Cookie': 'play_session=visitor-' + (++sessions) + '; Path=/; HttpOnly; Secure; SameSite=Lax' }
      } else if (url.pathname === '/api/play') {
        expect(url.searchParams.get('exact')).toBe('1')
        expect(headers.referer).toBe('https://www.ikanpp.com/title/ik005617')
        expect(headers.cookie).toBe('play_session=visitor-' + sessions)
        const playAttempt = ++ikanPlays
        if (unavailablePending) { unavailablePending = false; status = 424; payload = { error: 'unavailable' } }
        else if (playAttempt === 1 && !options.unavailableOnce) { status = 403; payload = { error: 'play_session_required' } }
        else if (options.sessionUnavailableOnReuse && usedSession === sessions) { status = 424; payload = { error: 'unavailable' } }
        else {
          usedSession = sessions
          payload = { url: 'https://cdn.example.org/official-ikan-' + url.searchParams.get('ep') + '.mp4', kind: 'mp4', line: options.wrongProvider ? 'hongniu' : url.searchParams.get('line'), headers: { 'X-Media': 'ikan' } }
        }
      } else throw Error('Unexpected Ikan endpoint: ' + url.pathname)
    } else throw Error('Only the production sources may make HTTP requests in this fixture')
    return { url, text: text ?? JSON.stringify(payload), status, headers: responseHeaders }
  }
  return { read, calls, get sessions() { return sessions } }
}

for (const sync of [false, true]) test(`bundled official config runs through the ${sync ? 'TV sync' : 'desktop/mobile async'} production engine`, async () => {
  const network = officialNetwork()
  const engine = await engineFor(network.read, sync)
  const routes = new DrpyRoutes({ read: () => null, write: () => {} }, async (url, options) => network.read(url, options))
  const sources = (await routes.pool()).sources
  expect(sources.map(source => source.name)).toEqual(['爱看（官方）', '厂长资源'])
  const source = sources[0]!
  const read: RouteRead = async (url, options) => network.read(url, options)
  const catalogue = await readCustomCatalogue(source, read, { wd: '狂飙', pg: '1' }, undefined, engine)
  const detail = await readCustomDetail(source, read, catalogue.list[0]!, undefined, engine)
  const lines = customLines(source, detail!)
  expect(lines.map(line => line.name)).toEqual(['4K极速', '蓝光专线'])
  expect(lines.map(line => line.episodes.length)).toEqual([2, 2])
  const media = await resolveCustomEpisode(source, lines[0]!.episodes[1]!, read, undefined, engine)
  expect(media).toMatchObject({ format: 'mp4', headers: { 'x-media': 'ikan' } })
  expect(media.url).toContain('official-ikan')
  expect(media.headers).not.toHaveProperty('cookie')
  expect(media.headers).not.toHaveProperty('referer')
  expect(network.sessions).toBe(2)
  expect(network.calls.filter(call => call.url.protocol === 'assets:')).toHaveLength(0)
  expect((await routes.get()).groups.flatMap(group => group.sites.map(site => site.key))).toEqual(['ikanpp-official', 'changzhang'])
})

test('desktop still exposes the bundled 厂长资源 episodes after 爱看 refuses the catalogue', async () => {
  const item: MediaItem = { id: 'db-42', title: '测试剧集', type: 'tv', year: 2025, region: '中国大陆', genres: [], poster: null, backdrop: null }
  const requested: string[] = []
  const read: SyncRouteRead = url => {
    requested.push(url.hostname + url.pathname)
    if (url.hostname === 'www.ikanpp.com') return { url, status: 403, text: 'Forbidden' }
    if (url.pathname === '/nimasile') return { url, status: 200,
      text: '<li><h3 class="dytit"><a href="/movie/42.html">测试剧集剧版</a></h3></li>' }
    if (url.pathname === '/movie/42.html') return { url, status: 200,
      text: '<div class="moviedteail_tt"><h1>测试剧集剧版</h1></div>' +
        '<ul class="moviedteail_list"><li>类型：剧情</li><li>年份：2024</li><li>地区：中国大陆</li></ul>' +
        '<div class="paly_list_btn"><a href="/v_play/1.html">第1集</a><a href="/v_play/2.html">第2集</a></div>' }
    throw Error('Unexpected route ' + url.pathname)
  }
  const routes = new DrpyRoutes({ read: () => null, write: () => {} }, async url => read(url))
  const playback = new PlaybackService({ proxy: new MediaProxy(), routes, spiders: await engineFor(read, false) })
  expect(await playback.availability(item)).toEqual({ episodes: 2 })
  expect((await playback.sources(item, 2)).list.map(line => line.name)).toEqual(['厂长资源'])
  expect(requested.sort()).toEqual(['www.4kcz.com/movie/42.html', 'www.4kcz.com/nimasile', 'www.ikanpp.com/search'])
})

test('DRPY keeps verified subject mirrors ahead of incomplete summaries and conflicting editions', () => {
  const item: MediaItem = { id: 'db-26647087', title: '三体', type: 'tv', year: 2023, region: '中国大陆', genres: [], poster: null, backdrop: null }
  const main = { vod_id: 'main', vod_name: item.title, vod_year: item.year, type_name: '国产剧', vod_area: '内地' }
  const mirror = { ...main, vod_id: 'mirror', vod_year: 2025, vod_douban_id: 26647087 }
  const unknown = { vod_id: 'unknown', vod_name: item.title }
  const conflicts = [
    { ...mirror, vod_id: 'wrong-id', vod_douban_id: 123 },
    { ...mirror, vod_id: 'wrong-area', vod_area: '美国' },
    { ...mirror, vod_id: 'weak', vod_year: 2024, vod_douban_id: 123 },
    { ...mirror, vod_id: 'wrong-season', vod_name: '三体第二季' },
  ]
  const editions = drpyEditions([unknown, ...conflicts, mirror, main], item, {})!
  expect(editions.rows).toEqual([main, mirror, unknown, ...conflicts])
  expect(editions.firstConflict).toBe(conflicts[0])
})

test.each([
  { title: '西游记', years: [1986, 1996, 2007, 1996], year: 1986, episodes: 25 },
  { title: '红楼梦', years: [1987, 2010, 1977, 1975, 1962], year: 1962, episodes: 1 },
])('desktop finds the complete Ikan edition of $title before spending its detail budget on namesakes', async ({ title, years, year, episodes }) => {
  const single = episodes === 1
  const initialResults = years.map((value, index) => ({
    vod_id: 'ik' + (100000 + index), vod_name: title, vod_year: String(value),
    type_name: value === 1962 || value === 2007 ? '电影' : '剧集',
  }))
  const target = initialResults[years.indexOf(year)]!
  const details: string[] = []
  const read: SyncRouteRead = url => {
    if (url.hostname === 'www.4kcz.com') return { url, text: '<ul></ul>', status: 200 }
    let text: string
    if (url.pathname === '/search') {
      const record = '2a:' + JSON.stringify({ initialResults }) + '\n'
      text = '<script>self.__next_f.push(' + JSON.stringify([1, record]) + ')</script>'
    } else if (url.pathname === '/api/lines') {
      const id = url.searchParams.get('title')!
      details.push(id)
      text = JSON.stringify({ lines: id === target.vod_id ? [{
        sourceId: 'official:b', sourceName: '蓝光专线',
        episodes: Array.from({ length: episodes }, (_, i) => ({
          name: single ? '正片' : '第' + (i + 1) + '集', url: '/api/play?line=official%3Ab&exact=1&ep=' + (i + 1),
        })),
      }] : [] })
    } else {
      const row = initialResults.find(entry => url.pathname === '/title/' + entry.vod_id)!
      text = '<script type="application/ld+json">' + JSON.stringify({
        '@type': row.type_name === '电影' ? 'Movie' : 'TVSeries', name: title, datePublished: row.vod_year,
      }) + '</script>'
    }
    return { url, text, status: 200 }
  }
  const routes = new DrpyRoutes({ read: () => null, write: () => {} }, async url => read(url))
  const playback = new PlaybackService({ proxy: new MediaProxy(), routes, spiders: await engineFor(read, false) })
  const item: MediaItem = { id: 'edition', title, year, type: single ? 'movie' : 'tv', genres: [], poster: null, backdrop: null }
  const hints = { single, totalEpisodes: single ? undefined : episodes }
  for (const episode of new Set([1, episodes])) {
    expect((await playback.sources(item, episode, hints)).list.map(line => line.name)).toEqual(['爱看（官方）'])
  }
  expect(details).toEqual([target.vod_id])
})

for (const sync of [false, true]) test(`Ikan finds the second year behind one 疾风劲草 search card (${sync ? 'TV' : 'desktop/mobile'})`, async () => {
  const item = { id: 'series', title: '疾风劲草', type: 'tv' as const, year: 2026, genres: [], poster: null, backdrop: null }
  const results = [
    { vod_id: 'ik100001', vod_name: item.title, vod_year: '2024', type_name: '剧集' },
    { vod_id: 'ik100002', vod_name: item.title, vod_year: '2026', type_name: '剧集', vod_pic: 'data:image/png;base64,AA==' },
  ]
  const record = '2a:' + JSON.stringify(['$', 'page', null, { children: ['$', 'search', null, { initialResults: results }] }]) + '\n'
  const chunk = (data: string) => '<script>self.__next_f.push(' + JSON.stringify([1, data]) + ')</script>'
  const readSync: SyncRouteRead = url => {
    let text: string
    if (url.pathname === '/search') {
      text = '<a href="/title/ik100001-疾风劲草"><img alt="疾风劲草"></a>' + chunk(record.slice(0, 90)) + chunk(record.slice(90)) +
        chunk('2b:{"initialResults":[]}\n')
    } else if (url.pathname === '/title/ik100002') {
      text = '<h1>疾风劲草</h1><title>疾风劲草 (2026)</title>'
    } else if (url.pathname === '/api/lines' && url.searchParams.get('title') === 'ik100002') {
      text = JSON.stringify({ lines: [{ sourceId: 'official:s', sourceName: '4K极速',
        episodes: Array.from({ length: 12 }, (_, i) => ({ name: '第' + (i + 1) + '集', url: '/api/play?line=official%3As&exact=1&ep=' + (i + 1) })),
      }] })
    } else throw Error('Unexpected Ikan request ' + url.pathname)
    return { url, text, status: 200 }
  }
  const read: RouteRead = async url => readSync(url)
  const engine = await engineFor(readSync, sync)
  const routes = new DrpyRoutes({ read: () => null, write: () => {} }, read)
  await routes.setEnabled(false)
  await routes.upload('ikanpp', readFileSync(new URL('../resources/drpy/ikanpp.js', import.meta.url), 'utf8'))
  const source = (await routes.pool()).sources[0]!
  expect(source.name).toBe('爱看（官方）')
  const { list } = await readCustomCatalogue(source, read, { wd: item.title, pg: '1' }, undefined, engine)
  expect(list.map(row => row.vod_year)).toEqual(['2024', '2026'])
  const matching = list.filter(row => matchRecord(item, row))
  expect(matching).toHaveLength(1)
  const detail = await readCustomDetail(source, read, matching[0]!, undefined, engine)
  expect(matchRecord(item, detail!)).toBeDefined()
  const episodes = customLines(source, detail!)[0]!.episodes
  expect(episodes).toHaveLength(12)
  const play = episodes[11]!.routePlay!
  expect(play.flag).toBe('4K极速')
  expect(JSON.parse(decodeURIComponent(play.entry))).toEqual({
    path: '/api/play?line=official%3As&exact=1&ep=12', line: 'official:s', referer: 'https://www.ikanpp.com/title/ik100002',
  })
})

for (const sync of [false, true]) test(`厂长资源 verifies the 剧版 suffix against the episode list and country (${sync ? 'TV' : 'desktop/mobile'})`, async () => {
  const item: MediaItem = { id: 'db-26647087', title: '三体', type: 'tv', year: 2023, region: '中国大陆', genres: [], poster: null, backdrop: null }
  const series = { name: '三体剧版', genre: '剧情犯罪科幻', area: '中国大陆', year: '2022',
    labels: Array.from({ length: 30 }, (_, index) => '第' + (index + 1) + '集') }
  const editions = [
    series,
    { ...series, name: '三体动画版' },
    { ...series, name: '三体：大史' },
    { ...series, name: '三体短篇集：平行之境' },
    { ...series, name: '三体', area: '美国', year: '2024' },
    { ...series, genre: '动画', year: '2023' },
    { ...series, genre: '电影', year: '2023' },
    { ...series, year: '2023', labels: ['正片', '国语版'] },
    { ...series, year: '2023', labels: ['', ''] },
  ]
  const readSync: SyncRouteRead = url => {
    if (url.pathname === '/nimasile') return { url, status: 200, text: editions.map((entry, index) =>
      `<li><h3 class="dytit"><a href="/movie/${index}.html">${entry.name}</a></h3></li>`).join('') }
    const detail = editions[Number(url.pathname.match(/^\/movie\/(\d+)\.html$/)?.[1])]!
    const text = `<div class="moviedteail_tt"><h1>${detail.name}</h1></div>` +
      `<ul class="moviedteail_list"><li>类型：${detail.genre}</li><li>地区：${detail.area}</li><li>年份：${detail.year}</li></ul>` +
      '<div class="paly_list_btn">' + detail.labels.map((label, index) => `<a href="/v_play/${index + 1}.html">${label}</a>`).join('') + '</div>'
    return { url, status: 200, text }
  }
  const read: RouteRead = async url => readSync(url)
  const engine = await engineFor(readSync, sync)
  const routes = new DrpyRoutes({ read: () => null, write: () => {} }, read)
  await routes.setEnabled(false)
  await routes.upload('', readFileSync(new URL('../resources/drpy/changzhang.js', import.meta.url), 'utf8'))
  const source = (await routes.pool()).sources[0]!
  const { list } = await readCustomCatalogue(source, read, { wd: item.title, pg: '1' }, undefined, engine)
  expect(list.slice(0, 5).map(row => row.vod_name)).toEqual(['三体', '三体动画版', '三体：大史', '三体短篇集：平行之境', '三体'])
  const candidates = list.filter(row => needsCustomDetail(item, row))
  expect(candidates).toHaveLength(6)
  const details = []
  for (const candidate of candidates) details.push(await readCustomDetail(source, read, candidate, undefined, engine))
  expect(details[0]).toMatchObject({ vod_name: '三体', vod_year: '2022', type_name: '电视剧', vod_area: '中国大陆' })
  expect(customLines(source, details[0]!)[0]!.episodes).toHaveLength(30)
  expect(details.map(detail => matchRecord(item, detail!))).toEqual([{ weak: true }, undefined, undefined, undefined, undefined, undefined])
})

for (const sync of [false, true]) test(`bundled 厂长资源 passes the selected page URL to lazy (${sync ? 'TV' : 'desktop/mobile'})`, async () => {
  const host = 'https://www.4kcz.com'
  const readSync: SyncRouteRead = (url, options) => {
    let text: string
    if (url.pathname === '/nimasile') {
      expect(url.searchParams.get('q')).toBe('模板影片')
      const card = '<li><h3 class="dytit"><a href="/movie/42.html">模板影片</a></h3></li>'
      text = '<ul>' + card + card + '</ul>'
    } else if (url.pathname === '/movie/42.html') {
      text = '<div class="moviedteail_tt"><h1>模板影片</h1></div><ul class="moviedteail_list"><li>年份：<a>2026</a></li></ul>' +
        '<div class="paly_list_btn"><a href="/v_play/1.html">第1集</a><a href="//www.4kcz.com/v_play/2.html">第2集</a></div>'
    } else if (url.pathname === '/v_play/1.html') {
      text = '<div class="videoplay"><iframe src="/embed?url=https%3A%2F%2Fmedia.example.org%2F1.m3u8%3Fa%3D1%26b%3D2"></iframe></div>'
    } else if (url.pathname === '/v_play/2.html') {
      text = '<iframe class="viframe" src="//player.example.org/embed"></iframe>'
    } else if (url.href === 'https://player.example.org/embed') {
      expect(options?.headers?.Referer).toBe(host + '/v_play/2.html')
      text = '<script>const mysvg = "https://media.example.org/watch/2"; art.type="mp4"; art.url=mysvg;</script>'
    } else throw Error('Unexpected example request ' + url.pathname)
    return { url, text, status: 200 }
  }
  const read: RouteRead = async (url, options) => readSync(url, options)
  const engine = await engineFor(readSync, sync)
  const routes = new DrpyRoutes({ read: () => null, write: () => {} }, read)
  const source = (await routes.pool()).sources.find(site => site.name === '厂长资源')!
  const { list } = await readCustomCatalogue(source, read, { wd: '模板影片', pg: '1' }, undefined, engine)
  expect(list).toEqual([{ vod_id: host + '/movie/42.html', vod_name: '模板影片' }])
  const detail = await readCustomDetail(source, read, list[0]!, undefined, engine)
  expect(detail).toMatchObject({ vod_name: '模板影片', vod_year: '2026' })
  const episodes = customLines(source, detail!)[0]!.episodes
  expect(episodes.map(ep => ep.routePlay)).toEqual([1, 2].map(n => ({ flag: '厂长资源', entry: host + '/v_play/' + n + '.html' })))
  expect(await resolveCustomEpisode(source, episodes[0]!, read, undefined, engine)).toMatchObject({
    url: 'https://media.example.org/1.m3u8?a=1&b=2', format: 'hls',
  })
  expect(await resolveCustomEpisode(source, episodes[1]!, read, undefined, engine)).toMatchObject({
    url: 'https://media.example.org/watch/2', format: 'mp4', headers: { referer: 'https://player.example.org/' },
  })
})

for (const sync of [false, true]) test(`the 懂片帝 example signs requests with HMAC-SHA256 and resolves official lines only (${sync ? 'TV' : 'desktop/mobile'})`, async () => {
  const sample = readFileSync(new URL('../resources/drpy/dongpiandi.js', import.meta.url), 'utf8')
  const host = 'https://dongpian9.com'
  const signKey = '8b9a908a05eac640e1ee06f52acaa741bfe4ba9e004eeffdbeb635e532e06666'
  const verifySignature = (url: URL, method: string, headers: Record<string, string>) => {
    expect(headers['x-ai-movie-site-host']).toBe('dongpian9.com')
    const ts = headers['x-ai-movie-timestamp']
    const nonce = headers['x-ai-movie-nonce']
    const sig = headers['x-ai-movie-signature']
    expect(ts).toMatch(/^\d+$/)
    expect(nonce).toMatch(/^[0-9a-f]{32}$/)
    const expected = createHmac('sha256', signKey)
      .update(`${method}\n${url.pathname}${url.search}\n${ts}\n${nonce}`)
      .digest('hex')
    expect(sig).toBe(expected)
  }
  let onlyCollected = false
  let anonymousCalls = 0
  const readSync: SyncRouteRead = (url, options) => {
    const method = (options?.method ?? 'GET').toUpperCase()
    const headers = Object.fromEntries(Object.entries(options?.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]))
    expect(url.origin).toBe(host)
    verifySignature(url, method, headers)
    let payload: unknown, status = 200, responseHeaders: Record<string, string> = {}
    if (url.pathname === '/v1/browse/catalog') {
      expect(url.searchParams.get('q')).toBe('无人知晓')
      payload = {
        cards: [{ id: 'av_work_1', title: '无人知晓', year: 2024, content_kind: 'series', poster_url: 'https://img.example.org/p.jpg', remarks: '16集全' }],
        pagination: { total: 1, limit: 24, has_more: false },
      }
    } else if (url.pathname === '/v1/catalog/av_work_1/detail') {
      payload = {
        id: 'av_work_1', title: '无人知晓', year: 2024, area: '中国大陆', content_kind: 'series',
        actors: ['张三'], directors: ['李四'], description: '简介', remarks: '16集全',
      }
    } else if (url.pathname === '/v1/catalog/av_work_1/episodes') {
      const offset = Number(url.searchParams.get('offset') || 0)
      payload = offset === 0
        ? { episodes: [{ title: '第1集', token: 'tok_ep_1' }], episode_pagination: { has_more: true, next_offset: 1 } }
        : { episodes: [{ title: '第2集', token: 'tok_ep_2' }], episode_pagination: { has_more: false } }
    } else if (url.pathname === '/v1/playback/resolve/tok_ep_1') {
      expect(url.searchParams.get('view')).toBe('compact')
      payload = {
        line_options: [
          ...(onlyCollected ? [] : [{
            id: 'playback:yj:official', provider_id: 'dong', play_from: 'Dong', label: '1080P-官方D',
            url: 'resolve://ticket_123', url_kind: 'resolve_ticket', resolved: false, resolve_mode: 'parse',
            resolve_required: true, default_priority: true, preference_weight: 999, selected: true,
          }]),
          {
            id: 'playback:yj:third', provider_id: 'zuida', play_from: 'zuidam3u8', label: '最大资源',
            url: 'https://collected.example.org/ep1.m3u8', url_kind: 'm3u8', resolved: true, resolve_mode: 'direct',
            resolve_required: false, default_priority: false, preference_weight: 765, selected: false,
          },
        ],
      }
    } else if (url.pathname === '/v1/playback/resolve-line') {
      expect(method).toBe('POST')
      expect(url.searchParams.get('view')).toBe('compact')
      expect(JSON.parse(options?.body ?? '{}')).toEqual({ ticket: 'ticket_123' })
      if (headers.cookie !== 'ai_movie_session=anon-token-1') {
        status = 401
        payload = { statusCode: 401, code: 'playback_user_session_required' }
      } else {
        payload = {
          line: {
            url: 'https://cdn.example.org/stream/ep1?X-Amz-Signature=ok',
            url_kind: 'mp4',
            resolved: true,
            label: '1080P-官方D',
          },
        }
      }
    } else if (url.pathname === '/v1/users/anonymous') {
      expect(method).toBe('POST')
      anonymousCalls += 1
      status = 201
      responseHeaders = {
        'Set-Cookie': 'ai_movie_session=; Path=/v1; Max-Age=0, ai_movie_session=anon-token-1; Path=/; HttpOnly',
      }
      payload = { object: 'user.session' }
    } else throw Error('Unexpected DongPianDi request ' + url.pathname)
    return { url, text: JSON.stringify(payload), status, headers: responseHeaders }
  }
  const read: RouteRead = async (url, options) => readSync(url, options)
  const engine = await engineFor(readSync, sync)
  const routes = new DrpyRoutes({ read: () => null, write: () => {} }, read)
  await routes.upload('', sample)
  const source = (await routes.pool()).sources.find(site => site.name === '懂片帝')!
  const { list } = await readCustomCatalogue(source, read, { wd: '无人知晓', pg: '1' }, undefined, engine)
  expect(list).toMatchObject([{ vod_id: 'av_work_1', vod_name: '无人知晓', vod_year: '2024', type_name: '电视剧' }])
  const detail = await readCustomDetail(source, read, list[0]!, undefined, engine)
  expect(detail).toMatchObject({ vod_name: '无人知晓', vod_year: '2024', vod_area: '中国大陆' })
  const lines = customLines(source, detail!)
  expect(lines.map(line => line.name)).toEqual(['懂片帝官方'])
  expect(lines[0]!.episodes).toHaveLength(2)
  expect(await resolveCustomEpisode(source, lines[0]!.episodes[0]!, read, undefined, engine)).toMatchObject({
    url: 'https://cdn.example.org/stream/ep1?X-Amz-Signature=ok',
    format: 'mp4',
  })
  expect(anonymousCalls).toBe(1)

  onlyCollected = true
  await expect(resolveCustomEpisode(source, lines[0]!.episodes[0]!, read, undefined, engine)).rejects.toThrow('官方线路')
})

test('Ikan begins loading episodes before the title page returns in the async engine', async () => {
  const network = officialNetwork()
  let loadingTitle = false
  let overlapped = false
  const read: RouteRead = async (url, options) => {
    if (url.pathname === '/title/ik005617') {
      loadingTitle = true
      await new Promise<void>(resolve => setImmediate(resolve))
      loadingTitle = false
    }
    if (url.pathname === '/api/lines' && !url.searchParams.has('wait')) overlapped = loadingTitle
    return network.read(url, options)
  }
  const engine = new JsSpiders(read, async () => (await newQuickJSAsyncWASMModuleFromVariant(RELEASE_ASYNC)).newContext())
  engines.push(engine)
  const source = parseRoute(config, 'official').sources[0]!
  const catalogue = await readCustomCatalogue(source, read, { wd: '狂飙', pg: '1' }, undefined, engine)
  const detail = await readCustomDetail(source, read, catalogue.list[0]!, undefined, engine)
  expect(customLines(source, detail!)).toHaveLength(2)
  expect(overlapped).toBe(true)
})

test('bundled Ikan official rule starts a fresh visitor session for each episode', async () => {
  const network = officialNetwork({ sessionUnavailableOnReuse: true })
  const engine = await engineFor(network.read, false)
  const source = parseRoute(config, 'official').sources[0]!
  const read: RouteRead = async (url, options) => network.read(url, options)
  const catalogue = await readCustomCatalogue(source, read, { wd: '狂飙', pg: '1' }, undefined, engine)
  const detail = await readCustomDetail(source, read, catalogue.list[0]!, undefined, engine)
  const episodes = customLines(source, detail!)[0]!.episodes

  const first = await resolveCustomEpisode(source, episodes[0]!, read, undefined, engine)
  const second = await resolveCustomEpisode(source, episodes[1]!, read, undefined, engine)
  expect(first.url).toContain('official-ikan-1.mp4')
  expect(second.url).toContain('official-ikan-2.mp4')
  expect(network.sessions).toBe(3)
  expect(network.calls.filter(call => call.url.pathname === '/api/play').map(call => call.url.searchParams.get('ep'))).toEqual(['1', '1', '2'])
})

test('bundled Ikan official rule retries once with a new session after an unavailable response', async () => {
  const network = officialNetwork({ unavailableOnce: true })
  const engine = await engineFor(network.read, false)
  const source = parseRoute(config, 'official').sources[0]!
  const read: RouteRead = async (url, options) => network.read(url, options)
  const catalogue = await readCustomCatalogue(source, read, { wd: '狂飙', pg: '1' }, undefined, engine)
  const detail = await readCustomDetail(source, read, catalogue.list[0]!, undefined, engine)
  const episode = customLines(source, detail!)[0]!.episodes[0]!

  const media = await resolveCustomEpisode(source, episode, read, undefined, engine)
  expect(media.url).toContain('official-ikan-1.mp4')
  expect(network.sessions).toBe(2)
})

test('official JSON never substitutes collected lines when a title has no official provider', async () => {
  const network = officialNetwork({ noOfficial: true })
  const engine = await engineFor(network.read, false)
  const source = parseRoute(config, 'official').sources[0]!
  const read: RouteRead = async (url, options) => network.read(url, options)
  const catalogue = await readCustomCatalogue(source, read, { wd: '狂飙', pg: '1' }, undefined, engine)
  const detail = await readCustomDetail(source, read, catalogue.list[0]!, undefined, engine)
  expect(customLines(source, detail!)).toEqual([])
  expect(network.calls.some(call => call.url.pathname === '/api/play')).toBe(false)
})

test('official lazy refuses a parsed result from a collected provider', async () => {
  const network = officialNetwork({ wrongProvider: true })
  const engine = await engineFor(network.read, false)
  const source = parseRoute(config, 'official').sources[0]!
  const read: RouteRead = async (url, request) => network.read(url, request)
  const catalogue = await readCustomCatalogue(source, read, { wd: '狂飙', pg: '1' }, undefined, engine)
  const detail = await readCustomDetail(source, read, catalogue.list[0]!, undefined, engine)
  const episode = customLines(source, detail!)[0]!.episodes[1]!
  await expect(resolveCustomEpisode(source, episode, read, undefined, engine)).rejects.toThrow('所选官方线路')
})

test('saving an unchanged remote JSON URL refreshes its rules atomically and preserves the enabled group', async () => {
  const address = 'https://config.example.org/official-routes.json'
  let revision = '第一版', offline = false, saved: string | null = null, requests = 0
  const read: RouteRead = async url => {
    expect(url.href).toBe(address)
    if (offline) throw Error('network unavailable')
    requests++
    return { url, text: JSON.stringify({ sites: [{ key: 'remote', type: 3, api: 'assets://panda/drpy.js', ext: { script:
      `var rule = {host:'https://video.example.org',class_name:'${revision}',class_url:'movie'};` } }] }), status: 200 }
  }
  const engine = await engineFor(() => { throw Error('A rule-only home must not request the network') }, false)
  const routes = new CustomRoutes({ read: () => saved, write: value => { saved = value } }, read, engine)
  const group = (await routes.add('统一管理', address)).routes[0]!
  await routes.setEnabled(group.id, true)
  const first = await routes.pool()
  expect(JSON.parse((await engine.run(first.sources[0]!, { action: 'home' })).text).class[0].type_name).toBe('第一版')
  revision = '第二版'
  expect((await routes.edit(group.id, group.name, address)).routes[0]).toMatchObject({ id: group.id, name: '统一管理', enabled: true })
  const second = await routes.pool()
  expect(first.signal.aborted).toBe(true)
  expect(JSON.parse((await engine.run(second.sources[0]!, { action: 'home' })).text).class[0].type_name).toBe('第二版')
  expect(requests).toBe(2)
  const previous = saved
  offline = true
  await expect(routes.edit(group.id, group.name, address)).rejects.toThrow()
  expect(saved).toBe(previous)
  expect(second.signal.aborted).toBe(false)
  expect(await routes.config(group.id)).toBe(address)
})

test('only the known built-in drpy entry may use assets as a site API', async () => {
  const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('No asset may be fetched') })
  await expect(routes.add('unsupported', JSON.stringify({ sites: [{ type: 3, api: 'assets://panda/arbitrary.js' }] }))).rejects.toThrow()
  await expect(routes.add('missing script', JSON.stringify({ sites: [{ type: 3, api: 'assets://panda/drpy.js' }] }))).resolves.toHaveProperty('routes')
  const source = parseRoute(JSON.stringify({ sites: [{ type: 3, api: 'assets://panda/drpy.js' }] }), 'missing').sources[0]!
  const engine = await engineFor(() => { throw Error('Unexpected network') }, false)
  await expect(engine.run(source, { action: 'home' })).rejects.toThrow('规则代码')
})
