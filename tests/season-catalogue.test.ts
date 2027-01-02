import { expect, test } from 'vitest'
import type { MediaItem } from '../src/contract/types'
import { episodeCatalogueNumbers } from '../src/shared/episode-catalogue'
import { parseLines, type RawVod } from '../src/shared/playback-rules'
import { consistentEditions, joinedSeasons, longestSeasonCounts, orderedEpisodeLines, refreshSeason } from '../src/shared/season-catalogue'

const work: MediaItem = {
  id: 'db-1234567', title: '山海奇游', type: 'anime', region: '日本', year: 1995,
  genres: ['动画'], poster: null, backdrop: null,
}

function part(season: number, count: number, overrides: Partial<RawVod> = {}): RawVod {
  return {
    vod_id: season, vod_name: work.title + '第' + season + '季国语版', vod_year: work.year! + season - 1,
    vod_douban_id: '1234567', type_name: '动漫', vod_area: work.region, vod_remarks: '全' + count + '集',
    vod_play_from: 'main', vod_play_url: Array.from({ length: count }, (_, index) =>
      '第' + (index + 1) + '集$https://media.example.org/' + season + '/' + (index + 1) + '.mp4').join('#'),
    ...overrides,
  }
}

test('verified seasons keep the actual source numbers at every boundary, including a missing intermediate ID', () => {
  const lengths = [480, 873, 156, 156, 156, 156, 312, 84]
  const rows = lengths.map((length, index) => part(index + 1, length))
  rows[5]!.vod_year = 2012
  rows[6] = part(7, 312, { vod_name: work.title + '第七季国语', vod_douban_id: 0, vod_year: 2021 })
  rows[7]!.vod_year = 2020
  rows[7]!.vod_remarks = '更新至84集'
  const joined = joinedSeasons(work, {}, [...rows.slice(1), rows[0]!, rows[1]!])
  expect(joined).toHaveLength(8)
  const candidates = joined.map(entry => ({ ...entry, source: { key: 'one' }, weak: false }))
  expect(episodeCatalogueNumbers(candidates)).toEqual(Array.from({ length: 2373 }, (_, index) => index + 1))
  let offset = 0
  for (const [index, entry] of joined.entries()) {
    const episodes = entry.lines[0]!.episodes
    expect(episodes[0]).toMatchObject({ number: offset + 1, url: 'https://media.example.org/' + (index + 1) + '/1.mp4' })
    offset += lengths[index]!
    expect(episodes.at(-1)?.number).toBe(offset)
  }
  const tail = joined.at(-1)!
  expect(refreshSeason(work, rows[7]!, tail.part)[0]!.episodes[0]!.number).toBe(2290)
  expect(refreshSeason(work, rows[6]!, tail.part)).toEqual([])
  expect(refreshSeason(work, part(8, 85), tail.part)).toEqual([])
  expect(refreshSeason(work, rows[6]!, joined[6]!.part)[0]!.episodes[0]!.number).toBe(1978)
  expect(refreshSeason(work, { ...rows[6], vod_year: 2025 }, joined[6]!.part)).toEqual([])
})

test('separate editions, bounded works, conflicting subjects and incompletely numbered seasons do not join', () => {
  const first = part(1, 6)
  const second = part(2, 7)
  const third = part(3, 9)
  const pair = [first, second]
  for (const item of [{ ...work, title: work.title + ' 第一季' }, { ...work, totalEpisodes: 6 }, { ...work, year: 1996 }]) {
    expect(joinedSeasons(item, {}, pair)).toEqual([])
  }
  for (const hints of [{ single: true }, { totalEpisodes: 5 }, { aliases: ['山海奇游 第1-6集'] }]) {
    expect(joinedSeasons(work, hints, pair)).toEqual([])
  }
  for (const rows of [
    [first, third],
    [first, { ...second, vod_douban_id: 7654321 }, third],
    [first, { ...second, vod_douban_id: undefined }],
    [first, { ...second, vod_douban_id: 0, vod_year: 2025 }, third],
    [first, { ...second, vod_year: 2005 }, { ...third, vod_douban_id: undefined, vod_year: 1998 }, part(4, 5, { vod_year: 2008 })],
    [first, { ...second, vod_name: work.title + '第二季粤语' }],
    [first, { ...second, vod_name: work.title + '外传第二季国语版' }],
    [first, { ...second, vod_area: '美国' }],
    [first, { ...second, type_name: '剧场版' }],
    [first, { ...second, vod_id: 1 }],
    [first, second, { ...second, vod_id: 99 }],
    [first, { ...second, vod_douban_id: 0 }, { ...third, vod_play_url: '' }],
    [first, second, { ...third, vod_remarks: '全11集' }],
    [first, second, part(4, 12)],
    [first, second, { ...third, vod_douban_id: 98765 }],
    [first, second, { ...part(9, 20), vod_name: work.title, vod_year: work.year }],
    [{ ...first, vod_remarks: '更新至6集' }, second],
    [{ ...first, vod_remarks: '全8集' }, second],
    [{ ...first, vod_play_url: first.vod_play_url!.split('#').slice(1).join('#') }, second],
  ]) expect(joinedSeasons(work, {}, rows)).toEqual([])
})

test('only compatible cuts stay selectable alongside a confirmed series', () => {
  const joined = joinedSeasons(work, {}, [part(1, 21), part(2, 24)]).map(row => ({ ...row, weak: false }))
  const ordinary = (count: number) => ({ lines: parseLines('main', part(1, count).vod_play_url!), weak: false })
  const compatible = [ordinary(21), ordinary(45)]
  const tail = { lines: parseLines('main', '第39集$https://media.example.org/broadcast.mp4'), weak: false }
  const alternate = joinedSeasons(work, {}, [part(1, 14), part(2, 24)]).map(row => ({ ...row, weak: false }))
  expect(consistentEditions([...alternate, ordinary(8), ...joined, tail, ...compatible])).toEqual([...joined, ...compatible])
  const otherCut = joinedSeasons(work, {}, [part(1, 20), part(2, 25)]).map(row => ({ ...row, weak: false }))
  expect(consistentEditions([...otherCut, ...joined])).toEqual(joined)
  expect(consistentEditions([...joined, ...otherCut])).toEqual(joined)
  expect(consistentEditions([...joined, ...otherCut], otherCut[0]!.part.counts)).toEqual(otherCut)
})

test('a shorter source appearing first cannot hide displayed season boundaries from later updates', () => {
  const edition = (...sizes: number[]) => joinedSeasons(work, {}, sizes.map((size, index) => part(index + 1, size)))
    .map(row => ({ ...row, weak: false }))
  const prefix = edition(4, 3)
  const full = edition(4, 3, 2, 3)
  const conflicting = edition(4, 3, 4, 3)
  const shown = consistentEditions([...prefix, ...full])
  const counts = longestSeasonCounts(shown)
  expect(counts).toEqual([4, 3, 2, 3])
  const updated = consistentEditions([...shown, ...conflicting], counts)
  expect(updated).toEqual(shown)
  const tenth = updated.flatMap(row => row.lines[0]!.episodes).find(episode => episode.number === 10)
  expect(tenth?.url).toBe('https://media.example.org/4/1.mp4')
  const next = edition(4, 3, 2, 3, 1)
  expect(longestSeasonCounts(consistentEditions([...updated, ...next], counts))).toEqual([4, 3, 2, 3, 1])
})

test('numbered episode titles keep their order with spaces, punctuation and full-width digits', () => {
  for (const separator of [' ', '. ', '、', '：']) {
    const entries = Array.from({ length: 36 }, (_, index) => {
      const number = String(index + 1).padStart(2, '0')
      const prefix = separator === '：' ? number.replace(/\d/g, digit => String.fromCharCode(0xff10 + Number(digit))) : number
      return prefix + separator + '故事$https://media.example.org/' + index + '.mp4'
    })
    const lines = parseLines('main', entries.join('#'))
    expect(orderedEpisodeLines({ ...work, type: 'tv', totalEpisodes: 36 }, lines)).toEqual(lines)
  }
})

test('lexically sorted title indexes do not become a serial episode order; valid named issues remain available', () => {
  const labels = Array.from({ length: 32 }, (_, index) => String.fromCharCode(0x4e00 + index) + '的故事')
  const lines = (names: string[]) => parseLines('main', names.map((name, index) => name + '$https://media.example.org/' + index + '.mp4').join('#'))
  const index = lines(labels)
  expect(orderedEpisodeLines(work, index)).toEqual([])
  expect(orderedEpisodeLines({ ...work, type: 'variety' }, index)).toEqual(index)
  for (const list of [lines(labels.slice(0, 8)), lines([...labels].reverse()), lines(labels.map((_, order) => '第' + (order + 1) + '集')),
    lines(labels.map(name => name + '.mp4')), lines(labels.map(name => name + ' 20250101'))]) {
    expect(orderedEpisodeLines(work, list)).toEqual(list)
  }
})
