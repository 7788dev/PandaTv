import { describe, expect, it } from 'vitest'
import { matchesPlaybackLine, playbackLineKey, playbackSourceChoices, playbackSourceKey } from '../src/shared/playback-sources'

describe('playback line choices', () => {
  const source = { key: 'tvbox:station', name: '站点' }
  const first = { source, lineName: '线路一' }
  const second = { source, lineName: '线路二' }

  it('keeps the playing flag selected when another flag arrives at the same station', () => {
    const selected = playbackLineKey(source.key, first.lineName)
    expect(playbackSourceChoices([first], source.key, selected)).toEqual({ list: [source], current: source.key })
    const extended = playbackSourceChoices([second, first, first], source.key, selected)
    expect(extended.list.map(value => value.name)).toEqual(['站点 / 线路二', '站点 / 线路一'])
    expect(extended.current).toBe(selected)
    expect(extended.list.find(value => value.key === selected)?.name).toBe('站点 / 线路一')
  })

  it('selects just the requested flag while preserving old station-level choices', () => {
    const selected = playbackLineKey(source.key, second.lineName)
    expect([first, second].filter(line => matchesPlaybackLine(line, selected))).toEqual([second])
    expect([first, second].filter(line => matchesPlaybackLine(line, source.key))).toEqual([first, second])
    expect(playbackSourceKey(selected)).toBe(source.key)
    expect(playbackSourceKey(source.key)).toBe(source.key)
  })
})
