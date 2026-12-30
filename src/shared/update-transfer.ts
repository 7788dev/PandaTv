import type { UpdateDownloadProgress } from './api'
import { DOWNLOAD_PREFIXES } from './update-manifest'

export interface UpdateResponse {
  status: number
  length?: number
  range?: string
  stream: AsyncIterable<Uint8Array>
  close(): void
}
export type OpenUpdate = (url: string, range: string | undefined, signal: AbortSignal) => Promise<UpdateResponse>
export interface PartialUpdate {
  size(): Promise<number>
  append(data: Uint8Array, offset: number): Promise<void>
  reset(): Promise<void>
  verify(): Promise<boolean>
  lastRoute?(): Promise<number>
  rememberRoute?(index: number): Promise<void>
}

const sampleSize = 128 * 1024
const cooldown = new Map<number, number>()

function validate(response: UpdateResponse, offset: number, end: number, total: number) {
  const partial = response.status === 206
  if (partial ? response.range !== `bytes ${offset}-${end}/${total}` : response.status !== 200) throw new Error('更新响应无效')
  const expected = partial ? end - offset + 1 : total
  if (response.length !== undefined && response.length !== expected) throw new Error('更新包大小异常')
}

function deadline(parent: AbortSignal, ms: number) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (parent.aborted) abort()
  else parent.addEventListener('abort', abort, { once: true })
  let timer = setTimeout(abort, ms)
  return {
    signal: controller.signal,
    refresh(delay = ms) { clearTimeout(timer); timer = setTimeout(abort, delay) },
    close() { clearTimeout(timer); parent.removeEventListener('abort', abort); abort() },
  }
}

type Asset = { url: string; size: number }
type Sample = { route: number; rate: number; partial: boolean }

// Race small GETs, including the handshake. Never wait for a dead peer once a
// full sample has arrived, and never buffer a full response from a Range-less proxy.
async function probe(asset: Asset, routes: number[], open: OpenUpdate, signal: AbortSignal, resume: boolean) {
  const result: { best?: Sample } = {}
  for (let start = 0; start < routes.length && !signal.aborted; start += 3) {
    const batch = deadline(signal, 2400)
    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    batch.signal.addEventListener('abort', finish)
    const jobs = routes.slice(start, start + 3).map(async route => {
      const before = Date.now()
      let response: UpdateResponse | undefined
      try {
        response = await open(DOWNLOAD_PREFIXES[route]! + asset.url, `bytes=0-${sampleSize - 1}`, batch.signal)
        validate(response, 0, sampleSize - 1, asset.size)
        let size = 0
        for await (const chunk of response.stream) {
          size += chunk.byteLength
          if (size < sampleSize) continue
          if (batch.signal.aborted) break
          const partial = response.status === 206
          const rate = sampleSize * 1000 / Math.max(1, Date.now() - before)
          const best = result.best
          if (!best || (resume && partial !== best.partial ? partial : rate > best.rate)) result.best = { route, rate, partial }
          if (!resume || partial) finish()
          break
        }
      } catch {
        if (!batch.signal.aborted) cooldown.set(route, Date.now() + 60000)
      } finally { response?.close() }
    })
    await Promise.race([done, Promise.all(jobs)])
    batch.signal.removeEventListener('abort', finish)
    batch.close()
    const winner = result.best
    if (winner && winner.rate >= 256 * 1024 && (!resume || winner.partial)) break
  }
  return result.best
}

async function* downloadChunks(
  asset: Asset, route: number, offset: number, open: OpenUpdate, signal: AbortSignal, handoff = false,
) {
  const attempt = deadline(signal, handoff ? 2400 : 8500)
  let response: UpdateResponse | undefined
  try {
    response = await open(DOWNLOAD_PREFIXES[route]! + asset.url, offset ? `bytes=${offset}-` : undefined, attempt.signal)
    validate(response, offset, asset.size - 1, asset.size)
    if (handoff && response.status !== 206) return
    // If Range is ignored, consume the prefix without overwriting the saved bytes.
    let skip = response.status === 200 ? offset : 0
    let remaining = asset.size - offset
    for await (const chunk of response.stream) {
      if (attempt.signal.aborted) throw new Error('下载中断')
      const data = chunk.subarray(skip)
      skip = Math.max(0, skip - chunk.length)
      remaining -= data.length
      if (remaining < 0) throw new Error('更新包超出预期大小')
      attempt.refresh(8500)
      if (data.length) yield data
    }
  } finally {
    response?.close()
    attempt.close()
  }
}

export async function transferUpdate(
  asset: Asset, open: OpenUpdate, file: PartialUpdate, signal: AbortSignal,
  report: (value: UpdateDownloadProgress) => void, preferred = -1,
) {
  const total = asset.size
  let transferred = await file.size()
  if (transferred >= total) {
    if (transferred === total && await file.verify()) return
    await file.reset()
    transferred = 0
  }
  const routes = DOWNLOAD_PREFIXES.map((_, i) => i)
  const automatic = !routes.includes(preferred)
  const sample = automatic && total > sampleSize * 2
  const moveFirst = (route: number) => {
    const index = routes.indexOf(route)
    if (index > 0) routes.unshift(...routes.splice(index, 1))
  }
  if (sample) {
    const recent = await file.lastRoute?.().catch(() => -1)
    const now = Date.now()
    const rank = (i: number) => {
      if ((cooldown.get(i) ?? 0) > now) return 3
      if (recent === i) return 0
      return [0, 3, 5].includes(i) ? 1 : 2
    }
    routes.sort((a, b) => rank(a) - rank(b))
    report({ transferred, total, phase: 'probing' })
    const fastest = await probe(asset, routes, open, signal, transferred > 0)
    if (fastest) moveFirst(fastest.route)
  } else moveFirst(preferred)

  const originalOrder = [...routes]
  let fullRetry = false
  let resumed = false
  while (routes.length && !signal.aborted) {
    let route = routes.shift()!
    const offset = fullRetry ? 0 : transferred
    if (offset) resumed = true
    let stream = downloadChunks(asset, route, offset, open, signal)
    let nextProbe = Date.now() + 5000
    let windowStart = Date.now(), windowBytes = offset, rate = 0, lastReport = 0
    try {
      let next = await stream.next()
      // Keep the saved prefix until a full GET actually supplies replacement data.
      if (fullRetry && transferred && !next.done && !signal.aborted) {
        await file.reset()
        transferred = 0
      }
      while (!next.done && !signal.aborted) {
        const data = next.value
        await file.append(data, transferred)
        transferred += data.length
        const now = Date.now()
        if (now - windowStart >= 800) {
          rate = Math.round((transferred - windowBytes) * 1000 / (now - windowStart))
          windowStart = now
          windowBytes = transferred
        }
        if (now - lastReport >= 160 || transferred === total) {
          report({ transferred, total, route, phase: 'downloading', bytesPerSecond: rate })
          lastReport = now
        }
        if (sample && !fullRetry && routes.length && now >= nextProbe && rate < 128 * 1024 && total - transferred > sampleSize) {
          nextProbe = now + 15000
          const alternative = await probe(asset, routes, open, signal, true)
          if (!signal.aborted && alternative?.partial && alternative.rate > Math.max(rate * 2, 64 * 1024)) {
            // A fast sample at byte zero does not guarantee a working resume.
            const replacement = downloadChunks(asset, alternative.route, transferred, open, signal, true)
            const first = await replacement.next().catch(() => undefined)
            routes.splice(routes.indexOf(alternative.route), 1)
            if (first && !first.done) {
              const previous = stream
              stream = replacement
              next = first
              resumed = true
              cooldown.set(route, Date.now() + 60000)
              route = alternative.route
              await previous.return()
              report({ transferred, total, phase: 'switching' })
              windowStart = Date.now()
              windowBytes = transferred
              rate = 0
              lastReport = 0
              continue
            }
            cooldown.set(alternative.route, Date.now() + 60000)
          }
        }
        next = await stream.next()
      }
    } catch {
      // A short body can still supply a useful prefix. Re-read the committed
      // length in case the last write failed after only part of the chunk.
      transferred = await file.size()
    } finally {
      await stream.return()
    }
    if (signal.aborted) break
    if (transferred === total) {
      report({ transferred, total, route, phase: 'verifying' })
      if (await file.verify()) {
        if (total > sampleSize * 2) await file.rememberRoute?.(route).catch(() => {})
        cooldown.delete(route)
        return
      }
      await file.reset()
      transferred = 0
    }
    cooldown.set(route, Date.now() + 60000)
    if (!routes.length && !fullRetry && (transferred || resumed)) {
      fullRetry = true
      routes.push(...originalOrder)
    }
    if (routes.length) report({ transferred, total, phase: 'switching' })
  }
  throw new Error('安装包下载或校验失败')
}
