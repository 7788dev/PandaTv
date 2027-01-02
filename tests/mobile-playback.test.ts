import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { MediaItem } from '../src/contract/types'
import { extra } from '../src/copy.extra'
import { SOURCE_RULES_URL } from '../src/shared/source-rules'
import { CustomRoutes, parseDrpyRoute, type CustomSource } from '../src/shared/custom-routes'
import { EpisodeLoginRequiredError, type LocalSpiders } from '../src/shared/local-spiders'
import type { CloudDriveProvider } from '../src/shared/cloud-drives'

const mocks = vi.hoisted(() => ({
  platform: 'android',
  proxyFetch: vi.fn(),
  proxyMediaUrl: vi.fn((url: string) => `http://127.0.0.1/media?u=${encodeURIComponent(url)}`),
  createMediaProxy: vi.fn((_referer: string, _headers: Record<string, string>) => mocks.proxyMediaUrl),
  registerPlaylist: vi.fn(async (content: string) => `http://127.0.0.1/pl/${content.length}.m3u8`),
  storageRead: vi.fn(async () => null),
  storageWrite: vi.fn(async () => {}),
}))

vi.mock('../src/mobile/native-bridge', () => ({
  getNativeConfigSync: () => ({ token: 'tok', platform: mocks.platform, version: '1.0.0', arch: 'arm64', origin: 'http://127.0.0.1' }),
  proxyFetch: mocks.proxyFetch,
  createMediaProxy: mocks.createMediaProxy,
  registerPlaylist: mocks.registerPlaylist,
  storageRead: mocks.storageRead,
  storageWrite: mocks.storageWrite,
}))

import { MobilePlaybackService } from '../src/mobile/playback'

const calibration = readFileSync('resources/rule-calibration.json', 'utf8')
const services: MobilePlaybackService[] = []
function trackService(douban: never, routes: CustomRoutes) {
  const service = new MobilePlaybackService(douban, routes)
  services.push(service)
  return service
}
function stubFetch(media?: (url: string, options?: RequestInit) => Promise<Response>) {
  vi.stubGlobal('fetch', async (input: string, options?: RequestInit) => {
    if (input === './resources/rule-calibration.json') return new Response(calibration)
    if (media) return media(input, options)
    throw new Error('Unexpected fetch: ' + input)
  })
}

const rulesManifest = JSON.stringify({
  version: 8,
  verifiedAt: '2026-12-09',
  maxDropRatio: 0.15,
  foreignBlockMaxSeconds: 60,
  sources: [
    { key: 'mixed', name: 'Mixed', api: 'https://mixed.example.org/api.php/provide/vod/', enabled: true, priority: 1, adPaths: [], fingerprints: [] },
    { key: 'num', name: 'Numbered', api: 'https://num.example.org/api.php/provide/vod/', enabled: true, priority: 2, adPaths: [], fingerprints: [] },
  ],
})

const show: MediaItem = {
  id: 'db-999',
  type: 'tv',
  title: '测试剧集',
  year: 2025,
  score: 8.5,
  poster: null,
  backdrop: null,
  episodes: 2,
  genres: ['剧情'],
}

function makeService(aliases: string[] = [], item: MediaItem = show) {
  const douban = {
    subject: vi.fn(async () => item),
    getMetadata: vi.fn(() => ({ aliases })),
  }
  const signal = new AbortController().signal
  const routes = {
    pool: vi.fn(async () => ({
      builtInEnabled: true,
      sources: [],
      signal,
    })),
  } as unknown as CustomRoutes
  return trackService(douban as never, routes)
}

function vodResponse(url: string, entries: string[]) {
  return { status: 200, url, headers: {}, text: JSON.stringify({ list: entries.length ? [{
    vod_id: 1, vod_name: show.title, vod_year: '2025', vod_play_from: 'main', vod_play_url: entries.join('#'),
  }] : [] }) }
}

const mp4Bytes = new Uint8Array([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0])

function officialDrpySource(key: string, priority: number): CustomSource {
  const parsed = parseDrpyRoute(JSON.stringify({
    sites: [{ key, name: key, type: 3, api: 'assets://panda/drpy.js', ext: { script: 'var rule = {}' } }],
  }), 'official')
  return { ...parsed.sites[0]!.source, priority }
}

function makeOfficialService(sources: CustomSource[], run: LocalSpiders['run'], totalEpisodes?: number) {
  const douban = { subject: vi.fn(async () => show), getMetadata: vi.fn(() => ({ aliases: [], totalEpisodes })) }
  const signal = new AbortController().signal
  const routes = {
    pool: vi.fn(async () => ({ builtInEnabled: true, sources, signal })),
    spiders: { run } as LocalSpiders,
  } as unknown as CustomRoutes
  return trackService(douban as never, routes)
}

function mockOfficialSources(options: {
  year?: string
  searchDelay?: (source: CustomSource) => number
  episodes?: (source: CustomSource) => number[]
  playerDelay?: (source: CustomSource) => number
  media?: (source: CustomSource, id: string) => string
  onPlayer?: (source: CustomSource, id: string) => void
} = {}): LocalSpiders['run'] {
  return async (source, call, signal) => {
    const url = new URL('https://ikan.example.org/')
    const wait = async (ms = 0) => {
      if (ms > 0) await new Promise(resolve => setTimeout(resolve, ms))
      if (signal?.aborted) throw new Error('DRPY request timed out')
    }
    if (call.action === 'search') {
      await wait(options.searchDelay?.(source))
      return { url, text: JSON.stringify({ list: [{ vod_id: source.name + '-vod', vod_name: show.title }] }) }
    }
    if (call.action === 'detail') {
      const episodes = options.episodes?.(source) ?? [1, 2]
      return { url, text: JSON.stringify({ list: [{
        vod_id: call.id, vod_name: show.title, vod_year: options.year ?? String(show.year), type_name: '电视剧',
        vod_play_from: 'official', vod_play_url: episodes.map(number => `第${number}集$ep-${number}`).join('#'),
      }] }) }
    }
    if (call.action === 'player') {
      options.onPlayer?.(source, call.id)
      await wait(options.playerDelay?.(source))
      const media = options.media?.(source, call.id) ?? `https://media.example.org/${source.name}-${call.id}.mp4`
      return { url, text: JSON.stringify({ url: media, parse: 0 }) }
    }
    throw new Error('Unexpected spider action: ' + call.action)
  }
}

async function makeJarService(sites: Array<{ key: string; name: string; api: string }>, run: LocalSpiders['run'], loggedIn: CloudDriveProvider[] = ['quark', 'uc', 'baidu']) {
  const spiders: LocalSpiders = { run, cloudStates: async scopes => Object.fromEntries(scopes.map(scope => [scope, loggedIn.map(provider => ({
    provider, name: provider, loggedIn: true, browserLogin: true, credentialKind: 'Cookie',
  }))])) }
  const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import request') }, spiders)
  const { routes: [route] } = await routes.add('catalogue regression', JSON.stringify({
    spider: 'https://box.example.org/plugin.jar', sites: sites.map(site => ({ ...site, type: 3 })),
  }))
  await routes.setEnabled(route!.id, true)
  await routes.setEnabled(null, false)
  return trackService({ subject: async () => show, getMetadata: () => ({ aliases: [] }) } as never, routes)
}

describe('MobilePlaybackService regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.platform = 'android'
    stubFetch()
  })
  afterEach(async () => {
    await Promise.all(services.splice(0).map(service => service.close()))
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it.each(['search', 'detail'])('keeps the official HTTP 403 during %s when other sources are empty and retries after recovery', async stage => {
    const source = officialDrpySource('ikanpp-official', 512)
    const read = mockOfficialSources()
    const run: LocalSpiders['run'] = (site, call, signal) => {
      if (call.action === stage) return Promise.reject(new Error('站点请求失败（HTTP 403）'))
      return read(site, call, signal)
    }
    const entries: string[] = []
    mocks.proxyFetch.mockImplementation(async (url: string) => url === SOURCE_RULES_URL
      ? { status: 200, url, text: rulesManifest } : vodResponse(url, entries))
    const service = makeOfficialService([source], run)
    await expect(service.availability(show.id)).rejects.toThrow(extra.drpyAccessDenied)
    await expect(service.sources(show.id, 2)).rejects.toThrow(extra.drpyAccessDenied)
    await expect(service.playback(show.id, 2)).rejects.toThrow(extra.drpyAccessDenied)
    entries.push('第1集$https://media.example.org/1.mp4', '第2集$https://media.example.org/2.mp4')
    await expect(service.availability(show.id, 2, undefined, true)).resolves.toEqual({ episodes: 2 })
    stubFetch(async () => new Response(mp4Bytes))
    expect((await service.playback(show.id, 2)).url).toContain('2.mp4')
  })

  it.each([false, true])('plays a partial catalogue when a failed detail appears before the valid record: %s', async failedFirst => {
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import request') })
    const { routes: [route] } = await routes.add('partial', JSON.stringify({ sites: [
      { key: 'partial', type: 4, api: 'https://partial.example.org/vod' },
    ] }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    const good = { vod_id: 'good', vod_name: show.title, vod_year: show.year, type_name: '电视剧',
      vod_play_from: 'main', vod_play_url: '第1集$https://media.example.org/partial.m3u8' }
    const incomplete = { vod_id: 'needs-detail', vod_name: show.title, vod_year: show.year, type_name: '电视剧' }
    let detailFailures = 0
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      const request = new URL(url)
      if (request.searchParams.has('ids')) {
        detailFailures++
        return { status: 503, url, text: 'unavailable' }
      }
      if (url.endsWith('.m3u8')) return { status: 200, url, text: '#EXTM3U\n#EXTINF:6,\nvideo.ts\n#EXT-X-ENDLIST' }
      return { status: 200, url, text: JSON.stringify({ list: failedFirst ? [incomplete, good] : [good, incomplete] }) }
    })
    stubFetch(async () => new Response(new Uint8Array(188).fill(0x47)))
    const service = trackService({ subject: async () => show, getMetadata: () => ({ aliases: [] }) } as never, routes)
    const playback = await service.playback(show.id, 1)
    expect(playback.format).toBe('hls')
    expect(detailFailures).toBe(1)
    expect((await service.health(show.id)).globals.find(row => row.sourceKey === playback.sourceKey))
      .toMatchObject({ cooled: false, success: 1, failure: { catalogue: 0 } })
  })

  it.each(['renewed', 'offline', 'wrong-record'] as const)('refreshes just the stalled built-in record before reconnecting (%s)', async result => {
    let expired = false
    const details: string[] = []
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      const request = new URL(url)
      if (request.searchParams.has('ids')) {
        details.push(request.hostname + '/' + request.searchParams.get('ids'))
        if (result === 'offline') return { status: 503, url, text: 'unavailable' }
        const fresh = vodResponse(url, ['第1集$https://media.example.org/new.mp4'])
        if (result === 'wrong-record') fresh.text = fresh.text.replace('"vod_id":1', '"vod_id":2')
        return fresh
      }
      return vodResponse(url, request.hostname === 'mixed.example.org' ? ['第1集$https://media.example.org/old.mp4'] : [])
    })
    stubFetch(async url => expired && url.includes('old.mp4') ? new Response(null, { status: 403 }) : new Response(mp4Bytes))
    const service = makeService()
    const initial = await service.playback(show.id, 1)
    expect(initial.url).toContain('old.mp4')
    expect(details).toEqual([])
    expired = result === 'renewed'
    const next = await service.prepareSwitch(show.id, 1, { quality: '1080P', retry: true, failure: 'stall', failedCandidates: [] })
    expect(next.lineKey).toBe(initial.lineKey)
    expect(next.url).toContain(expired ? 'new.mp4' : 'old.mp4')
    expect(details).toEqual(['mixed.example.org/1'])
  })

  it('plays an alias match after the same source failed its first catalogue query', async () => {
    const queries: string[] = []
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      if (url.endsWith('.m3u8')) return { status: 200, url, text: '#EXTM3U\n#EXTINF:6,\nvideo.ts\n#EXT-X-ENDLIST' }
      const request = new URL(url)
      if (request.hostname === 'mixed.example.org') {
        const term = request.searchParams.get('wd')!
        queries.push(term)
        if (term === show.title) return { status: 503, url, text: 'unavailable' }
        return vodResponse(url, ['第1集$https://media.example.org/alias.m3u8'])
      }
      return vodResponse(url, [])
    })
    stubFetch(async () => new Response(new Uint8Array(188).fill(0x47)))
    const service = makeService(['别名'])
    expect((await service.playback(show.id, 1)).sourceKey).toBe('mixed')
    expect(queries).toEqual([show.title, '别名'])
    expect((await service.health(show.id)).globals.find(row => row.sourceKey === 'mixed'))
      .toMatchObject({ cooled: false, success: 1, failure: { catalogue: 0 } })
  })

  it('still cools a failed source when all of its catalogue queries return no usable records', async () => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      if (new URL(url).hostname === 'mixed.example.org') return { status: 503, url, text: 'unavailable' }
      return vodResponse(url, [])
    })
    const service = makeService(['别名'])
    await expect(service.playback(show.id, 1)).rejects.toThrow()
    expect((await service.health(show.id)).globals.find(row => row.sourceKey === 'mixed'))
      .toMatchObject({ cooled: true, failure: { catalogue: 1 } })
  })

  it('can continue with a cooled backup after the decoded line fails on the next episode', async () => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      const key = new URL(url).hostname.split('.')[0]
      return vodResponse(url, [
        '第1集$https://media.example.org/' + key + '-1.mp4',
        '第2集$https://media.example.org/' + key + '-2.mp4',
      ])
    })
    const opened: string[] = []
    stubFetch(async url => {
      const path = new URL(new URL(url).searchParams.get('u')!).pathname
      opened.push(path)
      if (path === '/mixed-1.mp4') return new Response(null, { status: 404 })
      if (path === '/num-2.mp4') return new Response(null, { status: 404 })
      return new Response(mp4Bytes)
    })
    const service = makeService()
    const first = await service.playback(show.id, 1)
    expect(first.sourceKey).toBe('num')
    await service.confirmPlayback(show.id, 1, first.lineKey!)
    expect((await service.health(show.id)).globals.find(row => row.sourceKey === 'mixed')?.cooled).toBe(true)
    opened.length = 0
    expect((await service.playback(show.id, 2)).sourceKey).toBe('mixed')
    expect(opened).toEqual(['/num-2.mp4', '/mixed-2.mp4'])
  })

  it('lets a manually selected episode try a cooled source after healthy candidates are exhausted', async () => {
    let firstManifestRequests = 0
    let secondManifestRequests = 0
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      if (url.endsWith('/first.m3u8')) {
        firstManifestRequests++
        return { status: 503, url, text: 'temporarily unavailable' }
      }
      if (url.endsWith('/second.m3u8')) secondManifestRequests++
      if (url.endsWith('.m3u8')) return { status: 200, url, text: '#EXTM3U\n#EXTINF:6,\nvideo.ts\n#EXT-X-ENDLIST' }
      if (new URL(url).hostname === 'mixed.example.org') return vodResponse(url, [
        '第1集$https://media.example.org/first.m3u8',
        '第2集$https://media.example.org/second.m3u8',
      ])
      return vodResponse(url, [])
    })
    let mediaRequests = 0
    stubFetch(async () => { mediaRequests++; return new Response(new Uint8Array(188).fill(0x47)) })
    const service = makeService()

    await expect(service.playback(show.id, 1)).rejects.toThrow()
    expect((await service.health(show.id)).globals.find(row => row.sourceKey === 'mixed')?.cooled).toBe(true)
    const mediaRequestsBeforeCooldown = mediaRequests
    await expect(service.playback(show.id, 2)).rejects.toThrow()
    expect(firstManifestRequests).toBe(2)
    expect(secondManifestRequests).toBe(0)
    expect(mediaRequests).toBe(mediaRequestsBeforeCooldown)

    await expect(service.prepareSwitch(show.id, 2, { quality: '1080P', tryCooledLast: true }))
      .resolves.toMatchObject({ sourceKey: 'mixed', format: 'hls' })
    expect(secondManifestRequests).toBe(1)
    expect(mediaRequests).toBeGreaterThan(mediaRequestsBeforeCooldown)
  })

  it('recovers when a viewer selects an episode while its automatic prefetch is failing', async () => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      return vodResponse(url, new URL(url).hostname === 'mixed.example.org' ? [
        '第1集$https://media.example.org/first.mp4', '第2集$https://media.example.org/second.mp4',
      ] : [])
    })
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let requests = 0
    stubFetch(async url => {
      if (url === './resources/play-sources.json') return new Response(rulesManifest)
      if (++requests <= 2) {
        await held
        return new Response(null, { status: 503 })
      }
      return new Response(new Uint8Array([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0]))
    })
    const service = makeService()
    const prefetch = expect(service.playback(show.id, 2)).rejects.toThrow()
    await vi.waitFor(() => expect(requests).toBe(1))
    const selection = service.prepareSwitch(show.id, 2, { quality: '1080P', tryCooledLast: true })
    release()
    await prefetch
    const selected = await selection
    expect(selected.sourceKey).toBe('mixed')
    expect(requests).toBe(3)
    expect(await service.acceptSwitch(show.id, 2, selected.selectionId)).toBe(true)
  })

  it.each(['catalogue', 'manifest', 'segment', 'manual'] as const)('recovers a transient %s failure on an ordinary line without reopening', async stage => {
    const attempts = { catalogue: 0, manifest: 0, segment: 0 }
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      if (url.endsWith('.m3u8')) {
        if (++attempts.manifest === 1 && (stage === 'manifest' || stage === 'manual')) throw Error('connection reset')
        return { status: 200, url, text: '#EXTM3U\n#EXTINF:6,\nvideo.ts\n#EXT-X-ENDLIST' }
      }
      if (new URL(url).hostname !== 'mixed.example.org') return vodResponse(url, [])
      if (++attempts.catalogue === 1 && stage === 'catalogue') return { status: 503, url, text: '' }
      return vodResponse(url, ['第1集$https://media.example.org/1.m3u8'])
    })
    stubFetch(async url => {
      if (url === './resources/play-sources.json') return new Response(rulesManifest)
      if (++attempts.segment === 1 && stage === 'segment') return new Response(null, { status: 502 })
      return new Response(new Uint8Array(188).fill(0x47))
    })
    const service = makeService()
    const playback = stage === 'manual' ? service.playbackFrom(show.id, 1, 'mixed') : service.playback(show.id, 1)
    await expect(playback).resolves.toMatchObject({ sourceKey: 'mixed', format: 'hls' })
    expect(attempts.catalogue).toBe(stage === 'catalogue' ? 2 : 1)
    expect(attempts.manifest).toBe(stage === 'catalogue' ? 1 : 2)
    expect(attempts.segment).toBe(stage === 'manual' ? 0 : stage === 'segment' ? 2 : 1)
    expect(mocks.registerPlaylist).toHaveBeenCalledTimes(1)
    expect((await service.health(show.id)).globals.find(row => row.sourceKey === 'mixed')?.cooled).toBe(false)
  })

  it('retries a timed-out direct line after the other probe fails permanently', async () => {
    vi.useFakeTimers()
    try {
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        const key = new URL(url).hostname.split('.')[0]
        return vodResponse(url, ['第1集$https://media.example.org/' + key + '.mp4'])
      })
      const probes: string[] = []
      stubFetch(async (url, options) => {
        const path = new URL(new URL(url).searchParams.get('u')!).pathname
        probes.push(path)
        if (path === '/num.mp4') return new Response(null, { status: 403 })
        if (probes.length > 2) return new Response(mp4Bytes)
        return new Promise<Response>((_, reject) => {
          options?.signal?.addEventListener('abort', () => reject(Error('aborted')), { once: true })
        })
      })
      const pending = makeService().playback(show.id, 1)
      await vi.advanceTimersByTimeAsync(6_400)
      expect([...probes].sort()).toEqual(['/mixed.mp4', '/num.mp4'])
      await vi.advanceTimersByTimeAsync(400)
      expect((await pending).sourceKey).toBe('mixed')
      expect(probes.slice(2)).toEqual(['/mixed.mp4'])
    } finally { vi.useRealTimers() }
  })

  it.each(['none', 'same', 'other'] as const)('chooses an exact catalogue before a nearby-year adaptation: %s', async exact => {
    const item: MediaItem = { ...show, title: '三体', year: 2023, region: '中国大陆', episodes: 30 }
    const record = (vod_id: string, vod_year: number, vod_area: string, type_name: string) => ({
      vod_id, vod_name: item.title, vod_year, vod_area, type_name, vod_play_from: 'main',
      vod_play_url: `第1集$https://media.example.org/${vod_id}.m3u8`,
    })
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      if (url.endsWith('.m3u8')) return { status: 200, url, text: '#EXTM3U\n#EXTINF:6,\nvideo.ts\n#EXT-X-ENDLIST' }
      const original = record('original', 2023, '中国大陆', '国产剧')
      const list = new URL(url).hostname === 'mixed.example.org'
        ? [record('adaptation', 2024, '美国 / 中国大陆 / 英国', '欧美剧'), ...(exact === 'same' ? [original] : [])]
        : exact === 'other' ? [original] : []
      return { status: 200, url, text: JSON.stringify({ list }) }
    })
    stubFetch(async () => new Response(new Uint8Array(188).fill(0x47)))
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import request') })
    const service = trackService({ subject: async () => item, getMetadata: () => ({ aliases: [], totalEpisodes: 30 }) } as never, routes)
    if (exact === 'other') {
      await expect(service.prepareSwitch(item.id, 1, { quality: '1080P', from: 'mixed' })).rejects.toThrow()
      expect((await service.sources(item.id, 1)).list.map(source => source.key)).toEqual(['num'])
      expect((await service.playback(item.id, 1)).sourceKey).toBe('num')
      expect(mocks.proxyFetch.mock.calls.some(([url]) => String(url).endsWith('/adaptation.m3u8'))).toBe(false)
    } else {
      const playback = await service.prepareSwitch(item.id, 1, { quality: '1080P', from: 'mixed' })
      expect(playback.sourceKey).toBe('mixed')
      expect(playback.candidateId).toContain(`/${exact === 'same' ? 'original' : 'adaptation'}.m3u8`)
      if (exact === 'same') expect(mocks.proxyFetch.mock.calls.some(([url]) => String(url).endsWith('/adaptation.m3u8'))).toBe(false)
    }
  })

  it('retries a temporary DRPY failure on the same flag and lets later episodes use a cooled uploaded script', async () => {
    const played: string[] = []
    let searches = 0
    const spiders: LocalSpiders = { async run(_source, call) {
      const url = new URL('https://site.example.org/')
      if (call.action === 'search' && ++searches === 1) throw Error('timeout')
      if (call.action === 'player') {
        played.push(call.id)
        return { url, text: JSON.stringify({ url: 'https://media.example.org/' + call.id + '.mp4', parse: 0 }) }
      }
      return { url, text: JSON.stringify({ list: [{ vod_id: 'one', vod_name: show.title, vod_year: show.year, type_name: '电视剧',
        vod_play_from: '快$$$稳', vod_play_url: '第1集$fast1#第2集$fast2#第3集$fast3$$$第1集$slow1#第2集$slow2' }] }) }
    } }
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import') }, spiders)
    const { routes: [route] } = await routes.add('DRPY', JSON.stringify({ sites: [
      { key: 'local', name: '本站', type: 3, api: 'assets://panda/drpy.js' },
    ] }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    let interrupted = true
    stubFetch(async url => {
      if (url.includes('fast1')) return new Response(null, { status: 404 })
      if (url.includes('slow2') && interrupted) {
        interrupted = false
        return new Response(null, { status: 503 })
      }
      return new Response(mp4Bytes)
    })
    const service = trackService({ subject: async () => show, getMetadata: () => ({ aliases: [] }) } as never, routes)
    const first = await service.playback(show.id, 1)
    expect(first.drpy).toBe(true)
    expect(searches).toBe(2)
    const prefetched = await service.playback(show.id, 2)
    expect(prefetched.lineKey).not.toBe(first.lineKey)
    await service.confirmPlayback(show.id, 1, first.lineKey!)
    const next = await service.playback(show.id, 2)
    expect(next.lineKey).toBe(first.lineKey)
    expect(played).toEqual(['fast1', 'slow1', 'fast2', 'slow2', 'slow2'])
    await expect(service.prepareSwitch(show.id, 2, { quality: '1080P', retry: true, failure: 'stall',
      failedCandidates: [next.candidateId!, prefetched.candidateId!] })).rejects.toThrow(extra.linesExhausted)
    expect((await service.health(show.id)).globals[0]?.cooled).toBe(true)
    expect((await service.playback(show.id, 3)).lineKey).not.toBe(first.lineKey)
    expect(played.at(-1)).toBe('fast3')
  })

  it.each([false, true])('skips mirrors only for the episode requiring site login (other site: %s)', async fallback => {
    vi.useFakeTimers()
    try {
      const attempts: string[] = []
      const spiders: LocalSpiders = { async run(source, call, signal) {
        const url = new URL('https://box.example.org/')
        if (call.action === 'player') {
          attempts.push(call.id)
          if (source.name === 'First' && call.id.endsWith('-2')) throw new EpisodeLoginRequiredError()
          return { url, text: JSON.stringify({ url: 'https://media.example.org/' + call.id + '.mp4', parse: 0 }) }
        }
        await new Promise(resolve => setTimeout(resolve, source.name === 'First' ? 10_000 : 13_000))
        if (signal?.aborted) throw Error('Catalogue timed out')
        const lines = source.name === 'First' ? ['primary', 'backup'] : ['other']
        return { url, text: JSON.stringify({ list: [{
          vod_id: source.name, vod_name: show.title, vod_year: show.year, type_name: '电视剧',
          vod_play_from: lines.join('$$$'),
          vod_play_url: lines.map(line => '第1集$' + line + '-1#第2集$' + line + '-2').join('$$$'),
        }] }) }
      } }
      const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import') }, spiders)
      const names = fallback ? ['First', 'Other'] : ['First']
      const { routes: [route] } = await routes.add('DRPY', JSON.stringify({ sites: names.map(name => ({
        key: name, name, type: 3, api: 'assets://panda/drpy.js',
      })) }))
      await routes.setEnabled(route!.id, true)
      await routes.setEnabled(null, false)
      stubFetch(async () => new Response(new Uint8Array([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0])))
      const service = trackService({ subject: async () => show, getMetadata: () => ({ aliases: [] }) } as never, routes)
      const second = service.playback(show.id, 2).catch(error => error)
      await vi.advanceTimersByTimeAsync(14_000)
      if (fallback) {
        expect(decodeURIComponent((await second).url)).toContain('other-2.mp4')
        expect(attempts).toEqual(['primary-2', 'other-2'])
      } else {
        expect(await second).toBeInstanceOf(EpisodeLoginRequiredError)
        expect(attempts).toEqual(['primary-2'])
        const first = await service.playback(show.id, 1)
        expect(decodeURIComponent(first.url)).toContain('primary-1.mp4')
      }
    } finally { vi.useRealTimers() }
  })

  it.each([false, true])('probes independent DRPY sites while one site is busy (late catalogue: %s)', async late => {
    vi.useFakeTimers()
    try {
      const attempts: string[] = []
      const spiders: LocalSpiders = { async run(source, call) {
        const url = new URL('https://box.example.org/')
        if (call.action === 'player') {
          attempts.push(call.id)
          if (call.id !== 'other-2') await new Promise(resolve => setTimeout(resolve, 6_000))
          if (call.id !== (late ? 'other-2' : 'backup-2')) throw Error('Line unavailable')
          return { url, text: JSON.stringify({ url: 'https://media.example.org/' + call.id + '.mp4', parse: 0 }) }
        }
        if (late && source.name === 'Other') await new Promise(resolve => setTimeout(resolve, 3_000))
        const lines = source.name === 'First' ? ['primary', 'backup', 'last'] : ['other']
        return { url, text: JSON.stringify({ list: [{
          vod_id: source.name, vod_name: show.title, vod_year: show.year, type_name: '电视剧',
          vod_play_from: lines.join('$$$'),
          vod_play_url: lines.map(line => '第1集$' + line + '-1#第2集$' + line + '-2').join('$$$'),
        }] }) }
      } }
      const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import') }, spiders)
      const { routes: [route] } = await routes.add('DRPY', JSON.stringify({ sites: ['First', 'Other'].map(name => ({
        key: name, name, type: 3, api: 'assets://panda/drpy.js',
      })) }))
      await routes.setEnabled(route!.id, true)
      await routes.setEnabled(null, false)
      stubFetch(async () => new Response(new Uint8Array([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0])))
      const service = trackService({ subject: async () => show, getMetadata: () => ({ aliases: [] }) } as never, routes)
      let played: string | undefined
      const pending = service.playback(show.id, 2).then(playback => { played = decodeURIComponent(playback.url) })
      await vi.advanceTimersByTimeAsync(4_000)
      expect(attempts.sort()).toEqual(['other-2', 'primary-2'])
      if (late) expect(played).toContain('other-2.mp4')
      else {
        await vi.advanceTimersByTimeAsync(9_000)
        expect(played).toContain('backup-2.mp4')
      }
      await pending
    } finally {
      await vi.advanceTimersByTimeAsync(6_000)
      vi.useRealTimers()
    }
  })

  it.each([0, 4_000])('plays an Android JAR HLS capability with a %i ms proxy response through the production mobile paths', async proxyDelay => {
    const origin = 'http://127.0.0.1:9876'
    const manifestPath = '/__panda/spider/media/12345678-1234-1234-1234-123456789abc'
    const segmentPath = '/__panda/spider/media/22345678-1234-1234-1234-123456789abc'
    const spiders = { run: vi.fn(async (_source, call) => {
      const row = { vod_id: 'opaque-id', vod_name: show.title, vod_year: show.year, type_name: '电视剧' }
      return { url: new URL(origin), nativeMedia: call.action === 'player', text: JSON.stringify(call.action === 'player'
        ? { url: manifestPath, type: 'hls', parse: 0, header: { Cookie: 'session=1' } }
        : { list: [{ ...row, ...(call.action === 'detail' ? { vod_play_from: '原画', vod_play_url: '第1集$opaque-play-1#第2集$opaque-play-2' } : {}) }] }) }
    }) }
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected CMS HTTP') }, spiders)
    const { routes: [route] } = await routes.add('JAR', JSON.stringify({ spider: 'https://box.example.org/plugin.jar', sites: [{ key: 'jar', type: 3, api: 'csp_Example' }] }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    mocks.proxyFetch.mockImplementation(async (url: string, options) => {
      if (url === origin + manifestPath) {
        expect(options.publicOnly).toBe(false)
        expect(options.headers.cookie).toBe('session=1')
        if (proxyDelay) await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, proxyDelay)
          options.signal.addEventListener('abort', () => { clearTimeout(timer); reject(options.signal.reason) }, { once: true })
        })
        return { status: 200, url, text: '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\n' + segmentPath + '\n#EXT-X-ENDLIST' }
      }
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      throw Error('Unexpected media request')
    })
    stubFetch(async () => new Response(new Uint8Array(188).fill(0x47)))
    try {
      const douban = { subject: async () => show, getMetadata: () => ({ aliases: [] }) }
      const service = trackService(douban as never, routes)
      const playback = await service.playback(show.id, 1)
      expect(playback.format).toBe('hls')
      expect(mocks.registerPlaylist.mock.calls.some(([text]) => text.includes(encodeURIComponent(origin + segmentPath)))).toBe(true)
      expect(spiders.run.mock.calls.map(([, call]) => call.action)).toContain('player')
    } finally { vi.unstubAllGlobals() }
  }, 10_000)

  it.each([
    { label: 'recovers a transient native segment failure', status: 502, recover: true, probes: 2 },
    { label: 'bounds repeated native segment failures', status: 502, recover: false, probes: 2 },
    { label: 'cools a permanent native segment failure without retrying', status: 403, recover: false, probes: 1 },
    { label: 'rejects invalid native media without retrying', status: 200, recover: false, probes: 1 },
  ])('$label', async ({ status, recover, probes }) => {
    const origin = 'http://127.0.0.1:9876'
    const path = '/__panda/spider/media/12345678-1234-1234-1234-123456789abc'
    const spiders = { run: vi.fn(async (_source, call) => ({
      url: new URL(origin), nativeMedia: call.action === 'player', text: JSON.stringify(call.action === 'player'
        ? { url: path, type: 'hls', parse: 0 }
        : { list: [{ vod_id: 'native-id', vod_name: show.title, vod_year: show.year, type_name: '电视剧',
          ...(call.action === 'detail' ? { vod_play_from: 'native', vod_play_url: '第1集$opaque-1' } : {}) }] }),
    })) }
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected CMS HTTP') }, spiders)
    const { routes: [route] } = await routes.add('JAR', JSON.stringify({ spider: 'https://box.example.org/plugin.jar',
      sites: [{ key: 'jar', type: 3, api: 'csp_Example' }] }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    mocks.proxyFetch.mockImplementation(async (url: string) => ({ status: 200, url,
      text: '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\n' + path + '\n#EXT-X-ENDLIST' }))
    let requested = 0
    stubFetch(async () => {
      requested++
      if (recover && requested > 1) return new Response(new Uint8Array(188).fill(0x47))
      return new Response('invalid media', { status })
    })
    const service = trackService({ subject: async () => show, getMetadata: () => ({ aliases: [] }) } as never, routes)
    if (recover) expect((await service.playback(show.id, 1)).format).toBe('hls')
    else await expect(service.playback(show.id, 1)).rejects.toThrow()
    expect(requested).toBe(probes)
    expect(spiders.run.mock.calls.filter(([, call]) => call.action === 'player')).toHaveLength(probes)
    const health = (await service.health(show.id)).globals[0]!
    expect(health.failure.firstSegment).toBe(recover ? 1 : probes)
    expect(health.cooled).toBe(!recover)
    if (!recover) {
      await expect(service.playback(show.id, 1)).rejects.toThrow()
      expect(requested).toBe(probes)
    }
  })

  it('recovers through another cooled provider address while keeping the failed address excluded', async () => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      if (url.endsWith('.m3u8')) return { status: 200, url, text: '#EXTM3U\n#EXTINF:6,\nvideo.ts\n#EXT-X-ENDLIST' }
      return { status: 200, url, text: JSON.stringify({ list: url.includes('mixed.example') ? [{
        vod_id: 1, vod_name: show.title, vod_year: show.year, type_name: '电视剧', vod_play_from: 'one$$$two',
        vod_play_url: '第1集$https://media.example.org/one.m3u8$$$第1集$https://media.example.org/two.m3u8',
      }] : [] }) }
    })
    let probes = 0
    stubFetch(async () => { probes++; return new Response(new Uint8Array(188).fill(0x47)) })
    const service = makeService()
    const first = await service.playback(show.id, 1)
    const recovered = await service.prepareSwitch(show.id, 1, { quality: '1080P', retry: true, failedCandidates: [first.candidateId!] })
    expect(recovered.sourceKey).toBe(first.sourceKey)
    expect(recovered.candidateId).not.toBe(first.candidateId)
    const before = probes
    await expect(service.prepareSwitch(show.id, 1, { quality: '1080P', retry: true,
      failedCandidates: [first.candidateId!, recovered.candidateId!] })).rejects.toThrow()
    expect(probes).toBe(before)
  })

  it('finishes a small MP4 probe when its declared body arrives without waiting for stream closure', async () => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      return vodResponse(url, url.includes('mixed.example') ? ['第1集$https://media.example.org/short.mp4'] : [])
    })
    const bytes = new Uint8Array([0, 0, 0, 16, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0])
    const response = new Response(bytes, { headers: { 'Content-Length': String(bytes.length) } })
    const reader = response.body!.getReader()
    const read = vi.spyOn(reader, 'read').mockResolvedValueOnce({ done: false, value: bytes })
      .mockImplementation(() => new Promise(() => {}))
    vi.spyOn(response.body!, 'getReader').mockReturnValue(reader)
    const cancel = vi.spyOn(reader, 'cancel')
    stubFetch(async () => response)
    expect((await makeService().playback(show.id, 1)).format).toBe('mp4')
    expect(read).toHaveBeenCalledTimes(1)
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('starts a large MP4 as soon as the split signature is verified', async () => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      return vodResponse(url, url.includes('mixed.example') ? ['第1集$https://media.example.org/large.mp4'] : [])
    })
    const response = new Response(mp4Bytes, { status: 206, headers: { 'Content-Length': '16384' } })
    const reader = response.body!.getReader()
    const read = vi.spyOn(reader, 'read')
      .mockResolvedValueOnce({ done: false, value: mp4Bytes.subarray(0, 8) })
      .mockResolvedValueOnce({ done: false, value: mp4Bytes.subarray(8) })
      .mockResolvedValue({ done: true, value: undefined })
    vi.spyOn(response.body!, 'getReader').mockReturnValue(reader)
    const cancel = vi.spyOn(reader, 'cancel')
    stubFetch(async () => response)
    expect((await makeService().playback(show.id, 1)).format).toBe('mp4')
    expect(read).toHaveBeenCalledTimes(2)
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('keeps the first available episode of an ongoing series in the catalogue', async () => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      return vodResponse(url, ['第1集$https://media.example.org/1.mp4'])
    })
    expect(await makeService().availability(show.id)).toEqual({ episodes: 1 })
  })

  it('waits for verified TVBox metadata and keeps longer cloud file catalogues from replacing it', async () => {
    const spiders = { run: vi.fn(async (source, call) => {
      const verified = source.name === 'Verified'
      if (verified) await new Promise(resolve => setTimeout(resolve, 50))
      const count = verified ? 30 : 52
      return { url: new URL('http://127.0.0.1:9978'), text: JSON.stringify({ list: [{
        vod_id: source.name, vod_name: show.title, vod_year: 2025, ...(verified ? { type_name: '电视剧' } : {}),
        vod_play_from: 'main', vod_play_url: Array.from({ length: count }, (_, index) =>
          `${verified ? '第' + (index + 1) + '集' : 'cloud file ' + index}$token-${index}`).join('#'),
      }] }) }
    }) }
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected CMS HTTP') }, spiders)
    const { routes: [route] } = await routes.add('JAR', JSON.stringify({ spider: 'https://box.example.org/plugin.jar', sites: [
      { key: 'cloud', name: 'Cloud', type: 3, api: 'csp_Cloud' }, { key: 'verified', name: 'Verified', type: 3, api: 'csp_Verified' },
    ] }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    const douban = { subject: async () => show, getMetadata: () => ({ aliases: [] }) }
    const service = trackService(douban as never, routes)
    expect(await service.availability(show.id)).toEqual({ episodes: 30 })
    expect((await service.sources(show.id, 1)).list.some(source => source.name === 'Verified')).toBe(true)
  })

  it('retains split issues for danmu even when duplicate names prevent a titled catalogue', async () => {
    const titles = ['加更', '第1期', '加更', '第2期上', '第2期下']
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      return vodResponse(url, titles.map((title, i) => title + '$https://media.example.org/' + i + '.mp4'))
    })
    const service = makeService([], { ...show, type: 'variety' })
    const catalogue = await service.availability(show.id)
    expect(catalogue.episodeTitles).toBeUndefined()
    // The mobile player pins numbered entries to their slots before filling in specials.
    expect(catalogue.danmuTitles).toEqual(['第1期', '加更', '加更', '第2期上', '第2期下'])
    const playback = await service.playbackFrom(show.id, 5, 'mixed')
    expect(new URL(playback.url).searchParams.get('u')).toBe('https://media.example.org/4.mp4')
  })

  it('finds season one past page one, skips a sorted index, and renews the correct local episode of season two', async () => {
    const item: MediaItem = { ...show, title: '长篇回归', type: 'anime' }
    const season = (index: number, changed = false) => ({
      vod_id: index, vod_name: item.title + '第' + index + '季', type_name: '动画', vod_year: 2025,
      vod_douban_id: 999, vod_remarks: '全12集', vod_play_from: 'main',
      vod_play_url: Array.from({ length: 12 }, (_, order) => '第' + (order + 1) + '集$https://media.example.org/' +
        (changed ? 'renewed/' : '') + index + '/' + (order + 1) + '.mp4').join('#'),
    })
    const requests: string[] = []
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      const api = new URL(url)
      const renewed = api.searchParams.get('ids') === '2'
      const secondPage = api.searchParams.get('pg') === '2'
      requests.push(api.search)
      const sorted = { ...season(1), vod_play_url: Array.from({ length: 36 }, (_, index) =>
        String.fromCharCode(0x4e00 + index) + '的故事$https://media.example.org/index/' + index + '.mp4').join('#') }
      const listing = api.hostname.startsWith('mixed.') ? { list: [sorted] }
        : { list: [season(secondPage ? 1 : 2, renewed)], pagecount: '2' }
      return { status: 200, url, text: JSON.stringify(listing) }
    })
    stubFetch(async () => new Response(mp4Bytes))
    const service = makeService([], item)
    expect(await service.availability(item.id, 1)).toEqual({ episodes: 24 })
    expect((await service.sources(item.id, 1)).list.map(line => line.key)).toEqual(['num'])
    expect(requests.filter(request => request.includes('pg=2'))).toHaveLength(1)
    const playback = await service.playback(item.id, 13)
    expect(new URL(playback.url).searchParams.get('u')).toBe('https://media.example.org/2/1.mp4')
    const retry = await service.retryPlayback(item.id, 13, '1080P', 'stall')
    expect(new URL(retry.url).searchParams.get('u')).toBe('https://media.example.org/renewed/2/1.mp4')
    expect(requests.at(-1)).toContain('ids=2')
  })

  it.each(['timeout', 'empty'])('refreshes a partial season catalogue after a second page outage (%s)', async outage => {
    let online = false
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      if (url.includes('num.example.org')) return vodResponse(url, [])
      const number = Number(new URL(url).searchParams.get('pg') ?? 1)
      if (number === 2 && !online) {
        if (outage === 'timeout') throw Error('timeout')
        return vodResponse(url, [])
      }
      const row = {
        vod_id: number, vod_name: show.title + '第' + number + '季', type_name: '电视剧', vod_year: show.year,
        vod_douban_id: 999, vod_remarks: '全2集', vod_play_from: 'main',
        vod_play_url: [1, 2].map(index => '第' + index + '集$https://media.example.org/' + number + '/' + index + '.mp4').join('#'),
      }
      return { status: 200, url, text: JSON.stringify({ list: [row], pagecount: 2 }) }
    })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const service = makeService()
    expect(await service.availability(show.id)).toEqual({ episodes: 2 })
    online = true
    clock.mockReturnValue(now + 6_000)
    expect(await service.availability(show.id, 3)).toEqual({ episodes: 4 })
  })

  it('exposes the complete named catalogue alongside a short numbered line', async () => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      const titles = url.includes('mixed.example') ? ['开场', '转折', '终章'] : ['第1集']
      return vodResponse(url, titles.map((title, i) => `${title}$https://media.example.org/${i + 1}.mp4`))
    })
    const service = makeService()
    const list = await service.availability(show.id)
    expect(list.episodeTitles).toEqual(['开场', '转折', '终章'])
    expect(list.episodeKeys).toHaveLength(3)
    expect((await service.sources(show.id, 3, list.episodeKeys![2])).list.map(entry => entry.key)).toEqual(['mixed'])
    expect((await service.playbackFrom(show.id, 3, 'mixed')).url).toContain('3.mp4')
  })

  it('checks episode evidence after loading the full record and keeps a cross-category source selectable', async () => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      const api = new URL(url)
      const series = { vod_id: 1, vod_name: show.title, vod_year: show.year, type_name: url.includes('mixed.example') ? '日韩动漫' : '电视剧' }
      const list = api.searchParams.get('ids') === '1'
        ? [{ ...series, vod_play_from: 'main', vod_play_url: '第01集$https://media.example.org/one.m3u8#第02集$https://media.example.org/two.m3u8' }]
        : [series, { ...series, vod_id: 2, type_name: '动作片', vod_play_url: '正片$https://media.example.org/film.m3u8' }]
      return { status: 200, url, headers: {}, text: JSON.stringify({ list }) }
    })
    const service = makeService()
    expect(await service.availability(show.id)).toEqual({ episodes: 2 })
    expect((await service.sources(show.id, 2)).list.map(entry => entry.key).sort()).toEqual(['mixed', 'num'])
  })

  it('retains exact-year TVBox sources with missing or genre-only type metadata', async () => {
    const types: Record<string, string> = { Missing: '', Genre: '古装,剧情', Verified: '国产/剧集' }
    const service = await makeJarService(Object.keys(types).map(name => ({ key: name, name, api: 'csp_' + name })), async source => ({
      url: new URL('http://127.0.0.1:9978'), text: JSON.stringify({ list: [{
        vod_id: source.name, vod_name: show.title, vod_year: show.year, type_name: types[source.name],
        vod_play_from: 'main', vod_play_url: `第1集$${source.name}-1#第2集$${source.name}-2`,
      }] }),
    }))
    expect((await service.sources(show.id, 1)).list.map(source => source.name).sort()).toEqual(['Genre', 'Missing', 'Verified'])
  })

  it('keeps numbered episodes when a cloud catalogue also contains filenames and auxiliary clips', async () => {
    const service = await makeJarService([
      { key: 'cloud', name: 'Cloud', api: 'csp_Cloud' }, { key: 'regular', name: 'Regular', api: 'csp_Regular' },
    ], async source => {
      const cloud = source.name === 'Cloud'
      const numbered = Array.from({ length: 24 }, (_, i) => `${cloud ? '[1.7GB]Show.S01E' + String(i + 1).padStart(2, '0') + '.mp4【4K】' : '第' + (i + 1) + '集'}$${source.name}-${i + 1}`).join('#')
      const files = Array.from({ length: 24 }, (_, i) => `[1.0GB]${String(i + 1).padStart(2, '0')}~4K.mp4【剧集】$file-${i + 1}`)
      files.push('[48MB]片头.mp4【片头尾】$opening', '[83MB]片尾.mp4【片头尾】$closing', '[48MB]片头.mp4【另一个版本】$opening-2', '[83MB]片尾.mp4【另一个版本】$closing-2')
      return { url: new URL('http://127.0.0.1:9978'), text: JSON.stringify({ list: [{
        vod_id: source.name, vod_name: show.title, vod_year: show.year, type_name: cloud ? '古装' : '',
        vod_play_from: cloud ? '夸克原画$$$百度原画' : 'main', vod_play_url: numbered + (cloud ? '$$$' + files.join('#') : ''),
      }] }) }
    })
    expect(await service.availability(show.id)).toEqual({ episodes: 24 })
    expect((await service.sources(show.id, 1)).list.map(source => source.name).sort()).toEqual(['Cloud / 夸克原画', 'Cloud / 百度原画', 'Regular'])
    expect((await service.sources(show.id, 24)).list.map(source => source.name).sort()).toEqual(['Cloud / 夸克原画', 'Cloud / 百度原画', 'Regular'])
  })

  it('merges late verified TVBox results without discarding earlier exact-year sources', async () => {
    vi.useFakeTimers()
    try {
      const service = await makeJarService([
        { key: 'early', name: 'Early', api: 'csp_Early' }, { key: 'late', name: 'Late', api: 'csp_Late' },
      ], async source => {
        const late = source.name === 'Late'
        if (late) await new Promise(resolve => setTimeout(resolve, 3_200))
        return { url: new URL('http://127.0.0.1:9978'), text: JSON.stringify({ list: [{
          vod_id: source.name, vod_name: show.title, vod_year: show.year, type_name: late ? '电视剧' : '',
          vod_play_from: 'main', vod_play_url: `第1集$${source.name}-1#第2集$${source.name}-2`,
        }] }) }
      })
      const pending = service.sources(show.id, 1)
      await vi.advanceTimersByTimeAsync(2_600)
      expect((await pending).list.map(source => source.name)).toEqual(['Early'])
      await vi.advanceTimersByTimeAsync(800)
      expect((await service.sources(show.id, 1)).list.map(source => source.name).sort()).toEqual(['Early', 'Late'])
      expect(await service.availability(show.id)).toEqual({ episodes: 2 })
    } finally {
      await vi.advanceTimersByTimeAsync(4_000)
      vi.useRealTimers()
    }
  })

  it('lists and selects each flag of one JAR station and preserves selection after a late station arrives', async () => {
    vi.useFakeTimers()
    try {
      const played: Array<{ flag: string; id: string }> = []
      const service = await makeJarService([
        { key: 'first', name: 'First', api: 'csp_First' }, { key: 'late', name: 'Late', api: 'csp_Late' },
      ], async (source, call) => {
        if (call.action === 'player') {
          played.push({ flag: call.flag, id: call.id })
          return { url: new URL('https://box.example.org/'), text: JSON.stringify({
            url: `https://media.example.org/${call.flag}/${call.id}.mp4`, parse: 0,
          }) }
        }
        if (source.name === 'Late') await new Promise(resolve => setTimeout(resolve, 3_200))
        return { url: new URL('https://box.example.org/'), text: JSON.stringify({ list: [{
          vod_id: source.name, vod_name: show.title, vod_year: show.year, type_name: '电视剧',
          vod_play_from: 'first$$$second', vod_play_url: '第1集$opaque-1#第2集$opaque-2$$$第1集$opaque-1#第2集$opaque-2',
        }] }) }
      })
      const initial = service.sources(show.id, 1)
      await vi.advanceTimersByTimeAsync(2_600)
      const choices = await initial
      expect(choices.list.map(choice => choice.name)).toEqual(['First / first', 'First / second'])
      const first = choices.list[0]!, second = choices.list[1]!
      await service.playbackFrom(show.id, 1, first.key)
      const proposed = await service.prepareSwitch(show.id, 1, { quality: '1080P', from: second.key })
      expect(decodeURIComponent(proposed.url)).toContain('/second/opaque-1.mp4')
      expect((await service.sources(show.id, 1)).current).toBe(first.key)
      expect(await service.acceptSwitch(show.id, 1, proposed.selectionId)).toBe(true)
      await vi.advanceTimersByTimeAsync(800)
      const extended = await service.sources(show.id, 1)
      expect(extended.list).toHaveLength(4)
      expect(extended.current).toBe(second.key)
      expect((await service.sources(show.id, 2)).list.find(choice => choice.name === second.name)?.key).toBe(second.key)
      await service.playback(show.id, 2)
      expect((await service.sources(show.id, 2)).current).toBe(second.key)
      expect(played).toEqual([{ flag: 'first', id: 'opaque-1' }, { flag: 'second', id: 'opaque-1' }, { flag: 'second', id: 'opaque-2' }])
      expect((await service.sources(show.id, 2)).manual).toBe(true)
    } finally {
      await vi.advanceTimersByTimeAsync(4_000)
      vi.useRealTimers()
    }
  })

  it('keeps direct flags and stations visible even when they share a media address', async () => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      return { status: 200, url, text: JSON.stringify({ list: [{
        vod_id: 1, vod_name: show.title, vod_year: show.year, type_name: '电视剧', vod_play_from: 'first$$$second',
        vod_play_url: '第1集$https://media.example.org/shared.mp4$$$第1集$https://media.example.org/shared.mp4',
      }] }) }
    })
    const service = makeService()
    const choices = await service.sources(show.id, 1)
    expect(choices.list.map(choice => choice.name)).toEqual(['Mixed / first', 'Mixed / second', 'Numbered / first', 'Numbered / second'])
    const selected = choices.list.find(choice => choice.name === 'Numbered / second')!
    await service.playbackFrom(show.id, 1, selected.key)
    expect((await service.sources(show.id, 1)).current).toBe(selected.key)
  })

  it('does not restart the initial grace period for every matching catalogue response', async () => {
    vi.useFakeTimers()
    try {
      const service = await makeJarService([
        { key: 'first', name: 'First', api: 'csp_First' }, { key: 'second', name: 'Second', api: 'csp_Second' },
        { key: 'third', name: 'Third', api: 'csp_Third' },
      ], async source => {
        const delay = source.name === 'Second' ? 1_000 : source.name === 'Third' ? 2_000 : 0
        if (delay) await new Promise(resolve => setTimeout(resolve, delay))
        return { url: new URL('http://127.0.0.1:9978'), text: JSON.stringify({ list: [{
          vod_id: source.name, vod_name: show.title, vod_year: show.year, type_name: '电视剧',
          vod_play_from: 'main', vod_play_url: `第1集$${source.name}-1#第2集$${source.name}-2`,
        }] }) }
      })
      let initial: Awaited<ReturnType<MobilePlaybackService['sources']>> | undefined
      const pending = service.sources(show.id, 1).then(result => { initial = result })
      await vi.advanceTimersByTimeAsync(1_300)
      expect(initial?.list.map(source => source.name).sort()).toEqual(['First', 'Second'])
      await vi.advanceTimersByTimeAsync(800)
      await pending
      expect((await service.sources(show.id, 1)).list.map(source => source.name).sort()).toEqual(['First', 'Second', 'Third'])
    } finally {
      await vi.advanceTimersByTimeAsync(4_000)
      vi.useRealTimers()
    }
  })

  it('publishes late matching sources while unrelated repository searches are still pending', async () => {
    vi.useFakeTimers()
    try {
      const service = await makeJarService([
        { key: 'early', name: 'Early', api: 'csp_Early' }, { key: 'late', name: 'Late', api: 'csp_Late' },
        { key: 'slow', name: 'Slow', api: 'csp_Slow' },
      ], async source => {
        const delay = source.name === 'Late' ? 3_200 : source.name === 'Slow' ? 7_000 : 0
        if (delay) await new Promise(resolve => setTimeout(resolve, delay))
        return { url: new URL('http://127.0.0.1:9978'), text: JSON.stringify({ list: source.name === 'Slow' ? [] : [{
          vod_id: source.name, vod_name: show.title, vod_year: show.year,
          vod_play_from: 'main', vod_play_url: `第1集$${source.name}-1#第2集$${source.name}-2`,
        }] }) }
      })
      const revisions = vi.fn()
      service.onCatalogueUpdate(revisions)
      const pending = service.sources(show.id, 1)
      await vi.advanceTimersByTimeAsync(2_600)
      expect((await pending).list.map(source => source.name)).toEqual(['Early'])
      await vi.advanceTimersByTimeAsync(1_000)
      expect((await service.sources(show.id, 1)).list.map(source => source.name).sort()).toEqual(['Early', 'Late'])
      expect(revisions).toHaveBeenCalledTimes(2)
    } finally {
      await vi.advanceTimersByTimeAsync(10_000)
      vi.useRealTimers()
    }
  })

  it('starts a late playable source after an empty cloud player without waiting for unrelated searches', async () => {
    vi.useFakeTimers()
    try {
      const service = await makeJarService([
        { key: 'cloud', name: 'Cloud', api: 'csp_Cloud' }, { key: 'late', name: 'Late', api: 'csp_Late' },
        { key: 'slow', name: 'Slow', api: 'csp_Slow' },
      ], async (source, call) => {
        if (call.action === 'player') return { url: new URL('http://127.0.0.1:9978'), text: JSON.stringify({
          url: source.name === 'Cloud' ? '' : 'https://media.example.org/late.m3u8', type: 'hls', parse: 0,
        }) }
        const delay = source.name === 'Late' ? 3_200 : source.name === 'Slow' ? 7_000 : 0
        if (delay) await new Promise(resolve => setTimeout(resolve, delay))
        return { url: new URL('http://127.0.0.1:9978'), text: JSON.stringify({ list: source.name === 'Slow' ? [] : [{
          vod_id: source.name, vod_name: show.title, vod_year: show.year,
          vod_play_from: source.name === 'Cloud' ? '夸克原画' : 'main', vod_play_url: `第1集$${source.name}-1#第2集$${source.name}-2`,
        }] }) }
      })
      mocks.proxyFetch.mockImplementation(async (url: string) => ({
        status: 200, url, text: '#EXTM3U\n#EXTINF:6,\nsegment.ts\n#EXT-X-ENDLIST', headers: {},
      }))
      stubFetch(async () => new Response(new Uint8Array(188).fill(0x47)))
      let played: Awaited<ReturnType<MobilePlaybackService['playback']>> | undefined
      const pending = service.playback(show.id, 1).then(result => { played = result })
      await vi.advanceTimersByTimeAsync(6_000)
      expect(played?.sourceKey).toBeDefined()
      expect((await service.sources(show.id, 1)).list.find(source => source.key === played?.sourceKey)?.name).toBe('Late')
      await vi.advanceTimersByTimeAsync(1_100)
      await pending
    } finally {
      await vi.advanceTimersByTimeAsync(10_000)
      vi.useRealTimers()
    }
  })

  it('keeps successful catalogues cached when an unrelated provider fails', async () => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      if (url.includes('num.example.org')) throw Error('Unrelated provider unavailable')
      return vodResponse(url, ['第1集$https://media.example.org/1.mp4', '第2集$https://media.example.org/2.mp4'])
    })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const service = makeService()
    expect(await service.availability(show.id)).toEqual({ episodes: 2 })
    clock.mockReturnValue(now + 6_000)
    expect((await service.sources(show.id, 1)).list.map(source => source.key)).toEqual(['mixed'])
    expect(mocks.proxyFetch.mock.calls.filter(([url]) => String(url).includes('mixed.example.org'))).toHaveLength(1)
  })

  it('sends first queries to later catalogues before retrying aliases on the first six', async () => {
    const config = JSON.parse(rulesManifest)
    config.sources = Array.from({ length: 7 }, (_, i) => ({ ...config.sources[0], key: `s${i}`, priority: i,
      api: `https://s${i}.example.org/vod` }))
    const queries: string[] = []
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: JSON.stringify(config) }
      const api = new URL(url)
      queries.push(api.searchParams.get('wd')!)
      return vodResponse(url, api.hostname === 's6.example.org' ? ['第1集$https://media.example.org/1.mp4'] : [])
    })
    const result = await makeService(['别名']).sources(show.id, 1)
    expect(queries.slice(0, 7)).toEqual(Array(7).fill(show.title))
    expect(queries.slice(7)).toEqual(Array(6).fill('别名'))
    expect(result.list.map(entry => entry.key)).toEqual(['s6'])
  })

  it('still queries later catalogues when second pages occupy all six search workers', async () => {
    vi.useFakeTimers()
    const config = JSON.parse(rulesManifest)
    config.sources = Array.from({ length: 7 }, (_, index) => ({ ...config.sources[0], key: 's' + index,
      priority: index, api: 'https://s' + index + '.example.org/vod' }))
    mocks.proxyFetch.mockImplementation(async (url: string, options) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: JSON.stringify(config) }
      const api = new URL(url)
      if (api.hostname === 's6.example.org') return vodResponse(url, ['第1集$https://media.example.org/1.mp4'])
      if (!api.searchParams.has('pg')) return { status: 200, url, text: JSON.stringify({ list: [], pagecount: 2 }) }
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }))
    })
    try {
      const result = makeService().sources(show.id, 1)
      const assertion = expect(result).resolves.toMatchObject({ list: [{ key: 's6' }] })
      await vi.advanceTimersByTimeAsync(9200)
      await assertion
    } finally { vi.useRealTimers() }
  })

  it('gives later imported catalogues their own timeout after waiting for a search worker', async () => {
    vi.useFakeTimers()
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import request') })
    const { routes: [route] } = await routes.add('large route', JSON.stringify({ sites: Array.from({ length: 13 }, (_, i) => ({
      key: `s${i}`, type: 4, api: `https://s${i}.example.org/api`,
    })) }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    const started: string[] = []
    mocks.proxyFetch.mockImplementation(async (url: string, options) => {
      started.push(new URL(url).hostname)
      await new Promise(resolve => setTimeout(resolve, 6000))
      options.signal.throwIfAborted()
      return vodResponse(url, url.includes('s12.') ? ['第1集$https://media.example.org/1.mp4'] : [])
    })
    try {
      const douban = { subject: async () => show, getMetadata: () => ({ aliases: [] }) }
      const result = trackService(douban as never, routes).sources(show.id, 1)
      const assertion = expect(result).resolves.toMatchObject({ list: [{ name: 's12' }] })
      await vi.advanceTimersByTimeAsync(18100)
      await assertion
      expect(started).toHaveLength(13)
    } finally { vi.useRealTimers() }
  })

  it('retains an accepted source after the catalogue expires and is rebuilt', async () => {
    const config = JSON.parse(rulesManifest)
    config.sources[1].priority = 95
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: JSON.stringify(config) }
      return vodResponse(url, [`第1集$https://${new URL(url).host}/film.mp4`])
    })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      const service = makeService()
      expect((await service.playbackFrom(show.id, 1, 'num')).sourceKey).toBe('num')
      clock.mockReturnValue(now + 301_000)
      const sources = await service.sources(show.id, 1)
      expect(sources.list[0].key).toBe('mixed')
      expect(sources.current).toBe('num')
    } finally { clock.mockRestore() }
  })

  it.each(['android', 'ios', 'ipados'])('preserves a sole 4K rendition without a redundant selector on %s', async platform => {
    mocks.platform = platform
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      if (url.endsWith('master.m3u8')) return { status: 200, url,
        text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=3840x2160\nuhd.m3u8\n' }
      if (url.endsWith('uhd.m3u8')) return { status: 200, url, text: '#EXTM3U\n#EXTINF:6,\nuhd.ts\n#EXT-X-ENDLIST\n' }
      return vodResponse(url, url.includes('mixed.example') ? ['第1集$https://media.example.org/master.m3u8'] : [])
    })
    stubFetch(async () => new Response(new Uint8Array(188).fill(0x47)))
    const playback = await makeService().playback(show.id, 1)
    expect(playback.quality).toBe('4K')
    expect(playback.qualities).toBeUndefined()
    expect(mocks.registerPlaylist.mock.calls[0]?.[0]).toContain(encodeURIComponent('https://media.example.org/uhd.ts'))
  })

  it('only proxies the first playable segment of each HLS candidate before choosing a line', async () => {
    const playlist = [
      '#EXTM3U', '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXTINF:6,', '#EXT-X-BYTERANGE:188@32', 'first.ts',
      '#EXTINF:6,', 'second.ts', '#EXT-X-ENDLIST',
    ].join('\n')
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      if (url.endsWith('.m3u8')) return { status: 200, url, text: playlist }
      return vodResponse(url, [`第1集$https://${new URL(url).host}/list.m3u8`])
    })
    const probes: string[] = []
    stubFetch(async (url, options) => {
      probes.push(new URL(url).searchParams.get('u')!)
      expect(new Headers(options?.headers).get('Range')).toBe('bytes=32-219')
      return new Response(new Uint8Array(256).fill(0x47), { status: url.includes('mixed') ? 404 : 200 })
    })
    const playback = await makeService().playback(show.id, 1)
    expect(playback.sourceKey).toBe('num')
    expect(probes.sort()).toEqual(['https://mixed.example.org/first.ts', 'https://num.example.org/first.ts'])
    expect(mocks.proxyMediaUrl.mock.calls.map(([url]) => url).filter(url => url.includes('mixed')))
      .toEqual(['https://mixed.example.org/first.ts'])
    expect(mocks.registerPlaylist).toHaveBeenCalledTimes(1)
    const published = mocks.registerPlaylist.mock.calls[0]![0]
    for (const path of ['key.bin', 'first.ts', 'second.ts']) expect(published).toContain(encodeURIComponent(`https://num.example.org/${path}`))
    expect(published).toContain('#EXT-X-BYTERANGE:188@32')
    expect(playback.duration).toBe(12)
  })

  it.each([
    ['ios', '', 4], ['ipados', '#EXT-X-VERSION:3', 4], ['ios', '#EXT-X-VERSION:7', 7], ['android', '#EXT-X-VERSION:3', 3],
  ] as const)('publishes a compatible byte-range playlist on %s with %s', async (platform, tag, expected) => {
    mocks.platform = platform
    const text = ['#EXTM3U', tag, '#EXTINF:6,', '#EXT-X-BYTERANGE:188@32', 'file.ts', '#EXT-X-ENDLIST'].filter(Boolean).join('\n')
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      if (url.endsWith('.m3u8')) return { status: 200, url, text }
      return vodResponse(url, ['第1集$https://media.example.org/list.m3u8'])
    })
    stubFetch(async () => new Response(new Uint8Array(256).fill(0x47)))
    await makeService().playback(show.id, 1)
    const published = mocks.registerPlaylist.mock.calls[0]![0]
    expect(published.match(/#EXT-X-VERSION:\d+/g)).toEqual(['#EXT-X-VERSION:' + expected])
    expect(published).toContain('#EXT-X-BYTERANGE:188@32')
  })

  it.each(['full', 'short', 'wrong offset'] as const)('validates the HLS range in a %s response', async mode => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
      if (url.endsWith('.m3u8')) return { status: 200, url, text: '#EXTM3U\n#EXTINF:6,\n#EXT-X-BYTERANGE:188@32\nfile.ts\n#EXT-X-ENDLIST' }
      return vodResponse(url, url.includes('mixed.example') ? ['第1集$https://media.example.org/list.m3u8'] : [])
    })
    const full = new Uint8Array(256).fill(0x47)
    full.set(new TextEncoder().encode('<html>prefix</html>'))
    stubFetch(async (url: string, options?: RequestInit) => {
      expect(new Headers(options?.headers).get('Range')).toBe('bytes=32-219')
      if (mode === 'wrong offset') return new Response(full.slice(32, 220), { status: 206, headers: { 'Content-Range': 'bytes 0-187/256' } })
      return new Response(mode === 'short' ? full.slice(0, 48) : full)
    })
    try {
      const result = makeService().playback(show.id, 1)
      if (mode === 'full') await expect(result).resolves.toMatchObject({ sourceKey: 'mixed', format: 'hls' })
      else await expect(result).rejects.toThrow()
    } finally { vi.unstubAllGlobals() }
  })

  it('preserves episodeKeys for named items in mixed lists while aligning explicit episode numbers', async () => {
    mocks.proxyFetch.mockImplementation(async (url: string) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest, headers: {} }
      if (url.startsWith('https://mixed.example.org/')) {
        return {
          status: 200,
          url,
          headers: {},
          text: JSON.stringify({
            list: [{
              vod_id: 1,
              vod_name: '测试剧集',
              vod_year: '2025',
              vod_play_from: 'm3u8',
              vod_play_url: '第1集$https://media.example.org/mixed-1.m3u8#大结局$https://media.example.org/mixed-finale.m3u8',
            }],
          }),
        }
      }
      if (url.startsWith('https://num.example.org/')) {
        return {
          status: 200,
          url,
          headers: {},
          text: JSON.stringify({
            list: [{
              vod_id: 2,
              vod_name: '测试剧集',
              vod_year: '2025',
              vod_play_from: 'm3u8',
              vod_play_url: 'EP01$https://media.example.org/num-1.m3u8#特别篇$https://media.example.org/num-special.m3u8',
            }],
          }),
        }
      }
      throw new Error('Unexpected URL: ' + url)
    })

    const service = makeService()
    const available = await service.availability('db-999')
    expect(available.episodes).toBe(2)
    expect(available.episodeKeys).toHaveLength(2)

    const ep1Sources = await service.sources('db-999', 1, available.episodeKeys![0])
    expect(ep1Sources.list.map(s => s.key)).toEqual(['mixed', 'num'])

    const finaleSources = await service.sources('db-999', 2, available.episodeKeys![1])
    expect(finaleSources.list.map(s => s.key)).toEqual(['mixed'])
  })

  it('publishes the main HLS stream when an optional subtitle rendition times out during manual switch', async () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="中文",URI="subs.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080,SUBTITLES="subs"',
      'video.m3u8',
    ].join('\n')
    const video = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:6,',
      'seg1.ts',
      '#EXT-X-ENDLIST',
    ].join('\n')

    mocks.proxyFetch.mockImplementation(async (url: string, opts?: { signal?: AbortSignal }) => {
      if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest, headers: {} }
      if (url.startsWith('https://mixed.example.org/')) {
        return {
          status: 200,
          url,
          headers: {},
          text: JSON.stringify({
            list: [{
              vod_id: 1,
              vod_name: '测试剧集',
              vod_year: '2025',
              vod_play_from: 'm3u8',
              vod_play_url: '第1集$https://media.example.org/master.m3u8',
            }],
          }),
        }
      }
      if (url.startsWith('https://num.example.org/')) {
        return { status: 200, url, headers: {}, text: JSON.stringify({ list: [] }) }
      }
      if (url === 'https://media.example.org/master.m3u8') return { status: 200, url, text: master, headers: {} }
      if (url === 'https://media.example.org/video.m3u8') return { status: 200, url, text: video, headers: {} }
      if (url === 'https://media.example.org/subs.m3u8') {
        return await new Promise((_, reject) => {
          opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      }
      throw new Error('Unexpected URL: ' + url)
    })

    const service = makeService()
    const playback = await service.playbackFrom('db-999', 1, 'mixed', '1080P')
    expect(playback.format).toBe('hls')
    expect(playback.sourceKey).toBe('mixed')
    expect(mocks.registerPlaylist).toHaveBeenCalled()
  })

  it('publishes weak TVBox guard catalogue results without waiting for slow sources', async () => {
    const spiders: LocalSpiders = {
      configure: async () => {},
      run: async source => {
        if (source.api === 'csp_Slow') {
          await new Promise(resolve => setTimeout(resolve, 3_200))
          return { url: new URL('https://slow.example.org'), text: JSON.stringify({ list: [] }) }
        }
        return {
          url: new URL('https://fast.example.org'),
          text: JSON.stringify({ list: [{
            vod_id: 'w1', vod_name: show.title, type_name: '电视剧', vod_play_from: '线路',
            vod_play_url: '第1集$https://media.example.org/1.m3u8#第2集$https://media.example.org/2.m3u8',
          }] }),
        }
      },
    }
    const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected import request') }, spiders)
    const { routes: [route] } = await routes.add('guarded', JSON.stringify({
      spider: 'https://box.example.org/spider.jar',
      sites: [
        { key: 'fast', type: 3, api: 'csp_Fast' },
        { key: 'slow', type: 3, api: 'csp_Slow' },
      ],
    }))
    await routes.setEnabled(route!.id, true)
    await routes.setEnabled(null, false)
    const service = trackService({ subject: async () => show, getMetadata: () => ({ aliases: [] }) } as never, routes)
    const started = Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('availability waited for the slow plugin source')), 5_000)
    })
    try {
      const availability = await Promise.race([service.availability(show.id), timeout])
      expect(availability.episodes).toBe(2)
      expect(Date.now() - started).toBeLessThan(4_500)
    } finally {
      clearTimeout(timer)
    }
  })

  it('waits for pending catalogue episodes instead of returning an empty detail list', async () => {
    vi.useFakeTimers()
    try {
      const service = await makeJarService([
        { key: 'early', name: 'Early', api: 'csp_Early' },
        { key: 'late', name: 'Late', api: 'csp_Late' },
      ], async source => {
        if (source.name === 'Late') {
          await new Promise(resolve => setTimeout(resolve, 3_200))
          return { url: new URL('http://127.0.0.1:9978'), text: JSON.stringify({ list: [] }) }
        }
        return { url: new URL('http://127.0.0.1:9978'), text: JSON.stringify({ list: [{
          vod_id: 'early', vod_name: show.title, vod_year: show.year, type_name: '电视剧',
          vod_play_from: 'main', vod_play_url: '第1集 高清$early-1#第2集 高清$early-2',
        }] }) }
      })
      const pending = service.availability(show.id)
      await vi.advanceTimersByTimeAsync(1_300)
      let settled = false
      void pending.then(() => { settled = true })
      await vi.advanceTimersByTimeAsync(0)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await pending).toEqual({ episodes: 2 })
    } finally {
      await vi.advanceTimersByTimeAsync(4_000)
      vi.useRealTimers()
    }
  })

  it('notifies detail views when a pending early catalogue completes with the same source list', async () => {
    vi.useFakeTimers()
    try {
      const service = await makeJarService([
        { key: 'early', name: 'Early', api: 'csp_Early' },
        { key: 'late', name: 'Late', api: 'csp_Late' },
      ], async source => {
        if (source.name === 'Late') {
          await new Promise(resolve => setTimeout(resolve, 3_200))
          return { url: new URL('http://127.0.0.1:9978'), text: JSON.stringify({ list: [] }) }
        }
        return { url: new URL('http://127.0.0.1:9978'), text: JSON.stringify({ list: [{
          vod_id: 'early', vod_name: show.title, vod_year: show.year, type_name: '电视剧',
          vod_play_from: 'main', vod_play_url: '第1集$early-1#第2集$early-2',
        }] }) }
      })
      const updates = vi.fn()
      service.onCatalogueUpdate(updates)
      const pending = service.sources(show.id, 1)
      await vi.advanceTimersByTimeAsync(1_300)
      expect((await pending).list).toHaveLength(1)
      expect(updates).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(updates).toHaveBeenCalledTimes(2)
      expect(await service.availability(show.id)).toEqual({ episodes: 2 })
    } finally {
      await vi.advanceTimersByTimeAsync(4_000)
      vi.useRealTimers()
    }
  })

  it.each(['android', 'ios', 'ipados'])('selects the exact official series before slow namesakes on %s', async platform => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('ikanpp-official', 512)
      const details: string[] = []
      const play = mockOfficialSources()
      const run: LocalSpiders['run'] = async (source, call, signal) => {
        const url = new URL('https://ikan.example.org/')
        if (call.action === 'search') return { url, text: JSON.stringify({ list: [
          { vod_id: 'anime', vod_name: show.title, vod_year: '2024', type_name: '动漫' },
          { vod_id: 'remake', vod_name: show.title, vod_year: '2026', type_name: '剧集' },
          { vod_id: 'movie', vod_name: show.title, vod_year: '2025', type_name: '电影' },
          { vod_id: 'original', vod_name: show.title, vod_year: '1986', type_name: '剧集' },
          { vod_id: 'series', vod_name: show.title, vod_year: '2025', type_name: '剧集' },
        ] }) }
        if (call.action === 'detail') {
          details.push(call.id)
          if (call.id !== 'series') {
            await new Promise(resolve => setTimeout(resolve, 4_000))
            return { url, text: '{"list":[]}' }
          }
        }
        return play(source, call, signal)
      }
      mocks.platform = platform
      mocks.proxyFetch.mockImplementation(async (url: string) => url === SOURCE_RULES_URL
        ? { status: 200, url, text: rulesManifest } : vodResponse(url, ['第1集$https://media.example.org/backup.mp4']))
      stubFetch(async () => new Response(mp4Bytes))
      const service = makeOfficialService([official], run, 2)
      const pending = service.playback(show.id, 1)
      await vi.advanceTimersByTimeAsync(9_000)
      expect((await pending).sourceKey).toBe(official.key)
      expect(details).toEqual(['series'])
      expect((await service.playbackFrom(show.id, 1, official.key)).format).toBe('mp4')
    } finally {
      mocks.platform = 'android'
      vi.useRealTimers()
    }
  })

  it('keeps a confirmed DRPY mirror after a complete line even when its year differs', async () => {
    const official = officialDrpySource('ikanpp-official', 512)
    const details: string[] = []
    const run: LocalSpiders['run'] = async (_, call) => {
      const url = new URL('https://ikan.example.org/')
      const row = { vod_name: show.title, type_name: '剧集', vod_year: '2023' }
      if (call.action === 'search') return { url, text: JSON.stringify({ list: [
        { ...row, vod_id: 'unrelated', vod_douban_id: '998' },
        { ...row, vod_id: 'main', vod_year: '2025' },
        { ...row, vod_id: 'backup', vod_douban_id: '999' },
      ] }) }
      if (call.action !== 'detail') throw Error('Unexpected player request')
      details.push(call.id)
      return { url, text: JSON.stringify({ list: [{
        vod_id: call.id, vod_name: show.title, vod_play_from: call.id, vod_play_url: '第1集$ep1#第2集$ep2',
      }] }) }
    }
    mocks.proxyFetch.mockImplementation(async (url: string) => url === SOURCE_RULES_URL
      ? { status: 200, url, text: rulesManifest } : vodResponse(url, []))
    const service = makeOfficialService([official], run, 2)
    const sources = await service.sources(show.id, 2)
    expect(details).toEqual(['main', 'backup'])
    expect(sources.list).toHaveLength(2)
  })

  it.each(['android', 'ipados'])('checks alternate editions when the exact result has an episode gap on %s', async platform => {
    mocks.platform = platform
    try {
      const official = officialDrpySource('ikanpp-official', 512)
      const details: string[] = []
      const run: LocalSpiders['run'] = async (source, call, signal) => {
        if (call.action === 'search') return { url: new URL('https://ikan.example.org/'), text: JSON.stringify({ list: [
          { vod_id: 'other', vod_name: show.title, vod_year: '2024', type_name: '剧集' },
          { vod_id: 'series', vod_name: show.title, vod_year: '2025', type_name: '剧集' },
        ] }) }
        if (call.action === 'detail') details.push(call.id)
        const episodes = call.action === 'detail' && call.id === 'series' ? [1, 3] : [1, 2, 3]
        return mockOfficialSources({ episodes: () => episodes })(source, call, signal)
      }
      mocks.proxyFetch.mockImplementation(async (url: string) => url === SOURCE_RULES_URL
        ? { status: 200, url, text: rulesManifest } : vodResponse(url, []))
      stubFetch(async () => new Response(mp4Bytes))
      const service = makeOfficialService([official], run, 3)
      expect((await service.playback(show.id, 2)).sourceKey).toBe(official.key)
      expect(details).toEqual(['series', 'other'])
    } finally { mocks.platform = 'android' }
  })

  it.each([false, true])('waits for built-in DRPY instead of probing an ordinary catalogue that arrived first (offline manifest: %s)', async offline => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('ikanpp-official', 512)
      const players: string[] = []
      const run = mockOfficialSources({
        searchDelay: () => 6_300,
        year: offline ? '' : String(show.year),
        onPlayer: (_source, id) => players.push(id),
      })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (offline && url === SOURCE_RULES_URL) throw new Error('CDN unavailable')
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        if (new URL(url).hostname === 'mixed.example.org') return vodResponse(url, [
          '第1集$https://media.example.org/mixed-1.mp4', '第2集$https://media.example.org/mixed-2.mp4',
        ])
        return vodResponse(url, [])
      })
      const media: string[] = []
      stubFetch(async url => {
        if (offline && url === './resources/play-sources.json') return new Response(rulesManifest)
        media.push(new URL(url).searchParams.get('u')!)
        return new Response(mp4Bytes)
      })
      const service = makeOfficialService([official], run)
      const shown = vi.fn()
      const catalogue = service.availability(show.id).then(shown)
      let played: Awaited<ReturnType<MobilePlaybackService['playback']>> | undefined
      let settled = false
      const pending = service.playback(show.id, 1).then(playback => { played = playback; settled = true })
      await vi.advanceTimersByTimeAsync(400)
      expect(shown).toHaveBeenCalledWith({ episodes: 2 })
      await catalogue
      await vi.advanceTimersByTimeAsync(5_700)
      expect(settled).toBe(false)
      expect(players).toEqual([])
      expect(media).toEqual([])
      await vi.advanceTimersByTimeAsync(700)
      await pending
      expect(played).toMatchObject({ sourceKey: official.key, builtinDrpy: true, builtIn: false })
      expect(decodeURIComponent(played!.url)).toContain('ikanpp-official-ep-1.mp4')
      expect(media).toEqual(['https://media.example.org/ikanpp-official-ep-1.mp4'])
      expect((await service.sources(show.id, 1)).list[0]?.key).toBe(official.key)
    } finally { vi.useRealTimers() }
  })

  it('falls back to ordinary sources when built-in DRPY is missing the requested episode', async () => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('ikanpp-official', 512)
      const players: string[] = []
      const run = mockOfficialSources({
        episodes: () => [1],
        onPlayer: (_source, id) => players.push(id),
      })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        if (new URL(url).hostname === 'mixed.example.org') return vodResponse(url, [
          '第1集$https://media.example.org/mixed-1.mp4', '第2集$https://media.example.org/mixed-2.mp4',
        ])
        return vodResponse(url, [])
      })
      const media: string[] = []
      stubFetch(async url => {
        media.push(new URL(url).searchParams.get('u')!)
        return new Response(mp4Bytes)
      })
      const service = makeOfficialService([official], run)
      const pending = service.playback(show.id, 2)
      await vi.advanceTimersByTimeAsync(500)
      const playback = await pending
      expect(playback.sourceKey).toBe('mixed')
      expect(decodeURIComponent(playback.url)).toContain('mixed-2.mp4')
      expect(players).toEqual([])
      expect(media).toEqual(['https://media.example.org/mixed-2.mp4'])
    } finally { vi.useRealTimers() }
  })

  it('falls back quickly when built-in DRPY has no matching record', async () => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('ikanpp-official', 512)
      const run = mockOfficialSources({ searchDelay: () => 100, episodes: () => [] })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        if (new URL(url).hostname === 'mixed.example.org') return vodResponse(url, [
          '第1集$https://media.example.org/mixed-1.mp4', '第2集$https://media.example.org/mixed-2.mp4',
        ])
        return vodResponse(url, [])
      })
      stubFetch(async () => new Response(mp4Bytes))
      const service = makeOfficialService([official], run)
      let settled = false
      const pending = service.playback(show.id, 1).then(playback => { settled = true; return playback })
      await vi.advanceTimersByTimeAsync(500)
      expect(settled).toBe(true)
      expect((await pending).sourceKey).toBe('mixed')
    } finally { vi.useRealTimers() }
  })

  it('keeps the ordinary catalogue grace period when DRPY returns no matches', async () => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('ikanpp-official', 512)
      const run = mockOfficialSources({ searchDelay: () => 100, episodes: () => [] })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        if (!url.includes('mixed.example')) await new Promise(resolve => setTimeout(resolve, 250))
        return vodResponse(url, ['第1集$https://media.example.org/1.mp4'])
      })
      const service = makeOfficialService([official], run)
      const pending = service.sources(show.id, 1)
      await vi.advanceTimersByTimeAsync(600)
      expect((await pending).list.map(source => source.key).sort()).toEqual(['mixed', 'num'])
    } finally { vi.useRealTimers() }
  })

  it('starts a verified fallback without waiting for an unrelated slow catalogue and adds late episodes', async () => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('ikanpp-official', 512)
      const run = mockOfficialSources({ episodes: () => [] })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        const entries = ['第1集$https://media.example.org/1.mp4', '第2集$https://media.example.org/2.mp4']
        if (url.includes('num.example')) {
          await new Promise(resolve => setTimeout(resolve, 2_000))
          entries.push('第3集$https://media.example.org/3.mp4')
        }
        return vodResponse(url, entries)
      })
      stubFetch(async () => new Response(mp4Bytes))
      const service = makeOfficialService([official], run)
      const started = vi.fn()
      const pending = service.playback(show.id, 1).then(started)
      await vi.advanceTimersByTimeAsync(400)
      expect(started).toHaveBeenCalledWith(expect.objectContaining({ sourceKey: 'mixed' }))
      await pending
      expect(await service.availability(show.id)).toEqual({ episodes: 2 })
      await vi.advanceTimersByTimeAsync(1_700)
      expect(await service.availability(show.id)).toEqual({ episodes: 3 })
    } finally { vi.useRealTimers() }
  })

  it('accepts a slow but playable ordinary source after a DRPY miss', async () => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('ikanpp-official', 512)
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        return vodResponse(url, url.includes('mixed.example') ? ['第1集$https://media.example.org/1.mp4'] : [])
      })
      stubFetch(async url => {
        if (url.includes('1.mp4')) await new Promise(resolve => setTimeout(resolve, 4_500))
        return new Response(mp4Bytes)
      })
      const service = makeOfficialService([official], mockOfficialSources({ episodes: () => [] }))
      const pending = service.playback(show.id, 1)
      await vi.advanceTimersByTimeAsync(6_000)
      expect((await pending).sourceKey).toBe('mixed')
    } finally { vi.useRealTimers() }
  })

  it.each([1, 2])('rechecks built-in DRPY for episode %i after a transient failure and a cached fallback', async episode => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('ikanpp-official', 512)
      const players: string[] = []
      const run = mockOfficialSources({
        onPlayer: (_source, id) => players.push(id),
        media: (_source, id) => `https://media.example.org/official-${id}.mp4`,
      })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        if (new URL(url).hostname === 'mixed.example.org') return vodResponse(url, [
          '第1集$https://media.example.org/mixed-1.mp4', '第2集$https://media.example.org/mixed-2.mp4',
        ])
        return vodResponse(url, [])
      })
      const media: string[] = []
      stubFetch(async url => {
        const target = new URL(url).searchParams.get('u')!
        media.push(target)
        return media.length === 1 && target.includes('official-') ? new Response('', { status: 404 }) : new Response(mp4Bytes)
      })
      const service = makeOfficialService([official], run)
      const firstPending = service.playback(show.id, 1)
      await vi.advanceTimersByTimeAsync(500)
      const first = await firstPending
      expect(first.sourceKey).toBe('mixed')
      expect((await service.health(show.id)).globals.find(row => row.sourceKey === official.key)?.cooled).toBe(true)
      expect(players).toEqual(['ep-1'])
      const triedBefore = media.length
      const secondPending = service.playback(show.id, episode)
      await vi.advanceTimersByTimeAsync(500)
      const second = await secondPending
      expect(second.sourceKey).toBe(official.key)
      expect(players).toEqual(['ep-1', 'ep-' + episode])
      expect(media.slice(triedBefore)).toEqual(['https://media.example.org/official-ep-' + episode + '.mp4'])
    } finally { vi.useRealTimers() }
  })

  it('falls back after the built-in DRPY catalogue wait expires', async () => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('ikanpp-official', 512)
      const run: LocalSpiders['run'] = async (_source, call, signal) => {
        const url = new URL('https://ikan.example.org/')
        if (call.action === 'player') return { url, text: JSON.stringify({ url: 'https://media.example.org/official-1.mp4', parse: 0 }) }
        await new Promise(resolve => setTimeout(resolve, 30_000))
        if (signal?.aborted) throw new Error('aborted')
        return { url, text: JSON.stringify({ list: [] }) }
      }
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        if (new URL(url).hostname === 'mixed.example.org') return vodResponse(url, [
          '第1集$https://media.example.org/mixed-1.mp4', '第2集$https://media.example.org/mixed-2.mp4',
        ])
        return vodResponse(url, [])
      })
      const media: string[] = []
      stubFetch(async url => {
        media.push(new URL(url).searchParams.get('u')!)
        return new Response(mp4Bytes)
      })
      const service = makeOfficialService([official], run)
      let settled = false
      const pending = service.playback(show.id, 1).then(playback => { settled = true; return playback })
      await vi.advanceTimersByTimeAsync(6_800)
      expect(settled).toBe(false)
      expect(media).toEqual([])
      await vi.advanceTimersByTimeAsync(400)
      const playback = await pending
      expect(playback.sourceKey).toBe('mixed')
      expect(decodeURIComponent(playback.url)).toContain('mixed-1.mp4')
      expect(media).toEqual(['https://media.example.org/mixed-1.mp4'])
    } finally { vi.useRealTimers() }
  })

  it.each(['ios', 'ipados'])('keeps a slow official HTTPS startup eligible on %s', async platform => {
    vi.useFakeTimers()
    try {
      mocks.platform = platform
      const official = officialDrpySource('ikanpp-official', 512)
      const run = mockOfficialSources({ playerDelay: () => 3_300 })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        return vodResponse(url, url.includes('mixed.example') ? ['第1集$https://media.example.org/backup.mp4'] : [])
      })
      const media: string[] = []
      stubFetch(async url => {
        media.push(new URL(url).searchParams.get('u')!)
        return new Response(mp4Bytes)
      })
      const pending = makeOfficialService([official], run).playback(show.id, 1)
      await vi.advanceTimersByTimeAsync(3_500)
      expect((await pending).sourceKey).toBe(official.key)
      expect(media).toEqual(['https://media.example.org/ikanpp-official-ep-1.mp4'])
    } finally { mocks.platform = 'android'; vi.useRealTimers() }
  })

  it.each(['android', 'ios', 'ipados'])('starts a direct backup and cancels a stuck preferred probe on %s', async platform => {
    vi.useFakeTimers()
    try {
      mocks.platform = platform
      const official = officialDrpySource('ikanpp-official', 512)
      const run = mockOfficialSources({ media: () => 'https://media.example.org/official-hang.mp4' })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        if (new URL(url).hostname === 'mixed.example.org') return vodResponse(url, [
          '第1集$https://media.example.org/mixed-1.mp4', '第2集$https://media.example.org/mixed-2.mp4',
        ])
        return vodResponse(url, [])
      })
      const media: string[] = []
      let cancelled = false
      stubFetch(async (url, options) => {
        const target = new URL(url).searchParams.get('u')!
        media.push(target)
        if (!target.includes('official-hang')) return new Response(mp4Bytes)
        return await new Promise<Response>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => { cancelled = true; reject(new Error('aborted')) }, { once: true })
        })
      })
      const service = makeOfficialService([official], run)
      let settled = false
      const pending = service.playback(show.id, 1).then(playback => { settled = true; return playback })
      await vi.advanceTimersByTimeAsync(platform === 'android' ? 2_800 : 6_300)
      expect(settled).toBe(false)
      expect(media).toEqual(['https://media.example.org/official-hang.mp4'])
      await vi.advanceTimersByTimeAsync(400)
      const playback = await pending
      expect(cancelled).toBe(true)
      expect(playback.sourceKey).toBe('mixed')
      expect(decodeURIComponent(playback.url)).toContain('mixed-1.mp4')
      expect(media).toEqual(['https://media.example.org/official-hang.mp4', 'https://media.example.org/mixed-1.mp4'])
    } finally { mocks.platform = 'android'; vi.useRealTimers() }
  })

  it.each([0, 7_000])('retries an interrupted backup after the priority window (catalogue delay %i ms)', async delay => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('preferred', 512)
      const run = mockOfficialSources({ playerDelay: () => 4_000 })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        if (!url.includes('mixed.example')) return vodResponse(url, [])
        if (delay) await new Promise(resolve => setTimeout(resolve, delay))
        return vodResponse(url, ['第1集$https://media.example.org/backup.mp4'])
      })
      let preferredAttempts = 0
      let backupAttempts = 0
      let cancelled = false
      stubFetch(async (url, options) => {
        if (url === './resources/play-sources.json') return new Response(rulesManifest)
        const backup = url.includes('backup.mp4')
        if (backup) {
          if (++backupAttempts === 2) return new Response(mp4Bytes)
        } else if (++preferredAttempts === 1) return new Response(null, { status: 503 })
        return new Promise<Response>((_, reject) => {
          options?.signal?.addEventListener('abort', () => {
            if (backup) cancelled = true
            reject(Error('aborted'))
          }, { once: true })
        })
      })
      const pending = makeOfficialService([official], run).playback(show.id, 1)
      await vi.advanceTimersByTimeAsync(11_900)
      expect(backupAttempts).toBe(1)
      expect(cancelled).toBe(delay === 0)
      await vi.advanceTimersByTimeAsync(600)
      expect(cancelled).toBe(true)
      expect((await pending).sourceKey).toBe('mixed')
      expect(backupAttempts).toBe(2)
    } finally { vi.useRealTimers() }
  })

  it('keeps a slow preferred route alive if the early backup is unusable', async () => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('slow', 512)
      const run = mockOfficialSources({ playerDelay: () => 5_500 })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        return vodResponse(url, url.includes('mixed.example') ? ['第1集$https://media.example.org/bad.mp4'] : [])
      })
      const media: string[] = []
      stubFetch(async url => {
        media.push(new URL(url).searchParams.get('u')!)
        return url.includes('bad.mp4') ? new Response(null, { status: 403 }) : new Response(mp4Bytes)
      })
      const pending = makeOfficialService([official], run).playback(show.id, 1)
      await vi.advanceTimersByTimeAsync(5_800)
      expect((await pending).sourceKey).toBe(official.key)
      expect(media).toEqual(['https://media.example.org/bad.mp4', 'https://media.example.org/slow-ep-1.mp4'])
    } finally { vi.useRealTimers() }
  })

  it('orders multiple built-in DRPY routes by manifest priority even when a lower-priority route is ready first', async () => {
    vi.useFakeTimers()
    try {
      const high = officialDrpySource('ikan-high', 512)
      const low = officialDrpySource('ikan-low', 511)
      const players: string[] = []
      const run = mockOfficialSources({
        searchDelay: source => source.name === 'ikan-high' ? 300 : 50,
        playerDelay: source => source.name === 'ikan-high' ? 200 : 0,
        onPlayer: source => players.push(source.name),
      })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        return vodResponse(url, [])
      })
      stubFetch(async () => new Response(mp4Bytes))
      const service = makeOfficialService([low, high], run)
      let settled = false
      const pending = service.playback(show.id, 1).then(playback => { settled = true; return playback })
      await vi.advanceTimersByTimeAsync(400)
      expect(settled).toBe(false)
      expect(players).toContain('ikan-low')
      await vi.advanceTimersByTimeAsync(300)
      const playback = await pending
      expect(playback.sourceKey).toBe(high.key)
      expect(decodeURIComponent(playback.url)).toContain('ikan-high-ep-1.mp4')
    } finally { vi.useRealTimers() }
  })

  it('starts the preferred built-in site without waiting for a stalled backup catalogue', async () => {
    vi.useFakeTimers()
    try {
      const high = officialDrpySource('primary', 512)
      const low = officialDrpySource('backup', 511)
      mocks.proxyFetch.mockImplementation(async (url: string) => url === SOURCE_RULES_URL
        ? { status: 200, url, text: rulesManifest } : vodResponse(url, []))
      stubFetch(async () => new Response(mp4Bytes))
      const run = mockOfficialSources({ searchDelay: source => source.key === low.key ? 6500 : 150 })
      const service = makeOfficialService([high, low], run)
      let played: string | undefined
      const pending = service.playback(show.id, 1).then(result => { played = result.sourceKey })
      await vi.advanceTimersByTimeAsync(1000)
      expect(played).toBe(high.key)
      await vi.advanceTimersByTimeAsync(6000)
      await pending
    } finally { vi.useRealTimers() }
  })

  it('waits for the remaining built-in site when the preferred catalogue lacks the requested episode', async () => {
    vi.useFakeTimers()
    try {
      const high = officialDrpySource('primary', 512)
      const low = officialDrpySource('backup', 511)
      const run = mockOfficialSources({
        searchDelay: source => source.key === high.key ? 150 : 1500,
        episodes: source => source.key === high.key ? [1] : [1, 2],
      })
      mocks.proxyFetch.mockImplementation(async (url: string) => url === SOURCE_RULES_URL
        ? { status: 200, url, text: rulesManifest }
        : vodResponse(url, ['第1集$https://media.example.org/1.mp4', '第2集$https://media.example.org/2.mp4']))
      stubFetch(async () => new Response(mp4Bytes))
      const pending = makeOfficialService([high, low], run).playback(show.id, 2)
      await vi.advanceTimersByTimeAsync(2000)
      expect((await pending).sourceKey).toBe(low.key)
    } finally { vi.useRealTimers() }
  })

  it('uses the newer catalogue even when verified seasons remove more cuts than the backup adds', async () => {
    vi.useFakeTimers()
    try {
      const high = officialDrpySource('primary', 512)
      const low = officialDrpySource('backup', 511)
      const run = mockOfficialSources({
        searchDelay: source => source.key === high.key ? 150 : 1500,
        episodes: source => source.key === high.key ? [1] : [1, 2],
      })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        const seasons = url.includes('mixed.example.org')
        if (seasons) await new Promise(resolve => setTimeout(resolve, 500))
        const count = seasons ? 2 : 3
        const list = Array.from({ length: count }, (_, index) => ({
          vod_id: index + 1, vod_name: show.title + (seasons ? '第' + (index + 1) + '季' : ''), type_name: '电视剧',
          vod_year: show.year, vod_douban_id: 999, vod_remarks: '全' + count + '集', vod_play_from: 'main',
          vod_play_url: Array.from({ length: count }, (_, order) =>
            '第' + (order + 1) + '集$https://media.example.org/' + index + '/' + order + '.mp4').join('#'),
        }))
        return { status: 200, url, text: JSON.stringify({ list }) }
      })
      stubFetch(async () => new Response(mp4Bytes))
      const service = makeOfficialService([high, low], run)
      const pending = service.playback(show.id, 2)
      await vi.advanceTimersByTimeAsync(2500)
      expect((await service.availability(show.id)).episodes).toBe(4)
      expect((await pending).sourceKey).toBe(low.key)
    } finally { vi.useRealTimers() }
  })

  it('falls back to the next built-in DRPY priority when the preferred route fails', async () => {
    vi.useFakeTimers()
    try {
      const high = officialDrpySource('ikan-high', 512)
      const low = officialDrpySource('ikan-low', 511)
      const players: string[] = []
      const run = mockOfficialSources({
        onPlayer: source => players.push(source.name),
        media: source => source.name === 'ikan-high'
          ? 'https://media.example.org/ikan-high-bad.mp4'
          : 'https://media.example.org/ikan-low-good.mp4',
      })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        return vodResponse(url, [])
      })
      stubFetch(async url => {
        const target = new URL(url).searchParams.get('u')!
        return target.includes('high-bad') ? new Response('', { status: 404 }) : new Response(mp4Bytes)
      })
      const service = makeOfficialService([low, high], run)
      const pending = service.playback(show.id, 1)
      await vi.advanceTimersByTimeAsync(500)
      const playback = await pending
      expect(playback.sourceKey).toBe(low.key)
      expect(decodeURIComponent(playback.url)).toContain('ikan-low-good.mp4')
      expect(players).toEqual(expect.arrayContaining(['ikan-high', 'ikan-low']))
    } finally { vi.useRealTimers() }
  })

  it('honors a manual source selection without waiting for or probing built-in DRPY', async () => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('ikanpp-official', 512)
      const players: string[] = []
      const run: LocalSpiders['run'] = async (_source, call, signal) => {
        const url = new URL('https://ikan.example.org/')
        if (call.action === 'player') {
          players.push(call.id)
          return { url, text: JSON.stringify({ url: 'https://media.example.org/official-1.mp4', parse: 0 }) }
        }
        await new Promise(resolve => setTimeout(resolve, 30_000))
        if (signal?.aborted) throw new Error('aborted')
        return { url, text: JSON.stringify({ list: [] }) }
      }
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        if (new URL(url).hostname === 'mixed.example.org') return vodResponse(url, [
          '第1集$https://media.example.org/mixed-1.mp4', '第2集$https://media.example.org/mixed-2.mp4',
        ])
        return vodResponse(url, [])
      })
      const media: string[] = []
      stubFetch(async url => {
        media.push(new URL(url).searchParams.get('u')!)
        return new Response(mp4Bytes)
      })
      const service = makeOfficialService([official], run)
      const pending = service.playbackFrom(show.id, 1, 'mixed')
      await vi.advanceTimersByTimeAsync(1_500)
      const playback = await pending
      expect(playback.sourceKey).toBe('mixed')
      expect(decodeURIComponent(playback.url)).toContain('mixed-1.mp4')
      expect(players).toEqual([])
      expect(media).toEqual([])
    } finally { vi.useRealTimers() }
  })

  it('keeps failed candidates excluded during automatic recovery while manual selection remains available', async () => {
    vi.useFakeTimers()
    try {
      const official = officialDrpySource('ikanpp-official', 512)
      const players: string[] = []
      const run = mockOfficialSources({ onPlayer: (_source, id) => players.push(id) })
      mocks.proxyFetch.mockImplementation(async (url: string) => {
        if (url === SOURCE_RULES_URL) return { status: 200, url, text: rulesManifest }
        if (new URL(url).hostname === 'mixed.example.org') return vodResponse(url, [
          '第1集$https://media.example.org/mixed-1.mp4', '第2集$https://media.example.org/mixed-2.mp4',
        ])
        return vodResponse(url, [])
      })
      stubFetch(async () => new Response(mp4Bytes))
      const service = makeOfficialService([official], run)
      const firstPending = service.playback(show.id, 1)
      await vi.advanceTimersByTimeAsync(500)
      const first = await firstPending
      expect(first.sourceKey).toBe(official.key)
      expect(first.candidateId).toBeDefined()
      const recoveryPending = service.prepareSwitch(show.id, 1, {
        quality: '1080P', failedCandidates: [first.candidateId!],
      })
      await vi.advanceTimersByTimeAsync(500)
      const recovered = await recoveryPending
      expect(recovered.sourceKey).toBe('mixed')
      expect(recovered.candidateId).not.toBe(first.candidateId)
      expect(players).toEqual(['ep-1'])
      const manualPending = service.playbackFrom(show.id, 1, official.key)
      await vi.advanceTimersByTimeAsync(500)
      const manual = await manualPending
      expect(manual).toMatchObject({ sourceKey: official.key, builtinDrpy: true })
      expect(players).toEqual(['ep-1', 'ep-1'])
      await service.playbackFrom(show.id, 1, 'mixed')
      const next = await service.playback(show.id, 2)
      expect(next.sourceKey).toBe('mixed')
      expect((await service.retryPlayback(show.id, 2)).sourceKey).toBe('mixed')
      await expect(service.prepareSwitch(show.id, 2, {
        quality: '1080P', retry: true, failedCandidates: [next.candidateId!],
      })).rejects.toThrow('当前找到的线路都未能播放')
      expect(players).toEqual(['ep-1', 'ep-1'])
      const automatic = service.prepareSwitch(show.id, 2, { quality: '1080P', automatic: true })
      await vi.advanceTimersByTimeAsync(500)
      const reset = await automatic
      expect(reset.sourceKey).toBe(official.key)
      expect((await service.sources(show.id, 2)).manual).toBe(true)
      expect(await service.acceptSwitch(show.id, 2, reset.selectionId)).toBe(true)
      expect((await service.sources(show.id, 2)).manual).toBeFalsy()
    } finally { vi.useRealTimers() }
  })
})
