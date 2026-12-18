import { expect, test } from 'vitest'
import { customLines } from '../src/shared/custom-catalogue'
import { parseRoute } from '../src/shared/custom-routes'
import { episodeCatalogueNumbers, episodeCatalogueReference } from '../src/shared/episode-catalogue'
import { episodeCountText, metaParts, seriesStatusText } from '../src/contract/rules'
import type { MediaItem } from '../src/contract/types'

const source = parseRoute(JSON.stringify({ spider: 'https://box.example.org/plugin.jar', sites: [{ key: 'test', type: 3, api: 'csp_Test' }] }), 'catalogue').sources[0]!
const entries = (count: number, file = false) => Array.from({ length: count }, (_, i) => `${file ? '剧集.S01E' + String(i + 1).padStart(2, '0') + '.2160p.mp4【4K】' : '第' + (i + 1) + '集'}$entry-${i + 1}`).join('#')
const catalogue = (key: string, count: number, file = false, extras = '') => ({ source: { key }, lines: customLines(source, {
  vod_id: key, vod_play_from: 'main', vod_play_url: entries(count, file) + extras,
}) })

test('removes opening credits, trailers and extras before counting and keeps exact episode identities', () => {
  const cloud = catalogue('cloud', 24, true, '#先导片$pilot#片头.mp4$opening#片尾.mp4$ending#预告$trailer')
  const normal = catalogue('normal', 24)
  expect(cloud.lines[0]!.episodes).toHaveLength(24)
  expect(episodeCatalogueReference([cloud, normal])).toBe(normal.lines[0])
  expect(episodeCatalogueNumbers([cloud, normal])).toEqual(Array.from({ length: 24 }, (_, i) => i + 1))
  expect(cloud.lines[0]!.episodes[23]!.number).toBe(24)
})

test('independent sources vote once and quarantine unconfirmed trailing file entries', () => {
  const outlier = catalogue('cloud', 26, true)
  const standard = [catalogue('a', 24), catalogue('b', 24), catalogue('c', 24)]
  outlier.lines.push(...outlier.lines)
  expect(episodeCatalogueNumbers([outlier, ...standard])).toHaveLength(24)
  expect(episodeCatalogueReference([outlier, ...standard])?.episodes).toHaveLength(24)
  const newer = catalogue('newer', 26)
  expect(episodeCatalogueNumbers([newer, ...standard])).toHaveLength(26)
})

test('upstream total bounds numbered catalogues without filling missing episodes', () => {
  const result = catalogue('a', 26)
  result.lines[0]!.episodes = result.lines[0]!.episodes.filter(episode => episode.number !== 12)
  expect(episodeCatalogueNumbers([result], 24)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1).filter(n => n !== 12))
})

test('a lone early file catalogue does not display an unconfirmed count before ordinary sources arrive', () => {
  const outlier = catalogue('cloud', 26, true)
  const ordinary = catalogue('normal', 24)
  expect(episodeCatalogueNumbers([outlier], undefined, true)).toEqual([])
  expect(episodeCatalogueNumbers([outlier, ordinary], undefined, true)).toHaveLength(24)
  expect(episodeCatalogueNumbers([outlier, ordinary])).toHaveLength(24)
  expect(episodeCatalogueNumbers([outlier], undefined, false)).toHaveLength(26)
  expect(episodeCatalogueNumbers([outlier, catalogue('second', 26, true)], undefined, true)).toHaveLength(26)
})

test('detail count and completion use actual available episodes and a separate upstream total', () => {
  const item: MediaItem = { id: 'db-1', title: '剧集', type: 'tv', genres: ['剧情'], poster: null, backdrop: null, year: 2026, episodes: 24, totalEpisodes: 50 }
  expect(episodeCountText(item)).toBe('24/50集')
  expect(seriesStatusText(item)).toBe('连载中')
  expect(metaParts(item, { completion: true })).toEqual(['2026', '剧情', '连载中'])
  expect(seriesStatusText({ ...item, episodes: 50 })).toBe('已完结')
  expect(seriesStatusText({ ...item, episodes: 50, episodeNumbers: [1, 2, 50] })).toBe('连载中')
  expect(episodeCountText({ ...item, episodes: 50, episodeNumbers: [1, 2, 50] })).toBe('3/50集')
  expect(seriesStatusText({ ...item, totalEpisodes: undefined })).toBeNull()
})
