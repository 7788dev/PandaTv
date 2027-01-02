import { transferUpdate, type OpenUpdate } from '../shared/update-transfer'
import { extra } from '../copy.extra'
import { consume } from './cancellation'
import { bridgeRequest, createMediaProxy, storageRead, storageWrite, type NativeHostConfig } from './native-bridge'
import type { MobileUpdateAsset } from './updates'
import type { UpdateDownloadProgress } from '../shared/api'

export function ipaCache(cfg: NativeHostConfig, asset: MobileUpdateAsset, request: typeof fetch, parent?: AbortSignal) {
  const url = `${cfg.origin}/__panda/update/ipa?name=${asset.name}&sha=${asset.sha256}&size=${asset.size}`
  const action = (operation: 'size' | 'append' | 'reset' | 'verify' | 'share', offset = 0, bytes?: Uint8Array) => {
    const timeout = operation === 'verify' || operation === 'share' ? 30_000 : undefined
    return bridgeRequest(async signal => {
      const res = await request(`${url}&op=${operation}&offset=${offset}`, {
        method: 'POST', headers: { 'X-Panda-Token': cfg.token, 'Content-Type': 'application/octet-stream' },
        body: bytes ? new Uint8Array(bytes) : undefined, signal,
      })
      if (!res.ok) throw new Error(extra.updateDownloadFailed)
      return operation === 'size' ? res.text() : res.status
    }, parent, timeout)
  }
  return {
    size: async () => Number(await action('size')),
    append: async (bytes: Uint8Array, offset: number) => {
      for (let start = 0; start < bytes.length; start += 512 * 1024) {
        await action('append', offset + start, bytes.subarray(start, start + 512 * 1024))
      }
    },
    reset: async () => { await action('reset') },
    verify: async () => await action('verify') === 200,
    lastRoute: async () => Number((await consume(storageRead('update-route'), parent)) ?? -1),
    rememberRoute: (route: number) => consume(storageWrite('update-route', String(route)), parent),
    share: async () => { await action('share') },
  }
}

export async function downloadIpa(
  cfg: NativeHostConfig, asset: MobileUpdateAsset, request: typeof fetch,
  signal: AbortSignal, report: (progress: UpdateDownloadProgress) => void, route?: number,
) {
  const proxy = createMediaProxy('', {})
  const open: OpenUpdate = async (url, range, signal) => {
    const response = await consume(request(proxy(url) + '&update=1', {
      headers: range ? { Range: range } : {}, signal, cache: 'no-store',
    }), signal)
    if (!response.body) throw new Error(extra.updateDownloadFailed)
    const reader = response.body.getReader()
    const length = response.headers.get('Content-Length')
    return {
      status: response.status,
      range: response.headers.get('Content-Range') ?? undefined,
      length: length === null ? undefined : Number(length),
      stream: (async function * () {
        while (true) {
          const next = await consume(reader.read(), signal)
          if (next.done) return
          yield next.value
        }
      })(),
      close: () => { void reader.cancel().catch(() => {}) },
    }
  }
  await transferUpdate(asset, open, ipaCache(cfg, asset, request, signal), signal, report, route)
}
