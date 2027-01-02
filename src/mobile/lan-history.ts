import type { PandaBridge } from '../shared/api'
import { historyExchange, type SyncResult } from '../shared/lan-history'
import { bridgeRequest, type NativeHostConfig } from './native-bridge'

declare global {
  interface Window { __pandaHistory?: (id: string) => void }
}

// The native listener only moves frames. The WebView remains the sole writer of
// user-state, so a progress save and a remote merge use the same serialized queue.
export function mobileHistorySync(cfg: NativeHostConfig, user: PandaBridge['user'], cachedListing?: (id: string) => Promise<unknown>) {
  const exchange = historyExchange(user.get, user.dispatch, cachedListing)
  const call = (action: string, fields: { id?: string; data?: string } = {}) => {
    return bridgeRequest(async signal => {
      const response = await fetch(cfg.origin + '/__panda/history-sync', {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', 'X-Panda-Token': cfg.token },
        body: JSON.stringify({ action, ...fields }),
      })
      if (!response.ok) throw new Error('SYNC_FAILED')
      return response.json()
    }, undefined, action === 'sync' ? 45_000 : undefined)
  }

  window.__pandaHistory = async id => {
    if (!/^[a-f0-9-]{36}$/i.test(id)) return
    try {
      const { data } = await call('read', { id })
      const result = await exchange(data ?? undefined)
      await call('reply', { id, data: result })
    } catch { await call('reply', { id }).catch(() => {}) }
  }

  let requested: boolean | undefined = false
  let enabled = false
  let pending = Promise.resolve()
  function update() {
    const wanted = enabled && !document.hidden
    if (wanted === requested) return pending
    requested = wanted
    const task = pending.catch(() => {}).then(async () => {
      try { await call(wanted ? 'start' : 'stop') }
      catch (error) {
        if (pending === task) requested = undefined
        throw error
      }
    })
    pending = task
    return task
  }
  const refresh = () => { void update().catch(() => {}) }
  const change = (state: Awaited<ReturnType<typeof user.get>>) => {
    enabled = !!state.settings.lanHistory
    refresh()
  }
  user.subscribe(change)
  void user.get().then(change, () => {})
  document.addEventListener('visibilitychange', refresh)
  return async (): Promise<SyncResult> => {
    if (!enabled || document.hidden) throw new Error('SYNC_DISABLED')
    const session = update()
    await session
    if (session !== pending || !enabled || document.hidden) throw new Error('SYNC_DISABLED')
    try {
      const result: SyncResult = await call('sync')
      if (session !== pending) throw new Error('SYNC_DISABLED')
      if (!Number.isInteger(result.synced) || !Number.isInteger(result.failed)) throw new Error('SYNC_FAILED')
      return result
    } catch (error) {
      // Registration can fail after start has returned. Keep stop armed even
      // when only the request failed and the native listener is still alive.
      if (session === pending) requested = undefined
      throw error
    }
  }
}
