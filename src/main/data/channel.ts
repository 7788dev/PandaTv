import type { ChannelQuery, ChannelSort, MediaItem, MediaType } from '../../contract/types'
import { PAGE_SIZE } from '../../contract/constants'
import { toBase64Url } from '../../shared/hash'
import { DataError } from './errors'
import { normalize, positive, requiredArray, type Row } from './normalize'
import { LANES, matchesRegion, matchesYear, yearSpan } from './taxonomy'

export { PAGE_SIZE }
const MAX_OFFSET = 10000

export const CHANNEL_FALLBACK_COLLECTIONS: Record<MediaType, Record<ChannelSort, string[]>> = {
  movie: { hot: ['movie_hot_gaia', 'movie_latest'], new: ['movie_latest', 'movie_hot_gaia'], score: ['movie_hot_gaia', 'movie_latest'] },
  tv: { hot: ['tv_hot'], new: ['tv_hot'], score: ['tv_hot'] },
  variety: { hot: ['tv_variety_show'], new: ['tv_variety_show'], score: ['tv_variety_show'] },
  anime: { hot: ['tv_animation'], new: ['tv_animation'], score: ['tv_animation'] },
  doc: { hot: ['tv_documentary'], new: ['tv_documentary'], score: ['tv_documentary'] },
}

export function fallbackItems(rows: MediaItem[], sort: ChannelSort) {
  const items = [...new Map(rows.map(item => [item.id, item])).values()]
  if (sort === 'score') items.sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
  if (sort === 'new') items.sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
  return items
}

interface Cursor { fingerprint: string; offsets: number[]; done: boolean[] }

export function channelCursor(type: MediaType, query: ChannelQuery, cursor?: string): Cursor {
  const lanes = LANES[type]
  if (!Array.isArray(lanes) || !['hot', 'new', 'score'].includes(query?.sort)) {
    throw new DataError('INVALID_INPUT', 'Invalid channel query')
  }
  for (const value of [query.genre, query.region, query.year]) {
    if (value !== undefined && (typeof value !== 'string' || value.length > 40 || /[,，\s]/.test(value))) {
      throw new DataError('INVALID_INPUT', 'Invalid channel filter')
    }
  }
  if (query.year && !yearSpan(query.year)) throw new DataError('INVALID_INPUT', 'Invalid year filter')
  const fingerprint = JSON.stringify([type, query.sort, query.genre ?? '', query.region ?? '', query.year ?? ''])
  if (!cursor) return { fingerprint, offsets: lanes.map(() => 0), done: lanes.map(() => false) }
  try {
    if (cursor.length > 2000) throw new Error()
    const binary = atob(cursor.replace(/-/g, '+').replace(/_/g, '/'))
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
    const decoded = JSON.parse(new TextDecoder().decode(bytes)) as Cursor
    const { offsets, done } = decoded
    if (decoded.fingerprint !== fingerprint || !Array.isArray(offsets) || !Array.isArray(done) ||
        offsets.length !== lanes.length || done.length !== lanes.length || !done.every(x => typeof x === 'boolean') ||
        !offsets.every(n => Number.isInteger(n) && n >= 0 && n <= MAX_OFFSET)) throw new Error()
    return { fingerprint, offsets, done }
  } catch { throw new DataError('INVALID_INPUT', 'Invalid or outdated channel cursor') }
}

export function nextChannelCursor(state: Cursor) {
  return state.done.every(Boolean) ? null : toBase64Url(JSON.stringify(state))
}

export function channelRows(type: MediaType, query: ChannelQuery, state: Cursor, index: number, response: Row) {
  const rows = requiredArray(response, 'items')
  const total = positive(response.total)
  const count = positive(response.count)
  const next = state.offsets[index] + (count && Number.isSafeInteger(count) ? count : PAGE_SIZE)
  // A completed lane still travels in the cursor while the other lanes have results.
  state.offsets[index] = Math.min(next, MAX_OFFSET)
  state.done[index] = !rows.length || total === undefined || next >= total || next > MAX_OFFSET
  const lane = LANES[type][index]
  return rows.flatMap(value => normalize(value, lane.kind) ?? []).filter(value => {
    // A documentary film belongs to both its format channel and its thematic channel.
    const item = value.item
    if (type === 'movie' ? value.kind !== 'movie' : item.type !== type) return false
    return matchesYear(item.year, query.year) && matchesRegion(item.region, query.region)
  })
}
