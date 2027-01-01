import type { MediaItem } from '../../contract/types'
import { t } from '../../contract/copy'
import { extra } from '../../copy.extra'
import type { PersonInfo, SearchResults } from '../../shared/api'
import { DataError } from './errors'
import { normalize, positive, requiredArray, row, text, type Normalized, type Row } from './normalize'

// Keep the original billing only for this query. The card's short cast is not a full detail cast.
export type SearchRows = { values: Normalized[]; cards?: unknown[]; warning?: unknown; people?: PersonInfo[] }

/** The search box owns one cancellable read. Direct API calls and full searches run independently. */
export class SuggestionRequest {
  private current?: { key: string; controller: AbortController }

  async run(key: string | undefined, read: (signal?: AbortSignal) => Promise<MediaItem[]>) {
    if (key === undefined) return read()
    this.cancel()
    const controller = new AbortController()
    this.current = { key, controller }
    try { return await read(controller.signal) }
    finally { if (this.current?.controller === controller) this.current = undefined }
  }

  cancel(key?: string) {
    if (!this.current || (key !== undefined && this.current.key !== key)) return
    this.current.controller.abort()
    this.current = undefined
  }
}

export class MissingSearchPage extends DataError {
  constructor(readonly total: number) {
    super('INVALID_RESPONSE', 'Missing search page', true)
  }
}

/** Validate before caching. An advertised page can be empty while results are being populated. */
export function searchPageResponse(value: unknown, start: number): Row {
  const page = row(value)
  const items = requiredArray(page, 'items')
  if (text(page.banned)) throw new DataError('UPSTREAM', 'Search query was rejected')
  const total = positive(page.total) ?? 0
  if (!items.length && total > start) throw new MissingSearchPage(total)
  return page
}

/** Only the primary page can trigger a fallback. Keep usable pages in relevance order. */
export async function searchPages(count: number, read: (start: number) => Promise<Row>, maxPages: number): Promise<SearchRows> {
  const pages: Row[] = []
  let warning: unknown
  let total: number
  try {
    const first = await read(0)
    pages.push(first)
    total = positive(first.total) ?? 0
  } catch (error) {
    // A missing first page still tells us which later pages can be displayed.
    if (!(error instanceof MissingSearchPage)) throw error
    warning = error
    total = error.total
  }
  if (maxPages > 1 && total > count) {
    const offsets = Array.from({ length: Math.max(0, maxPages - 1) }, (_, index) => (index + 1) * count)
      .filter(start => start < total)
    const replies = await Promise.allSettled(offsets.map(start => read(start)))
    for (const reply of replies) {
      if (reply.status === 'fulfilled') pages.push(reply.value)
      else warning ??= reply.reason
    }
  }
  const cards = pages.flatMap(page => requiredArray(page, 'items'))
  return { values: cards.flatMap(value => normalize(value) ?? []), cards, warning }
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
