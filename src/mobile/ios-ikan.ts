import rule from '../../resources/drpy/ikanpp.js?raw'
import { BUNDLED_DRPY_JS_API } from '../shared/bundled-spiders'
import { apiHeaders, routeUrl } from '../shared/custom-route-address'
import type { CustomSource, RouteRead } from '../shared/custom-routes'
import type { SpiderCall, SpiderResponse } from '../shared/local-spiders'
import { deadline } from '../shared/request-deadline'

const bundledExt = JSON.stringify({ script: rule.replace(/\r\n/g, '\n') })
const limit = 2 * 1024 * 1024

// Even a newer official manifest must use the VM if it changes the packaged code or options.
export function matchesBundledIkan(platform: string, source: CustomSource, call: SpiderCall) {
  const plugin = source.custom.plugin
  return (platform === 'ios' || platform === 'ipados') && source.api === BUNDLED_DRPY_JS_API &&
    plugin?.kind === 'js' && plugin.scope === 'official' && plugin.siteKey === 'ikanpp-official' &&
    plugin.ext === bundledExt && !Object.keys(source.custom.headers).length &&
    (call.action === 'search' || call.action === 'detail' || call.action === 'player')
}

// Each call has its own worker. Dropping a cancelled catalogue must also stop parsing
// and all outstanding reads. Never send the native bridge token to the worker.
export async function runBundledIkan(source: CustomSource, call: SpiderCall, read: RouteRead, signal?: AbortSignal) {
  let worker: Worker
  try { worker = new Worker(new URL('./ios-ikan.worker.ts', import.meta.url)) }
  catch { return undefined }
  const bounds = deadline(signal, 20_000)
  try {
    return await new Promise<SpiderResponse | undefined>((resolve, reject) => {
      const abort = () => reject(new Error('爱看请求超时或已取消'))
      if (bounds.signal.aborted) return abort()
      bounds.signal.addEventListener('abort', abort, { once: true })
      let started = false
      // A WebView that cannot load a worker can still try the original sandbox.
      worker.onerror = () => started ? reject(new Error('爱看规则执行失败')) : resolve(undefined)
      worker.onmessage = async ({ data, ports }) => {
        if (bounds.signal.aborted) return
        const port = ports[0]
        if (!port) {
          if (typeof data.text !== 'string' || data.text.length > limit) return reject(new Error(data.error || '爱看响应无效'))
          return resolve({ text: data.text, url: new URL(source.api) })
        }
        started = true
        try {
          const url = routeUrl(data.url)
          const response = await read(url, { method: data.method === 'POST' ? 'POST' : 'GET',
            headers: apiHeaders(data.headers), body: data.body, signal: bounds.signal })
          if (response.text.length > limit) throw new Error('爱看网络响应超出限制')
          port.postMessage({ code: response.status ?? 200, content: response.text, headers: response.headers ?? {}, url: response.url.href })
        } catch (error) {
          port.postMessage({ error: error instanceof Error ? error.message : String(error) })
        } finally { port.close() }
      }
      worker.postMessage(call)
    })
  } finally {
    worker.terminate()
    bounds.dispose()
  }
}
