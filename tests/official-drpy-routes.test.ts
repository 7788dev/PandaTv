import { afterEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { newQuickJSAsyncWASMModuleFromVariant, newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import RELEASE_ASYNC from '@jitl/quickjs-wasmfile-release-asyncify'
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync'
import { CustomRoutes, parseRoute, type RouteRead } from '../src/shared/custom-routes'
import { DrpyRoutes } from '../src/shared/drpy-routes'
import { customLines, readCustomCatalogue, readCustomDetail, resolveCustomEpisode } from '../src/shared/custom-catalogue'
import { JsSpiders, type SyncRouteRead } from '../src/shared/js-spiders'

const config = readFileSync(new URL('../resources/drpy/official-routes.json', import.meta.url), 'utf8')
const engines: JsSpiders[] = []
afterEach(() => engines.splice(0).forEach(engine => engine.dispose()))

async function engineFor(read: SyncRouteRead, sync: boolean) {
  const engine = new JsSpiders(async (url, options) => read(url, options), async () => sync
    ? (await newQuickJSWASMModuleFromVariant(RELEASE_SYNC)).newContext()
    : (await newQuickJSAsyncWASMModuleFromVariant(RELEASE_ASYNC)).newContext(), {}, sync ? read : undefined)
  engines.push(engine)
  return engine
}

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
  expect(sources.map(source => source.name)).toEqual(['爱看（官方）'])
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
  expect((await routes.get()).groups.flatMap(group => group.sites.map(site => site.key))).toEqual(['ikanpp-official'])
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
