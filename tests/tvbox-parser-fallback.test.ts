import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { customLines, resolveCustomEpisode } from '../src/shared/custom-catalogue'
import { parseRoute } from '../src/shared/custom-routes'
import { deadline } from '../src/shared/request-deadline'
import { extra } from '../src/copy.extra'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const [source] = parseRoute(JSON.stringify({
  parses: [{ type: 0, url: 'https://parser.example.org/play' }],
  sites: [{ key: 'cms', type: 1, api: 'https://cms.example.org/vod' }],
}), 'cms').sources
const [line] = customLines(source!, {
  vod_id: 'id', vod_play_from: 'qq', vod_play_url: '正片$https://page.example.org/watch/1',
})

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      reject(new DOMException('Request cancelled', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
  })
}

function resolvePages(primaryMs: number, primaryWorks: boolean, fallbackMs: number, fallbackWorks: boolean, hedge = true, sourceType: 1 | 3 = 1) {
  const bounds = deadline(undefined, 12_000)
  const calls: string[] = []
  const cancelled: string[] = []
  const started = Date.now()
  const target = sourceType === 3 ? { ...source!, custom: { ...source!.custom, type: 3 as const } } : source!
  const task = resolveCustomEpisode(target, line!.episodes[0]!, async () => {
    throw Error('No JSON parser is configured')
  }, bounds.signal, {
    sniffFallbackDelayMs: hedge ? 3000 : undefined,
    run: async () => {
      if (sourceType !== 3) throw Error('No JAR operation is expected')
      return { url: new URL(source!.api), text: JSON.stringify({ url: 'https://page.example.org/watch/1', parse: 1 }) }
    },
    sniff: async (url, _headers, signal) => {
      calls.push(url.hostname)
      const primary = url.hostname === 'parser.example.org'
      try { await wait(primary ? primaryMs : fallbackMs, signal) }
      catch (error) { cancelled.push(url.hostname); throw error }
      if (!(primary ? primaryWorks : fallbackWorks)) throw Error('The webpage contains no playable media')
      return { url, text: JSON.stringify({ url: 'https://media.example.org/clip.mp4', type: 'mp4',
        header: { 'X-Media-Page': url.hostname } }) }
    },
  }).then(media => ({ media, elapsed: Date.now() - started })).finally(() => bounds.dispose())
  return { task, calls, cancelled, bounds }
}

test('a timed-out parser cannot consume the whole candidate budget before a playable original page is tried', async () => {
  const result = resolvePages(13_000, false, 1000, true)
  const verified = expect(result.task).resolves.toMatchObject({
    media: { url: 'https://media.example.org/clip.mp4', headers: { 'x-media-page': 'page.example.org' } },
  })
  await vi.advanceTimersByTimeAsync(12_000)
  await verified
  expect((await result.task).elapsed).toBeLessThan(12_000)
  expect(result.calls).toEqual(['parser.example.org', 'page.example.org'])
  expect(result.cancelled).toEqual(['parser.example.org'])
  expect(vi.getTimerCount()).toBe(0)
})

test('a quick preferred parser avoids starting an unnecessary original-page request', async () => {
  const result = resolvePages(1000, true, 1000, true)
  const verified = expect(result.task).resolves.toMatchObject({ media: { headers: { 'x-media-page': 'parser.example.org' } } })
  await vi.advanceTimersByTimeAsync(12_000)
  await verified
  expect(result.calls).toEqual(['parser.example.org'])
  expect(result.cancelled).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

test('a failed preferred parser starts the original-page request immediately', async () => {
  const result = resolvePages(1000, false, 1000, true)
  const verified = expect(result.task).resolves.toMatchObject({ media: { format: 'mp4' } })
  await vi.advanceTimersByTimeAsync(2500)
  await verified
  expect((await result.task).elapsed).toBeLessThan(3000)
  expect(result.calls).toEqual(['parser.example.org', 'page.example.org'])
  expect(vi.getTimerCount()).toBe(0)
})

test('a slower working preferred parser remains available when the original-page request fails', async () => {
  const result = resolvePages(8000, true, 1000, false)
  const verified = expect(result.task).resolves.toMatchObject({ media: { headers: { 'x-media-page': 'parser.example.org' } } })
  await vi.advanceTimersByTimeAsync(12_000)
  await verified
  expect(result.cancelled).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

test('leaving playback cancels the active parser without starting a delayed fallback', async () => {
  const result = resolvePages(13_000, true, 1000, true)
  const verified = expect(result.task).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(500)
  result.bounds.dispose()
  await vi.advanceTimersByTimeAsync(12_000)
  await verified
  expect(result.calls).toEqual(['parser.example.org'])
  expect(result.cancelled).toEqual(['parser.example.org'])
  expect(vi.getTimerCount()).toBe(0)
})

test('two unusable pages remain bounded by the existing playback candidate deadline', async () => {
  const result = resolvePages(13_000, false, 13_000, false)
  const verified = expect(result.task).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(12_000)
  await verified
  expect(result.cancelled).toEqual(['parser.example.org', 'page.example.org'])
  expect(vi.getTimerCount()).toBe(0)
})

test('two failed parser pages keep the localized unavailable message for JavaScript sources', async () => {
  const result = resolvePages(1000, false, 1000, false, true, 3)
  const verified = expect(result.task).rejects.toThrow(extra.sourceUnavailable)
  await Promise.all([vi.advanceTimersByTimeAsync(3000), verified])
  expect(result.calls).toEqual(['parser.example.org', 'page.example.org'])
  expect(vi.getTimerCount()).toBe(0)
})

test('hosts without overlapping webpage parsing keep their existing sequential fallback', async () => {
  const result = resolvePages(7000, false, 1000, true, false)
  const verified = expect(result.task).resolves.toMatchObject({ media: { format: 'mp4' } })
  await vi.advanceTimersByTimeAsync(3000)
  expect(result.calls).toEqual(['parser.example.org'])
  await vi.advanceTimersByTimeAsync(9000)
  await verified
  expect(result.calls).toEqual(['parser.example.org', 'page.example.org'])
  expect(result.cancelled).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})
