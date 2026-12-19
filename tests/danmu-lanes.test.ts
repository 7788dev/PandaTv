import { describe, expect, it } from 'vitest'
import { DanmuLaneScheduler, installDanmuLaneGuard, type DanmuLaneComment, type LaneGuardBullet } from '../src/renderer/danmu-lanes'

const measure = (text: string, fontSize: number) => text.length * fontSize

function comment(id: string, at: number, mode: DanmuLaneComment['mode'], duration = 4000, txt = '顶部'): DanmuLaneComment {
  return { id, at, mode, duration, txt }
}

describe('mobile danmu fixed/scroll lane guard', () => {
  it('allows either fixed mode in a two-lane portrait player while keeping a lane free', () => {
    const scheduler = new DanmuLaneScheduler()
    scheduler.configure({ laneCount: 2, fontSize: 14, containerWidth: 320 }, [
      comment('bottom', 0, 'bottom'), comment('busy', 100, 'top'), comment('top', 5000, 'top'),
    ], measure)
    expect(scheduler.fixedLane('bottom')).toBe(1)
    expect(scheduler.fixedLane('busy')).toBeUndefined()
    expect(scheduler.fixedLane('top')).toBe(0)
  })

  it('reserves non-overlapping top and bottom lanes for fixed comments', () => {
    const scheduler = new DanmuLaneScheduler()
    scheduler.configure({ laneCount: 6, fontSize: 20, containerWidth: 685 }, [
      comment('a', 0, 'top'),
      comment('b', 100, 'top'),
      comment('bottom-1', 150, 'bottom'),
      comment('c', 200, 'top'),
      comment('d', 4_500, 'top'),
    ], measure)
    expect(scheduler.fixedLane('a')).toBe(0)
    expect(scheduler.fixedLane('b')).toBe(1)
    // Bottom comments only use the bottom half of danmu.js channels (lanes 4..5 of 6).
    expect(scheduler.fixedLane('bottom-1')).toBe(4)
    // At most three lanes stay reserved so scrolling comments keep the rest.
    expect(scheduler.fixedLane('c')).toBeUndefined()
    expect(scheduler.fixedLane('d')).toBe(0)
  })

  it('keeps most lanes free when fixed comments are dense and drops fixed comments on one-lane players', () => {
    const dense = Array.from({ length: 4 }, (_, index) => comment(`top-${index}`, index * 100, 'top'))
    const four = new DanmuLaneScheduler()
    four.configure({ laneCount: 4, fontSize: 20, containerWidth: 685 }, dense, measure)
    expect(four.fixedLane('top-0')).toBe(0)
    expect(four.fixedLane('top-1')).toBeUndefined()
    expect(four.fixedLane('top-2')).toBeUndefined()
    const single = new DanmuLaneScheduler()
    single.configure({ laneCount: 1, fontSize: 20, containerWidth: 685 }, dense, measure)
    expect(single.fixedLane('top-0')).toBeUndefined()
  })

  it('reuses a fixed lane once the previous fixed comment has finished', () => {
    const scheduler = new DanmuLaneScheduler()
    scheduler.configure({ laneCount: 2, fontSize: 20, containerWidth: 685 }, [
      comment('first', 0, 'top'),
      comment('second', 4_600, 'top'),
    ], measure)
    expect(scheduler.fixedLane('first')).toBe(0)
    expect(scheduler.fixedLane('second')).toBe(0)
  })

  it('blocks scrolling comments only while their crossing interval meets a fixed comment', () => {
    const scheduler = new DanmuLaneScheduler()
    scheduler.configure({ laneCount: 3, fontSize: 20, containerWidth: 685 }, [
      comment('fixed', 10_000, 'top', 4000, '顶'),
    ], measure)
    expect(scheduler.fixedLane('fixed')).toBe(0)
    const bullet = { bulletWidth: 100, random: 0, moveV: (685 + 100) / 8_500 * 1000 }
    // Crosses the centered fixed band around 3.46s..5.04s after launch.
    expect(scheduler.scrollConflict(0, bullet, 0, 1, 685)).toBe(false)
    expect(scheduler.scrollConflict(0, bullet, 7_000, 1, 685)).toBe(true)
    expect(scheduler.scrollConflict(0, bullet, 12_000, 1, 685)).toBe(false)
    // Lane 1 has no fixed reservation.
    expect(scheduler.scrollConflict(1, bullet, 7_000, 1, 685)).toBe(false)
  })

  it('accounts for currently visible fixed comments and playback rate', () => {
    const scheduler = new DanmuLaneScheduler()
    scheduler.configure({ laneCount: 3, fontSize: 20, containerWidth: 685 }, [], measure)
    const bullet = { bulletWidth: 100, random: 0, moveV: (685 + 100) / 8_500 * 1000 }
    expect(scheduler.scrollConflict(0, bullet, 0, 1, 685, [{ width: 100, remainingWallMs: 4_000 }])).toBe(true)
    expect(scheduler.scrollConflict(0, bullet, 0, 1, 685, [{ width: 100, remainingWallMs: 3_000 }])).toBe(false)
    const fast = { ...bullet, moveV: bullet.moveV * 2 }
    expect(scheduler.scrollConflict(0, fast, 0, 2, 685, [{ width: 100, remainingWallMs: 2_500 }])).toBe(true)
  })

  it('patches danmu.js channel.addBullet to route scroll comments around reserved fixed lanes', () => {
    const scheduler = new DanmuLaneScheduler()
    scheduler.configure({ laneCount: 3, fontSize: 20, containerWidth: 685 }, [
      comment('fixed', 0, 'top'),
      comment('scroll-a', 0, 'scroll'),
      comment('scroll-b', 5_000, 'scroll'),
    ], measure)
    const rows = Array.from({ length: 3 }, (_, id) => ({
      id,
      queue: { scroll: [] as LaneGuardBullet[], top: [] as LaneGuardBullet[], bottom: [] as LaneGuardBullet[] },
      operating: { scroll: false, top: false, bottom: false },
      bookId: {},
    }))
    const player = { currentTime: 0, playbackRate: 1 } as HTMLVideoElement
    const channel = {
      channels: rows,
      channelHeight: 28,
      containerWidth: 685,
      containerHeight: 84,
      containerPos: { left: 0, right: 685, top: 0, bottom: 84, width: 685, height: 84 } as DOMRect,
      direction: 'r2l',
      danmu: { config: { area: { start: 0 }, bOffset: 0 }, player },
      addBullet: (_bullet?: LaneGuardBullet) => ({ result: false, message: 'original' }),
    }
    const engine = { main: { channel } }
    const uninstall = installDanmuLaneGuard(engine, scheduler)

    const makeBullet = (id: string, mode: LaneGuardBullet['mode']): LaneGuardBullet => {
      const element = { setAttribute() {}, getBoundingClientRect: () => ({ right: 0, left: 0 }) }
      return {
        id, mode, width: 100, height: 24, random: 0, moveV: (685 + 100) / 8_500 * 1000,
        duration: 8_500, el: element as unknown as HTMLElement,
        updateOffset(value: number) { this.random = value; return value },
      }
    }

    // A near-future fixed comment reserves lane 0; the scroll comment takes lane 1.
    const fixed = makeBullet('fixed', 'top')
    const first = channel.addBullet(fixed)
    expect(first.result).toBe(fixed)
    expect(fixed.channel_id).toEqual([0, 1])
    const secondFixed = makeBullet('fixed', 'top')
    expect(channel.addBullet(secondFixed).result).toBe(false)

    const scroll = makeBullet('scroll-a', 'scroll')
    const placed = channel.addBullet(scroll)
    expect(placed.result).toBe(scroll)
    expect(scroll.channel_id).toEqual([1, 1])
    expect(scroll.top).toBe(28)
    expect(rows[0]!.queue.scroll).toEqual([])
    expect(rows[1]!.queue.scroll).toEqual([scroll])

    // Later, once the fixed comment has ended, the lane is available again; simulate expiry.
    rows[0]!.queue.top = []
    player.currentTime = 9
    const later = makeBullet('scroll-b', 'scroll')
    // Lane 0 now only conflicts through its past reservation, which has finished.
    const result = channel.addBullet(later)
    expect(result.result).toBe(later)
    expect(later.channel_id).toEqual([0, 1])
    uninstall()
  })
})
