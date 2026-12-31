import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mobileUserStore } from '../src/mobile/user-store'
import { mobileCast } from '../src/mobile/casting'
import { proxyFetch, registerPlaylist } from '../src/mobile/native-bridge'
import { initialUserState } from '../src/shared/user-state'
import { extra } from '../src/copy.extra'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    location: { search: '', origin: 'http://127.0.0.1' },
    __PANDA_NATIVE__: { token: 'fixture', platform: 'android' },
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('stops the exact receiver session when the DLNA start body stalls', async () => {
  const cast = mobileCast({ platform: 'android', token: 'qa', origin: 'http://127.0.0.1', arch: 'arm64', version: '1' })
  if (cast?.kind !== 'dlna') throw new Error('Expected DLNA')
  const fetcher = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: () => new Promise(() => {}) })
    .mockResolvedValueOnce(Response.json({ stopped: true }))
    .mockResolvedValueOnce(Response.json({ devices: [] }))
  vi.stubGlobal('fetch', fetcher)
  const start = cast.start({ url: 'https://example.org/film.mp4', format: 'mp4', deviceId: 'qa', title: '测试', position: 0 })
  const failed = expect(start).rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(46_000)
  await failed
  expect(fetcher).toHaveBeenCalledTimes(2)
  const [, init] = fetcher.mock.calls[0]
  expect(fetcher.mock.calls[1][0]).toMatch(/cast\/stop$/)
  expect(JSON.parse(fetcher.mock.calls[1][1].body).id).toBe(JSON.parse(init.body).id)
  await expect(cast.discover()).resolves.toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

it('protects the only surviving mobile backup until explicit recovery', async () => {
  const saved = JSON.stringify({ ...initialUserState(), favorites: ['db-7'] })
  const fetcher = vi.fn(async (url: string, options: RequestInit) => {
    if (options.method === 'PUT') return new Response()
    return url.endsWith('backup') ? new Response(saved) : new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', fetcher)
  const { user } = mobileUserStore()
  await expect(user.get()).rejects.toThrow(extra.stateCorrupt)
  await expect(user.dispatch({ type: 'favorite', id: 'db-8' })).rejects.toThrow(extra.stateCorrupt)
  expect(await user.recovery()).toMatchObject({ needed: true, canRestore: true })
  expect((await user.recover(true)).favorites).toEqual(['db-7'])
  const writes = fetcher.mock.calls.filter(([, options]) => options.method === 'PUT')
  expect(writes).toHaveLength(1)
  expect(writes[0][0]).toMatch(/storage\/user-state$/)
  expect(JSON.parse(String(writes[0][1].body)).favorites).toEqual(['db-7'])
})

it('cancels stalled HLS registration and rejects missing playlist IDs before publishing a URL', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: () => new Promise(() => {}) })
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({ id: 'working' }))
  vi.stubGlobal('fetch', fetcher)
  const controller = new AbortController()
  const result = registerPlaylist('#EXTM3U', controller.signal)
  await vi.advanceTimersByTimeAsync(1)
  controller.abort()
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  await expect(registerPlaylist('#EXTM3U')).rejects.toThrow(extra.sourceUnavailable)
  await expect(registerPlaylist('#EXTM3U')).resolves.toMatch(/working\.m3u8$/)
  expect(vi.getTimerCount()).toBe(0)
})

it('releases the user queue when a native storage response stops after headers', async () => {
  const fetcher = vi.fn()
    .mockImplementationOnce(() => ({
      status: 200, ok: true,
      text: () => new Promise(() => {}),
    }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ...initialUserState(), favorites: ['db-1'] })))
  vi.stubGlobal('fetch', fetcher)
  const { user } = mobileUserStore()
  const failed = user.get().catch(error => error.message)
  const retry = user.get()
  await vi.advanceTimersByTimeAsync(16_000)
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(await failed).toBe(extra.stateCorrupt)
  expect((await retry).favorites).toEqual(['db-1'])
  expect(vi.getTimerCount()).toBe(0)
})

it('bounds stalled proxy bodies on legacy WebViews and skips pre-cancelled calls', async () => {
  const fetcher = vi.fn().mockResolvedValue({
    status: 200, headers: new Headers(), arrayBuffer: () => new Promise(() => {}),
  })
  vi.stubGlobal('fetch', fetcher)
  const url = 'https://example.org/metadata'
  const failure = expect(proxyFetch(url, { timeoutMs: 500 })).rejects.toMatchObject({ name: 'AbortError' })
  await vi.advanceTimersByTimeAsync(2500)
  await failure
  const cancelled = new AbortController()
  cancelled.abort()
  await expect(proxyFetch(url, { signal: cancelled.signal })).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps a committed favorite when the native PUT response is lost before another save', async () => {
  const disk = new Map<string, string>()
  let interrupted = false
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const key = new URL(url).pathname.split('/').pop()!
    if (init.method !== 'PUT') {
      return disk.has(key) ? new Response(disk.get(key)) : new Response(null, { status: 404 })
    }
    disk.set(key, String(init.body))
    if (key === 'user-state' && !interrupted) {
      interrupted = true
      return new Promise<Response>(() => {})
    }
    return new Response()
  })
  const { user } = mobileUserStore()
  const notifications: string[][] = []
  user.subscribe(state => notifications.push(state.favorites))
  const first = user.dispatch({ type: 'favorite', id: 'db-1' }).catch(() => undefined)
  const second = user.dispatch({ type: 'search:add', query: '测试' })
  await vi.advanceTimersByTimeAsync(16_000)
  expect((await second).favorites).toEqual(['db-1'])
  expect((await first)?.favorites).toEqual(['db-1'])
  expect(notifications).toEqual([['db-1'], ['db-1']])
  expect(await mobileUserStore().user.get()).toMatchObject({ favorites: ['db-1'], searches: ['测试'] })
  expect(JSON.parse(disk.get('user-state-backup')!).favorites).toEqual(['db-1'])
  expect(vi.getTimerCount()).toBe(0)
})

it('reloads before the next edit when neither the commit nor its verification replied', async () => {
  let disk = JSON.stringify(initialUserState())
  let loseReply = true
  let unreadable = false
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('backup')) return new Response()
    if (init.method !== 'PUT') {
      if (unreadable) throw new TypeError('offline')
      return new Response(disk)
    }
    disk = String(init.body)
    if (loseReply) {
      loseReply = false
      unreadable = true
      throw new TypeError('offline')
    }
    return new Response()
  })
  const { user } = mobileUserStore()
  const listener = vi.fn()
  user.subscribe(listener)
  await expect(user.dispatch({ type: 'favorite', id: 'db-1' })).rejects.toThrow(extra.saveError)
  expect(listener).not.toHaveBeenCalled()
  unreadable = false
  const latest = await user.dispatch({ type: 'search:add', query: '测试' })
  expect(latest.favorites).toEqual(['db-1'])
  expect(listener).toHaveBeenCalledTimes(1)
  expect(JSON.parse(disk)).toEqual(latest)
})

it('rejects a stalled primary write without publishing it and allows the next save', async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response())
    .mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValue(new Response())
  vi.stubGlobal('fetch', fetcher)
  const { user } = mobileUserStore()
  const notify = vi.fn()
  user.subscribe(notify)
  const failed = user.dispatch({ type: 'favorite', id: 'db-1' }).catch(error => error.message)
  const retry = user.dispatch({ type: 'favorite', id: 'db-2' })
  await vi.advanceTimersByTimeAsync(16_000)
  expect(fetcher).toHaveBeenCalledTimes(7)
  expect(fetcher.mock.calls[4][1].method ?? 'GET').toBe('GET')
  expect(await failed).toBe(extra.saveError)
  expect((await retry).favorites).toEqual(['db-2'])
  expect(notify).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})
