import wasmUrl from '@jitl/quickjs-wasmfile-release-sync/wasm?url'
import RELEASE_SYNC from '@jitl/quickjs-wasmfile-release-sync'
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core'
import { JsSpiders, type SyncRouteRead } from '../shared/js-spiders'

const read: SyncRouteRead = (url, options) => {
  if (options?.signal?.aborted) throw new Error('TVBox 请求已取消')
  const result = JSON.parse(window.pandaJs.request(url.href, JSON.stringify({ ...options, signal: undefined }))) as {
    text: string; url: string; status: number; headers: Record<string, string>; error?: string
  }
  if (result.error) throw new Error(result.error)
  return { ...result, url: new URL(result.url) }
}

export const engine = new JsSpiders(async (url, options) => read(url, options), async () => {
  const module = await newQuickJSWASMModuleFromVariant(newVariant(RELEASE_SYNC, { wasmLocation: wasmUrl }))
  return module.newContext()
}, {}, read)
