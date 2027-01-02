import { setImmediate as nextTurn } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { mobileHistorySync } from '../src/mobile/lan-history'
import { mobileUserStore } from '../src/mobile/user-store'
import { initialUserState } from '../src/shared/user-state'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function mobileHost() {
  const config = { platform: 'android' as const, origin: 'http://127.0.0.1:9876', token: 'test-token', arch: 'arm64', version: '1.0.0' }
  const state = initialUserState()
  state.settings.lanHistory = true
  const storage = vi.fn(async () => Response.json(state))
  const native = vi.fn(async (action: string) => Response.json(action === 'sync' ? { synced: 1, failed: 0 } : {}))
  const visibility = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal('document', visibility)
  vi.stubGlobal('window', { __PANDA_NATIVE__: config, location: { origin: config.origin, search: '' } })
  vi.stubGlobal('fetch', (url: string, options: RequestInit) => {
    if (url.endsWith('/__panda/storage/user-state')) return storage()
    if (url.endsWith('/__panda/history-sync')) return native(JSON.parse(String(options.body)).action)
    throw new Error('Unexpected request')
  })
  const { user } = mobileUserStore()
  const install = () => mobileHistorySync(config, user)
  const setHidden = (hidden: boolean) => {
    visibility.hidden = hidden
    visibility.dispatchEvent(new Event('visibilitychange'))
  }
  return { storage, native, user, install, setHidden, actions: () => native.mock.calls.map(([action]) => action) }
}

it('starts LAN history when a failed initial read succeeds on retry without a write', async () => {
  const host = mobileHost()
  host.storage.mockResolvedValueOnce(new Response(null, { status: 503 }))
  const sync = host.install()
  await expect(host.user.get()).rejects.toThrow()
  expect(host.actions()).toEqual([])
  await host.user.get()
  await nextTurn()
  expect(host.actions()).toEqual(['start'])
  await expect(sync()).resolves.toEqual({ synced: 1, failed: 0 })
  expect(host.actions()).toEqual(['start', 'sync'])
  expect(host.storage).toHaveBeenCalledTimes(2)
})

it('still stops the latest LAN listener when an earlier start failed during a background cycle', async () => {
  const host = mobileHost()
  let finish!: (response: Response) => void
  host.native.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  host.install()
  await nextTurn()
  host.setHidden(true)
  host.setHidden(false)
  finish(new Response(null, { status: 503 }))
  await nextTurn()
  host.setHidden(true)
  await nextTurn()
  expect(host.actions()).toEqual(['start', 'stop', 'start', 'stop'])
})

it('cancels a sync waiting on a listener that has been superseded', async () => {
  const host = mobileHost()
  let finish!: (response: Response) => void
  host.native.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const sync = host.install()
  await nextTurn()
  const interrupted = sync()
  host.setHidden(true)
  host.setHidden(false)
  finish(Response.json({}))
  await expect(interrupted).rejects.toThrow('SYNC_DISABLED')
  await expect(sync()).resolves.toEqual({ synced: 1, failed: 0 })
  expect(host.actions()).toEqual(['start', 'stop', 'start', 'sync'])
})

it.each([
  ['start', 8_000],
  ['sync', 45_000],
] as const)('recovers when the %s response body ignores cancellation', async (action, timeout) => {
  vi.useFakeTimers()
  const host = mobileHost()
  const stalled = new Response(new ReadableStream())
  if (action === 'start') host.native.mockResolvedValueOnce(stalled)
  const sync = host.install()
  await vi.advanceTimersByTimeAsync(0)
  if (action === 'sync') host.native.mockResolvedValueOnce(stalled)
  const pending = sync().catch(error => error)
  await vi.advanceTimersByTimeAsync(timeout - 1)
  expect(host.actions().at(-1)).toBe(action)
  expect(await Promise.race([pending, 'pending'])).toBe('pending')
  await vi.advanceTimersByTimeAsync(1)
  expect(await Promise.race([pending, 'pending'])).toMatchObject({ code: 'TIMEOUT' })
  host.setHidden(true)
  host.setHidden(false)
  await expect(sync()).resolves.toEqual({ synced: 1, failed: 0 })
  expect(host.actions().slice(-3)).toEqual(['stop', 'start', 'sync'])
})
