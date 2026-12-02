import { describe, expect, it } from 'vitest'
import { colorIntToHex, DanmuEngine, lowerBoundComment } from '../src/renderer/danmu-engine'
import type { DanmuTuple } from '../src/shared/api'

describe('DanmuEngine canvas layout and seeking', () => {
  const sampleComments: DanmuTuple[] = [
    [1.0, 1, 0xffffff, '第一条弹幕'],
    [1.1, 1, 0x79d4a1, '第二条弹幕'],
    [1.2, 5, 0xff0000, '顶部固定弹幕'],
    [1.3, 4, 0x00ff00, '底部固定弹幕'],
    [10.0, 1, 0xffffff, '十秒后的弹幕'],
  ]

  it('binary-searches comment start indices in O(log N)', () => {
    expect(lowerBoundComment(sampleComments, 0)).toBe(0)
    expect(lowerBoundComment(sampleComments, 1.15)).toBe(2)
    expect(lowerBoundComment(sampleComments, 10)).toBe(4)
    expect(lowerBoundComment(sampleComments, 99)).toBe(5)
    expect(colorIntToHex(0x79d4a1)).toBe('#79d4a1')
  })

  it('allocates non-overlapping lanes and resets cleanly on seek', () => {
    const engine = new DanmuEngine()
    engine.setComments(sampleComments, 0)
    const opts = { opacity: 0.85, fontSize: 22, area: 0.5, speed: 1 }

    const frame1 = engine.step(1.35, 1280, 720, opts)
    expect(frame1.length).toBe(4)

    const scrolls = frame1.filter(item => item.mode === 1)
    expect(scrolls).toHaveLength(2)
    expect(scrolls[0]!.lane).not.toBe(scrolls[1]!.lane)

    const topItem = frame1.find(item => item.mode === 5)!
    const bottomItem = frame1.find(item => item.mode === 4)!
    expect(topItem.y).toBeLessThan(bottomItem.y)

    // Seek forward to 9.9s -> old active items cleared, new comment spawns at 10.1s.
    engine.step(9.9, 1280, 720, opts)
    expect(engine.activeCount()).toBe(0)
    const frameAfterSeek = engine.step(10.1, 1280, 720, opts)
    expect(frameAfterSeek).toHaveLength(1)
    expect(frameAfterSeek[0]!.text).toBe('十秒后的弹幕')

    engine.dispose()
    expect(engine.activeCount()).toBe(0)
  })
})
