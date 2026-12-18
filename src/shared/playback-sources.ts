import type { PlaySources } from './api'
import { sha256Hex } from './hash'

export interface PlaybackSourceLine {
  source: { key: string; name: string }
  lineName: string
}

/** A line's identity survives changes to the episode's address and the source order. */
export const playbackLineKey = (source: string, name: string): string => source + '/line/' + sha256Hex(name).slice(0, 24)
export const playbackSourceKey = (choice: string): string => choice.split('/line/')[0]!
export const matchesPlaybackLine = ({ source, lineName }: PlaybackSourceLine, choice: string): boolean =>
  choice === source.key || choice === playbackLineKey(source.key, lineName)

/** Keep single-line station names compact, exposing distinct flags when the station has several. */
export function playbackSourceChoices(lines: PlaybackSourceLine[], currentSource?: string, currentLine?: string): PlaySources {
  const names = new Map<string, Set<string>>()
  for (const { source, lineName } of lines) {
    const values = names.get(source.key) ?? new Set<string>()
    values.add(lineName); names.set(source.key, values)
  }
  const choices = new Map<string, { key: string; name: string }>()
  for (const { source, lineName } of lines) {
    const multiple = names.get(source.key)!.size > 1
    const key = multiple ? playbackLineKey(source.key, lineName) : source.key
    if (!choices.has(key)) choices.set(key, { key, name: multiple ? `${source.name} / ${lineName || '默认'}` : source.name })
  }
  const list = [...choices.values()]
  const current = currentLine && choices.has(currentLine) ? currentLine
    : currentSource && choices.has(currentSource) ? currentSource : undefined
  return { list, ...(current ? { current } : {}) }
}
