import { deadline } from '../shared/request-deadline'
export { deadline }

// Keep the deadline active through body consumption even on WebViews whose
// fetch implementation only handles cancellation before the headers arrive.
export async function localRequest<T>(request: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal, ms = 15_000): Promise<T> {
  checkAbort(parent)
  const budget = deadline(parent, ms)
  try { return await consume(request(budget.signal), budget.signal) }
  finally { budget.dispose() }
}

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
