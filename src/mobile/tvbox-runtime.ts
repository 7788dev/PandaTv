import wasmUrl from '@jitl/quickjs-wasmfile-release-asyncify/wasm?url'
import { newQuickJSAsyncWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core'
import RELEASE_ASYNC from '@jitl/quickjs-wasmfile-release-asyncify'
import { JsSpiders } from '../shared/js-spiders'
import { CombinedSpiders, RemoteSpiders, type SpiderEndpoint } from '../shared/remote-spiders'
import { deadline } from '../shared/request-deadline'
import { readRoute } from './custom-routes'
import { loadNativeConfig, type NativeHostConfig } from './native-bridge'
import { readTvBoxPage } from './tvbox-page'

function nativeEndpoint(config: NativeHostConfig): SpiderEndpoint {
  return { origin: config.origin, request: async (operation, payload, signal) => {
    const bounds = deadline(signal, 30_000)
    try {
      const response = await fetch(config.origin + '/__panda/spider/' + operation, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Panda-Token': config.token },
        body: JSON.stringify(payload), signal: bounds.signal,
      })
      const result = await response.json() as Record<string, unknown>
      if (!response.ok || result.error) throw new Error(typeof result.error === 'string' ? result.error : 'TVBox 原生插件运行失败')
      return result
    } finally { bounds.dispose() }
  } }
}

export function mobileSpiders() {
  const js = new JsSpiders(readRoute, async () => {
    const module = await newQuickJSAsyncWASMModuleFromVariant(newVariant(RELEASE_ASYNC, { wasmLocation: wasmUrl }))
    return module.newContext()
  })
  const native = new RemoteSpiders(async () => {
    const config = await loadNativeConfig()
    if (config.platform === 'android' && config.token) return nativeEndpoint(config)
    throw new Error('此站点使用 Android 专用 JAR 插件，仅 Android 手机/平板与 Android TV 支持')
  })
  return new CombinedSpiders(js, native, async (url, headers, signal) => {
    const config = await loadNativeConfig()
    if (config.platform === 'android' && config.token) return native.sniff(url, headers, signal)
    const staticPage = deadline(signal, 3000)
    try { return await readTvBoxPage(url, headers, readRoute, staticPage.signal) }
    catch (error) {
      if (!config.token || signal?.aborted) throw error
      const response = await nativeEndpoint(config).request('sniff', { url: url.href, headers }, signal)
      if (typeof response.text !== 'string') throw error
      return { url, text: response.text }
    } finally { staticPage.dispose() }
  })
}
