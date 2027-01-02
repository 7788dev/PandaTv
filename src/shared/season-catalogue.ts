import type { MediaItem } from '../contract/types'
import {
  classifySourceType, episodeRange, issueKey, matchRecord, normalizedTitle, numbering, parseLines, titleKey,
  type Line, type RawVod, type WorkHints,
} from './playback-rules'
import { isTvBoxFileTitle } from './tvbox-episodes'

export interface SeasonPart {
  index: number
  language: string
  counts: number[]
  year?: number
}

interface SeasonRecord {
  vodId: string
  lines: Line[]
  dubbed: boolean
  part: SeasonPart
}

function unqualifiedSeries(item: MediaItem, hints: WorkHints) {
  return (item.type === 'tv' || item.type === 'anime') && !hints.single && !hints.totalEpisodes && !item.totalEpisodes &&
    Boolean(item.year) && /^db-[1-9]\d{0,15}$/.test(item.id) && !hints.aliases?.some(episodeRange) &&
    titleKey(item.title).base === normalizedTitle(item.title)
}

function seasonOf(item: MediaItem, row: RawVod) {
  if (!row.vod_name || !row.vod_id || classifySourceType(row.type_name ?? '') !== item.type) return
  const name = normalizedTitle(row.vod_name)
  if (!/(?:第[一二两三四五六七八九十\d]{1,3}季|season\d{1,2})$/.test(name)) return
  const key = titleKey(row.vod_name)
  if (key.base !== normalizedTitle(item.title) || key.season > 64) return
  const language = /(?:国语|普通话|英语|粤语|日语|韩语|泰语|双语)(?=版?[\s）)】]*$)/.exec(row.vod_name)?.[0] ?? ''
  return { season: key.season, language: language === '普通话' ? '国语' : language }
}

export function hasSeasonRows(item: MediaItem, hints: WorkHints, rows: RawVod[]) {
  return unqualifiedSeries(item, hints) && rows.some(row => Boolean(seasonOf(item, row)))
}

export function partialSeries(item: MediaItem, hints: WorkHints, rows: RawVod[], row: RawVod, lines: Line[]) {
  if (!unqualifiedSeries(item, hints)) return false
  if (seasonOf(item, row) && rows.some(entry => (seasonOf(item, entry)?.season ?? 0) > 1)) return true
  return lines.every(line => numbering(line).numeric && !numbering(line).byNumber.has(1))
}

function issuedCount(row: RawVod) {
  const label = String(row.vod_remarks ?? '').trim()
  const match = /^(?:全|第)?\s*(\d{1,4})\s*[集话](?:全|完结|已完结)?$/.exec(label)
  if (label.startsWith('第') && !label.endsWith('完结')) return
  return match ? Number(match[1]) : undefined
}

const seasonYear = (row?: RawVod | null) => Number.parseInt(String(row?.vod_year ?? ''), 10)
const missingSubject = (row: RawVod) => /^(?:0)?$/.test(String(row.vod_douban_id ?? ''))

function seriesLines(item: MediaItem, row: RawVod, index: number) {
  const year = seasonYear(row)
  if (!row.vod_play_url || !year || year < item.year! || year > new Date().getFullYear() + 1 || (index === 0 && year !== item.year) ||
      !matchRecord({ ...item, title: row.vod_name!, year }, row, { single: false })) return []
  const lines = parseLines(row.vod_play_from ?? '', row.vod_play_url)
  const count = issuedCount(row) ?? Math.max(0, ...lines.map(line => numbering(line).count))
  return lines.filter(line => {
    const plan = numbering(line)
    return plan.numeric && plan.count === count && line.episodes.length === count
  })
}

function offsetLines(lines: Line[], offset: number) {
  if (!offset) return lines
  return lines.map(line => ({
    ...line,
    episodes: line.episodes.map(entry => {
      const number = entry.number! + offset
      return { ...entry, number, title: '第' + number + '集' }
    }),
  }))
}

export function refreshSeason(item: MediaItem, row: RawVod, part: SeasonPart): Line[] {
  const key = seasonOf(item, row)
  if (!key || key.season !== part.index + 1 || key.language !== part.language) return []
  if ('db-' + row.vod_douban_id !== item.id && (!missingSubject(row) || seasonYear(row) !== part.year)) return []
  const lines = seriesLines(item, row, part.index).filter(line => line.episodes.length === part.counts[part.index])
  return offsetLines(lines, part.counts.slice(0, part.index).reduce((count, size) => count + size, 0))
}

export function joinedSeasons(item: MediaItem, hints: WorkHints, rows: RawVod[]): SeasonRecord[] {
  if (!unqualifiedSeries(item, hints)) return []
  const editions = new Map<string, Map<number, RawVod | null>>()
  for (const row of rows) {
    const key = seasonOf(item, row)
    if (!key) continue
    const seasons = editions.get(key.language) ?? new Map<number, RawVod | null>()
    const previous = seasons.get(key.season)
    if (previous === undefined) seasons.set(key.season, row)
    else if (previous && String(previous.vod_id) !== String(row.vod_id)) seasons.set(key.season, null)
    editions.set(key.language, seasons)
  }
  const verified = (row?: RawVod | null) => 'db-' + row?.vod_douban_id === item.id
  const result: SeasonRecord[] = []
  for (const [language, seasons] of editions) {
    if (!verified(seasons.get(1)) || !seasons.get(2)) continue
    const parts: SeasonRecord[] = []
    const counts: number[] = []
    let offset = 0
    for (let season = 1; season <= seasons.size; season++) {
      const row = seasons.get(season)
      if (!row || parts.some(entry => entry.vodId === String(row.vod_id))) break
      const year = seasonYear(row)
      if (!verified(row)) {
        const before = seasons.get(season - 1)
        const after = seasons.get(season + 1)
        if (!missingSubject(row) || !verified(before) || !verified(after)) break
        // Release dates can differ by one year even within a single catalogue.
        if (year < seasonYear(before) - 1 || year > seasonYear(after) + 1) break
      }
      const lines = seriesLines(item, row, season - 1)
      if (!lines.length) break
      const count = lines[0]!.episodes.length
      if (offset + count > 10000) break
      counts.push(count)
      parts.push({ vodId: String(row.vod_id), lines: offsetLines(lines, offset),
        dubbed: titleKey(row.vod_name!).dubbed, part: { index: season - 1, language, counts, year } })
      offset += count
      if (issuedCount(row) !== count) break
    }
    if (parts.length > 1 && parts.length === seasons.size && verified(seasons.get(parts.length))) result.push(...parts)
  }
  if (result.length && rows.some(row => verified(row) && row.vod_name && normalizedTitle(row.vod_name) === normalizedTitle(item.title) &&
    classifySourceType(row.type_name ?? '') === item.type && seriesLines(item, row, 0).some(line =>
      result.every(entry => line.episodes.length > totalSize(entry.part.counts))))) return []
  return result
}

const totalSize = (counts: number[]) => counts.reduce((total, count) => total + count, 0)
const startsWith = (whole: number[], prefix: number[]) => prefix.every((count, index) => count === whole[index])

export function longestSeasonCounts(items: readonly { part?: SeasonPart }[]): number[] | undefined {
  return items.reduce<number[] | undefined>((chosen, entry) => {
    const counts = entry.part?.counts
    if (!counts || counts === chosen) return chosen
    if (!chosen) return counts
    const difference = counts.length - chosen.length || totalSize(counts) - totalSize(chosen)
    if (difference) return difference > 0 ? counts : chosen
    const first = counts.findIndex((count, index) => count !== chosen[index])
    return first >= 0 && counts[first]! > chosen[first]! ? counts : chosen
  }, undefined)
}

export function consistentEditions<Type extends { lines: Line[]; part?: SeasonPart; weak: boolean }>(items: Type[], previous?: number[]): Type[] {
  const compatible = previous ? items.filter(entry => entry.part && startsWith(entry.part.counts, previous)) : items
  const best = longestSeasonCounts(compatible) ?? previous
  if (!best) return items
  const total = totalSize(best)
  return items.flatMap(entry => {
    if (entry.part) return startsWith(best, entry.part.counts) ? [entry] : []
    if (entry.weak) return []
    const lines = entry.lines.filter(line => {
      const plan = numbering(line)
      return plan.numeric && plan.count === line.episodes.length && (plan.count === total || plan.count === best[0])
    })
    if (!lines.length) return []
    return [lines.length === entry.lines.length ? entry : { ...entry, lines }]
  })
}

export function orderedEpisodeLines(item: MediaItem, lines: Line[]): Line[] {
  if (item.type !== 'tv' && item.type !== 'anime') return lines
  return lines.filter(line => {
    const entries = line.episodes
    if (entries.length < 20 || !numbering(line).titled || entries.some(entry => entry.number != null ||
      isTvBoxFileTitle(entry.title) || issueKey(entry.title).date || /^(?:第?\d{1,4}[集话期回]|EP?\d{1,4}\b)/i.test(entry.title))) return true
    // Zero-padded counters with subtitles also sort lexically, e.g. "01 初遇" or "０２：重逢".
    if (entries.every(entry => /^[0-9０-９]/.test(entry.title))) return true
    if (new Set(entries.map(entry => entry.title[0])).size < 4) return true
    let increasing = 0
    for (let index = 1; index < entries.length; index++) {
      if (entries[index]!.title > entries[index - 1]!.title) increasing++
    }
    return increasing < (entries.length - 1) * 0.95
  })
}
