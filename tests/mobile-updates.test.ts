import { describe, expect, it, vi } from 'vitest'
import { extra } from '../src/copy.extra'
import { compareVersions, createMobileUpdater, matchMobileAssetVersion, RELEASES_PAGE } from '../src/mobile/updates'
import type { NativeHostConfig, ProxyFetchResult } from '../src/mobile/native-bridge'
import { pagedEpisodeRanges } from '../src/renderer/episode-ranges'
import type { AppNotice, MobilePlatform, UpdateDownloadProgress } from '../src/shared/api'

const SHA_A = 'a'.repeat(64)
const SHA_B = 'b'.repeat(64)

function jsonUpstream(data: unknown, url = 'https://api.github.com/repos/7788dev/PandaTv/releases?per_page=30&page=1', status = 200): ProxyFetchResult {
  const text = JSON.stringify(data)
  return {
    status,
    url,
    headers: { 'content-type': 'application/json' },
    bytes: new TextEncoder().encode(text),
    text,
  }
}

function makeConfig(platform: MobilePlatform, version = '1.2.1'): NativeHostConfig {
  return {
    token: 'unit-test-token',
    platform,
    version,
    arch: 'arm64',
    origin: 'http://127.0.0.1:45678',
  }
}

function androidRelease(version: string) {
  const name = 'Panda-Android-' + version + '.apk'
  return jsonUpstream([{
    tag_name: 'v' + version, draft: false, prerelease: false,
    assets: [{
      name, state: 'uploaded', size: 1024, digest: 'sha256:' + SHA_A,
      browser_download_url: 'https://github.com/7788dev/PandaTv/releases/download/v' + version + '/' + name,
    }],
  }])
}

function ipaUpdater(platform: 'ios' | 'ipados', localFetch: typeof fetch) {
  const name = 'Panda-iOS-1.2.2-unsigned.ipa'
  return createMobileUpdater({
    getConfig: () => ({ ...makeConfig(platform), ipaTransfer: true }),
    fetchUpstream: async () => jsonUpstream([{
      tag_name: 'v1.2.2', draft: false, prerelease: false,
      assets: [{
        name, state: 'uploaded', size: 1024, digest: 'sha256:' + SHA_A,
        browser_download_url: 'https://github.com/7788dev/PandaTv/releases/download/v1.2.2/' + name,
      }],
    }]),
    localFetch,
  })
}

describe('pagedEpisodeRanges', () => {
  it('splits 26 numbered episodes into 1-20 and 21-26', () => {
    expect(pagedEpisodeRanges(26, 20)).toEqual([
      { from: 1, to: 20, label: '1-20' },
      { from: 21, to: 26, label: '21-26' },
    ])
  })

  it('keeps single range when episode count fits on one page', () => {
    expect(pagedEpisodeRanges(12, 20)).toEqual([
      { from: 1, to: 12, label: '1-12' },
    ])
  })

  it('skips empty ranges when episodeNumbers are sparse', () => {
    expect(pagedEpisodeRanges(55, 20, [1, 2, 42, 43])).toEqual([
      { from: 1, to: 20, label: '1-20' },
      { from: 41, to: 55, label: '41-55' },
    ])
  })

  it('paginates named episodes in batches of 10', () => {
    expect(pagedEpisodeRanges(25, 10).map(r => r.label)).toEqual(['1-10', '11-20', '21-25'])
  })

  it('returns empty for non-positive inputs', () => {
    expect(pagedEpisodeRanges(0, 20)).toEqual([])
    expect(pagedEpisodeRanges(20, 0)).toEqual([])
  })
})

describe('mobile update helpers', () => {
  it('compares semantic versions numerically', () => {
    expect(compareVersions('1.2.10', '1.2.2')).toBeGreaterThan(0)
    expect(compareVersions('v1.2.2', '1.2.2')).toBe(0)
    expect(compareVersions('1.1.9', '1.2.0')).toBeLessThan(0)
  })

  it('matches platform-specific release artifact names', () => {
    expect(matchMobileAssetVersion('Panda-Android-1.2.2.apk', 'android')).toBe('1.2.2')
    expect(matchMobileAssetVersion('Panda-TV-1.2.2.apk', 'android')).toBeUndefined()
    expect(matchMobileAssetVersion('Panda-iOS-1.2.2-unsigned.ipa', 'ios')).toBe('1.2.2')
    expect(matchMobileAssetVersion('Panda-iOS-1.2.2-unsigned.ipa', 'ipados')).toBe('1.2.2')
    expect(matchMobileAssetVersion('Panda-iPad-1.1.3-unsigned.ipa', 'ipados')).toBeUndefined()
  })
})

describe('createMobileUpdater', () => {
  it('keeps the package and release link from the latest check when responses arrive out of order', async () => {
    let complete!: (response: ProxyFetchResult) => void
    const first = new Promise<ProxyFetchResult>(resolve => { complete = resolve })
    let requests = 0
    const openUrl = vi.fn()
    const packages: string[] = []
    const updater = createMobileUpdater({
      getConfig: () => makeConfig('android'),
      fetchUpstream: async url => {
        if (!url.startsWith('https://api.github.com/')) return jsonUpstream([])
        return ++requests === 1 ? first : androidRelease('1.2.3')
      },
      localFetch: async (_, options) => {
        packages.push(JSON.parse(String(options?.body)).name)
        return Response.json({ status: 'ready' })
      },
      openUrl,
    })
    const previous = updater.checkUpdate()
    await vi.waitFor(() => expect(requests).toBe(1))
    await expect(updater.checkUpdate()).resolves.toMatchObject({ version: '1.2.3' })
    complete(androidRelease('1.2.2'))
    await previous.catch(() => {})
    await expect(updater.downloadUpdate()).resolves.toBe(true)
    expect(packages).toEqual(['Panda-Android-1.2.3.apk'])
    await updater.openReleases()
    expect(openUrl).toHaveBeenCalledWith('https://github.com/7788dev/PandaTv/releases/tag/v1.2.3')
  })

  it.each([false, true])('settles a stalled Android status read on stop (discard %s) and allows a retry', async discard => {
    const operations: string[] = []
    let finishStatus!: (response: Response) => void
    const status = new Promise<Response>(resolve => { finishStatus = resolve })
    const updater = createMobileUpdater({
      getConfig: () => makeConfig('android'),
      fetchUpstream: async () => androidRelease('1.2.2'),
      localFetch: async input => {
        const operation = String(input).split('/').pop()!
        operations.push(operation)
        if (operation === 'status') return status
        return Response.json({ status: operations.length === 1 ? 'downloading' : 'ready' })
      },
      sleep: async () => {},
    })
    await updater.checkUpdate()
    const progress: UpdateDownloadProgress[] = []
    const pending = updater.downloadUpdate(value => progress.push(value))
    await vi.waitFor(() => expect(operations).toEqual(['download', 'status']))
    await updater.stopUpdate(discard)
    expect(operations.at(-1)).toBe(discard ? 'cancel' : 'pause')
    try {
      await expect(pending).resolves.toBe(false)
      await expect(updater.checkUpdate()).resolves.toMatchObject({ status: 'available' })
      await expect(updater.downloadUpdate()).resolves.toBe(true)
    } finally { finishStatus(Response.json({ status: 'ready' })) }
    expect(progress).toHaveLength(1)
  }, 3000)

  it.each([
    ['ios', 'size', false],
    ['ipados', 'size-body', true],
    ['ios', 'media', true],
    ['ipados', 'media-body', false],
    ['ios', 'append', true],
    ['ipados', 'verify', false],
  ] as const)('stops a stalled %s IPA %s operation and allows retry', async (platform, step, discard) => {
    const operations: string[] = []
    let stall = true
    let interrupted: AbortSignal | null | undefined
    const updater = ipaUpdater(platform, async (input, options) => {
      const operation = new URL(String(input)).searchParams.get('op') ?? 'media'
      operations.push(operation)
      if (stall && operation === step.split('-')[0]) {
        interrupted = options?.signal
        if (step.endsWith('-body')) return new Response(new ReadableStream())
        return new Promise<Response>(() => {})
      }
      if (operation === 'size') return new Response('0')
      if (operation === 'media') return new Response(new Uint8Array(1024))
      return new Response(null, { status: operation === 'verify' ? 200 : 204 })
    })
    await updater.checkUpdate()
    vi.useFakeTimers()
    try {
      const pending = updater.downloadUpdate()
      await vi.advanceTimersByTimeAsync(0)
      expect(operations.at(-1)).toBe(step.split('-')[0])
      const stopped = Promise.all([updater.stopUpdate(discard), pending])
      await vi.advanceTimersByTimeAsync(0)
      expect(await Promise.race([stopped, 'pending'])).toEqual([undefined, false])
      expect(interrupted?.aborted).toBe(true)
      expect(operations.includes('reset')).toBe(discard)
      stall = false
      await expect(updater.checkUpdate()).resolves.toMatchObject({ status: 'available' })
      await expect(updater.downloadUpdate()).resolves.toBe(true)
    } finally { vi.useRealTimers() }
  })

  it.each(['reset', 'share'])('bounds the wait for IPA %s outside the download', async operation => {
    const updater = ipaUpdater('ios', async input => {
      if (new URL(String(input)).searchParams.get('op') === operation) return new Promise<Response>(() => {})
      return new Response('1024')
    })
    await updater.checkUpdate()
    await updater.downloadUpdate()
    vi.useFakeTimers()
    try {
      const pending = operation === 'share' ? updater.installUpdate() : updater.stopUpdate(true)
      const rejection = expect(pending).rejects.toMatchObject({ code: 'TIMEOUT' })
      await vi.advanceTimersByTimeAsync(30_000)
      await rejection
    } finally { vi.useRealTimers() }
  })

  it.each<MobilePlatform>(['android', 'ios', 'ipados'])('selects only the summary of the chosen package on %s', async platform => {
    const summaries = { desktop: '电脑', tv: '电视', android: '安卓手机和平板', ios: '苹果手机和平板' }
    const release = {
      tag_name: 'v3.0.0', draft: false, prerelease: false, body: '完整说明',
      assets: ['Panda-Android-2.0.0.apk', 'Panda-iOS-1.9.0-unsigned.ipa'].map(name => ({
        name, state: 'uploaded', size: 100, digest: 'sha256:' + SHA_A,
        browser_download_url: 'https://github.com/7788dev/PandaTv/releases/download/v3.0.0/' + name,
      })),
    }
    const check = (fields: object) => createMobileUpdater({
      getConfig: () => makeConfig(platform),
      fetchUpstream: async () => jsonUpstream([{ ...release, ...fields }]),
    }).checkUpdate()
    const expected = platform === 'android' ? summaries.android : summaries.ios
    await expect(check({ summaries })).resolves.toMatchObject({ notes: expected })
    await expect(check({ body: '正文\n<!-- panda-summary:' + JSON.stringify(summaries) + ' -->' })).resolves.toMatchObject({ notes: expected })
    await expect(check({ summaries: { ios: '', android: '' } })).resolves.toMatchObject({ notes: undefined })
  })

  it.each(['request', 'body'])('releases Android install when the native %s stalls', async step => {
    let stalled = true
    let interrupted: AbortSignal | null | undefined
    const updater = createMobileUpdater({
      getConfig: () => makeConfig('android'),
      localFetch: async (_, options) => {
        if (!stalled) return Response.json({ status: 'launched' })
        interrupted = options?.signal
        if (step === 'body') return new Response(new ReadableStream())
        return new Promise<Response>(() => {})
      },
    })
    vi.useFakeTimers()
    try {
      const failure = expect(updater.installUpdate()).rejects.toMatchObject({ code: 'TIMEOUT' })
      await vi.advanceTimersByTimeAsync(10_000)
      await failure
      expect(interrupted?.aborted).toBe(true)
      stalled = false
      await expect(updater.installUpdate()).resolves.toBeUndefined()
    } finally { vi.useRealTimers() }
  })

  it('detects, downloads with progress, and launches system installer on Android', async () => {
    const fetchUpstream = vi.fn().mockResolvedValue(jsonUpstream([
      {
        tag_name: 'v1.2.3-rc1',
        draft: false,
        prerelease: true,
        html_url: 'https://github.com/7788dev/PandaTv/releases/tag/v1.2.3-rc1',
        assets: [{
          name: 'Panda-Android-1.2.3.apk',
          state: 'uploaded',
          size: 5_000_000,
          digest: `sha256:${SHA_B}`,
          browser_download_url: 'https://github.com/7788dev/PandaTv/releases/download/v1.2.3-rc1/Panda-Android-1.2.3.apk',
        }],
      },
      {
        tag_name: 'v1.2.2',
        draft: false,
        prerelease: false,
        html_url: 'https://github.com/7788dev/PandaTv/releases/tag/v1.2.2',
        assets: [
          {
            name: 'Panda-Android-1.2.2.apk',
            state: 'uploaded',
            size: 4_000_000,
            digest: `sha256:${SHA_A}`,
            browser_download_url: 'https://github.com/7788dev/PandaTv/releases/download/v1.2.2/Panda-Android-1.2.2.apk',
          },
          {
            name: 'Panda-iOS-1.2.2-unsigned.ipa',
            state: 'uploaded',
            size: 3_000_000,
            digest: `sha256:${SHA_B}`,
            browser_download_url: 'https://github.com/7788dev/PandaTv/releases/download/v1.2.2/Panda-iOS-1.2.2-unsigned.ipa',
          },
        ],
      },
    ]))

    let pollCount = 0
    const localFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/__panda/update/download')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        expect(body).toEqual({
          name: 'Panda-Android-1.2.2.apk',
          url: 'https://github.com/7788dev/PandaTv/releases/download/v1.2.2/Panda-Android-1.2.2.apk',
          size: 4_000_000,
          sha256: SHA_A,
        })
        return new Response(JSON.stringify({ status: 'downloading', transferred: 0, total: 4_000_000 }), { status: 200 })
      }
      if (url.endsWith('/__panda/update/status')) {
        pollCount += 1
        if (pollCount === 1) {
          return new Response(JSON.stringify({ status: 'downloading', transferred: 2_000_000, total: 4_000_000 }), { status: 200 })
        }
        return new Response(JSON.stringify({ status: 'ready', transferred: 4_000_000, total: 4_000_000 }), { status: 200 })
      }
      if (url.endsWith('/__panda/update/install')) {
        return new Response(JSON.stringify({ status: 'launched' }), { status: 200 })
      }
      return new Response('Not Found', { status: 404 })
    }) as unknown as typeof fetch

    const openUrl = vi.fn().mockResolvedValue(undefined)
    const updater = createMobileUpdater({
      getConfig: () => makeConfig('android', '1.2.1'),
      fetchUpstream,
      localFetch,
      openUrl,
      pollIntervalMs: 1,
      sleep: async () => {},
    })

    const checked = await updater.checkUpdate()
    expect(checked).toMatchObject({
      status: 'available',
      version: '1.2.2',
      canOpenReleases: true,
      canDownload: true,
    })

    const progress: UpdateDownloadProgress[] = []
    const ready = await updater.downloadUpdate(p => progress.push(p))
    expect(ready).toBe(true)
    expect(progress).toEqual([
      { transferred: 0, total: 4_000_000 },
      { transferred: 2_000_000, total: 4_000_000 },
      { transferred: 4_000_000, total: 4_000_000 },
    ])

    const notices: AppNotice[] = []
    await updater.installUpdate(n => notices.push(n))
    expect(notices).toEqual([])

    await updater.openReleases()
    expect(openUrl).toHaveBeenCalledWith('https://github.com/7788dev/PandaTv/releases/tag/v1.2.2')
  })

  it('emits permission guidance notice when Android requires unknown-source approval', async () => {
    const fetchUpstream = vi.fn().mockResolvedValue(jsonUpstream([
      {
        tag_name: 'v1.2.2',
        draft: false,
        prerelease: false,
        html_url: 'https://github.com/7788dev/PandaTv/releases/tag/v1.2.2',
        assets: [{
          name: 'Panda-Android-1.2.2.apk',
          state: 'uploaded',
          size: 1_000_000,
          digest: `sha256:${SHA_A}`,
          browser_download_url: 'https://github.com/7788dev/PandaTv/releases/download/v1.2.2/Panda-Android-1.2.2.apk',
        }],
      },
    ]))
    const localFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/__panda/update/download')) {
        return new Response(JSON.stringify({ status: 'ready', transferred: 1_000_000, total: 1_000_000 }), { status: 200 })
      }
      if (url.endsWith('/__panda/update/install')) {
        return new Response(JSON.stringify({ status: 'permission' }), { status: 200 })
      }
      return new Response('Not Found', { status: 404 })
    }) as unknown as typeof fetch

    const updater = createMobileUpdater({
      getConfig: () => makeConfig('android', '1.2.1'),
      fetchUpstream,
      localFetch,
      sleep: async () => {},
    })

    await updater.checkUpdate()
    expect(await updater.downloadUpdate()).toBe(true)

    const notices: AppNotice[] = []
    await updater.installUpdate(n => notices.push(n))
    expect(notices).toEqual([
      { code: 'UPDATE_INSTALL_PERMISSION', message: extra.updateInstallPermissionHint },
    ])
  })

  it.each<MobilePlatform>(['ios', 'ipados'])('opens verified IPA URL directly in browser on %s', async platform => {
    const fetchUpstream = vi.fn().mockResolvedValue(jsonUpstream([
      {
        tag_name: 'v1.2.2',
        draft: false,
        prerelease: false,
        html_url: 'https://github.com/7788dev/PandaTv/releases/tag/v1.2.2',
        assets: [{
          name: 'Panda-iOS-1.2.2-unsigned.ipa',
          state: 'uploaded',
          size: 3_500_000,
          digest: `sha256:${SHA_B}`,
          browser_download_url: 'https://github.com/7788dev/PandaTv/releases/download/v1.2.2/Panda-iOS-1.2.2-unsigned.ipa',
        }],
      },
    ]))
    const openUrl = vi.fn().mockResolvedValue(undefined)
    const localFetch = vi.fn() as unknown as typeof fetch

    const updater = createMobileUpdater({
      getConfig: () => makeConfig(platform, '1.2.1'),
      fetchUpstream,
      localFetch,
      openUrl,
      sleep: async () => {},
    })

    const checked = await updater.checkUpdate()
    expect(checked).toMatchObject({
      status: 'available',
      version: '1.2.2',
      canOpenReleases: true,
      canDownload: true,
    })

    const ready = await updater.downloadUpdate()
    expect(ready).toBe(false)
    expect(openUrl).toHaveBeenCalledWith(
      'https://github.com/7788dev/PandaTv/releases/download/v1.2.2/Panda-iOS-1.2.2-unsigned.ipa',
    )
    expect(localFetch).not.toHaveBeenCalled()
  })

  it('rejects tampered asset URLs, reports current version, and throws updateFailed on network errors', async () => {
    const tampered = jsonUpstream([
      {
        tag_name: 'v1.2.2',
        draft: false,
        prerelease: false,
        html_url: 'https://github.com/7788dev/PandaTv/releases/tag/v1.2.2',
        assets: [{
          name: 'Panda-Android-1.2.2.apk',
          state: 'uploaded',
          size: 4_000_000,
          digest: `sha256:${SHA_A}`,
          browser_download_url: 'https://evil.example.com/Panda-Android-1.2.2.apk',
        }],
      },
    ])
    const openUrl = vi.fn().mockResolvedValue(undefined)
    const updater = createMobileUpdater({
      getConfig: () => makeConfig('android', '1.2.1'),
      fetchUpstream: vi.fn().mockResolvedValue(tampered),
      openUrl,
      sleep: async () => {},
    })
    expect(await updater.checkUpdate()).toEqual({ status: 'unpublished' })
    await updater.openReleases()
    expect(openUrl).toHaveBeenCalledWith(RELEASES_PAGE)

    const failing = createMobileUpdater({
      getConfig: () => makeConfig('android', '1.2.1'),
      fetchUpstream: vi.fn().mockRejectedValue(new Error('offline')),
      sleep: async () => {},
    })
    await expect(failing.checkUpdate()).rejects.toThrow(extra.updateFailed)
  })
})
