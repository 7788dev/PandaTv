import type { MediaItem } from '../../contract/types'
import { t } from '../../contract/copy'
import { extra } from '../../copy.extra'
import type { SearchResults } from '../../shared/api'
import { DataError } from './errors'
import { normalize, positive, requiredArray, type Normalized, type Row } from './normalize'

export type SearchRows = { values: Normalized[]; warning?: unknown }

/** Only the primary page can trigger a fallback. Keep usable pages in relevance order. */
export async function searchPages(first: Row, count: number, readMore?: (start: number) => Promise<Row>): Promise<SearchRows> {
  const pages = [first]
  const total = positive(first.total) ?? 0
  let warning: unknown
  if (readMore && total > count) {
    const offsets = [count, count * 2, count * 3].filter(start => start < total)
    const replies = await Promise.allSettled(offsets.map(start => readMore(start)))
    for (const reply of replies) {
      if (reply.status === 'fulfilled') pages.push(reply.value)
      else warning ??= reply.reason
    }
  }
  const values = pages.flatMap(page => requiredArray(page, 'items')).flatMap(value => normalize(value) ?? [])
  return { values, warning }
}

export function uniqueTitles(values: Normalized[]): Normalized[] {
  const seen = new Set<string>()
  return values.filter(({ item }) => {
    if (seen.has(item.id)) return false
    seen.add(item.id)
    return true
  })
}

export function searchResponse(items: MediaItem[], problem?: unknown): SearchResults {
  if (problem === undefined) return { items }
  const code = problem instanceof DataError ? problem.code : 'UPSTREAM'
  const message = code === 'NETWORK' ? t.state.offline : code === 'RATE_LIMITED' ? extra.rateLimited
    : code === 'TIMEOUT' ? extra.timeout : extra.unavailable
  if (!items.length) throw new DataError(code, message, true)
  return { items, warning: { code, message } }
}
