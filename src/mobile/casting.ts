import { localRequest } from './cancellation'
import type { CastDevice, CastSession, MobileCast } from '../shared/api'
import type { NativeHostConfig } from './native-bridge'

class CastRejected extends Error {}

export function mobileCast(cfg: NativeHostConfig): MobileCast | undefined {
  if (!cfg.token) return undefined

  const request = <T>(action: string, payload: object, keepalive = false) => localRequest<T>(async signal => {
    const response = await fetch(`${cfg.origin}/__panda/cast/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Panda-Token': cfg.token },
      body: JSON.stringify(payload),
      keepalive, signal,
    })
    if (!response.ok) throw new CastRejected('Cast request failed')
    return await response.json() as T
  }, undefined, action === 'start' ? 45_000 : 15_000)

  if (cfg.platform === 'android') return {
    kind: 'dlna',
    discover: async () => (await request<{ devices: CastDevice[] }>('discover', {})).devices,
    async start(input, signal) {
      if (signal?.aborted) throw new Error('Cast cancelled')
      // The native controller serializes start and stop. Queue a keepalive stop
      // even if the WebView is leaving before start can deliver its response.
      const id = crypto.getRandomValues(new Uint32Array(4)).join('-')
      let stopping: Promise<boolean> | undefined
      const cancel = () => {
        stopping = request('stop', { id }, true).then(() => true, () => false)
      }
      signal?.addEventListener('abort', cancel)
      try {
        const session = await request<CastSession>('start', { ...input, id })
        if (signal?.aborted && (session.id !== id || !await stopping)) {
          await request('stop', { id: session.id }, true).catch(() => {})
        }
        return session
      } catch (error) {
        // The receiver may already be playing if the start response was lost.
        if (!stopping && !(error instanceof CastRejected)) cancel()
        throw error
      } finally {
        signal?.removeEventListener('abort', cancel)
      }
    },
    control: (id, action, position) => request<CastSession>(action, { id, position }, action === 'stop'),
  }

  return {
    kind: 'airplay',
    prepare: input => request<{ id: string; url: string }>('prepare', input),
    stop: async id => { await request('stop', { id }, true) },
  }
}
