import { episodeRanges, type EpisodeRange } from '../contract/rules'

export function pagedEpisodeRanges(count: number, size: number, numbers?: number[]): EpisodeRange[] {
  return episodeRanges(count, numbers, size)
}
