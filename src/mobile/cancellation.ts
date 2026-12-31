export { deadline } from '../shared/request-deadline'

export function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
}

export function consume<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return task
  return new Promise((resolve, reject) => {
    const clear = () => signal.removeEventListener('abort', abort)
    const abort = () => { clear(); reject(signal.reason ?? new DOMException('Aborted', 'AbortError')) }
    signal.addEventListener('abort', abort, { once: true })
    task.then(value => { clear(); resolve(value) }, error => { clear(); reject(error) })
    if (signal.aborted) abort()
  })
}
