import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import type { MediaItem } from '../src/contract/types'
import { extra } from '../src/copy.extra'
import { MediaProxy } from '../src/main/playback/proxy'
import { PlaybackService } from '../src/main/playback/service'
import { loadSourceRules } from '../scripts/local-source-rules'
import type { SourceRules } from '../src/shared/playback-rules'
import { RemoteSourceRules } from '../src/shared/source-rules'
import { SourceHealthStore } from '../src/main/health/store'
import { parseRuleCalibration } from '../src/main/health/config'
import { CustomRoutes } from '../src/shared/custom-routes'
import { DrpyRoutes } from '../src/shared/drpy-routes'
import { EpisodeLoginRequiredError, type LocalSpiders } from '../src/shared/local-spiders'

const transport = vi.hoisted(() => ({ getText: vi.fn(), openPublic: vi.fn() }))
vi.mock(import('../src/main/playback/network'), async original => ({ ...await original(), ...transport }))

const movie: MediaItem = { id: 'db-41', title: '回归影片', type: 'movie', year: 2023, genres: [], poster: null, backdrop: null }
const serial: MediaItem = { ...movie, id: 'db-42', title: '回归剧集', type: 'tv', episodes: 3 }
const mp4 = Buffer.from('000000186674797069736f6d0000000069736f6d6d703432', 'hex')
const proxies: MediaProxy[] = []
const responses: PassThrough[] = []
const failures: string[] = []
const healthStores: SourceHealthStore[] = []
const healthDirs: string[] = []
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function rules(keys = ['a', 'b', 'c']): SourceRules {
  return { ...loadSourceRules(), sources: keys.map((key, i) => ({ key, name: key, api: `https://${key}.catalog.example.org/api`, enabled: true, priority: 20 - i, adPaths: [], fingerprints: [] })) }
}
async function singleOfficialSite() {
  const routes = new DrpyRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import') })
  const snapshot = await routes.get()
  for (const site of snapshot.groups.flatMap(group => group.sites).slice(1)) await routes.setSiteEnabled(site.id, false)
  return routes
}
async function service(keys?: string[], options: Partial<ConstructorParameters<typeof PlaybackService>[0]> = {}) {
  const config = rules(keys)
  const proxy = new MediaProxy({ rules: config })
  await proxy.start()
  proxies.push(proxy)
  return new PlaybackService({ proxy, rules: config, searchGraceMs: 10, betterPictureMs: 20, firstSegmentGraceMs: 100, turnMs: 100, onSourceFailure: (key, reason) => failures.push(`${key}: ${reason}`), ...options })
}
function health() {
  const config = parseRuleCalibration(JSON.parse(readFileSync('resources/rule-calibration.json', 'utf8')))
  const dir = mkdtempSync(join(tmpdir(), 'panda-admission-health-'))
  healthDirs.push(dir)
  const store = new SourceHealthStore(join(dir, 'health.json'), config.health, config.budget)
  healthStores.push(store)
  return store
}
function catalogue(item = movie, format = 'mp4') {
  transport.getText.mockImplementation(async (raw: string) => {
    const url = new URL(raw), source = url.hostname.split('.')[0]
    if (!url.hostname.includes('.catalog.')) {
      const quality = source === 'a' ? '480' : '720'
      return { url, text: url.pathname.endsWith('master.m3u8')
        ? `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=${quality === '480' ? '854x480' : '1280x720'}\nmain.m3u8\n`
        : '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nfirst.ts\n#EXT-X-ENDLIST\n' }
    }
    const entries = item.type === 'movie' ? [`正片$https://${source}.media.example.org/episode-1.${format}`]
      : [1, 2, 3].map(number => `第${number}集$https://${source}.media.example.org/episode-${number}.${format}`)
    return { url, text: JSON.stringify({ pagecount: 1, list: [{ vod_id: 1, vod_name: item.title, vod_year: '2023', type_name: item.type === 'movie' ? '电影' : '电视剧', vod_play_from: format, vod_play_url: entries.join('#') }] }) }
  })
}
async function customRoutes() {
  const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw new Error('Unexpected import request') })
  const snapshot = await routes.add('custom', JSON.stringify({ sites: [{
    type: 1, api: 'https://custom.catalog.example.org/api', key: 'custom', name: 'custom',
  }] }))
  await routes.setEnabled(snapshot.routes[0]!.id, true)
  return routes
}
function response(url: string, bytes = mp4, type = 'video/mp4', status = 200) {
  const stream = new PassThrough()
  Object.assign(stream, { statusCode: status, complete: true, headers: { 'content-type': type, 'content-length': String(bytes.length) } })
  stream.end(bytes)
  responses.push(stream)
  return { url: new URL(url), response: stream as unknown as IncomingMessage }
}
beforeEach(() => { failures.length = 0; transport.getText.mockReset(); transport.openPublic.mockReset(); catalogue() })
afterEach(async () => {
  for (const stream of responses.splice(0)) stream.destroy()
  await Promise.all(proxies.splice(0).map(proxy => proxy.close()))
  await Promise.all(healthStores.splice(0).map(store => store.close()))
  for (const dir of healthDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('desktop media proxy seeks', () => {
  it('streams a verified MP4 past the segment limit after an extensionless CDN redirect', async () => {
    const address = 'https://cdn.example.org/download?id=42'
    transport.openPublic.mockResolvedValueOnce(response(address, mp4, 'application/octet-stream'))
    const movieFile = await (await service(['a'])).resolve(movie, 1)
    const block = Buffer.alloc(1024 * 1024)
    const stream = Readable.from((function* () {
      yield mp4
      for (let i = 0; i < 64; i++) yield block
    })())
    const length = mp4.length + 64 * block.length
    Object.assign(stream, { statusCode: 200, headers: { 'content-type': 'application/octet-stream', 'content-length': String(length) } })
    transport.openPublic.mockResolvedValueOnce({ url: new URL(address), response: stream })
    const result = await fetch(movieFile.url, { headers: { Range: 'bytes=0-' } })
    let received = 0
    const reader = result.body!.getReader()
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      received += value.byteLength
    }
    expect(received).toBe(length)
    expect(result.headers.get('content-type')).toBe('video/mp4')
    expect(result.status).toBe(206)
  })

  it.each([
    ['bytes=6-', 206, 'bytes 6-9/10', '6789'],
    ['bytes=-3', 206, 'bytes 7-9/10', '789'],
    ['bytes=8-999', 206, 'bytes 8-9/10', '89'],
    ['bytes=10-', 416, 'bytes */10', ''],
    ['bytes=11-15', 416, 'bytes */10', ''],
  ] as const)('serves %s locally when the origin ignores Range', async (range, status, contentRange, body) => {
    const proxy = new MediaProxy()
    await proxy.start(); proxies.push(proxy)
    const url = proxy.registerMedia('https://media.example.org/video.mp4', rules().sources[0]!)
    transport.openPublic.mockImplementation(async raw => response(raw, Buffer.from('0123456789')))
    for (const method of ['GET', 'HEAD']) {
      const result = await fetch(url, { method, headers: { Range: range } })
      expect(result.status).toBe(status)
      expect(result.headers.get('Content-Range')).toBe(contentRange)
      expect(result.headers.get('Accept-Ranges')).toBe('bytes')
      expect(result.headers.get('Content-Length')).toBe(String(body.length))
      expect(await result.text()).toBe(method === 'GET' ? body : '')
    }
  })

  it('describes a verified MP4 on GET-only origins without exposing the one-byte probe', async () => {
    const proxy = new MediaProxy()
    await proxy.start(); proxies.push(proxy)
    const url = proxy.registerMedia('https://media.example.org/movie', rules().sources[0]!, { mp4: true })
    transport.openPublic.mockImplementation(async (raw, options) => {
      if (options.method !== 'GET' || options.headers.Range !== 'bytes=0-0') return response(raw, Buffer.alloc(0), 'text/plain', 405)
      const probe = response(raw, Buffer.from('0'), 'application/octet-stream', 206)
      probe.response.headers['content-range'] = 'bytes 0-0/5043210987'
      return probe
    })
    const result = await fetch(url, { method: 'HEAD' })
    expect(result.status).toBe(200)
    expect(result.headers.get('Content-Length')).toBe('5043210987')
    expect(result.headers.get('Content-Range')).toBeNull()
    expect(result.headers.get('Accept-Ranges')).toBe('bytes')
    expect(result.headers.get('Content-Type')).toBe('video/mp4')
    expect(await result.text()).toBe('')
  })

  it('does not skip twice when the origin already sent a partial response', async () => {
    const proxy = new MediaProxy()
    await proxy.start(); proxies.push(proxy)
    const url = proxy.registerMedia('https://media.example.org/video.mp4', rules().sources[0]!)
    const partial = response(url, Buffer.from('789'), 'video/mp4', 206)
    partial.response.headers['content-range'] = 'bytes 7-9/10'
    delete partial.response.headers['content-length']
    transport.openPublic.mockResolvedValueOnce(partial)
    const result = await fetch(url, { headers: { Range: 'bytes=7-' } })
    expect(result.status).toBe(206)
    expect(result.headers.get('Content-Length')).toBe('3')
    expect(result.headers.get('Content-Range')).toBe('bytes 7-9/10')
    expect(await result.text()).toBe('789')
  })
})

describe('desktop live manifest reloads', () => {
  it('forwards only valid delivery directives without changing signed URLs or other capabilities', async () => {
    const proxy = new MediaProxy()
    await proxy.start(); proxies.push(proxy)
    const source = rules(['a']).sources[0]!
    const base = 'https://media.example.org/channel?name=tv%2B1&sig=a%2fb%3D+~&name=2'
    const parent = proxy.registerMedia('https://media.example.org/master', source, { live: 'manifest' })
    const original = base + '&_HLS_msn=1&_HLS_part=9&_HLS_skip=v2'
    const upstream: string[] = []
    transport.openPublic.mockImplementation(async raw => {
      upstream.push(String(raw))
      const playlist = upstream.length === 1 ? '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\n' + original
        : '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nsegment.ts'
      return response(String(raw), Buffer.from(playlist), 'text/plain')
    })
    const child = (await (await fetch(parent)).text()).split('\n').at(-1)!
    const reload = await fetch(child + '?other=1&_HLS_msn=42&_HLS_part=0&_HLS_skip=v2')
    expect(reload.status).toBe(200)
    expect(upstream.at(-1)).toBe(base + '&_HLS_msn=42&_HLS_part=0&_HLS_skip=v2')
    const segment = (await reload.text()).split('\n').at(-1)!
    for (const [query, expected] of [
      ['?_HLS_msn=43&_HLS_skip=YES', base + '&_HLS_msn=43&_HLS_skip=YES'],
      ['?_HLS_skip=YES', base + '&_HLS_skip=YES'],
      ['?_HLS_part=1', original],
      ['?_HLS_msn=1%26other%3D2&_HLS_skip=no', original],
      ['?_HLS_msn=18446744073709551616&_HLS_part=-1', original],
      ['', original],
    ]) {
      expect((await fetch(child + query)).status).toBe(200)
      expect(upstream.at(-1)).toBe(expected)
    }
    for (const url of [segment, proxy.registerMedia(base, source), proxy.registerMedia(base, source, { live: 'media' })]) {
      expect((await fetch(url + '?_HLS_msn=1')).status).toBe(404)
    }
    expect(upstream).toHaveLength(8)
  })
})

describe('source admission and selection ownership', () => {
  it.each(['timeout', 'empty'])('keeps page one on a second page outage (%s) and rechecks incomplete seasons on explicit retry', async outage => {
    let online = false
    transport.getText.mockImplementation(async raw => {
      const url = new URL(raw)
      const number = Number(url.searchParams.get('pg'))
      if (number === 2 && !online) {
        if (outage === 'timeout') throw Error('timeout')
        return { url, text: JSON.stringify({ list: [], pagecount: 2 }) }
      }
      const row = {
        vod_id: number, vod_name: serial.title + '第' + number + '季', type_name: '电视剧', vod_year: serial.year,
        vod_douban_id: 42, vod_remarks: '全2集', vod_play_from: 'main',
        vod_play_url: [1, 2].map(index => '第' + index + '集$https://media.example.org/' + number + '/' + index + '.mp4').join('#'),
      }
      return { url, text: JSON.stringify({ list: [row], pagecount: 2 }) }
    })
    const client = await service(['a'])
    expect(await client.availability(serial)).toEqual({ episodes: 2 })
    online = true
    await delay(10)
    expect(await client.availability(serial, {}, 3, undefined, true)).toEqual({ episodes: 4 })
  })

  it('follows a second page after a partial season hit and plays the verified edition rather than a shorter cut', async () => {
    const season = (index: number, count: number) => ({
      vod_id: index, vod_name: serial.title + '第' + index + '季', type_name: '电视剧', vod_year: serial.year,
      vod_douban_id: 42, vod_remarks: count + '集全', vod_play_from: 'main',
      vod_play_url: Array.from({ length: count }, (_, order) =>
        '第' + (order + 1) + '集$https://media.example.org/' + index + '/' + (order + 1) + '.mp4').join('#'),
    })
    transport.getText.mockImplementation(async raw => {
      const url = new URL(raw)
      const short = url.hostname.startsWith('b.')
      const page = Number(url.searchParams.get('pg'))
      if (!short && page === 2) await delay(45)
      const list = short ? [season(1, 2), { ...season(2, 3), vod_douban_id: 73 }]
        : page === 1 ? [season(1, 4)] : [season(2, 3)]
      return { url, text: JSON.stringify({ list, pagecount: short ? 1 : 2 }) }
    })
    transport.openPublic.mockImplementation(async url => response(url))
    const client = await service(['a', 'b'])
    expect(await client.availability(serial)).toEqual({ episodes: 7 })
    expect((await client.sources(serial, 1)).list.map(line => line.key)).toEqual(['a'])
    expect((await client.resolve(serial, 5)).sourceKey).toBe('a')
    expect(String(transport.openPublic.mock.calls[0]![0])).toBe('https://media.example.org/2/1.mp4')
  })

  it('keeps the actual variety issue for danmu when the episode grid mixes counters and parts', async () => {
    const labels = ['第1期', '第2期上', '第2期下', '第3期']
    transport.getText.mockImplementation(async (raw: string) => ({
      url: new URL(raw), text: JSON.stringify({ list: [{
        vod_id: 1, vod_name: serial.title, type_name: '综艺', vod_douban_id: 42, vod_year: 2023, vod_play_from: 'mp4',
        vod_play_url: labels.map((label, i) => label + '$https://media.example.org/' + i + '.mp4').join('#'),
      }], pagecount: 1 }),
    }))
    const client = await service(['a'])
    const catalogue = await client.availability({ ...serial, type: 'variety' })
    expect(catalogue.episodeTitles).toBeUndefined()
    expect(catalogue.danmuTitles).toEqual(labels)
  })

  it('plays unique numbered episodes past a short reference line even with a special and a conflicting release year', async () => {
    transport.getText.mockImplementation(async (raw: string) => {
      const url = new URL(raw)
      const source = url.hostname.split('.')[0]
      const labels = source === 'a' ? ['第1集'] : ['第1集', '番外', '第2集', '第3集完结']
      if (source === 'c') labels.push('EP02')
      const row = {
        vod_id: 1, vod_name: serial.title, type_name: '电视剧', vod_douban_id: 42,
        vod_year: source === 'b' ? 2025 : 2023, vod_play_from: 'mp4',
        vod_play_url: labels.map((label, i) => label + '$https://' + source + '.media.example.org/' + i + '.mp4').join('#'),
      }
      return { url, text: JSON.stringify({ list: [row], pagecount: 1 }) }
    })
    transport.openPublic.mockImplementation(async url => response(url))
    const client = await service()
    expect(await client.availability(serial)).toEqual({ episodes: 3 })
    expect((await client.sources(serial, 1)).list.map(entry => entry.key)).toEqual(['a', 'b', 'c'])
    expect((await client.sources(serial, 2)).list.map(entry => entry.key)).toEqual(['b'])
    expect((await client.resolve(serial, 2)).sourceKey).toBe('b')
    expect(String(transport.openPublic.mock.calls[0][0])).toBe('https://b.media.example.org/2.mp4')
    expect((await client.sources(serial, 3)).list.map(entry => entry.key)).toEqual(['b', 'c'])
    await expect(client.sources(serial, 4)).rejects.toThrow(extra.noEpisode)
  })

  it('refreshes a confirmed empty catalogue for an immediate player retry', async () => {
    const client = await service(['a'])
    transport.getText.mockResolvedValue({ text: JSON.stringify({ list: [], pagecount: 1 }) })
    await expect(client.resolve(movie, 1)).rejects.toThrow(extra.noEpisode)
    catalogue()
    transport.openPublic.mockImplementation(async url => response(url))
    await expect(client.resolve(movie, 1, undefined, true, {}, undefined, undefined, true, { userRetry: true }))
      .resolves.toMatchObject({ sourceKey: 'a' })
  })

  it('keeps the official HTTP 403 when default catalogues are empty and retries after recovery', async () => {
    const routes = new DrpyRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import') })
    const run = vi.fn(async () => { throw Error('站点请求失败（HTTP 403）') })
    transport.getText.mockResolvedValue({ text: JSON.stringify({ list: [], pagecount: 1 }) })
    const client = await service(['a'], { routes, spiders: { run }, requeryDelayMs: 1 })
    await expect(client.availability(serial)).rejects.toThrow(extra.drpyAccessDenied)
    await expect(client.sources(serial, 2)).rejects.toThrow(extra.drpyAccessDenied)
    expect(run).toHaveBeenCalledTimes(2)
    catalogue(serial)
    transport.openPublic.mockImplementation(async url => response(url))
    await expect(client.resolve(serial, 2, undefined, true, {}, undefined, undefined, true, { userRetry: true }))
      .resolves.toMatchObject({ sourceKey: 'a' })
    expect(String(transport.openPublic.mock.calls[0][0])).toContain('episode-2.mp4')
  })

  it('returns one actionable error when the sole uploaded script receives HTTP 403', async () => {
    const routes = new DrpyRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import') })
    await routes.setEnabled(false)
    await routes.upload('本站', "var rule = { title: '本站', host: 'https://site.example.org' }")
    const run = vi.fn(async () => { throw Error('站点请求失败（HTTP 403）') })
    const client = await service([], { routes, spiders: { run }, requeryDelayMs: 1 })
    await expect(client.availability(serial)).rejects.toThrow(extra.drpyAccessDenied)
    await expect(client.resolve(serial, 1)).rejects.toThrow(extra.drpyAccessDenied)
    await expect(client.sources(serial, 1)).rejects.toThrow(extra.drpyAccessDenied)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('keeps the decoded DRPY flag across prefetch and a temporary failure, falling back only for an absent episode or rejected address', async () => {
    const routes = new DrpyRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import') })
    await routes.setEnabled(false)
    await routes.upload('本站', "var rule = { title: '本站', host: 'https://site.example.org' }")
    const played: string[] = []
    const spiders: LocalSpiders = { run: async (_source, call) => {
      const row = { vod_id: 'one', vod_name: serial.title, vod_year: '2023', type_name: '电视剧', vod_play_from: '快$$$稳',
        vod_play_url: '第1集$fast1#第2集$fast2#第3集$fast3$$$第1集$slow1#第2集$slow2' }
      if (call.action === 'player') played.push(call.id)
      const result = call.action === 'player' ? { url: 'https://media.example.org/' + call.id + '.mp4', parse: 0 } : { list: [row] }
      return { text: JSON.stringify(result), url: new URL('https://site.example.org/') }
    } }
    let interrupted = true
    transport.openPublic.mockImplementation(async raw => {
      const path = new URL(raw).pathname
      if (path === '/slow2.mp4' && interrupted) {
        interrupted = false
        return response(String(raw), mp4, 'video/mp4', 503)
      }
      return response(String(raw), mp4, 'video/mp4', path === '/fast1.mp4' ? 404 : 200)
    })
    const client = await service([], { routes, spiders, health: health() })
    const first = await client.resolve(serial, 1)
    expect(first.drpy).toBe(true)
    expect((await client.resolve(serial, 2)).lineKey).not.toBe(first.lineKey)
    client.confirmPlayback(serial.id, 1, first.lineKey!)
    const next = await client.resolve(serial, 2)
    expect(next.lineKey).toBe(first.lineKey)
    expect(played).toEqual(['fast1', 'slow1', 'fast2', 'slow2', 'slow2'])
    const backup = await client.resolve(serial, 2, undefined, true, {}, undefined, 'stall', false, { failedCandidates: [next.candidateId!] })
    expect(backup.lineKey).not.toBe(first.lineKey)
    expect((await client.resolve(serial, 3)).lineKey).toBe(backup.lineKey)
    expect(played.slice(-2)).toEqual(['fast2', 'fast3'])
    expect((await client.sources(serial, 3)).manual).toBeFalsy()
  })

  it.each(['playable', 'cooled', 'missing', 'bad media', 'manual', 'disabled', 'player failure'])('gives built-in DRPY first refusal: %s', async mode => {
    const routes = await singleOfficialSite()
    const official = (await routes.pool()).sources[0].key
    if (mode === 'disabled') await routes.setEnabled(false)
    const spiders: LocalSpiders = { run: async (_source, call) => {
      if (call.action === 'search') await delay(50)
      const row = { vod_id: 'one', vod_name: movie.title, vod_year: '2023', type_name: '电影',
        vod_play_from: '原画', vod_play_url: '正片$opaque' }
      const result = call.action === 'player' ? { url: 'https://official.media.example.org/main.mp4', parse: 0 }
        : { list: mode === 'missing' ? [] : [row] }
      return { text: JSON.stringify(result), url: new URL('https://official.example.org/') }
    } }
    const probes: string[] = []
    transport.openPublic.mockImplementation(async raw => {
      const name = new URL(raw).hostname.split('.')[0]
      probes.push(name)
      const broken = name === 'official' && mode === 'bad media' && probes.length === 1
      return response(String(raw), mp4, 'video/mp4', broken ? 404 : 200)
    })
    const archive = health()
    if (mode === 'cooled') archive.recordFailure(official, 'probe', serial.id, 2)
    const client = await service(['a'], { routes, spiders, health: archive })
    const first = await client.resolve(movie, 1, undefined, false, {}, mode === 'manual' ? 'a' : undefined)
    const preferred = mode === 'playable' || mode === 'player failure' || mode === 'cooled'
    expect(first.builtinDrpy).toBe(preferred)
    expect(first.sourceKey).toBe(preferred ? official : 'a')
    expect(probes).toEqual(preferred ? ['official'] : mode === 'bad media' ? ['official', 'a'] : ['a'])
    if (mode === 'player failure') {
      expect((await client.resolve(movie, 1, undefined, true)).sourceKey).toBe('a')
    }
    if (mode === 'bad media') {
      expect((await client.resolve(movie, 1)).sourceKey).toBe(official)
      expect(probes).toEqual(['official', 'a', 'official'])
    }
    if (mode === 'manual') {
      expect((await client.resolve(movie, 1)).sourceKey).toBe('a')
      expect((await client.resolve(movie, 1, undefined, true, {}, undefined, undefined, false, { userRetry: true })).sourceKey).toBe('a')
      await expect(client.resolve(movie, 1, undefined, true, {}, undefined, 'stall', true,
        { failedCandidates: [first.candidateId!] })).rejects.toThrow(extra.linesExhausted)
      expect(probes.every(source => source === 'a')).toBe(true)
      const reset = await client.resolve(movie, 1, undefined, false, {}, undefined, undefined, true, { automatic: true })
      expect(reset.sourceKey).toBe(official)
      expect((await client.sources(movie, 1)).manual).toBe(true)
      expect(client.acceptSwitch(movie.id, 1, reset.selectionId!)).toBe(true)
      expect((await client.sources(movie, 1)).manual).toBeFalsy()
    }
  })

  it('exhausts built-in DRPY mirrors before third-party playback even when the decoder cools their shared site', async () => {
    const routes = await singleOfficialSite()
    const spiders: LocalSpiders = { run: async (_source, call) => {
      const result = call.action === 'player' ? { url: 'https://official.media.example.org/' + call.flag + '.mp4', parse: 0 }
        : { list: [{ vod_id: 'one', vod_name: movie.title, vod_year: '2023', type_name: '电影',
          vod_play_from: 'first$$$second', vod_play_url: '正片$opaque$$$正片$opaque' }] }
      return { text: JSON.stringify(result), url: new URL('https://official.example.org/') }
    } }
    const archive = health()
    const client = await service(['a'], { routes, spiders, health: archive, turnMs: 1 })
    transport.openPublic.mockImplementation(async raw => {
      await delay(String(raw).includes('second.mp4') ? 25 : 5)
      return response(String(raw))
    })
    const first = await client.resolve(movie, 1)
    expect(first.builtinDrpy).toBe(true)
    expect(archive.snapshot().globals.find(row => row.sourceKey === first.sourceKey)?.failure.probe).toBe(0)
    const failedCandidates = [first.candidateId!]
    const second = await client.resolve(movie, 1, undefined, true, {}, undefined, 'probe', false, { failedCandidates })
    expect(second.sourceKey).toBe(first.sourceKey)
    expect(second.candidateId).not.toBe(first.candidateId)
    expect(transport.openPublic.mock.calls.every(([url]) => String(url).includes('official.media'))).toBe(true)
    failedCandidates.push(second.candidateId!)
    const fallback = await client.resolve(movie, 1, undefined, true, {}, undefined, 'probe', false, { failedCandidates })
    expect(fallback).toMatchObject({ sourceKey: 'a', builtIn: true, builtinDrpy: false })
  })

  it('reports one available episode for a series with a known upstream total', async () => {
    transport.getText.mockImplementation(async (raw: string) => ({ url: new URL(raw), text: JSON.stringify({ list: [{
      vod_id: 1, vod_name: serial.title, vod_year: '2023', type_name: '电视剧',
      vod_play_from: 'main', vod_play_url: '第1集$https://media.example.org/1.mp4',
    }] }) }))
    expect(await (await service()).availability(serial, { totalEpisodes: 50 })).toEqual({ episodes: 1 })
  })

  it('waits for a pending TVBox catalogue when early episode labels are unconfirmed', async () => {
    const spiders: LocalSpiders = {
      run: async source => {
        if (source.name === 'Late') {
          await delay(150)
          return { url: new URL('https://late.example.org'), text: JSON.stringify({ list: [] }) }
        }
        return { url: new URL('https://fast.example.org'), text: JSON.stringify({ list: [{
          vod_id: 'early', vod_name: serial.title, vod_year: '2023', type_name: '电视剧',
          vod_play_from: 'main', vod_play_url: '第1集 高清$https://media.example.org/1.mp4#第2集 高清$https://media.example.org/2.mp4',
        }] }) }
      },
    }
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw new Error('Unexpected import request') }, spiders)
    const { routes: [route] } = await routes.add('pending', JSON.stringify({
      spider: 'https://box.example.org/plugin.jar',
      sites: [{ key: 'fast', name: 'Fast', type: 3, api: 'csp_Fast' }, { key: 'late', name: 'Late', type: 3, api: 'csp_Late' }],
    }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    const client = await service([], { routes, searchGraceMs: 10 })
    expect(await client.availability(serial)).toEqual({ episodes: 2 })
  })

  it('keeps reliable episodes available before slow official and third-party catalogues finish', async () => {
    let releaseOfficial!: () => void
    let releaseThirdParty!: () => void
    const officialGate = new Promise<void>(resolve => { releaseOfficial = resolve })
    const thirdPartyGate = new Promise<void>(resolve => { releaseThirdParty = resolve })
    const routes = new DrpyRoutes({ read: () => null, write: () => {} }, async () => { throw new Error('Unexpected import') })
    const spiders: LocalSpiders = { run: async (_source, call) => {
      if (call.action === 'search') await officialGate
      const result = call.action === 'player' ? { url: 'https://official.media.example.org/main.mp4', parse: 0 }
        : { list: [{ vod_id: 'one', vod_name: serial.title, vod_year: '2023', type_name: '电视剧',
          vod_play_from: '原画', vod_play_url: '第1集$first#第2集$second#第3集$third' }] }
      return { text: JSON.stringify(result), url: new URL('https://official.example.org/') }
    } }
    transport.getText.mockImplementation(async (raw: string) => {
      const url = new URL(raw), source = url.hostname.split('.')[0]
      if (source === 'b') await thirdPartyGate
      const count = source === 'a' ? 2 : 5
      const entries = Array.from({ length: count }, (_entry, index) =>
        `第${index + 1}集$https://${source}.media.example.org/episode-${index + 1}.mp4`)
      return { url, text: JSON.stringify({ pagecount: 1, list: [{ vod_id: 1, vod_name: serial.title, vod_year: '2023', type_name: '电视剧',
        vod_play_from: 'mp4', vod_play_url: entries.join('#') }] }) }
    })
    let updates = 0
    const client = await service(['a', 'b'], { routes, spiders, onCatalogueUpdate: () => { updates++ } })
    const startedAt = performance.now()
    const pending = client.availability(serial)
    try {
      const first = await Promise.race([pending, delay(500).then(() => null)])
      expect(first).toEqual({ episodes: 2 })
      expect(performance.now() - startedAt).toBeLessThan(500)
      expect(updates).toBe(0)
      releaseOfficial()
      await vi.waitFor(() => expect(updates).toBeGreaterThanOrEqual(1))
      expect(await client.availability(serial)).toEqual({ episodes: 3 })
      releaseThirdParty()
      await vi.waitFor(async () => expect(await client.availability(serial)).toEqual({ episodes: 5 }))
    } finally {
      releaseOfficial()
      releaseThirdParty()
      await pending.catch(() => {})
    }
  })

  it('publishes a confirmed episode count while another third-party catalogue is still slow', async () => {
    let releaseConfirmed!: () => void
    let releaseSlow!: () => void
    const confirmedGate = new Promise<void>(resolve => { releaseConfirmed = resolve })
    const slowGate = new Promise<void>(resolve => { releaseSlow = resolve })
    const spiders: LocalSpiders = { run: async source => {
      if (source.name === 'Confirmed') await confirmedGate
      if (source.name === 'Slow') await slowGate
      return { url: new URL(`https://${source.key}.example.org/`), text: JSON.stringify({ list: [{
        vod_id: source.key, vod_name: serial.title, vod_year: '2023', type_name: '电视剧',
        vod_play_from: 'main', vod_play_url: '第1集 高清$https://media.example.org/1.mp4#第2集 高清$https://media.example.org/2.mp4',
      }] }) }
    } }
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw new Error('Unexpected import request') }, spiders)
    const { routes: [route] } = await routes.add('pending', JSON.stringify({
      spider: 'https://box.example.org/plugin.jar',
      sites: [{ key: 'fast', name: 'Fast', type: 3, api: 'csp_Fast' }, { key: 'confirmed', name: 'Confirmed', type: 3, api: 'csp_Confirmed' },
        { key: 'slow', name: 'Slow', type: 3, api: 'csp_Slow' }],
    }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    const client = await service([], { routes })
    const pending = client.availability(serial)
    try {
      await delay(60)
      releaseConfirmed()
      const confirmed = await Promise.race([pending, delay(500).then(() => null)])
      expect(confirmed).toEqual({ episodes: 2 })
    } finally {
      releaseConfirmed()
      releaseSlow()
      await pending.catch(() => {})
    }
  })

  it('publishes a strong official match immediately without waiting for the default grace or third-party catalogues', async () => {
    let releaseSlow!: () => void
    const slowGate = new Promise<void>(resolve => { releaseSlow = resolve })
    const routes = new DrpyRoutes({ read: () => null, write: () => {} }, async () => { throw new Error('Unexpected import') })
    const spiders: LocalSpiders = { run: async (_source, call) => {
      const result = call.action === 'player' ? { url: 'https://official.media.example.org/main.mp4', parse: 0 }
        : { list: [{ vod_id: 'one', vod_name: serial.title, vod_year: '2023', type_name: '电视剧',
          vod_play_from: '原画', vod_play_url: '第1集$first#第2集$second#第3集$third' }] }
      return { text: JSON.stringify(result), url: new URL('https://official.example.org/') }
    } }
    transport.getText.mockImplementation(async (raw: string) => {
      await slowGate
      return { url: new URL(raw), text: JSON.stringify({ list: [] }) }
    })
    const client = await service(['a'], { routes, spiders, searchGraceMs: undefined })
    const startedAt = performance.now()
    const pending = client.availability(serial)
    try {
      const available = await Promise.race([pending, delay(500).then(() => null)])
      expect(available).toEqual({ episodes: 3 })
      expect(performance.now() - startedAt).toBeLessThan(500)
    } finally {
      releaseSlow()
      await pending.catch(() => {})
    }
  })

  it('publishes confirmed numbered catalogues after the short default grace', async () => {
    let releaseSlow!: () => void
    const slowGate = new Promise<void>(resolve => { releaseSlow = resolve })
    catalogue(serial)
    const original = transport.getText.getMockImplementation()!
    transport.getText.mockImplementation(async (raw: string) => {
      const url = new URL(raw), source = url.hostname.split('.')[0]
      if (source === 'b') await slowGate
      return original(raw)
    })
    const client = await service(['a', 'b'], { searchGraceMs: undefined })
    const startedAt = performance.now()
    const pending = client.availability(serial)
    try {
      const available = await Promise.race([pending, delay(800).then(() => null)])
      expect(available).toEqual({ episodes: 3 })
      expect(performance.now() - startedAt).toBeLessThan(800)
    } finally {
      releaseSlow()
      await pending.catch(() => {})
    }
  })

  it('starts a verified preferred site without blocking on a second built-in catalogue', async () => {
    const routes = new DrpyRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import') })
    const [preferred, backup] = (await routes.pool()).sources
    let resume!: () => void
    const hold = new Promise<void>(resolve => { resume = resolve })
    const spiders: LocalSpiders = { run: async (source, call) => {
      if (source.key === backup.key) await hold
      const listing = { list: [{ vod_id: 'one', vod_name: movie.title, vod_year: '2023', type_name: '电影',
        vod_play_from: '原画', vod_play_url: '正片$opaque' }] }
      const result = call.action === 'player' ? { url: 'https://official.media.example.org/main.mp4', parse: 0 } : listing
      return { text: JSON.stringify(result), url: new URL('https://official.example.org/') }
    } }
    const client = await service([], { routes, spiders })
    transport.openPublic.mockImplementation(async raw => response(String(raw)))
    const pending = client.resolve(movie, 1)
    try {
      const first = await Promise.race([pending, delay(1000).then(() => undefined)])
      expect(first?.sourceKey).toBe(preferred.key)
    } finally {
      resume()
      await pending.catch(() => {})
    }
  })

  it('waits for the remaining built-in site when the preferred catalogue lacks the requested episode', async () => {
    const routes = new DrpyRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import') })
    const [preferred, backup] = (await routes.pool()).sources
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const spiders: LocalSpiders = { run: async (source, call) => {
      if (source.key === backup.key) await held
      const entries = source.key === preferred.key ? '第1集$first' : '第1集$first#第2集$second'
      const result = call.action === 'player' ? { url: 'https://official.media.example.org/second.mp4', parse: 0 }
        : { list: [{ vod_id: 'show', vod_name: serial.title, vod_year: '2023', type_name: '电视剧',
          vod_play_from: '原画', vod_play_url: entries }] }
      return { text: JSON.stringify(result), url: new URL('https://official.example.org/') }
    } }
    catalogue(serial)
    transport.openPublic.mockImplementation(async raw => response(String(raw)))
    const client = await service(['a'], { routes, spiders })
    const pending = client.resolve(serial, 2)
    try {
      await client.availability(serial, {}, 2)
      await delay(40)
      expect(transport.openPublic).not.toHaveBeenCalled()
      release()
      expect((await pending).sourceKey).toBe(backup.key)
    } finally {
      release()
      await pending.catch(() => {})
    }
  })

  it('keeps built-in DRPY first refusal while its catalogue is slower than a third-party match', async () => {
    let releaseOfficial!: () => void
    let thirdPartyCatalogue!: () => void
    const officialGate = new Promise<void>(resolve => { releaseOfficial = resolve })
    const thirdPartyReady = new Promise<void>(resolve => { thirdPartyCatalogue = resolve })
    const routes = await singleOfficialSite()
    const spiders: LocalSpiders = { run: async (_source, call) => {
      if (call.action === 'search') await officialGate
      const result = call.action === 'player' ? { url: 'https://official.media.example.org/main.mp4', parse: 0 }
        : { list: [{ vod_id: 'one', vod_name: serial.title, vod_year: '2023', type_name: '电视剧',
          vod_play_from: '原画', vod_play_url: '第1集$first#第2集$second' }] }
      return { text: JSON.stringify(result), url: new URL('https://official.example.org/') }
    } }
    transport.getText.mockImplementation(async (raw: string) => {
      const url = new URL(raw)
      thirdPartyCatalogue()
      return { url, text: JSON.stringify({ pagecount: 1, list: [{ vod_id: 1, vod_name: serial.title, vod_year: '2023', type_name: '电视剧',
        vod_play_from: 'mp4', vod_play_url: '第1集$https://a.media.example.org/episode-1.mp4#第2集$https://a.media.example.org/episode-2.mp4' }] }) }
    })
    transport.openPublic.mockImplementation(async (raw: string) => response(String(raw)))
    const official = (await routes.pool()).sources[0]!.key
    const client = await service(['a'], { routes, spiders })
    const pending = client.resolve(serial, 1)
    try {
      await thirdPartyReady
      await delay(40)
      expect(transport.openPublic).not.toHaveBeenCalled()
      releaseOfficial()
      const first = await pending
      expect(first.builtinDrpy).toBe(true)
      expect(first.sourceKey).toBe(official)
      expect(transport.openPublic.mock.calls.every(([raw]) => String(raw).includes('official.media'))).toBe(true)
    } finally {
      releaseOfficial()
      await pending.catch(() => {})
    }
  })

  it('lets manual source selection and a late complete episode start without waiting for slow official searches', async () => {
    let releaseOfficial!: () => void
    let releaseSlow!: () => void
    const officialGate = new Promise<void>(resolve => { releaseOfficial = resolve })
    const slowGate = new Promise<void>(resolve => { releaseSlow = resolve })
    const routes = new DrpyRoutes({ read: () => null, write: () => {} }, async () => { throw new Error('Unexpected import') })
    const spiders: LocalSpiders = { run: async (_source, call) => {
      await officialGate
      const result = call.action === 'player' ? { url: 'https://official.media.example.org/main.mp4', parse: 0 }
        : { list: [{ vod_id: 'one', vod_name: serial.title, vod_year: '2023', type_name: '电视剧',
          vod_play_from: '原画', vod_play_url: '第1集$first#第2集$second' }] }
      return { text: JSON.stringify(result), url: new URL('https://official.example.org/') }
    } }
    transport.getText.mockImplementation(async (raw: string) => {
      const url = new URL(raw), source = url.hostname.split('.')[0]
      if (source === 'b') await delay(40)
      if (source === 'c') await slowGate
      const entries = source === 'a' ? ['第1集$https://a.media.example.org/episode-1.mp4']
        : ['第1集$https://b.media.example.org/episode-1.mp4', '第2集$https://b.media.example.org/episode-2.mp4']
      return { url, text: JSON.stringify({ pagecount: 1, list: [{ vod_id: 1, vod_name: serial.title, vod_year: '2023', type_name: '电视剧',
        vod_play_from: 'mp4', vod_play_url: entries.join('#') }] }) }
    })
    transport.openPublic.mockImplementation(async (raw: string) => response(String(raw)))
    const manualClient = await service(['a', 'b', 'c'], { routes, spiders, searchTimeoutMs: 150 })
    const automaticClient = await service(['a', 'b', 'c'], { routes, spiders, searchTimeoutMs: 150 })
    const startedAt = performance.now()
    const manualPending = manualClient.resolve(serial, 1, undefined, false, {}, 'a')
    const playbackPending = automaticClient.resolve(serial, 2)
    try {
      const manual = await Promise.race([manualPending, delay(500).then(() => null)])
      expect(manual).toMatchObject({ sourceKey: 'a', builtIn: true, builtinDrpy: false })
      expect(performance.now() - startedAt).toBeLessThan(500)
      await delay(60)
      expect(transport.openPublic.mock.calls.map(([raw]) => new URL(String(raw)).hostname)).toEqual(['a.media.example.org'])
      const playback = await Promise.race([playbackPending, delay(1000).then(() => null)])
      expect(playback).toMatchObject({ sourceKey: 'b' })
      expect(performance.now() - startedAt).toBeLessThan(1000)
    } finally {
      releaseOfficial()
      releaseSlow()
      await manualPending.catch(() => {})
      await playbackPending.catch(() => {})
    }
  })

  it('searches Android JAR class entries and resolves opaque IDs through the production playback service', async () => {
    const calls: string[] = []
    const spiders = { run: vi.fn(async (_source, call) => {
      calls.push(call.action)
      const row = { vod_id: 'opaque-id', vod_name: movie.title, vod_year: '2023', type_name: '电影' }
      const result = call.action === 'player' ? { url: 'https://media.example.org/video.mp4', parse: 0, header: { Cookie: 'session=1' } }
        : { list: [{ ...row, ...(call.action === 'detail' ? { vod_play_from: '原画', vod_play_url: '正片$opaque-play-token' } : {}) }] }
      return { text: JSON.stringify(result), url: new URL('https://box.example.org/') }
    }) }
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import request') }, spiders)
    const { routes: [route] } = await routes.add('JAR', JSON.stringify({ spider: 'https://box.example.org/plugin.jar', sites: [{ key: 'jar', type: 3, api: 'csp_Example' }] }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    transport.openPublic.mockImplementation(async (raw, options) => {
      expect(options.headers.cookie).toBe('session=1')
      return response(String(raw))
    })
    const client = await service([], { routes })
    expect(await client.resolve(movie, 1)).toMatchObject({ format: 'mp4', sourceKey: (await routes.pool()).sources[0]!.key })
    expect(calls).toContain('search')
    expect(calls).toContain('detail')
    expect(calls).toContain('player')
  })

  it('reports site login without penalizing unlocked episodes of the same show', async () => {
    const spiders: LocalSpiders = { run: async (_source, call) => {
      const url = new URL('https://box.example.org/')
      if (call.action === 'player') {
        if (call.id === 'locked') throw new EpisodeLoginRequiredError()
        return { url, text: JSON.stringify({ url: 'https://media.example.org/first.mp4', parse: 0 }) }
      }
      return { url, text: JSON.stringify({ list: [{
        vod_id: 'show', vod_name: serial.title, vod_year: serial.year, type_name: '电视剧',
        vod_play_from: 'official', vod_play_url: '第1集$free#第2集$locked',
      }] }) }
    } }
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import') }, spiders)
    const { routes: [route] } = await routes.add('DRPY', JSON.stringify({ sites: [
      { key: 'official', name: 'Station', type: 3, api: 'assets://panda/drpy.js' },
    ] }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    const store = health()
    const client = await service([], { routes, health: store })
    const failed = vi.spyOn(store, 'recordFailure')
    await expect(client.resolve(serial, 2)).rejects.toThrow(extra.episodeLoginRequired)
    expect(failed).not.toHaveBeenCalled()
    transport.openPublic.mockImplementation(async raw => response(String(raw)))
    expect(await client.resolve(serial, 1)).toMatchObject({ format: 'mp4', builtinDrpy: false })
  })

  it('selects a specific JAR flag without merging flags that use the same opaque episode id', async () => {
    const played: Array<{ flag: string; id: string }> = []
    const spiders: LocalSpiders = { run: async (_source, call) => {
      if (call.action === 'player') {
        played.push({ flag: call.flag, id: call.id })
        return { url: new URL('https://box.example.org/'), text: JSON.stringify({
          url: `https://media.example.org/${call.flag}/${call.id}.mp4`, parse: 0,
        }) }
      }
      return { url: new URL('https://box.example.org/'), text: JSON.stringify({ list: [{
        vod_id: 'show', vod_name: serial.title, vod_year: serial.year, type_name: '电视剧',
        vod_play_from: 'first$$$second', vod_play_url: '第1集$opaque-1#第2集$opaque-2$$$第1集$opaque-1#第2集$opaque-2',
      }] }) }
    } }
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import') }, spiders)
    const { routes: [route] } = await routes.add('Flags', JSON.stringify({ spider: 'https://box.example.org/plugin.jar',
      sites: [{ key: 'jar', name: 'Station', type: 3, api: 'csp_Example' }] }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    transport.openPublic.mockImplementation(async raw => response(String(raw)))
    const client = await service([], { routes })
    const choices = await client.sources(serial, 1)
    expect(choices.list.map(choice => choice.name)).toEqual(['Station / first', 'Station / second'])
    const first = choices.list[0]!, second = choices.list[1]!
    await client.resolve(serial, 1, undefined, false, {}, first.key)
    const proposal = await client.resolve(serial, 1, undefined, false, {}, second.key, undefined, true)
    expect((await client.sources(serial, 1)).current).toBe(first.key)
    expect(client.acceptSwitch(serial.id, 1, proposal.selectionId!)).toBe(true)
    expect((await client.sources(serial, 1)).current).toBe(second.key)
    expect((await client.sources(serial, 2)).list).toEqual(choices.list)
    await client.resolve(serial, 2)
    expect((await client.sources(serial, 2)).current).toBe(second.key)
    expect(played).toEqual([{ flag: 'first', id: 'opaque-1' }, { flag: 'second', id: 'opaque-1' }, { flag: 'second', id: 'opaque-2' }])
    expect(transport.openPublic.mock.calls.map(([raw]) => String(raw))).toEqual([
      'https://media.example.org/first/opaque-1.mp4', 'https://media.example.org/second/opaque-1.mp4', 'https://media.example.org/second/opaque-2.mp4',
    ])
  })

  it('falls back when the selected HLS variant needs an unavailable audio playlist', async () => {
    catalogue(movie, 'm3u8')
    const original = transport.getText.getMockImplementation()!
    const requested: string[] = []
    transport.getText.mockImplementation(async (raw: string | URL) => {
      const url = new URL(raw)
      if (url.hostname.startsWith('a.media') && url.pathname === '/episode-1.m3u8') return {
        url, text: [
          '#EXTM3U',
          '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="中文, 立体声",DEFAULT=YES,URI="audio.m3u8"',
          '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,AUDIO="audio"',
          'video.m3u8',
        ].join('\n'),
      }
      if (url.pathname === '/audio.m3u8') {
        requested.push(url.href)
        throw new Error('Audio playlist HTTP 404')
      }
      return original(raw)
    })
    transport.openPublic.mockImplementation(async (raw: URL) => response(raw.href, Buffer.alloc(1880, 0x47), 'video/mp2t'))
    const client = await service(['a', 'b'])
    await expect(client.resolve(movie, 1)).resolves.toMatchObject({ format: 'hls', sourceKey: 'b' })
    expect(requested).toEqual(['https://a.media.example.org/audio.m3u8'])
  })

  it.each(['sized', 'chunked'])('plays a complete %s HLS segment returned as HTTP 206 without a range request', async mode => {
    catalogue(movie, 'm3u8')
    const bytes = Buffer.alloc(1880, 0x47)
    const media = response('https://a.media.example.org/first.ts', bytes, 'application/octet-stream', 206)
    media.response.headers['content-range'] = 'bytes 0-1879/1880'
    if (mode === 'chunked') delete media.response.headers['content-length']
    transport.openPublic.mockResolvedValueOnce(media)
    const client = await service(['a'])
    const playback = await client.resolve(movie, 1)
    const playlist = await (await fetch(playback.url)).text()
    const address = playlist.split('\n').find(line => line.startsWith('http'))!
    const result = await fetch(address)
    expect(result.status).toBe(200)
    expect(Buffer.from(await result.arrayBuffer())).toEqual(bytes)
    expect(transport.openPublic).toHaveBeenCalledOnce()
    expect(transport.openPublic.mock.calls[0]![1].headers?.Range).toBeUndefined()
  })

  it.each([
    ['missing range', undefined, '1880'],
    ['prefix', 'bytes 0-1879/3760', '1880'],
    ['suffix', 'bytes 1880-3759/3760', '1880'],
    ['unknown size', 'bytes 0-1879/*', '1880'],
    ['conflicting length', 'bytes 0-3759/3760', '1880'],
    ['truncated stream', 'bytes 0-3759/3760', undefined],
  ])('rejects a 206 with a %s when probing a whole HLS segment', async (_, contentRange, length) => {
    catalogue(movie, 'm3u8')
    transport.openPublic.mockImplementation(async (url: URL) => {
      const media = response(url.href, Buffer.alloc(1880, 0x47), 'video/mp2t', 206)
      media.response.headers['content-range'] = contentRange
      media.response.headers['content-length'] = length
      return media
    })
    const client = await service(['a'])
    await expect(client.resolve(movie, 1)).rejects.toThrow()
    expect(transport.openPublic).toHaveBeenCalled()
  })

  it('probes the declared HLS byte range without storing a partial response as a whole segment', async () => {
    catalogue(movie, 'm3u8')
    const original = transport.getText.getMockImplementation()!
    transport.getText.mockImplementation(async (raw: string | URL) => {
      const url = new URL(raw)
      if (url.hostname.includes('.catalog.')) return original(raw)
      return { url, text: ['#EXTM3U', '#EXT-X-VERSION:4', '#EXT-X-TARGETDURATION:6', '#EXTINF:6,',
        '#EXT-X-BYTERANGE:1880@1880', 'video.ts', '#EXT-X-ENDLIST'].join('\n') }
    })
    transport.openPublic.mockImplementation(async (url: URL, options?: { headers?: { Range?: string } }) =>
      options?.headers?.Range === 'bytes=1880-3759'
        ? response(url.href, Buffer.alloc(1880, 0x47), 'video/mp2t', 206)
        : response(url.href, Buffer.alloc(0), 'text/plain', 403))
    const client = await service(['a'])
    const share = vi.spyOn(proxies.at(-1)!, 'share')
    await expect(client.resolve(movie, 1)).resolves.toMatchObject({ format: 'hls', sourceKey: 'a' })
    expect(share).not.toHaveBeenCalled()
  })

  it('probes and serves just the requested HLS bytes when the origin returns the whole file', async () => {
    catalogue(movie, 'm3u8')
    const original = transport.getText.getMockImplementation()!
    const prefix = Buffer.alloc(512, 0x11), segment = Buffer.alloc(1880, 0x47)
    const full = Buffer.concat([prefix, segment, Buffer.alloc(512, 0x22)])
    transport.getText.mockImplementation(async (raw: string | URL) => {
      const url = new URL(raw)
      if (url.hostname.includes('.catalog.')) return original(raw)
      return { url, text: `#EXTM3U\n#EXTINF:6,\n#EXT-X-BYTERANGE:${segment.length}@${prefix.length}\nfile.ts\n#EXT-X-ENDLIST` }
    })
    transport.openPublic.mockImplementation(async (url: URL) => response(String(url), full, 'video/mp2t'))
    const client = await service(['a'])
    const share = vi.spyOn(proxies.at(-1)!, 'share')
    const playback = await client.resolve(movie, 1)
    const playlist = await (await fetch(playback.url)).text()
    const address = playlist.split('\n').find(line => line.startsWith('http'))!
    const fetched = await fetch(address, { headers: { Range: 'bytes=512-2391' } })
    expect(fetched.status).toBe(206)
    expect(fetched.headers.get('Content-Range')).toBe(`bytes 512-2391/${full.length}`)
    expect(Buffer.from(await fetched.arrayBuffer())).toEqual(segment)
    expect(share).not.toHaveBeenCalled()
  })

  it.each(['truncated body', 'late EOF'])('does not select a superseded first segment with a %s', async mode => {
    catalogue(movie, 'm3u8')
    const archive = health()
    const failed = vi.spyOn(archive, 'recordFailure')
    const client = await service(['a', 'b'], { firstSegmentGraceMs: 3000, health: archive })
    const share = vi.spyOn(proxies.at(-1)!, 'share')
    const original = transport.getText.getMockImplementation()!
    transport.getText.mockImplementation(async (raw: string | URL) => {
      const url = new URL(raw)
      if (url.hostname.includes('.catalog.')) return original(raw)
      if (url.pathname === '/episode-1.m3u8') return {
        url, text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080\nmain.m3u8\n',
      }
      if (url.hostname.startsWith('b.')) await vi.waitFor(() => expect(share).toHaveBeenCalledOnce())
      return { url, text: '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nhttps://media.example.org/shared.ts\n#EXT-X-ENDLIST\n' }
    })
    transport.openPublic.mockImplementation(async (url: URL) => {
      const stream = new PassThrough()
      const length = mode === 'late EOF' && !responses.length ? 256 : 4096
      Object.assign(stream, { statusCode: 200, headers: { 'content-type': 'video/mp2t', 'content-length': String(length) } })
      responses.push(stream)
      stream.write(Buffer.alloc(256, 1))
      return { url, response: stream }
    })
    const pending = client.resolve(movie, 1)
    await vi.waitFor(() => expect(share).toHaveBeenCalledTimes(2))
    expect(transport.openPublic.mock.calls[0]![1].signal.aborted).toBe(true)
    expect(transport.openPublic.mock.calls[1]![1].signal.aborted).toBe(false)
    // Simulate bytes or EOF already queued before the abort reached the transport.
    if (mode === 'late EOF') responses[0]!.end()
    else responses[0]!.end(Buffer.alloc(256, 1))
    await new Promise<void>(resolve => setImmediate(resolve))
    responses[1]!.end(Buffer.alloc(3840, 2))
    await expect(pending).resolves.toMatchObject({ sourceKey: 'b', format: 'hls' })
    expect(failed).not.toHaveBeenCalled()
  })

  it('can stop sampling an oversized first segment without waiting for the rest of the body', async () => {
    catalogue(movie, 'm3u8')
    const stream = new PassThrough()
    responses.push(stream)
    Object.assign(stream, { statusCode: 200, headers: { 'content-type': 'video/mp2t', 'content-length': String(12 * 1024 * 1024) } })
    transport.openPublic.mockImplementation(async (url: URL) => ({ url, response: stream }))
    const client = await service(['a'], { firstSegmentGraceMs: 3000 })
    const share = vi.spyOn(proxies.at(-1)!, 'share')
    const pending = client.resolve(movie, 1)
    stream.write(Buffer.alloc(256, 1))
    await vi.waitFor(() => expect(share).toHaveBeenCalledOnce())
    stream.write(Buffer.alloc(8 * 1024 * 1024))
    await vi.waitFor(() => expect(stream.destroyed).toBe(true))
    await expect(pending).resolves.toMatchObject({ sourceKey: 'a', format: 'hls' })
  })

  it('ignores late writes and completion from a superseded or failed segment download', async () => {
    const proxy = new MediaProxy()
    await proxy.start(); proxies.push(proxy)
    const address = new URL('https://media.example.org/video.ts')
    const target = proxy.registerMedia(address.href, rules(['a']).sources[0]!)
    const stale = proxy.share(address, 'video/mp2t')
    stale.write(Buffer.from('stale'))
    const current = proxy.share(address, 'video/mp2t')
    current.write(Buffer.from('current'))
    expect(current.end()).toBe(true)
    expect(stale.end()).toBe(false)
    expect(await (await fetch(target)).text()).toBe('current')
    expect(stale.write(Buffer.from('more'))).toBe('closed')
    const broken = proxy.share(address, 'video/mp2t')
    broken.write(Buffer.from('partial'))
    broken.fail()
    broken.end()
    expect(await (await fetch(target)).text()).toBe('current')
    const truncated = proxy.share(address, 'video/mp2t', 20)
    truncated.write(Buffer.from('short'))
    expect(truncated.end()).toBe(false)
    expect(await (await fetch(target)).text()).toBe('current')
    const interrupted = proxy.share(address, 'video/mp2t')
    await proxy.close()
    expect(interrupted.write(Buffer.from('late'))).toBe('closed')
  })

  it('keeps proxy URLs tied to the filtering rules that registered them across same-version refreshes', async () => {
    const old = rules(['a']), source = old.sources[0]!
    const next = { ...old, sources: [{ ...source, adPaths: ['/ads/block/'] }] }
    const proxy = new MediaProxy()
    await proxy.start(); proxies.push(proxy)
    const address = new URL('https://media.example.org/video.m3u8')
    const text = ['#EXTM3U', ...Array.from({ length: 10 }, (_, i) => `#EXTINF:5,\n${i ? '/film/' + i : '/ads/block/clip'}.ts`), '#EXT-X-ENDLIST'].join('\n')
    proxy.warm(address.href, address, Buffer.from(text), 'application/vnd.apple.mpegurl')
    const before = proxy.registerMedia(address.href, source, { rules: old })
    const after = proxy.registerMedia(address.href, next.sources[0], { rules: next })
    expect(after).not.toBe(before)
    expect(proxy.registerMedia(address.href, next.sources[0], { rules: next })).toBe(after)
    expect((await (await fetch(after)).text()).match(/#EXTINF:/g)).toHaveLength(9)
    expect((await (await fetch(before)).text()).match(/#EXTINF:/g)).toHaveLength(10)
  })

  it('uses the subject ID supplied by an imported JSON catalogue for a conflicting year', async () => {
    const client = await service([], { routes: await customRoutes() })
    transport.getText.mockImplementation(async (raw: string | URL) => {
      const url = new URL(raw)
      const record = { vod_name: serial.title, vod_year: 2025, vod_douban_id: 42, type_name: '电视剧', vod_play_from: 'mp4' }
      const list = [{ vod_douban_id: 43 }, { vod_name: serial.title + '第二季' }, { vod_class: '情色' }, {}]
        .map((change, i) => ({ ...record, ...change, vod_id: i + 1, vod_play_url: '第1集$https://media.example.org/' + i + '.mp4' }))
      return { url, text: JSON.stringify({ list }) }
    })
    transport.openPublic.mockImplementation(async url => response(url))
    await expect(client.resolve(serial, 1)).resolves.toMatchObject({ builtIn: false })
    expect(transport.openPublic.mock.calls.map(([url]) => String(url))).toEqual(['https://media.example.org/3.mp4'])
  })

  it('preserves a default manifest error when enabled custom catalogues have no match', async () => {
    const routes = await customRoutes()
    const error = new Error(extra.defaultSourcesUnavailable)
    const client = await service([], { routes, loadDefaultRules: async () => { throw error } })
    transport.getText.mockImplementation(async (raw: URL | string) => ({ url: new URL(raw), text: '{"list":[]}' }))
    await expect(client.resolve(movie, 1)).rejects.toBe(error)

    catalogue()
    transport.openPublic.mockImplementation(async (raw: URL | string) => response(String(raw)))
    await expect(client.resolve(movie, 1)).resolves.toMatchObject({ builtIn: false, format: 'mp4' })
  })

  it('plays an imported episode during the manifest download and retries a missing episode after it recovers', async () => {
    let finishDownload!: () => void
    const pendingDownload = new Promise<void>(resolve => { finishDownload = resolve })
    const download = vi.fn().mockImplementationOnce(async () => {
      await pendingDownload
      throw new Error('CDN unavailable')
    }).mockResolvedValue(JSON.stringify(rules(['a'])))
    const loader = new RemoteSourceRules({ download, read: async () => null, write: async () => {} })
    const routes = await customRoutes()
    const client = await service([], { routes, loadDefaultRules: () => loader.load() })
    transport.getText.mockImplementation(async (raw: string | URL) => {
      const url = new URL(raw)
      const episodes = ['第1集$https://media.example.org/1.mp4']
      if (url.hostname !== 'custom.catalog.example.org') episodes.push('第2集$https://media.example.org/2.mp4')
      return { url, text: JSON.stringify({ list: [{ vod_id: 1, vod_name: serial.title, vod_year: serial.year,
        type_name: '电视剧', vod_play_from: 'mp4', vod_play_url: episodes.join('#') }] }) }
    })
    transport.openPublic.mockImplementation(async (raw: string | URL) => response(String(raw)))
    const pending = client.resolve(serial, 1)
    try {
      await expect(Promise.race([pending, delay(750).then(() => null)])).resolves.toMatchObject({ builtIn: false })
      expect(download).toHaveBeenCalledTimes(1)
    } finally { finishDownload() }

    await expect(client.availability(serial, {}, 2)).rejects.toThrow(extra.defaultSourcesUnavailable)
    await expect(client.sources(serial, 2)).rejects.toThrow(extra.defaultSourcesUnavailable)
    await expect(client.resolve(serial, 2)).rejects.toThrow(extra.defaultSourcesUnavailable)
    await expect(client.resolve(serial, 1)).resolves.toMatchObject({ builtIn: false })

    const realNow = Date.now
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 5_001)
    try {
      await expect(client.resolve(serial, 2, undefined, true)).resolves.toMatchObject({ builtIn: true, sourceKey: 'a' })
      expect(download).toHaveBeenCalledTimes(2)
    } finally { clock.mockRestore() }
  })

  it('uses the imported HLS rules consistently for admission, prefetch, and the proxy playlist', async () => {
    const routes = await customRoutes()
    const source = (await routes.pool()).sources[0]!
    const media = 'https://media.example.org/episode.m3u8'
    const playlist = ['#EXTM3U', '#EXT-X-TARGETDURATION:10', '#EXT-X-DISCONTINUITY', '#EXTINF:10,', 'other/ad.ts',
      '#EXT-X-DISCONTINUITY', ...Array.from({ length: 10 }, (_, i) => `#EXTINF:10,\ncore/${i}.ts`), '#EXT-X-ENDLIST'].join('\n')
    transport.getText.mockImplementation(async (raw: string | URL) => {
      const url = new URL(raw)
      return { url, text: url.href === media ? playlist : JSON.stringify({ list: [{ vod_id: 1, vod_name: movie.title,
        vod_year: movie.year, type_name: '电影', vod_play_from: 'hls', vod_play_url: '正片$' + media }] }) }
    })
    transport.openPublic.mockImplementation(async (raw: string | URL) => response(String(raw), mp4, 'video/mp2t'))
    const client = await service(['a'], { rules: { ...rules(['a']), foreignBlockMaxSeconds: 0 }, routes })
    const verify = async (from: string, seconds: number, firstSegment: string) => {
      const playback = await client.resolve(movie, 1, undefined, false, {}, from)
      expect(playback.duration).toBe(seconds)
      expect(new URL(transport.openPublic.mock.lastCall![0]).pathname).toBe(firstSegment)
      const proxied = await (await fetch(playback.url)).text()
      expect(proxied.match(/^#EXTINF:/gm)).toHaveLength(seconds / 10)
    }
    await verify(source.key, 100, '/core/0.ts')
    await verify('a', 110, '/other/ad.ts')
    await routes.setEnabled(null, false)
    await verify(source.key, 100, '/core/0.ts')
  })

  it('keeps fast built-ins responsive while a large custom search is queued and cancels route changes', async () => {
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async url => ({ url, text: '{"list":[]}' }))
    const added = await routes.add('large route', JSON.stringify({ sites: Array.from({ length: 32 }, (_, i) => ({
      type: 4, api: `https://custom${i}.catalog.example.org/api`, key: `custom${i}`, name: `custom${i}`,
    })) }))
    await routes.setEnabled(added.routes[0]!.id, true)
    const config = rules(['a'])
    config.sources[0]!.priority = 100
    const started: string[] = [], customStarts: string[] = []
    transport.getText.mockImplementation((raw: URL | string, options: { signal: AbortSignal }) => {
      const url = new URL(raw), term = url.searchParams.get('wd')!
      if (url.hostname.startsWith('a.')) {
        started.push(term)
        return Promise.resolve({ url, text: JSON.stringify({ list: [{ vod_id: 1, vod_name: term, vod_year: movie.year,
          type_name: '电影', vod_play_from: 'mp4', vod_play_url: '正片$https://media.example.org/video.mp4' }] }) })
      }
      customStarts.push(term)
      return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }))
    })
    const client = await service(['a'], { routes, rules: config, searchTimeoutMs: 150 })
    await client.availability(movie)
    const secondTitle = movie.title + '续篇'
    const next = client.availability({ ...movie, id: movie.id + '-next', title: secondTitle })
    await next
    expect(started).toEqual([movie.title, secondTitle])
    expect(customStarts.filter(term => term === movie.title)).toHaveLength(12)
    await routes.setEnabled(added.routes[0]!.id, false)
    await delay(160)
    expect(customStarts.filter(term => term === movie.title)).toHaveLength(12)
  })

  it('gives a working imported site beyond the first two waves its full search deadline', async () => {
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import request') })
    const { routes: [route] } = await routes.add('large route', JSON.stringify({ sites: Array.from({ length: 31 }, (_, i) => ({
      type: 4, api: `https://custom${i}.catalog.example.org/api`, key: `custom${i}`,
    })) }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    const started: string[] = []
    transport.getText.mockImplementation(async (raw: URL | string, options: { signal: AbortSignal }) => {
      const url = new URL(raw)
      started.push(url.hostname)
      await delay(25)
      options.signal.throwIfAborted()
      return { url, text: JSON.stringify({ list: url.hostname.startsWith('custom30.') ? [{
        vod_id: 1, vod_name: movie.title, vod_year: movie.year, type_name: '电影', vod_play_from: 'mp4',
        vod_play_url: '正片$https://media.example.org/video.mp4',
      }] : [] }) }
    })
    const client = await service([], { routes, searchTimeoutMs: 60 })
    const result = await client.sources(movie, 1)
    expect(started).toHaveLength(31)
    expect(result.list.map(source => source.name)).toEqual(['custom30'])
  })

  it.each(['mp4', 'm3u8'])('keeps dynamic HTTP Spider headers in %s probes and isolated proxy media', async format => {
    const headersFor = (entry: string) => ({ accept: 'video/*', referer: `https://player.example.org/${entry}`,
      'user-agent': `Player/${entry}` })
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw new Error('Unexpected import request') })
    const added = (await routes.add('HTTP', JSON.stringify({ sites: [{ type: 4, api: 'https://custom.catalog.example.org/api',
      headers: { Referer: 'https://catalogue.example.org/', Accept: 'application/json' } }] }))).routes[0]!
    await routes.setEnabled(added.id, true)
    await routes.setEnabled(null, false)
    const source = (await routes.pool()).sources[0]!
    const original = structuredClone(source)
    transport.getText.mockImplementation(async (raw: string | URL, options: { headers: Record<string, string> }) => {
      const url = new URL(raw)
      if (url.hostname === 'custom.catalog.example.org') {
        expect(options.headers).toEqual(original.custom.headers)
        const entry = url.searchParams.get('play')
        return { url, text: JSON.stringify(entry ? { url: `https://media.example.org/shared.${format}`, headers: headersFor(entry) }
          : { list: [{ vod_id: 1, vod_name: serial.title, vod_year: '2023', type_name: '电视剧',
            vod_play_from: 'remote', vod_play_url: '第1集$ep1#第2集$ep2' }] }) }
      }
      expect(options.headers).toMatchObject({ accept: 'video/*', 'user-agent': expect.stringMatching(/^Player\/ep[12]$/) })
      const entry = options.headers['user-agent'].split('/')[1]
      expect(options.headers.referer).toBe(`https://player.example.org/${entry}`)
      return { url, text: `#EXTM3U\n#EXT-X-TARGETDURATION:7\n#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:${entry === 'ep1' ? 6 : 7},\nfirst.ts\n#EXTINF:6,\nsecond.ts\n#EXT-X-ENDLIST\n` }
    })
    transport.openPublic.mockImplementation(async (raw: string | URL, options: { headers: Record<string, string> }) => {
      const url = new URL(raw)
      const entry = options.headers['user-agent']?.split('/')[1]
      expect(options.headers).toMatchObject(headersFor(entry))
      const key = url.pathname === '/key'
      // A valid key is probed even though the small fixture segment has no picture metadata.
      const bytes = key ? Buffer.alloc(16) : mp4
      return response(url.href, bytes, key ? 'application/octet-stream' : format === 'mp4' ? 'video/mp4' : 'video/mp2t')
    })
    const client = await service([], { routes })
    const first = await client.resolve(serial, 1)
    const second = await client.resolve(serial, 2)
    expect(first.sourceKey).toBe(source.key)
    expect(second.sourceKey).toBe(source.key)
    expect(first.url).not.toBe(second.url)
    expect((await routes.pool()).sources[0]).toEqual(original)
    for (const [index, playback] of [first, second].entries()) {
      const entry = 'ep' + (index + 1)
      if (format === 'mp4') {
        const fetched = await fetch(playback.url, { headers: { Range: 'bytes=0-16383' } })
        expect(fetched.status).toBe(206)
        expect(fetched.headers.get('Content-Range')).toBe(`bytes 0-${mp4.length - 1}/${mp4.length}`)
        expect(Buffer.from(await fetched.arrayBuffer())).toEqual(mp4)
      } else {
        const manifest = await (await fetch(playback.url)).text()
        expect(manifest).toContain(`#EXTINF:${entry === 'ep1' ? 6 : 7},\n`)
        const key = /URI="([^"]+)"/.exec(manifest)![1]
        const segments = manifest.split('\n').filter(line => line.startsWith('http'))
        for (const address of [key, ...segments]) {
          const fetched = await fetch(address, { headers: { Range: 'bytes=0-' } })
          expect(fetched.status).toBe(206)
          await fetched.arrayBuffer()
          expect(transport.openPublic.mock.lastCall![1].headers).toMatchObject(headersFor(entry))
        }
      }
      expect(transport.openPublic.mock.lastCall![1].headers).toMatchObject(headersFor(entry))
    }
  })

  it('uses a late working catalogue after an early failure without waiting for unrelated sites', async () => {
    let release!: () => void, probed!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let finishSlow!: () => void
    const slow = new Promise<void>(resolve => { finishSlow = resolve })
    const firstProbe = new Promise<void>(resolve => { probed = resolve })
    const fetchCatalogue = transport.getText.getMockImplementation()!
    transport.getText.mockImplementation(async (url: URL) => {
      if (url.hostname.startsWith('b.')) await gate
      if (url.hostname.startsWith('c.')) await slow
      return fetchCatalogue(url)
    })
    transport.openPublic.mockImplementation(async (url: string) => {
      probed()
      return response(url, url.includes('a.media') ? Buffer.alloc(0) : mp4)
    })
    const client = await service(['a', 'b', 'c'])
    const pending = client.resolve(movie, 1)
    try {
      await firstProbe
      release()
      expect(await Promise.race([pending, delay(700).then(() => null)])).toMatchObject({ sourceKey: 'b' })
      expect(transport.openPublic.mock.calls.map(([url]) => new URL(url).hostname)).toEqual(['a.media.example.org', 'b.media.example.org'])
    } finally {
      release()
      finishSlow()
      await pending.catch(() => {})
    }
  })

  it('permits one explicit retry of a repaired sole source while automatic requests observe cooldown', async () => {
    const client = await service(['a'], { health: health() })
    transport.openPublic.mockImplementation(async (url: string) => response(url, Buffer.alloc(0)))
    await expect(client.resolve(movie, 1)).rejects.toThrow()
    transport.openPublic.mockClear()
    transport.openPublic.mockImplementation(async (url: string) => response(url))
    await expect(client.resolve(movie, 1, undefined, true)).rejects.toThrow()
    await expect(client.resolve(movie, 1, undefined, false, {}, undefined, undefined, true, { failedCandidates: [] }))
      .rejects.toThrow('片源暂时无法连接，请重试')
    expect(transport.openPublic).not.toHaveBeenCalled()
    const selected = await client.resolve(movie, 1, undefined, true, {}, undefined, undefined, true, { userRetry: true })
    expect(client.acceptSwitch(movie.id, 1, selected.selectionId!)).toBe(true)
    expect(transport.openPublic).toHaveBeenCalledTimes(1)
    expect((await client.sources(movie, 1)).current).toBe('a')
  })

  it.each([true, false])('shares an in-flight episode prefetch and retries only a failed one (failed=%s)', async failed => {
    catalogue(serial)
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    transport.openPublic.mockImplementationOnce(async (url: string) => {
      await held
      return response(url, failed ? Buffer.alloc(0) : mp4)
    }).mockImplementation(async (url: string) => response(url))
    const client = await service(['a'], { health: health() })
    const prefetch = client.resolve(serial, 2, '1080P').catch(() => undefined)
    await vi.waitFor(() => expect(transport.openPublic).toHaveBeenCalledOnce())
    const picked = client.resolve(serial, 2, '1080P', false, {}, undefined, undefined, false, { tryCooledLast: true })
    release()
    expect(Boolean(await prefetch)).toBe(!failed)
    await expect(picked).resolves.toMatchObject({ sourceKey: 'a' })
    expect(transport.openPublic).toHaveBeenCalledTimes(failed ? 2 : 1)
  })

  it('retries a cooled source as a last resort for a manually selected episode', async () => {
    catalogue(serial)
    let mediaAttempts = 0
    transport.openPublic.mockImplementation(async (url: string) => {
      mediaAttempts++
      return response(url, mediaAttempts === 1 ? Buffer.alloc(0) : mp4)
    })
    const archive = health()
    const client = await service(['a'], { health: archive })

    await expect(client.resolve(serial, 1)).rejects.toThrow()
    expect(archive.snapshot().globals.find(row => row.sourceKey === 'a')?.cooled).toBe(true)
    const attemptsAfterFailure = mediaAttempts
    await expect(client.resolve(serial, 2)).rejects.toThrow()
    expect(mediaAttempts).toBe(attemptsAfterFailure)

    const selected = await client.resolve(serial, 2, undefined, false, {}, undefined, undefined, true, { tryCooledLast: true })
    expect(selected.sourceKey).toBe('a')
    expect(mediaAttempts).toBeGreaterThan(attemptsAfterFailure)
    expect(client.acceptSwitch(serial.id, 2, selected.selectionId!)).toBe(true)
  })

  it('excludes only the recorded ad-bearing catalogue edition before taking four candidates', async () => {
    const config = rules(['hongniu'])
    config.sources[0].excludedRecordIds = loadSourceRules().sources.find(source => source.key === 'hongniu')!.excludedRecordIds
    const list = [71759, 71759, 71759, 71759, 99].map(id => ({ vod_id: id, vod_name: movie.title, vod_year: '2023',
      type_name: '电影', vod_play_from: 'mp4', vod_play_url: '正片$https://cdn.example.org/' + id + '.mp4' }))
    transport.getText.mockResolvedValue({ text: JSON.stringify({ list, pagecount: 1 }) })
    transport.openPublic.mockImplementation(async (url: string) => response(url))
    const client = await service(['hongniu'], { rules: config })
    await client.resolve(movie, 1)
    expect(transport.openPublic.mock.calls.map(call => String(call[0]))).toEqual(['https://cdn.example.org/99.mp4'])
  })

  it('keeps rejected and superseded proposals out of the active selection and next episode preference', async () => {
    catalogue(serial)
    transport.openPublic.mockImplementation(async (url: string) => response(url))
    const client = await service(['a', 'b', 'c'])
    await client.resolve(serial, 1, undefined, false, {}, 'a')
    const old = await client.resolve(serial, 1, undefined, false, {}, 'b', undefined, true)
    expect((await client.sources(serial, 1)).current).toBe('a')
    expect((await client.resolve(serial, 2)).sourceKey).toBe('a')
    const latest = await client.resolve(serial, 1, undefined, false, {}, 'c', undefined, true)
    expect(client.acceptSwitch(serial.id, 1, old.selectionId!)).toBe(false)
    expect(client.acceptSwitch(serial.id, 1, latest.selectionId!)).toBe(true)
    expect((await client.sources(serial, 1)).current).toBe('c')
    expect((await client.resolve(serial, 2)).sourceKey).toBe('c')
  })

  it('records startup and stall separately, skipping cooled sources until expiry or an explicit pick', async () => {
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const archive = health(), client = await service(['a', 'b'], { health: archive })
      transport.openPublic.mockImplementation(async (url: string) => response(url))
      expect((await client.resolve(movie, 1)).sourceKey).toBe('a')
      expect((await client.resolve(movie, 1, undefined, true, {}, undefined, 'probe')).sourceKey).toBe('b')
      now += 31_000
      transport.openPublic.mockClear()
      await expect(client.resolve(movie, 1, undefined, true, {}, undefined, 'stall')).rejects.toThrow()
      expect(transport.openPublic).not.toHaveBeenCalled()
      expect(archive.snapshot().globals).toEqual(expect.arrayContaining([
        expect.objectContaining({ sourceKey: 'a', cooled: true, failure: expect.objectContaining({ probe: 1, stall: 0 }) }),
        expect.objectContaining({ sourceKey: 'b', cooled: true, failure: expect.objectContaining({ probe: 0, stall: 1 }) }),
      ]))
      now += 270_000
      expect((await client.resolve(movie, 1, undefined, true)).sourceKey).toBe('a')
      expect((await client.resolve(movie, 1, undefined, false, {}, 'b')).sourceKey).toBe('b')
    } finally { clock.mockRestore() }
  })

  it('records measured durations from media probes for the next alignment', async () => {
    const archive = health(), client = await service(['a'], { health: archive })
    const seconds = [1200, 1400]
    transport.openPublic.mockImplementation(async (url: string) => {
      const mvhd = Buffer.alloc(32)
      mvhd.write('mvhd', 4); mvhd.writeUInt32BE(1000, 20); mvhd.writeUInt32BE(seconds.shift()! * 1000, 24)
      return response(url, Buffer.concat([mp4, mvhd]))
    })
    await client.resolve(movie, 1, undefined, false, {}, 'a')
    await client.resolve(movie, 1, undefined, false, {}, 'a')
    expect(archive.durationHistory(movie.id, 1, 'b', 'a').sourceSamples).toEqual([1200, 1400])
  })

  it('rejects empty and JSON MP4 responses, selects the working fallback and closes probes', async () => {
    transport.openPublic.mockImplementation(async (url: string) => response(url, url.includes('a.media') ? Buffer.alloc(0) : url.includes('b.media') ? Buffer.from('{"error":"offline"}') : mp4, url.includes('b.media') ? 'application/json' : 'video/mp4'))
    const client = await service()
    await client.resolve(movie, 1)
    expect((await client.sources(movie, 1)).current).toBe('c')
    expect(transport.openPublic).toHaveBeenCalledTimes(3)
    await delay(1)
    expect(responses.every(stream => stream.destroyed)).toBe(true)
  })

  it('waits for actual MP4 bytes after successful headers and accepts a split 206 header', async () => {
    const stream = new PassThrough()
    Object.assign(stream, { statusCode: 206, headers: { 'content-type': 'application/octet-stream' } })
    responses.push(stream)
    transport.openPublic.mockResolvedValue({ url: 'https://a.media.example.org/episode-1.mp4', response: stream })
    const client = await service(['a'])
    let selected = false
    const pending = client.resolve(movie, 1).then(value => { selected = true; return value })
    await delay(15)
    expect(selected).toBe(false)
    stream.write(mp4.subarray(0, 4))
    await delay(10)
    expect(selected).toBe(false)
    stream.end(mp4.subarray(4))
    expect((await pending).format).toBe('mp4')
    expect((await client.sources(movie, 1)).current).toBe('a')
  })

  it('does not accept non-media bytes even when the server labels them video/mp4', async () => {
    transport.openPublic.mockImplementation(async (url: string) => response(url, Buffer.from('{"error":"not a movie"}')))
    const client = await service(['a'])
    await expect(client.resolve(movie, 1)).rejects.toThrow('片源暂时无法连接')
    expect((await client.sources(movie, 1)).current).toBeUndefined()
  })

  it('admits an MP4 whose opening network block ends inside mvhd', async () => {
    const partial = Buffer.concat([mp4, Buffer.from('000000746d6f6f760000006c6d7668640000000000000000', 'hex')])
    transport.openPublic.mockImplementation(async (url: string) => response(url, partial))
    const client = await service(['a'])
    expect(await client.resolve(movie, 1)).toMatchObject({ format: 'mp4', durationSource: 'missing' })
    expect((await client.sources(movie, 1)).current).toBe('a')
  })

  it('archives a failed probe while the working fallback succeeds', async () => {
    const archive = health()
    transport.openPublic.mockImplementation(async (url: string) => response(url, url.includes('a.media') ? Buffer.from('{}') : mp4))
    const client = await service(['a', 'b'], { health: archive })
    await client.resolve(movie, 1)
    expect(archive.snapshot().globals.find(entry => entry.sourceKey === 'a')).toMatchObject({
      cooled: true, success: 0, failure: { probe: 1, firstSegment: 0 }, lastFailureKind: 'probe',
    })
    expect(archive.snapshot().globals.find(entry => entry.sourceKey === 'b')).toMatchObject({ success: 1, failure: { probe: 0, firstSegment: 0 } })
  })

  it('does not count a complete HLS winner as a failure after its turn elapsed', async () => {
    catalogue(movie, 'm3u8')
    const archive = health()
    const heads = JSON.parse(readFileSync('tv/app/src/test/resources/media-heads.json', 'utf8')).heads as Array<{ source: string; head: string }>
    const head = Buffer.from(heads.find(entry => entry.source === 'generated-1080')!.head, 'base64')
    transport.openPublic.mockImplementation(async (url: string | URL) => { await delay(30); return response(String(url), head, 'video/mp2t') })
    const client = await service(['a'], { health: archive, turnMs: 5 })
    await client.resolve(movie, 1)
    expect(archive.snapshot().globals[0]).toMatchObject({ success: 1, cooled: false, failure: { probe: 0, firstSegment: 0 }, lastFailureKind: null, shownQuality: '1080P' })
    expect(archive.snapshot().globals[0]!.startupMedian).toBeGreaterThan(0)
    expect(archive.snapshot().works[0].scoreDelta).toBeGreaterThan(0)
  })

  it('does not call a previous good source stalled for an unclassified retry', async () => {
    const archive = health()
    const client = await service(['a'], { health: archive })
    transport.openPublic.mockImplementation(async (url: string) => response(url))
    await client.resolve(movie, 1)
    expect((await client.sources(movie, 1)).current).toBe('a')
    await client.resolve(movie, 1, undefined, true)
    expect(archive.snapshot().globals[0]).toMatchObject({ success: 2, failure: { stall: 0 }, lastFailureKind: null })
  })

  it('records first segment download failures separately from probe failures', async () => {
    catalogue(movie, 'm3u8')
    const archive = health()
    const heads = JSON.parse(readFileSync('tv/app/src/test/resources/media-heads.json', 'utf8')).heads as Array<{ source: string; head: string }>
    const head = Buffer.from(heads.find(entry => entry.source === 'generated-1080')!.head, 'base64')
    transport.openPublic.mockImplementation(async (url: string | URL) => {
      const answer = response(String(url), head, 'video/mp2t')
      answer.response.headers['content-length'] = String(head.length + 1)
      return answer
    })
    const client = await service(['a'], { health: archive })
    await expect(client.resolve(movie, 1)).rejects.toThrow('片源暂时无法连接')
    expect(archive.snapshot().globals[0]).toMatchObject({ success: 0, cooled: true, failure: { probe: 0, firstSegment: 1 }, lastFailureKind: 'first-segment' })
  })

  it('keeps a slow cancelled probe as a last resort if the confirmed line fails next episode', async () => {
    catalogue(serial)
    const archive = health()
    const client = await service(['a', 'b'], { health: archive, turnMs: 5 })
    const attempts: string[] = []
    transport.openPublic.mockImplementation(async (url: string, options) => {
      const name = new URL(url).hostname[0]
      if (url.endsWith('/episode-1.mp4')) {
        if (name === 'a') return new Promise((_resolve, reject) =>
          options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }))
        await delay(30)
        return response(url)
      }
      attempts.push(name)
      return response(url, name === 'b' ? Buffer.alloc(0) : mp4)
    })
    const first = await client.resolve(serial, 1)
    expect(first.sourceKey).toBe('b')
    client.confirmPlayback(serial.id, 1, first.lineKey!)
    expect(archive.rankFor('a', serial.id).cooled).toBe(true)
    expect((await client.resolve(serial, 2)).sourceKey).toBe('a')
    expect(attempts).toEqual(['b', 'a'])
  })

  it('records a slow first-byte probe once when a winner cancels it after its turn', async () => {
    const archive = health()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    transport.openPublic.mockImplementation(async (url: string) => {
      if (url.includes('a.media')) await gate
      else await delay(30)
      return response(url)
    })
    const client = await service(['a', 'b'], { health: archive, turnMs: 5 })
    try {
      await client.resolve(movie, 1)
      release()
      await delay(1)
      expect((await client.sources(movie, 1)).current).toBe('b')
      expect(archive.snapshot().globals.find(entry => entry.sourceKey === 'a')).toMatchObject({
        cooled: true, failure: { probe: 1, firstSegment: 0 }, lastFailureKind: 'probe',
      })
      expect(archive.snapshot().globals.find(entry => entry.sourceKey === 'b')).toMatchObject({
        cooled: false, success: 1, failure: { probe: 0, firstSegment: 0 },
      })
    } finally { release() }
  })

  it('keeps the newer automatic winner when an older automatic request finishes late', async () => {
    let release!: () => void
    const oldGate = new Promise<void>(resolve => { release = resolve })
    const calls = { a: 0, b: 0 }
    transport.openPublic.mockImplementation(async (url: string) => {
      const key = new URL(url).hostname[0] as 'a' | 'b', n = ++calls[key]
      if (key === 'a' && n === 1) await oldGate
      else if ((key === 'a' && n === 2) || (key === 'b' && n === 1)) throw new Error('媒体不可用')
      return response(url)
    })
    const client = await service(['a', 'b'])
    const old = client.resolve(movie, 1)
    while (calls.a + calls.b < 2) await delay(2)
    try {
      const current = await client.resolve(movie, 1, undefined, true)
      expect((await client.sources(movie, 1)).current).toBe('b')
      release()
      expect((await old).url).not.toBe(current.url)
      expect((await client.sources(movie, 1)).current).toBe('b')
      expect((await client.resolve(movie, 1)).url).toBe(current.url)
    } finally { release(); await old }
  })

  it('does not let a late manual request replace a newer automatic fallback', async () => {
    catalogue(serial)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let firstStarted = false, aCalls = 0
    transport.openPublic.mockImplementation(async (url: string) => {
      if (url.includes('a.media')) {
        if (++aCalls === 1) { firstStarted = true; await gate }
        else throw new Error('媒体不可用')
      }
      return response(url)
    })
    const client = await service(['a', 'b'])
    const old = client.resolve(serial, 1, undefined, false, {}, 'a')
    while (!firstStarted) await delay(2)
    try {
      await client.resolve(serial, 1, undefined, true)
      release(); await old
      expect((await client.sources(serial, 1)).current).toBe('b')
      const next = await client.resolve(serial, 2)
      expect(next.format).toBe('mp4')
      expect((await client.sources(serial, 2)).current).toBe('b')
    } finally { release(); await old }
  })

  it('preserves a successful manual preference and invalidates the preloaded next episode', async () => {
    catalogue(serial)
    let preparing = true
    transport.openPublic.mockImplementation(async (url: string) => {
      if (preparing && url.includes('a.media')) throw new Error('媒体不可用')
      return response(url)
    })
    const client = await service(['a', 'b'])
    await client.resolve(serial, 2)
    expect((await client.sources(serial, 2)).current).toBe('b')
    preparing = false
    await client.resolve(serial, 1, undefined, false, {}, 'a')
    const callsBefore = transport.openPublic.mock.calls.length
    await client.resolve(serial, 2)
    expect((await client.sources(serial, 2)).current).toBe('a')
    expect(transport.openPublic.mock.calls.slice(callsBefore).every(([url]) => String(url).includes('a.media'))).toBe(true)
  })

  it.each(['1080P', '4K'] as const)('starts a healthy 1080P line immediately without waiting for a slower UHD alternative (%s)', async quality => {
    catalogue(movie, 'm3u8')
    const read = transport.getText.getMockImplementation()!
    transport.getText.mockImplementation(async (raw: string) => {
      const url = new URL(raw)
      if (url.pathname === '/episode-1.m3u8') {
        const resolution = url.hostname.startsWith('a.') ? '1920x1080' : '3840x2160'
        return { url, text: `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=${resolution}\nmain.m3u8\n` }
      }
      return read(raw)
    })
    transport.openPublic.mockImplementation(async (raw: string | URL) => {
      const url = String(raw)
      if (url.includes('b.media')) await delay(15)
      return response(url, Buffer.alloc(188, 1), 'video/mp2t')
    })
    const client = await service(['a', 'b'], { betterPictureMs: 200 })
    const picked = await client.resolve(movie, 1, quality)
    expect(picked.quality).toBe('1080P')
    expect((await client.sources(movie, 1)).current).toBe('a')
  })

  it('selects the actual better HLS picture rather than the first low-quality response', async () => {
    catalogue(movie, 'm3u8')
    const heads = JSON.parse(readFileSync('tv/app/src/test/resources/media-heads.json', 'utf8')).heads as Array<{ source: string; head: string }>
    transport.openPublic.mockImplementation(async (raw: string | URL) => {
      const url = String(raw)
      const high = url.includes('b.media')
      if (high) await delay(15)
      const sample = heads.find(head => head.source === (high ? 'generated-720' : 'generated-480'))!
      return response(url, Buffer.from(sample.head, 'base64'), 'video/mp2t')
    })
    const client = await service(['a', 'b'])
    const picked = await client.resolve(movie, 1, '720P').catch(error => { throw new Error(`${error.message}; ${failures.join(' | ')}`) })
    expect(picked.quality).toBe('720P')
    expect((await client.sources(movie, 1)).current).toBe('b')
  })

  it('rejects invalid episode numbers before requesting a catalogue', async () => {
    const client = await service()
    await expect(client.resolve(movie, 0)).rejects.toThrow('集数无效')
    await expect(client.resolve(movie, 10001)).rejects.toThrow('集数无效')
    expect(transport.getText).not.toHaveBeenCalled()
  })

  it('admits the correct adaptation and regular episode while a failed mirror falls back to its other address', async () => {
    const item = { ...serial, title: '三体', region: '中国大陆' }
    transport.getText.mockImplementation(async (raw: string) => ({ url: new URL(raw), text: JSON.stringify({ pagecount: 1, list: [
      { vod_id: 2, vod_name: '三体第一季', vod_year: '2023–', vod_area: '美国', type_name: '欧美剧', vod_play_from: 'mp4',
        vod_play_url: Array.from({ length: 8 }, (_, i) => `第${i + 1}集$https://a.media.example.org/remake-${i + 1}.mp4`).join('#') },
      { vod_id: 1, vod_name: '三体', vod_year: '2023', vod_area: '中国大陆', type_name: '国产剧', vod_play_from: 'mp4',
        vod_play_url: ['彩蛋$https://a.media.example.org/bonus.mp4', '第1集$https://a.media.example.org/primary-1.mp4',
          '第1集$https://a.media.example.org/mirror-1.mp4', ...Array.from({ length: 29 }, (_, i) => `第${i + 2}集$https://a.media.example.org/primary-${i + 2}.mp4`)].join('#') },
    ] }) }))
    transport.openPublic.mockImplementation(async (url: string) => response(url, url.includes('primary-1.') ? Buffer.from('{"error":"offline"}') : mp4))
    const client = await service(['a'])
    expect((await client.availability(item)).episodes).toBe(30)
    await client.resolve(item, 1)
    const requested = transport.openPublic.mock.calls.map(([url]) => String(url))
    expect(requested.sort()).toEqual(['https://a.media.example.org/mirror-1.mp4', 'https://a.media.example.org/primary-1.mp4'])
    expect((await client.sources(item, 1)).current).toBe('a')
  })

  it('tries every line address the decoder rejected before reporting that none can play', async () => {
    transport.openPublic.mockImplementation(async (url: string) => response(url))
    const client = await service(['a', 'b', 'c'])
    const first = await client.resolve(movie, 1)
    const second = await client.resolve(movie, 1, undefined, true, {}, undefined, 'probe', false, { failedCandidates: [first.candidateId!] })
    const third = await client.resolve(movie, 1, undefined, true, {}, undefined, 'probe', false, { failedCandidates: [first.candidateId!, second.candidateId!] })
    expect([first.sourceKey, second.sourceKey, third.sourceKey]).toEqual(['a', 'b', 'c'])
    transport.openPublic.mockClear()
    await expect(client.resolve(movie, 1, undefined, true, {}, undefined, 'probe', false,
      { failedCandidates: [first.candidateId!, second.candidateId!, third.candidateId!] }))
      .rejects.toThrow('当前找到的线路都未能播放，请重试')
    expect(transport.openPublic).not.toHaveBeenCalled()
  })

  it('tries the other mirror address of a source whose first address the decoder rejected', async () => {
    transport.getText.mockImplementation(async (raw: string) => {
      const url = new URL(raw), source = url.hostname.split('.')[0]
      if (!url.hostname.includes('.catalog.')) {
        return { url, text: '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nfirst.ts\n#EXT-X-ENDLIST\n' }
      }
      const entries = source === 'a'
        ? ['第1集$https://a.media.example.org/primary-1.mp4', '第1集$https://a.media.example.org/mirror-1.mp4', '第2集$https://a.media.example.org/primary-2.mp4']
        : [1, 2, 3].map(number => `第${number}集$https://${source}.media.example.org/episode-${number}.mp4`)
      return { url, text: JSON.stringify({ pagecount: 1, list: [{ vod_id: 1, vod_name: serial.title, vod_year: '2023', type_name: '电视剧', vod_play_from: 'mp4', vod_play_url: entries.join('#') }] }) }
    })
    transport.openPublic.mockImplementation(async (url: string) => {
      if (url.includes('mirror-1')) await delay(10)
      return response(url)
    })
    const archive = health()
    const client = await service(['a'], { health: archive })
    const first = await client.resolve(serial, 1)
    expect(first.sourceKey).toBe('a')
    transport.openPublic.mockClear()
    const mirror = await client.resolve(serial, 1, undefined, true, {}, undefined, 'probe', false, { failedCandidates: [first.candidateId!] })
    expect(mirror.sourceKey).toBe('a')
    expect(mirror.candidateId).not.toBe(first.candidateId)
    expect(transport.openPublic.mock.calls.map(([url]) => String(url))).toEqual(['https://a.media.example.org/mirror-1.mp4'])
  })

  it('mints a new proxy address when an MP4 line is asked for again after failing', async () => {
    transport.openPublic.mockImplementation(async (url: string) => response(url))
    const client = await service(['a'])
    const first = await client.resolve(movie, 1)
    transport.openPublic.mockClear()
    const again = await client.resolve(movie, 1, undefined, true, {}, undefined, 'probe', false, { userRetry: true })
    expect(transport.openPublic).toHaveBeenCalledTimes(1)
    expect(again.url).not.toBe(first.url)
    expect(again.url.split('/asset/')[1]).toMatch(/^[a-f0-9]{48}$/)
    expect(first.url.split('/asset/')[1]).not.toBe(again.url.split('/asset/')[1])
  })

  it('includes production region in the candidate cache identity', async () => {
    const item = { ...serial, title: '三体', region: '中国大陆' }
    transport.getText.mockImplementation(async (raw: string) => ({ url: new URL(raw), text: JSON.stringify({ pagecount: 1, list: [
      { vod_id: 1, vod_name: '三体', vod_year: '2023', vod_area: '中国大陆', type_name: '国产剧', vod_play_from: 'mp4', vod_play_url: '第1集$https://a.media.example.org/cn-1.mp4#第2集$https://a.media.example.org/cn-2.mp4' },
      { vod_id: 2, vod_name: '三体', vod_year: '2023', vod_area: '美国', type_name: '欧美剧', vod_play_from: 'mp4', vod_play_url: '第1集$https://a.media.example.org/us-1.mp4#第2集$https://a.media.example.org/us-2.mp4#第3集$https://a.media.example.org/us-3.mp4' },
    ] }) }))
    const client = await service(['a'])
    transport.openPublic.mockImplementation(async (url: string) => response(url))
    expect((await client.availability(item)).episodes).toBe(2)
    const chinese = await client.resolve(item, 1)
    expect((await client.availability({ ...item, region: '美国' })).episodes).toBe(3)
    const american = await client.resolve({ ...item, region: '美国' }, 1)
    expect(american.url).not.toBe(chinese.url)
    expect(transport.openPublic.mock.calls.map(([url]) => String(url))).toEqual(['https://a.media.example.org/cn-1.mp4', 'https://a.media.example.org/us-1.mp4'])
    expect(transport.getText).toHaveBeenCalledTimes(2)
  })

  it('a cached quality cannot restore an old playback while leaving the newer source selected', async () => {
    catalogue(movie, 'm3u8')
    const heads = JSON.parse(readFileSync('tv/app/src/test/resources/media-heads.json', 'utf8')).heads as Array<{ source: string; head: string }>
    const requests: string[] = []
    transport.openPublic.mockImplementation(async (raw: string | URL) => {
      const url = String(raw), high = url.includes('b.media')
      requests.push(high ? 'b' : 'a')
      if (high) await delay(15)
      const sample = heads.find(head => head.source === (high ? 'generated-720' : 'generated-480'))!
      return response(url, Buffer.from(sample.head, 'base64'), 'video/mp2t')
    })
    const client = await service(['a', 'b'])
    await client.resolve(movie, 1, '480P')
    expect((await client.sources(movie, 1)).current).toBe('a')
    await client.resolve(movie, 1, '720P')
    expect((await client.sources(movie, 1)).current).toBe('b')
    const before = requests.length
    await client.resolve(movie, 1, '480P')
    expect((await client.sources(movie, 1)).current).toBe('a')
    expect(requests.length).toBeGreaterThan(before)
    const cached = requests.length
    await client.resolve(movie, 1, '480P')
    expect(requests.length).toBe(cached)
  })
})
