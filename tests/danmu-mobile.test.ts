import { describe, expect, it } from 'vitest'
import { buildMobileDanmuComments, mobileDanmuPlacement, MOBILE_DANMU_SCHEDULE_LEAD_MS } from '../src/renderer/danmu-mobile'
import type { DanmuRenderOptions } from '../src/renderer/danmu-engine'
import type { DanmuTuple } from '../src/shared/api'

const settings: DanmuRenderOptions = {
  opacity: 0.85,
  fontSize: 22,
  area: 0.5,
  speed: 1,
  colorMode: 'original',
  blockWords: [],
}

describe('mobile danmu.js adapter', () => {
  it('maps tuple modes, schedules comments without showing early, and filters block words', () => {
    const comments: DanmuTuple[] = [
      [1.25, 1, 0x79d4a1, '滚动'],
      [2.5, 5, 0xff0000, '顶部'],
      [3.75, 4, 0x00ff00, '底部'],
      [4, 1, 0xffffff, '剧透警告'],
    ]
    const mapped = buildMobileDanmuComments(comments, { ...settings, blockWords: ['剧透'] }, 20)

    expect(mapped.map(comment => [comment.txt, comment.mode, comment.at, comment.start])).toEqual([
      ['滚动', 'scroll', 1250, 1250 + MOBILE_DANMU_SCHEDULE_LEAD_MS],
      ['顶部', 'top', 2500, 2500 + MOBILE_DANMU_SCHEDULE_LEAD_MS],
      ['底部', 'bottom', 3750, 3750 + MOBILE_DANMU_SCHEDULE_LEAD_MS],
    ])
    expect(mapped[0]!.style.color).toBe('#79d4a1')
    expect(mapped[0]!.style.fontSize).toBe('20px')
    expect(mapped[0]!.duration).toBe(8500)
    expect(mapped[1]!.duration).toBe(4000)
  })

  it('recolors mobile comments in white, original, and stable colorful modes', () => {
    const comments: DanmuTuple[] = [
      [0.5, 1, 0x123456, '第一条'],
      [1, 1, 0xabcdef, '第二条'],
    ]
    const original = buildMobileDanmuComments(comments, { ...settings, colorMode: 'original' }, 20)
    const white = buildMobileDanmuComments(comments, { ...settings, colorMode: 'white' }, 20)
    const colorfulA = buildMobileDanmuComments(comments, { ...settings, colorMode: 'colorful' }, 20)
    const colorfulB = buildMobileDanmuComments(comments, { ...settings, colorMode: 'colorful' }, 20)

    expect(original.map(comment => comment.style.color)).toEqual(['#123456', '#abcdef'])
    expect(white.map(comment => comment.style.color)).toEqual(['#ffffff', '#ffffff'])
    expect(colorfulA.map(comment => comment.style.color)).toEqual(colorfulB.map(comment => comment.style.color))
    expect(colorfulA[0]!.style.color).not.toBe(colorfulA[1]!.style.color)
  })

  it('converts padding, notice avoidance, and the area preference into a bounded danmu.js band', () => {
    const viewport = {
      width: 568,
      height: 320,
      topControls: 40,
      bottomControls: 36,
      safeTop: 0,
      safeBottom: 0,
      portraitInline: false,
    }
    const rendered = { ...settings, fontSize: 20, topPadding: 46, bottomPadding: 42 }
    const half = mobileDanmuPlacement(viewport, rendered, { ...settings, area: 0.5, speed: 1.5 })
    const full = mobileDanmuPlacement(viewport, rendered, { ...settings, area: 1 })
    const avoiding = mobileDanmuPlacement(
      { ...viewport, avoidBand: { top: 52, bottom: 88 } },
      rendered,
      { ...settings, area: 1 },
      { top: 52, bottom: 88 },
    )

    expect(half.channelSize).toBe(Math.round(20 * 1.38))
    expect(half.scrollDuration).toBe(Math.round(8500 / 1.5))
    expect(half.area.start).toBeCloseTo(46 / 320, 4)
    expect(half.area.end).toBeLessThan(full.area.end)
    expect(half.area.end).toBeCloseTo((46 + 4 * half.channelSize) / 320, 4)
    expect(avoiding.area.start).toBeCloseTo((88 + 4) / 320, 4)

    const tiny = mobileDanmuPlacement(
      { width: 390, height: 219, topControls: 44, bottomControls: 44, safeTop: 0, safeBottom: 0, portraitInline: true },
      { ...settings, fontSize: 14, topPadding: 50, bottomPadding: 114 },
      { ...settings, area: 0.5 },
      { top: 46, bottom: 84 },
    )
    expect(tiny.area.lines).toBe(1)
    expect(tiny.area.start).toBeCloseTo(50 / 219, 4)
  })
})
