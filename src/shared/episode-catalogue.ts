import { hasEpisodeNumber, numbering, type Episode, type Line } from './playback-rules'
import { isTvBoxFileTitle } from './tvbox-episodes'

export interface EpisodeCatalogueSource {
  source: { key: string }
  lines: Line[]
  weak?: boolean
  metadataMissing?: boolean
}

const cleanCounter = /^(?:第)?0*\d+(?:集|期|话|回)?(?:已?完结|大结局|完)?$|^(?:EP|E)0*\d+$/i

/** A source gets one vote even when it supplies multiple encodes or mirror addresses. */
function countVotes(sources: EpisodeCatalogueSource[]) {
  const bySource = new Map<string, number>()
  for (const source of sources) {
    const counts = source.lines.filter(line => numbering(line).numeric).map(line => numbering(line).count)
    if (counts.length) bySource.set(source.source.key, Math.max(bySource.get(source.source.key) ?? 0, ...counts))
  }
  const counts = new Map<number, number>()
  for (const count of bySource.values()) counts.set(count, (counts.get(count) ?? 0) + 1)
  const winner = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]
  return { count: winner?.[0], majority: Boolean(winner && winner[1] >= 2 && winner[1] * 2 > bySource.size) }
}

export function episodeCatalogueReference(sources: EpisodeCatalogueSource[]): Line | undefined {
  const exact = sources.filter(source => !source.weak)
  const candidates = exact.length ? exact : sources
  const known = candidates.filter(source => !source.metadataMissing)
  const named = (known.length ? known : candidates).flatMap(source => source.lines).filter(line => numbering(line).titled &&
    line.episodes.filter(entry => isTvBoxFileTitle(entry.title)).length * 2 < line.episodes.length)
    .reduce<Line | undefined>((best, line) => !best || line.episodes.length > best.episodes.length ? line : best, undefined)
  const numeric = candidates.flatMap(source => source.lines).filter(line => numbering(line).numeric)
  if (numeric.length) {
    const votes = countVotes(candidates)
    const consensus = votes.majority ? numeric.filter(line => numbering(line).count === votes.count) : numeric
    const preferred = consensus.reduce<Line | undefined>((best, line) => {
      if (!best) return line
      const fileCount = (value: Line) => value.episodes.filter(entry => isTvBoxFileTitle(entry.title)).length
      if (fileCount(line) === 0 && fileCount(best) > 0) return line
      if (fileCount(best) === 0 && fileCount(line) > 0) return best
      return numbering(line).count > numbering(best).count ? line : best
    }, undefined)
    return named && named.episodes.length > (preferred ? numbering(preferred).count : 0) ? named : preferred
  }
  const verified = candidates.filter(source => !source.metadataMissing)
  const lines = (verified.length ? verified : candidates).flatMap(source => source.lines)
  const titled = lines.filter(line => numbering(line).titled &&
    line.episodes.filter(entry => isTvBoxFileTitle(entry.title)).length * 2 < line.episodes.length)
  return (titled.length ? titled : lines).reduce<Line | undefined>((best, line) =>
    !best || line.episodes.length > best.episodes.length ? line : best, undefined)
}

/** Preserve real numbered episodes and quarantine unconfirmed trailing file entries. */
export function episodeCatalogueNumbers(sources: EpisodeCatalogueSource[], totalEpisodes?: number, pending = false): number[] {
  const votes = countVotes(sources)
  const evidence = new Map<number, { sources: Set<string>; clean: boolean }>()
  for (const source of sources) for (const line of source.lines) {
    const numbers = new Map<number, Episode[]>()
    for (const entry of line.episodes) {
      if (!hasEpisodeNumber(entry, line.episodes.length)) continue
      const values = numbers.get(entry.number!) ?? []
      values.push(entry); numbers.set(entry.number!, values)
    }
    for (const [number, entries] of numbers) {
      if (entries.length !== 1 || totalEpisodes && number > totalEpisodes) continue
      const current = evidence.get(number) ?? { sources: new Set<string>(), clean: false }
      current.sources.add(source.source.key)
      current.clean ||= cleanCounter.test(entries[0]!.title)
      evidence.set(number, current)
    }
  }
  const cleanCount = Math.max(0, ...[...evidence].filter(([, entry]) => entry.clean).map(([number]) => number))
  const confirmedCount = votes.majority ? votes.count : cleanCount || undefined
  return [...evidence].filter(([number, entry]) => entry.clean || entry.sources.size >= 2 ||
    (confirmedCount !== undefined ? number <= confirmedCount : !pending))
    .map(([number]) => number).sort((a, b) => a - b)
}
