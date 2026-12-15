import { MAX_SEGMENTS_PER_EPISODE } from './types'

/** Half-open interval on the video's clock. Omit it to fetch the whole episode. */
export interface DanmuRange {
  startMs: number
  endMs: number
}

export function segmentIndices(count: number, spanMs: number, range?: DanmuRange, limit = MAX_SEGMENTS_PER_EPISODE): number[] {
  const start = range ? Math.max(0, Math.floor(range.startMs / spanMs)) : 0
  const end = Math.min(count, start + limit, range ? Math.ceil(range.endMs / spanMs) : Infinity)
  return Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i)
}
