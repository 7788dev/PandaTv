import { expect, it } from 'vitest'
import { continuing, episodeRanges, episodeToPlay, historyRecord, isFinished, nextEpisode, playableEpisodes, progressText, resumePosition } from '../src/contract/rules'

it('matches linear lookup across gaps, page boundaries and the last episode of a long catalogue', () => {
  const numbers = Array.from({ length: 10000 }, (_, i) => i + 1).filter(n => n % 3 !== 0 && (n <= 50 || n > 199))
  const item = { episodes: 10000, episodeNumbers: numbers }
  for (const n of [0, 1, 2, 3, 49, 50, 51, 102, 199, 200, 9999, 10000, 10001]) {
    expect(episodeToPlay(item, n)).toBe(numbers.find(value => value >= n) ?? 10000)
    expect(nextEpisode(item, n)).toBe(numbers.find(value => value > n))
    expect(playableEpisodes(item, n, n + 49)).toEqual(numbers.filter(value => value >= n && value < n + 50))
  }
  for (const size of [10, 20, 50]) {
    const ranges = episodeRanges(item.episodes, numbers, size)
    expect(ranges.map(range => range.from)).toEqual([...new Set(numbers.map(n => Math.floor((n - 1) / size) * size + 1))])
    expect(ranges.flatMap(range => playableEpisodes(item, range.from, range.to))).toEqual(numbers)
  }
  expect(episodeRanges(10000, [])).toEqual([])
  expect(episodeRanges(10000, numbers, Number.NaN)).toEqual([])
})

it('records a finished episode as the next episode with unknown duration', () => {
  const next = historyRecord('db-1', 3, 2700, 2700, true)
  expect(next).toEqual({ id: 'db-1', episode: 4, position: 0, duration: 0 })
  const item = { id: 'db-1', title: '综艺', type: 'variety' as const, genres: [], poster: null, backdrop: null }
  expect(progressText(item, { ...next, at: 1 })).toBe('第4期')
  expect(progressText({ ...item, type: 'tv' }, { ...next, at: 1 })).toBe('第4集')
})

it('keeps the current episode and duration when it is not finished', () => {
  expect(historyRecord('db-1', 3, 1200.8, 2700, true)).toEqual({ id: 'db-1', episode: 3, position: 1200, duration: 2700 })
})

it('preserves completion across whole-second storage at the end of a film or final episode', () => {
  for (const duration of [0.7, 5.4, 100, 2700, 8520.25]) {
    for (const position of [duration * 0.94, duration * 0.95, duration * 0.95 + 0.001, duration, duration + 2]) {
      const saved = { ...historyRecord('db-1', 1, position, duration, false, ['final']), at: 1 }
      expect(saved.position).toBeLessThanOrEqual(duration)
      const finished = isFinished({ position, duration })
      expect(continuing([saved])).toEqual(finished ? [] : [saved])
      expect(resumePosition(saved, 1, 'final')).toBe(finished ? 0 : Math.floor(position))
    }
  }
  expect(historyRecord('db-1', 1, 95, 100, true).episode).toBe(1)
  expect(historyRecord('db-1', 1, 95.01, 100, 7).episode).toBe(7)
})

it('uses real episode numbers for ranges, resuming legacy history and advancing', () => {
  const item = { episodes: 103, episodeNumbers: [3, 103] }
  expect(playableEpisodes(item)).toEqual([3, 103])
  expect(episodeRanges(103, item.episodeNumbers).map(r => r.from)).toEqual([1, 101])
  expect([1, 3, 4, 1000].map(n => episodeToPlay(item, n))).toEqual([3, 3, 103, 103])
  expect(nextEpisode(item, 103)).toBeUndefined()
  expect(historyRecord('db-1', 3, 2700, 2700, nextEpisode(item, 3)).episode).toBe(103)
})
