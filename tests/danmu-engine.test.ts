import { describe, expect, it } from 'vitest'
import { initialUserState, reduceUser } from '../src/main/state'
import {
  COLORFUL_DANMU_PALETTE,
  colorIntToHex,
  countBlockedDanmu,
  DanmuEngine,
  isDanmuBlocked,
  lowerBoundComment,
  normalizeBlockWords,
  resolveDanmuColor,
} from '../src/renderer/danmu-engine'
import type { DanmuTuple } from '../src/shared/api'

describe('DanmuEngine canvas layout, color modes, and block words', () => {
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

  it('keeps scrolling and fixed comments clear of the player controls', () => {
    const engine = new DanmuEngine()
    engine.setComments(sampleComments, 0)
    const options = { opacity: 0.85, fontSize: 22, area: 1, speed: 1, topInset: 56, bottomInset: 88 }
    const viewport = { width: 1280, height: 720 }
    const safeTop = Math.max(12, Math.round(viewport.height * 0.04)) + options.topInset
    const safeBottom = Math.max(12, Math.round(viewport.height * 0.04)) + options.bottomInset

    const comments = engine.step(1.35, viewport.width, viewport.height, options)
    expect(comments.filter(comment => comment.mode === 1 || comment.mode === 5).every(comment => comment.y >= safeTop)).toBe(true)
    expect(comments.filter(comment => comment.mode === 4).every(comment => comment.y + options.fontSize <= viewport.height - safeBottom)).toBe(true)

    engine.dispose()
  })

  it('scales protected control areas to fit a portrait mini player', () => {
    const engine = new DanmuEngine()
    engine.setComments(sampleComments, 0)
    const options = { opacity: 0.85, fontSize: 22, area: 1, speed: 1, topInset: 56, bottomInset: 88 }
    const viewport = { width: 390, height: 219 }
    const safeTop = Math.max(12, Math.round(viewport.height * 0.04)) + Math.min(options.topInset, viewport.height * 0.18)
    const safeBottom = Math.max(12, Math.round(viewport.height * 0.04)) + Math.min(options.bottomInset, viewport.height * 0.26)

    const comments = engine.step(1.35, viewport.width, viewport.height, options)
    expect(comments.filter(comment => comment.mode === 1 || comment.mode === 5).every(comment => comment.y >= safeTop)).toBe(true)
    expect(comments.filter(comment => comment.mode === 4).every(comment => comment.y + options.fontSize <= viewport.height - safeBottom)).toBe(true)

    engine.dispose()
  })

  it('supports colorful, original, and white color modes and recolors active items live', () => {
    // Plain white comments receive deterministic palette colors in colorful mode.
    const distinctColors = new Set(
      Array.from({ length: 24 }, (_, i) => resolveDanmuColor(0xffffff, `测试弹幕-${i}`, i * 0.5, 'colorful')),
    )
    expect(distinctColors.size).toBeGreaterThanOrEqual(5)
    for (const hex of distinctColors) expect(COLORFUL_DANMU_PALETTE).toContain(hex)

    // Legible native platform colors stay intact in colorful mode; near-black gets lifted to palette.
    expect(resolveDanmuColor(0x79d4a1, '原生彩色', 3, 'colorful')).toBe('#79d4a1')
    expect(COLORFUL_DANMU_PALETTE).toContain(resolveDanmuColor(0x050505, '极暗颜色', 3, 'colorful'))

    // Original keeps exact raw color; white forces #ffffff.
    expect(resolveDanmuColor(0xffffff, '白色原色', 3, 'original')).toBe('#ffffff')
    expect(resolveDanmuColor(0x79d4a1, '彩色原色', 3, 'original')).toBe('#79d4a1')
    expect(resolveDanmuColor(0x79d4a1, '纯白强制', 3, 'white')).toBe('#ffffff')

    // Switching colorMode on active items updates colorHex immediately.
    const engine = new DanmuEngine()
    engine.setComments(sampleComments, 0)
    const activeColorful = engine.step(1.35, 1280, 720, { opacity: 0.85, fontSize: 22, area: 0.5, speed: 1, colorMode: 'colorful' })
    expect(activeColorful.find(i => i.text === '第二条弹幕')!.colorHex).toBe('#79d4a1')

    const activeWhite = engine.step(1.4, 1280, 720, { opacity: 0.85, fontSize: 22, area: 0.5, speed: 1, colorMode: 'white' })
    expect(activeWhite.every(i => i.colorHex === '#ffffff')).toBe(true)

    const activeOriginal = engine.step(1.45, 1280, 720, { opacity: 0.85, fontSize: 22, area: 0.5, speed: 1, colorMode: 'original' })
    expect(activeOriginal.find(i => i.text === '第一条弹幕')!.colorHex).toBe('#ffffff')
    expect(activeOriginal.find(i => i.text === '第二条弹幕')!.colorHex).toBe('#79d4a1')
  })

  it('filters comments by custom block words at spawn time and prunes active items immediately', () => {
    const comments: DanmuTuple[] = [
      [1.0, 1, 0xffffff, '剧透警告：主角结局反转'],
      [1.1, 1, 0xffffff, '画面太震撼了'],
      [1.2, 5, 0xff8800, 'VIP 广告链接'],
      [2.0, 1, 0xffffff, '配乐真好听'],
    ]
    const normalized = normalizeBlockWords(['  剧透 ', 'vip', 'VIP', ''])
    expect(normalized).toEqual(['剧透', 'vip'])
    expect(isDanmuBlocked('不要剧透啊', normalized)).toBe(true)
    expect(isDanmuBlocked('免费 vip 福利', normalized)).toBe(true)
    expect(isDanmuBlocked('配乐真好听', normalized)).toBe(false)
    expect(countBlockedDanmu(comments, ['剧透', 'vip'])).toBe(2)

    const engine = new DanmuEngine()
    engine.setComments(comments, 0)

    // Spawn with initial block word: '剧透' and 'vip' are filtered out at spawn time.
    const f1 = engine.step(1.3, 1280, 720, { opacity: 0.85, fontSize: 22, area: 0.5, speed: 1, blockWords: ['剧透', 'VIP'] })
    expect(f1.map(i => i.text)).toEqual(['画面太震撼了'])

    // Add a new block word matching an already-active onscreen item -> pruned immediately.
    const f2 = engine.step(2.05, 1280, 720, { opacity: 0.85, fontSize: 22, area: 0.5, speed: 1, blockWords: ['剧透', 'VIP', '震撼'] })
    expect(f2.map(i => i.text)).toEqual(['配乐真好听'])
  })

  it('validates and persists danmuColorMode and danmuBlockWords in user state', () => {
    const base = initialUserState()
    const next = reduceUser(base, {
      type: 'settings',
      patch: { danmuColorMode: 'original', danmuBlockWords: ['  剧透 ', '广告', '剧透'] },
    })
    expect(next.settings.danmuColorMode).toBe('original')
    expect(next.settings.danmuBlockWords).toEqual(['剧透', '广告'])

    expect(() => reduceUser(base, {
      type: 'settings',
      patch: { danmuColorMode: 'neon' as never },
    })).toThrow('INVALID_INPUT')

    expect(() => reduceUser(base, {
      type: 'settings',
      patch: { danmuBlockWords: ['   '] },
    })).toThrow('INVALID_INPUT')

    expect(() => reduceUser(base, {
      type: 'settings',
      patch: { danmuBlockWords: Array.from({ length: 51 }, (_, i) => `词${i}`) },
    })).toThrow('INVALID_INPUT')
  })
})
