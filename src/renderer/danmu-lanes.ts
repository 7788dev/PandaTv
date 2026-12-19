type DanmuMode = 'scroll' | 'top' | 'bottom'

export interface DanmuLaneComment {
  id: string
  /** Timestamp in media milliseconds. */
  at: number
  mode: DanmuMode
  duration: number
  txt: string
}

export interface DanmuLaneLayout {
  laneCount: number
  fontSize: number
  containerWidth: number
  playbackRate?: number
}

export interface FixedLaneReservation {
  start: number
  end: number
  width: number
}

export interface ActiveFixedBand {
  width: number
  remainingWallMs: number
}

export interface ScrollGeometry {
  bulletWidth: number
  random: number
  moveV: number
}

type MeasureText = (text: string, fontSize: number) => number

/** Extra time a fixed comment may stay visible after its timestamp window tick jitter. */
const FIXED_TAIL_MS = 500
const FIXED_WIDTH_SCALE = 1.08
const FIXED_WIDTH_MARGIN = 24

function laneRange(first: number, last: number): number[] {
  const out: number[] = []
  for (let lane = first; lane <= last; lane++) out.push(lane)
  return out
}

/**
 * Reserves fixed-comment (top/bottom) lanes ahead of time so scrolling comments
 * can route around them instead of danmu.js placing each mode in independent
 * queues and drawing fixed comments on top of scrolling ones.
 */
export class DanmuLaneScheduler {
  private laneCount = 0
  private reservations: FixedLaneReservation[][] = []
  private fixedLanes = new Map<string, { lane: number; width: number }>()

  configure(layout: DanmuLaneLayout, comments: readonly DanmuLaneComment[], measure: MeasureText): void {
    const laneCount = Math.max(0, Math.floor(layout.laneCount))
    this.laneCount = laneCount
    this.reservations = Array.from({ length: laneCount }, () => [])
    this.fixedLanes.clear()
    if (!laneCount) return
    const rate = layout.playbackRate !== undefined && Number.isFinite(layout.playbackRate) && layout.playbackRate > 0
      ? layout.playbackRate : 1
    const topLast = Math.min(laneCount - 2, Math.floor(laneCount / 2))
    const topLanes = laneRange(0, topLast)
    const bottomLanes = laneRange(topLast + 1, laneCount - 1)
    // Keep the majority of lanes free of fixed reservations so scrolling comments
    // keep flowing when top/bottom comments are dense.
    const maxReserved = laneCount >= 2 ? Math.max(1, laneCount - 3) : 0
    const fixed = comments
      .map((comment, index) => ({ comment, index }))
      .filter(({ comment }) => comment.mode === 'top' || comment.mode === 'bottom')
      .sort((left, right) => left.comment.at - right.comment.at || left.index - right.index)
    for (const { comment } of fixed) {
      if (!maxReserved) continue
      const lanes = comment.mode === 'top' ? topLanes : bottomLanes
      if (!lanes.length) continue
      const start = Math.max(0, comment.at)
      const end = start + Math.max(0, comment.duration) * rate + FIXED_TAIL_MS
      // Reservations are appended in start-time order and never overlap within a lane.
      const overlaps = (lane: number) => {
        const entries = this.reservations[lane]!
        return entries.length > 0 && start < entries[entries.length - 1]!.end
      }
      let busy = 0
      for (let lane = 0; lane < laneCount; lane++) if (overlaps(lane)) busy++
      if (busy >= maxReserved) continue
      const width = measure(comment.txt, layout.fontSize) * FIXED_WIDTH_SCALE + FIXED_WIDTH_MARGIN
      for (const lane of lanes) {
        if (overlaps(lane)) continue
        this.reservations[lane]!.push({ start, end, width })
        this.fixedLanes.set(comment.id, { lane, width })
        break
      }
    }
  }

  fixedLane(id: string): number | undefined {
    return this.fixedLanes.get(id)?.lane
  }

  /** Whether a scrolling comment launched now would visually hit a fixed comment in this lane. */
  scrollConflict(
    lane: number,
    bullet: ScrollGeometry,
    nowMs: number,
    rate: number,
    containerWidth: number,
    activeFixed: readonly ActiveFixedBand[] = [],
  ): boolean {
    const playbackRate = Number.isFinite(rate) && rate > 0 ? rate : 1
    // bullet.moveV is px per wall second including playback rate; convert to px per media ms.
    const speed = bullet.moveV / (playbackRate * 1000)
    if (!(speed > 0) || !(containerWidth > 0)) return false
    const startX = containerWidth + Math.max(0, bullet.random || 0)
    const crosses = (fixedWidth: number): { enter: number; leave: number } => {
      const bandLeft = Math.max(0, containerWidth / 2 - fixedWidth / 2)
      const bandRight = Math.min(containerWidth, containerWidth / 2 + fixedWidth / 2)
      return {
        enter: nowMs + Math.max(0, (startX - bandRight) / speed),
        leave: nowMs + Math.max(0, (startX + bullet.bulletWidth - bandLeft) / speed),
      }
    }
    const reserved = this.reservations[lane] ?? []
    let first = 0, end = reserved.length
    while (first < end) {
      const middle = Math.floor((first + end) / 2)
      if (reserved[middle]!.end <= nowMs) first = middle + 1
      else end = middle
    }
    const offScreen = nowMs + (startX + bullet.bulletWidth) / speed
    for (let index = first; index < reserved.length; index++) {
      const entry = reserved[index]!
      if (entry.start >= offScreen) break
      const { enter, leave } = crosses(entry.width)
      if (leave > entry.start && enter < entry.end) return true
    }
    for (const fixed of activeFixed) {
      if (!(fixed.remainingWallMs > 0)) continue
      const end = nowMs + fixed.remainingWallMs * playbackRate
      const { enter, leave } = crosses(fixed.width)
      if (leave > nowMs && enter < end) return true
    }
    return false
  }
}

export interface LaneGuardBullet {
  id: string
  mode: DanmuMode
  width: number
  height: number
  random: number
  moveV: number
  duration: number
  el: HTMLElement
  prior?: boolean
  status?: string
  startTime?: number
  options?: { duration?: number }
  updateOffset(offset: number, silent?: boolean): unknown
  channel_id?: [number, number]
  top?: number
}

interface LaneRow {
  id?: number
  queue: Record<DanmuMode, LaneGuardBullet[]>
  operating: Record<DanmuMode, boolean>
  bookId: Partial<Record<DanmuMode, string>>
}

interface ChannelInternals {
  channels: LaneRow[]
  channelHeight: number
  channelWidth?: number
  containerWidth: number
  containerHeight: number
  containerPos: DOMRect
  direction: string
  danmu?: {
    config?: { area?: { start?: number }; bOffset?: number }
    player?: HTMLVideoElement | null
    main?: { playRate?: number }
  }
  addBullet(bullet: LaneGuardBullet): { result: LaneGuardBullet | false; message: string }
}

function assignLane(channel: ChannelInternals, bullet: LaneGuardBullet, lane: number, span: number): void {
  for (let row = lane; row < lane + span; row++) {
    const entry = channel.channels[row]!
    entry.operating[bullet.mode] = true
    entry.queue[bullet.mode].unshift(bullet)
    if (bullet.prior) delete entry.bookId[bullet.mode]
    entry.operating[bullet.mode] = false
  }
  bullet.channel_id = [lane, span]
  bullet.el.setAttribute('data-line-index', String(lane + 1))
  bullet.top = lane * (channel.channelHeight || 0)
  const areaStart = channel.danmu?.config?.area?.start
  if (areaStart) bullet.top += channel.containerHeight * areaStart
}

function activeScrollHitsFixed(channel: ChannelInternals, row: LaneRow, fixedWidth: number, durationWallMs: number): boolean {
  const width = channel.containerWidth
  if (!(width > 0) || !(fixedWidth > 0) || !(durationWallMs > 0)) return false
  const bandLeft = width / 2 - fixedWidth / 2
  const bandRight = width / 2 + fixedWidth / 2
  const leftOffset = channel.containerPos.left
  for (const scroll of row.queue.scroll) {
    if (!scroll?.el) continue
    const rect = scroll.el.getBoundingClientRect()
    const left = rect.left - leftOffset
    const travel = (scroll.moveV > 0 ? scroll.moveV / 1000 : 0) * durationWallMs
    if (left - travel < bandRight && left + (scroll.width || 0) > bandLeft) return true
  }
  return false
}

function activeFixedBands(row: LaneRow): ActiveFixedBand[] {
  const now = Date.now()
  const bands: ActiveFixedBand[] = []
  for (const mode of ['top', 'bottom'] as const) {
    for (const bullet of row.queue[mode]) {
      if (!bullet) continue
      const declared = bullet.options?.duration ?? bullet.duration ?? 0
      const elapsed = bullet.startTime === undefined ? 0 : now - bullet.startTime
      const remainingWallMs = Math.max(0, declared - elapsed)
      if (remainingWallMs > 0) bands.push({ width: bullet.width || 0, remainingWallMs })
    }
  }
  return bands
}

function addBulletWithLanes(
  this: ChannelInternals,
  bullet: LaneGuardBullet,
  scheduler: DanmuLaneScheduler,
  original: ChannelInternals['addBullet'],
): { result: LaneGuardBullet | false; message: string } {
  const channel = this
  const channels = channel.channels
  if (!channels?.length || channel.direction !== 'r2l') return original.call(channel, bullet)
  const laneHeight = channel.channelHeight || 1
  const span = Math.ceil(bullet.height / laneHeight)
  if (span !== 1) return original.call(channel, bullet)
  for (const row of channels) {
    if (row.queue[bullet.mode].some(item => item.id === bullet.id)) {
      return { result: false, message: `exited, channelOrder=${row.id ?? ''},danmu_id=${bullet.id}` }
    }
  }
  if (span > channels.length) return { result: false, message: `exceed channels.length, occupy=${span},channelsSize=${channels.length}` }
  const player = channel.danmu?.player ?? null
  const rate = player && Number.isFinite(player.playbackRate) && player.playbackRate > 0 ? player.playbackRate : 1
  const nowMs = (player && Number.isFinite(player.currentTime) ? player.currentTime : 0) * 1000

  if (bullet.mode === 'top' || bullet.mode === 'bottom') {
    const lane = scheduler.fixedLane(bullet.id)
    if (lane === undefined || lane < 0 || lane >= channels.length) {
      return { result: false, message: 'reserved fixed lane unavailable' }
    }
    const row = channels[lane]!
    if (row.operating[bullet.mode] || row.queue[bullet.mode].length > 0 ||
        activeScrollHitsFixed(channel, row, bullet.width, bullet.options?.duration ?? bullet.duration)) {
      return { result: false, message: 'reserved fixed lane busy' }
    }
    assignLane(channel, bullet, lane, 1)
    return { result: bullet, message: 'success' }
  }

  let chosen = -1
  for (let first = 0; first <= channels.length - span; first += span) {
    let free = true
    for (let rowIndex = first; rowIndex < first + span; rowIndex++) {
      const row = channels[rowIndex]!
      if (row.operating.scroll || (row.bookId.scroll && row.bookId.scroll !== bullet.id)) {
        free = false
        break
      }
      if (scheduler.scrollConflict(rowIndex, {
        bulletWidth: bullet.width, random: bullet.random, moveV: bullet.moveV,
      }, nowMs, rate, channel.containerWidth, activeFixedBands(row))) {
        free = false
        break
      }
      row.operating.scroll = true
      const head = row.queue.scroll[0]
      if (head) {
        const rect = head.el.getBoundingClientRect()
        if (rect.right >= channel.containerPos.right) {
          free = false
          row.operating.scroll = false
          break
        }
        const remaining = rect.right - channel.containerPos.left
        const headSpeed = head.moveV
        const exitTime = remaining / headSpeed
        const gap = channel.containerWidth + bullet.random - remaining
        const speed = bullet.moveV
        if (speed > headSpeed) {
          const offsetBase = channel.danmu?.config?.bOffset ?? 0
          const catchTime = gap / (speed - headSpeed)
          if (exitTime + offsetBase >= catchTime) {
            const shift = exitTime * speed - channel.containerPos.width
            if (shift > 0) bullet.updateOffset(shift + (1 + Math.ceil(5 * Math.random())))
          }
        }
      }
      row.operating.scroll = false
    }
    if (free) {
      chosen = first
      break
    }
  }
  if (chosen === -1) return { result: false, message: 'no surplus will right' }
  assignLane(channel, bullet, chosen, span)
  return { result: bullet, message: 'success' }
}

/** Installs the lane-aware `addBullet` on a danmu.js engine instance. */
export function installDanmuLaneGuard(engine: unknown, scheduler: DanmuLaneScheduler): () => void {
  const channel = (engine as { main?: { channel?: ChannelInternals } } | undefined)?.main?.channel
  if (!channel || typeof channel.addBullet !== 'function') return () => {}
  const original = channel.addBullet
  const patched = function (this: ChannelInternals, bullet: LaneGuardBullet) {
    return addBulletWithLanes.call(this, bullet, scheduler, original)
  }
  channel.addBullet = patched
  return () => {
    if (channel.addBullet === patched) channel.addBullet = original
  }
}
