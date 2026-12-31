import { transferUpdate, type OpenUpdate } from '../shared/update-transfer'
import { extra } from '../copy.extra'
import { localRequest } from './cancellation'
import { createMediaProxy, storageRead, storageWrite, type NativeHostConfig } from './native-bridge'
import type { MobileUpdateAsset } from './updates'
import type { UpdateDownloadProgress } from '../shared/api'

export function ipaCache(cfg: NativeHostConfig, asset: MobileUpdateAsset, request: typeof fetch) {
  const url = `${cfg.origin}/__panda/update/ipa?name=${asset.name}&sha=${asset.sha256}&size=${asset.size}`
  const action = (operation: string, offset = 0, bytes?: Uint8Array) => localRequest(async signal => {
    const res = await request(`${url}&op=${operation}&offset=${offset}`, {
      method: 'POST', headers: { 'X-Panda-Token': cfg.token, 'Content-Type': 'application/octet-stream' },
      body: bytes ? new Uint8Array(bytes) : undefined, signal,
    })
    if (!res.ok) throw new Error(extra.updateDownloadFailed)
    return operation === 'size' ? Number(await res.text()) : res.status
  }, undefined, operation === 'verify' ? 60_000 : 15_000)
  return {
    size: () => action('size'),
    append: async (bytes: Uint8Array, offset: number) => {
      for (let start = 0; start < bytes.length; start += 512 * 1024) {
        await action('append', offset + start, bytes.subarray(start, start + 512 * 1024))
      }
    },
    reset: async () => { await action('reset') },
    verify: async () => (await action('verify')) === 200,
    lastRoute: async () => Number((await storageRead('update-route')) ?? -1),
    rememberRoute: (route: number) => storageWrite('update-route', String(route)),
    share: async () => { await action('share') },
  }
}

export async function downloadIpa(
  cfg: NativeHostConfig, asset: MobileUpdateAsset, request: typeof fetch,
  signal: AbortSignal, report: (progress: UpdateDownloadProgress) => void, route?: number,
) {
  const proxy = createMediaProxy('', {})
  const open: OpenUpdate = async (url, range, signal) => {
    const response = await request(proxy(url) + '&update=1', {
      headers: range ? { Range: range } : {}, signal, cache: 'no-store',
    })
    if (!response.body) throw new Error(extra.updateDownloadFailed)
    const reader = response.body.getReader()
    const length = response.headers.get('Content-Length')
    return {
      status: response.status,
      range: response.headers.get('Content-Range') ?? undefined,
      length: length === null ? undefined : Number(length),
      stream: (async function * () {
        while (true) {
          const next = await reader.read()
          if (next.done) return
          yield next.value
        }
      })(),
      close: () => { void reader.cancel().catch(() => {}) },
    }
  }
  await transferUpdate(asset, open, ipaCache(cfg, asset, request), signal, report, route)
}
