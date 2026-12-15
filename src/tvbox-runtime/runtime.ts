import type { CustomSource } from '../shared/custom-routes'
import type { SpiderCall } from '../shared/local-spiders'
import type { DanmuFetchRequest } from '../main/danmu/types'
import type { DanmuRange } from '../main/danmu/segments'

interface NativeBridge {
  request(url: string, options: string): string
  requestAsync(id: string, url: string, options: string): void
  complete(id: string, text: string, error: string): void
  ready(): void
}
declare global {
  interface Window {
    pandaJs: NativeBridge
    pandaJsRun(id: string, source: CustomSource, call: SpiderCall): void
    pandaJsCancel(id: string): void
    pandaDanmuRun(id: string, request: DanmuFetchRequest & { range?: DanmuRange }): void
    pandaDanmuWarmup(id: string): void
  }
}

const calls = new Map<string, AbortController>()
async function run(id: string, task: (signal: AbortSignal) => Promise<string>) {
  const controller = new AbortController()
  calls.set(id, controller)
  try {
    const text = await task(controller.signal)
    if (!controller.signal.aborted) window.pandaJs.complete(id, text, '')
  } catch (error) {
    window.pandaJs.complete(id, '', error instanceof Error ? error.message : String(error))
  } finally {
    calls.delete(id)
  }
}
// The optional JS engine needs WebAssembly and newer syntax than the danmu providers.
window.pandaJsRun = (id, source, call) => run(id, async signal => {
  const { engine } = await import('./js-spider')
  if (signal.aborted) return ''
  return (await engine.run(source, call, signal)).text
})
let danmu: import('../main/danmu/service').DanmuService | undefined
window.pandaDanmuRun = (id, request) => run(id, async signal => {
  const { DanmuService } = await import('../main/danmu/service')
  if (signal.aborted) return ''
  danmu ??= new DanmuService()
  const { range, ...query } = request
  return JSON.stringify(await danmu.fetch({ ...query, requestKey: id }, range))
})
window.pandaDanmuWarmup = id => run(id, async signal => {
  const { DanmuService } = await import('../main/danmu/service')
  if (signal.aborted) return ''
  danmu ??= new DanmuService()
  return 'ready'
})
window.pandaJsCancel = id => {
  calls.get(id)?.abort()
  danmu?.cancel(id)
}
window.pandaJs.ready()
