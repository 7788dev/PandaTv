import wasmUrl from '@jitl/quickjs-wasmfile-release-asyncify/wasm?url'
import RELEASE_ASYNC from '@jitl/quickjs-wasmfile-release-asyncify'
import { newQuickJSAsyncWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core'
import { JsSpiders } from '../shared/js-spiders'
import type { CustomSource, RouteRead } from '../shared/custom-routes'
import type { SpiderCall } from '../shared/local-spiders'

interface NativeBridge {
  request(url: string, options: string): string
  complete(id: string, text: string, error: string): void
  ready(): void
}
declare global {
  interface Window {
    pandaJs: NativeBridge
    pandaJsRun(id: string, source: CustomSource, call: SpiderCall): void
    pandaJsCancel(id: string): void
  }
}

const read: RouteRead = async (url, options) => {
  const result = JSON.parse(window.pandaJs.request(url.href, JSON.stringify({ ...options, signal: undefined }))) as {
    text: string; url: string; status: number; headers: Record<string, string>; error?: string
  }
  if (result.error) throw new Error(result.error)
  return { ...result, url: new URL(result.url) }
}
const engine = new JsSpiders(read, async () => {
  const module = await newQuickJSAsyncWASMModuleFromVariant(newVariant(RELEASE_ASYNC, { wasmLocation: wasmUrl }))
  return module.newContext()
})
const calls = new Map<string, AbortController>()
window.pandaJsRun = (id, source, call) => {
  const controller = new AbortController()
  calls.set(id, controller)
  void engine.run(source, call, controller.signal).then(result => window.pandaJs.complete(id, result.text, ''),
    error => window.pandaJs.complete(id, '', error instanceof Error ? error.message : String(error))).finally(() => calls.delete(id))
}
window.pandaJsCancel = id => calls.get(id)?.abort()
window.pandaJs.ready()
