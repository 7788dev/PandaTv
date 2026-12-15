import type { ProxyFetchOptions, ProxyFetchResult } from '../mobile/native-bridge'

interface Reply extends Omit<ProxyFetchResult, 'bytes'> {
  base64?: string
  error?: string
}

declare global {
  interface Window {
    pandaDanmuReply(id: string, reply: Reply): void
  }
}

let serial = 0
const pending = new Map<string, (reply: Reply) => void>()
window.pandaDanmuReply = (id, reply) => pending.get(id)?.(reply)

// Segment downloads must run concurrently, independently of the synchronous TVBox script API.
export async function proxyFetch(url: string, options: ProxyFetchOptions): Promise<ProxyFetchResult> {
  const { signal, ...request } = options
  const id = String(++serial)
  let abort: () => void
  const response = new Promise<Reply>((resolve, reject) => {
    abort = () => reject(new DOMException('Cancelled', 'AbortError'))
    if (signal?.aborted) return abort()
    signal?.addEventListener('abort', abort, { once: true })
    pending.set(id, resolve)
    window.pandaJs.requestAsync(id, url, JSON.stringify(request))
  })
  try {
    const { error, base64, ...reply } = await response
    if (error) throw new Error(error)
    const bytes = base64 ? Uint8Array.from(atob(base64), c => c.charCodeAt(0)) : new Uint8Array()
    return { ...reply, bytes }
  } finally {
    signal?.removeEventListener('abort', abort!)
    pending.delete(id)
  }
}
