import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { MediaItem } from '../src/contract/types'
import { SOURCE_RULES_URL } from '../src/shared/source-rules'
import { CustomRoutes } from '../src/shared/custom-routes'

const mocks = vi.hoisted(() => ({
  proxyFetch: vi.fn(),
  proxyMediaUrl: vi.fn((url: string) => `http://127.0.0.1/media?u=${encodeURIComponent(url)}`),
  createMediaProxy: vi.fn((_referer: string, _headers: Record<string, string>) => mocks.proxyMediaUrl),
  registerPlaylist: vi.fn(async (content: string) => `http://127.0.0.1/pl/${content.length}.m3u8`),
  storageRead: vi.fn(async () => null),
  storageWrite: vi.fn(async () => {}),
}))

vi.mock('../src/mobile/native-bridge', () => ({
  getNativeConfigSync: () => ({ token: 'tok', platform: 'android', version: '1.0.0', arch: 'arm64', origin: 'http://127.0.0.1' }),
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

function makeService(aliases: string[] = []) {
  const douban = {
    subject: vi.fn(async () => show),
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

describe('MobilePlaybackService regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stubFetch()
  })
  afterEach(async () => {
    await Promise.all(services.splice(0).map(service => service.close()))
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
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
    expect(firstManifestRequests).toBe(1)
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
      if (++requests === 1) {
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
    expect(requests).toBe(2)
    expect(await service.acceptSwitch(show.id, 2, selected.selectionId)).toBe(true)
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
})
