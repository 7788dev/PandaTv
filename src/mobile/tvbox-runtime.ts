import wasmUrl from '@jitl/quickjs-wasmfile-release-asyncify/wasm?url'
import { newQuickJSAsyncWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core'
import RELEASE_ASYNC from '@jitl/quickjs-wasmfile-release-asyncify'
import { JsSpiders } from '../shared/js-spiders'
import { CombinedSpiders, RemoteSpiders } from '../shared/remote-spiders'
import { parseTvBoxService } from '../shared/tvbox-service'
import { readRoute } from './custom-routes'
import { loadNativeConfig, proxyFetch } from './native-bridge'

export function mobileSpiders(serviceAddress: () => Promise<string | undefined>) {
  const js = new JsSpiders(readRoute, async () => {
    const module = await newQuickJSAsyncWASMModuleFromVariant(newVariant(RELEASE_ASYNC, { wasmLocation: wasmUrl }))
    return module.newContext()
  })
  const native = new RemoteSpiders(async () => {
    const config = await loadNativeConfig()
    if (config.platform === 'android' && config.token) {
      return { origin: config.origin, request: async (operation, payload, signal) => {
        const response = await fetch(config.origin + '/__panda/spider/' + operation, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Panda-Token': config.token },
          body: JSON.stringify(payload), signal: signal ?? AbortSignal.timeout(30_000),
        })
        const result = await response.json() as Record<string, unknown>
        if (!response.ok || result.error) throw new Error(typeof result.error === 'string' ? result.error : 'TVBox 原生插件运行失败')
        return result
      } }
    }
    const address = await serviceAddress()
    if (!address) throw new Error('此线路使用 Android JAR，请先在线路设置连接电视的 TVBox 插件服务')
    const { origin, token } = parseTvBoxService(address)
    return { origin, request: async (operation, payload, signal) => {
      const response = await proxyFetch(origin + '/api/spider/' + operation, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Panda-Pairing': token },
        body: JSON.stringify(payload), signal, timeoutMs: 30_000, publicOnly: false, followRedirects: false,
      })
      const result = JSON.parse(response.text) as Record<string, unknown>
      if (response.status < 200 || response.status >= 300 || result.ok === false || result.error) throw new Error(typeof result.error === 'string' ? result.error : 'TVBox 插件服务连接失败')
      return result
    } }
  })
  return new CombinedSpiders(js, native)
}
