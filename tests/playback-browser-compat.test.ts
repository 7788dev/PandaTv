import { expect, it } from 'vitest'
import { adultShelf } from '../src/main/adult'
import { searchTerms as desktopTerms } from '../src/main/playback/service'
import { searchTerms as mobileTerms } from '../src/shared/playback-rules'

it.each([
  ['AV', true], ['ＡＶ', true], ['电影 AV', true], ['av专区', true],
  ['HAVEN', false], ['brave', false], ['avatar', false], ['普通电影', false], ['伦理片', true],
])('preserves shelf filtering for %s', (name, rejected) => {
  expect(adultShelf(name as string)).toBe(rejected)
})

it.each([
  ['测试剧集 第二季', '测试剧集'], ['Series season 12', 'Series'], ['Series23', 'Series'],
  ['Series 23', 'Series'], ['Series123', 'Series123'], ['2026', '2026'], ['23', '23'],
])('preserves desktop and mobile search terms for %s', (title, expected) => {
  expect(mobileTerms(title)).toEqual(desktopTerms(title))
  expect(mobileTerms(title)).toContain(expected)
})
