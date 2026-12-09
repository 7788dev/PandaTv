import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { newQuickJSAsyncWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core'
import RELEASE_ASYNC from '@jitl/quickjs-wasmfile-release-asyncify'
import { JsSpiders } from '../../shared/js-spiders'
import { CombinedSpiders, RemoteSpiders } from '../../shared/remote-spiders'
import { parseTvBoxService } from '../../shared/tvbox-service'
import { readRoute } from './custom-routes'
import { registerTvBoxMediaOrigin } from './tvbox-media'
import { sniffTvBoxPage } from './tvbox-sniffer'

export function desktopSpiders(serviceAddress: () => Promise<string | undefined>) {
  const js = new JsSpiders(readRoute, async () => {
    const module = await newQuickJSAsyncWASMModuleFromVariant(newVariant(RELEASE_ASYNC, {
      wasmBinary: async () => Uint8Array.from(await readFile(join(__dirname, 'tvbox.wasm'))).buffer,
    }))
    return module.newContext()
  })
  const native = new RemoteSpiders(async () => {
    const address = await serviceAddress()
    if (!address) throw new Error('此线路使用 Android JAR，请先在线路设置连接电视的 TVBox 插件服务')
    const { origin, token } = parseTvBoxService(address)
    registerTvBoxMediaOrigin(origin)
    return { origin, request: async (operation, payload, signal) => {
      const response = await fetch(origin + '/api/spider/' + operation, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Panda-Pairing': token },
        body: JSON.stringify(payload), signal: signal ?? AbortSignal.timeout(30_000), redirect: 'error',
      })
      const result = await response.json() as Record<string, unknown>
      if (!response.ok || result.ok === false || result.error) throw new Error(typeof result.error === 'string' ? result.error : 'TVBox 插件服务连接失败')
      return result
    } }
  })
  return new CombinedSpiders(js, native, sniffTvBoxPage)
}
