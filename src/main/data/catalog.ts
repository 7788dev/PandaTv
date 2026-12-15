import type { MediaItem, MediaType } from '../../contract/types'
import type { LibraryPage } from '../../shared/api'
import { DataError, type DataErrorCode } from './errors'
import { normalize, positive, row, subjectId, text, type Normalized } from './normalize'

export interface CatalogRecord extends Normalized { updatedAt: number }
const types = new Set<MediaType>(['tv', 'movie', 'variety', 'anime', 'doc'])

/** Reapply the network normalizer to saved cards before they reach the UI. */
export function restoreRecord(raw: unknown): CatalogRecord | undefined {
  const record = row(raw)
  const item = row(record.item)
  const updatedAt = positive(record.updatedAt)
  if (!updatedAt || (record.kind !== 'tv' && record.kind !== 'movie')) return
  const restored = normalize({
    id: text(item.id)?.replace(/^db-/, ''), title: item.title, type: record.kind,
    genres: item.genres, pic: { large: item.poster }, photos: item.backdrop ? [item.backdrop] : [],
    year: item.year, rating: { value: item.score }, countries: item.region ? [item.region] : [],
    original_title: item.originalTitle, intro: item.synopsis,
    durations: positive(item.runtime) ? [`${item.runtime}分钟`] : [],
    actors: Array.isArray(item.cast) ? item.cast.map(p => ({ name: row(p).name, character: row(p).role })) : [],
    directors: Array.isArray(item.directors) ? item.directors.map(name => ({ name })) : [],
    episodes_count: record.totalEpisodes, tags: record.tags, aka: record.aliases,
  })
  if (!restored) return
  // Some shows only advertise the subtype on their full record.
  if (types.has(item.type as MediaType)) restored.item.type = item.type as MediaType
  return { ...restored, updatedAt }
}

export function mergeRecord(existing: CatalogRecord | undefined, value: Normalized): CatalogRecord {
  const previous = existing?.item
  const item = {
    ...previous, ...value.item,
    type: existing?.kind === value.kind && value.item.type === value.kind ? existing.item.type : value.item.type,
    genres: value.item.genres.length ? value.item.genres : previous?.genres ?? [],
    poster: value.item.poster ?? previous?.poster ?? null,
    backdrop: value.item.backdrop ?? previous?.backdrop ?? null,
    cast: value.item.cast?.length ? value.item.cast : previous?.cast,
    directors: value.item.directors?.length ? value.item.directors : previous?.directors,
  }
  return { ...existing, ...value, item, updatedAt: Date.now() }
}

export function librarySlice(ids: string[], cursor: string | undefined, size: number) {
  if (!Array.isArray(ids) || ids.length > 10000) throw new DataError('INVALID_INPUT', 'Too many metadata IDs')
  const start = Number(cursor ?? 0)
  if (cursor !== undefined && (!/^\d{1,5}$/.test(cursor) || start % size !== 0 || start >= ids.length)) {
    throw new DataError('INVALID_INPUT', 'Invalid library cursor')
  }
  const chunk = ids.slice(start, start + size).map(id => `db-${subjectId(id)}`)
  return { chunk, next: start + size < ids.length ? String(start + size) : null }
}

export async function readLibrary(read: (cursor?: string) => Promise<LibraryPage>): Promise<MediaItem[]> {
  const output: MediaItem[] = []
  let cursor: string | undefined
  let firstFailure: { code: string } | undefined
  do {
    const page = await read(cursor)
    output.push(...page.items)
    firstFailure ??= page.failures.find(failure => failure.code !== 'NOT_FOUND')
    cursor = page.next ?? undefined
  } while (cursor)
  if (!output.length && firstFailure) throw new DataError(firstFailure.code as DataErrorCode, 'Library metadata could not be read', true)
  return output
}
