import { DataError } from '../main/data/errors'
import type { CastDevice, CastSession, MobileCast } from '../shared/api'
import { bridgeRequest, type NativeHostConfig } from './native-bridge'

export function mobileCast(cfg: NativeHostConfig): MobileCast | undefined {
  if (!cfg.token) return undefined

  const request = <T>(action: string, payload: object): Promise<T> => {
    const timeout = action === 'discover' || action === 'start' || action === 'prepare' ? 20_000 : undefined
    return bridgeRequest(async signal => {
      const response = await fetch(`${cfg.origin}/__panda/cast/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Panda-Token': cfg.token },
        body: JSON.stringify(payload),
        keepalive: action === 'stop',
        signal,
      })
      if (!response.ok) throw new DataError('UPSTREAM', 'Cast request failed', false, response.status)
      const result = await response.json()
      if (signal.aborted && action === 'prepare' && result?.id) {
        void request('stop', { id: result.id }).catch(() => {})
      }
      return result as T
    }, undefined, timeout)
  }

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
        stopping = request('stop', { id }).then(() => true, () => false)
      }
      signal?.addEventListener('abort', cancel)
      try {
        const session = await request<CastSession>('start', { ...input, id })
        if (signal?.aborted && (session.id !== id || !await stopping)) {
          await request('stop', { id: session.id }).catch(() => {})
        }
        return session
      } catch (error) {
        // The receiver may already be playing when the local reply is lost or truncated.
        const rejected = error instanceof DataError && error.code === 'UPSTREAM'
        if (!rejected && (!stopping || !await stopping)) cancel()
        throw error
      } finally {
        signal?.removeEventListener('abort', cancel)
      }
    },
    control: (id, action, position) => request<CastSession>(action, { id, position }),
  }

  return {
    kind: 'airplay',
    prepare: input => request<{ id: string; url: string }>('prepare', input),
    stop: async id => { await request('stop', { id }) },
  }
}
