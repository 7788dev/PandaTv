import type { DanmuColorMode } from '../contract/types'
import type { DanmuTuple } from '../shared/api'

export interface DanmuRenderOptions {
  opacity: number
  fontSize: number
  area: number
  speed: number
  topInset?: number
  bottomInset?: number
  colorMode?: DanmuColorMode
  blockWords?: readonly string[]
}

export interface ActiveDanmu {
  text: string
  rawColor: number
  colorHex: string
  mode: 1 | 4 | 5
  lane: number
  width: number
  x: number
  y: number
  vx: number
  spawnVideoTime: number
  expireVideoTime: number
}

const MAX_ACTIVE_ITEMS = 80
const FIXED_DURATION_SEC = 4.0
const SCROLL_BASE_DURATION_SEC = 8.5
const MIN_LANE_GAP_PX = 28
const MAX_MEASURE_CACHE = 512

/**
 * Curated high-contrast cinema palette for colorful danmu mode.
 * Every swatch maintains strong readability against dark video frames with stroke outlines.
 */
export const COLORFUL_DANMU_PALETTE = [
  '#ffd166',
  '#7ce8ff',
  '#ff8fa3',
  '#8cf0b5',
  '#c8a8ff',
  '#ffa96b',
  '#fff275',
  '#73d2de',
  '#ff9cee',
  '#ffffff',
] as const

export function colorIntToHex(color: number): string {
  const safe = Number.isFinite(color) ? Math.max(0, Math.min(0xffffff, Math.floor(color))) : 0xffffff
  return '#' + safe.toString(16).padStart(6, '0')
}

function hashDanmuSeed(text: string, time: number): number {
  let h = 2166136261 >>> 0
  const bucket = Math.round(time * 10)
  h ^= bucket & 0xff
  h = Math.imul(h, 16777619)
  h ^= (bucket >>> 8) & 0xff
  h = Math.imul(h, 16777619)
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * Resolves the display color for a comment under the active color mode:
 * - `white`: forces crisp `#ffffff`
 * - `original`: preserves the platform's original comment color
 * - `colorful`: preserves legible non-white platform colors and deterministically
 *   assigns vivid palette colors to plain white / near-black comments.
 */
export function resolveDanmuColor(
  rawColor: number,
  text: string,
  time: number,
  mode: DanmuColorMode = 'colorful',
): string {
  if (mode === 'white') return '#ffffff'
  const safe = Number.isFinite(rawColor) ? Math.max(0, Math.min(0xffffff, Math.floor(rawColor))) : 0xffffff
  if (mode === 'original') return colorIntToHex(safe)
  const r = (safe >> 16) & 0xff
  const g = (safe >> 8) & 0xff
  const b = safe & 0xff
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b
  if (safe !== 0xffffff && luminance >= 56) return colorIntToHex(safe)
  const idx = hashDanmuSeed(text, time) % COLORFUL_DANMU_PALETTE.length
  return COLORFUL_DANMU_PALETTE[idx]!
}

export function normalizeBlockWords(words?: readonly string[]): string[] {
  if (!words?.length) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of words) {
    const word = raw.trim().toLowerCase()
    if (!word || seen.has(word)) continue
    seen.add(word)
    out.push(word)
  }
  return out
}

export function isDanmuBlocked(text: string, normalizedBlockWords: readonly string[]): boolean {
  if (!normalizedBlockWords.length) return false
  const lower = text.toLowerCase()
  for (let i = 0; i < normalizedBlockWords.length; i++) {
    if (lower.includes(normalizedBlockWords[i]!)) return true
  }
  return false
}

export function countBlockedDanmu(comments: readonly DanmuTuple[], words?: readonly string[]): number {
  const normalized = normalizeBlockWords(words)
  if (!normalized.length || !comments.length) return 0
  let count = 0
  for (let i = 0; i < comments.length; i++) {
    if (isDanmuBlocked(comments[i]![3], normalized)) count++
  }
  return count
}

/**
 * Binary search for the first comment with timestamp >= targetTime.
 */
export function lowerBoundComment(comments: readonly DanmuTuple[], targetTime: number): number {
  let lo = 0
  let hi = comments.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (comments[mid]![0] < targetTime) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Lightweight, allocation-conscious danmu layout & Canvas2D renderer.
 * Avoids DOM node churn, bounds active onscreen items, and handles arbitrary seeks in O(log N).
 */
export class DanmuEngine {
  private comments: readonly DanmuTuple[] = []
  private cursor = 0
  private lastVideoTime = -1
  private active: ActiveDanmu[] = []
  private scrollLanes: Array<ActiveDanmu | undefined> = []
  private topLanes: Array<ActiveDanmu | undefined> = []
  private bottomLanes: Array<ActiveDanmu | undefined> = []
  private widthCache = new Map<string, number>()
  private cachedFontSize = 0
  private lastClearedEmpty = true
  private blockWordsKey = ''
  private normalizedBlocks: string[] = []

  setComments(comments: readonly DanmuTuple[], currentVideoTime = 0): void {
    this.comments = comments
    this.reset(currentVideoTime)
  }

  reset(videoTime = 0): void {
    this.active.length = 0
    this.scrollLanes.length = 0
    this.topLanes.length = 0
    this.bottomLanes.length = 0
    this.lastVideoTime = videoTime
    this.cursor = lowerBoundComment(this.comments, Math.max(0, videoTime))
  }

  dispose(): void {
    this.comments = []
    this.active.length = 0
    this.scrollLanes.length = 0
    this.topLanes.length = 0
    this.bottomLanes.length = 0
    this.widthCache.clear()
  }

  activeCount(): number {
    return this.active.length
  }

  private syncBlockWords(words?: readonly string[]): readonly string[] {
    const key = words?.length ? words.join('\u0000') : ''
    if (key !== this.blockWordsKey) {
      this.blockWordsKey = key
      this.normalizedBlocks = normalizeBlockWords(words)
    }
    return this.normalizedBlocks
  }

  private clearLaneRef(item: ActiveDanmu): void {
    if (item.mode === 1 && this.scrollLanes[item.lane] === item) this.scrollLanes[item.lane] = undefined
    else if (item.mode === 5 && this.topLanes[item.lane] === item) this.topLanes[item.lane] = undefined
    else if (item.mode === 4 && this.bottomLanes[item.lane] === item) this.bottomLanes[item.lane] = undefined
  }

  private measureTextWidth(text: string, fontSize: number, measure?: (t: string) => number): number {
    if (this.cachedFontSize !== fontSize) {
      this.widthCache.clear()
      this.cachedFontSize = fontSize
    }
    const hit = this.widthCache.get(text)
    if (hit !== undefined) return hit
    const width = measure ? measure(text) : text.length * fontSize * 0.92
    if (this.widthCache.size >= MAX_MEASURE_CACHE) {
      const oldest = this.widthCache.keys().next().value
      if (oldest !== undefined) this.widthCache.delete(oldest)
    }
    this.widthCache.set(text, width)
    return width
  }

  private allocateScrollLane(
    laneCount: number,
    width: number,
    itemWidth: number,
    vx: number,
    videoTime: number,
  ): number {
    for (let i = 0; i < laneCount; i++) {
      const prev = this.scrollLanes[i]
      if (!prev) return i
      // Previous comment's right edge must have entered viewport with breathing room.
      const prevRight = prev.x + prev.width
      if (prevRight > width - MIN_LANE_GAP_PX) continue
      // Also ensure faster new comment won't collide with slower previous comment before prev exits.
      const prevRemainingSec = Math.max(0, prevRight / Math.max(1, prev.vx))
      const newLeadTravel = vx * prevRemainingSec
      if (width - newLeadTravel > MIN_LANE_GAP_PX) return i
      if (prev.expireVideoTime <= videoTime) return i
    }
    return -1
  }

  private allocateFixedLane(lanes: Array<ActiveDanmu | undefined>, laneCount: number, videoTime: number): number {
    for (let i = 0; i < laneCount; i++) {
      const prev = lanes[i]
      if (!prev || prev.expireVideoTime <= videoTime) return i
    }
    return -1
  }

  /**
   * Advances simulation to `videoTime` and updates positions of active danmu items.
   */
  step(
    videoTime: number,
    viewportWidth: number,
    viewportHeight: number,
    options: DanmuRenderOptions,
    measure?: (text: string) => number,
  ): readonly ActiveDanmu[] {
    if (viewportWidth <= 0 || viewportHeight <= 0 || !this.comments.length) {
      this.active.length = 0
      return this.active
    }

    const colorMode = options.colorMode ?? 'colorful'
    const blocks = this.syncBlockWords(options.blockWords)

    const jumped = this.lastVideoTime < 0 || videoTime < this.lastVideoTime - 0.15 || videoTime - this.lastVideoTime > 1.5
    if (jumped) {
      this.reset(videoTime)
    }

    const dt = jumped ? 0 : Math.max(0, Math.min(0.25, videoTime - this.lastVideoTime))
    this.lastVideoTime = videoTime

    const fontSize = Math.max(14, Math.min(36, options.fontSize))
    const lineHeight = Math.round(fontSize * 1.38)
    const topMargin = Math.max(12, Math.round(viewportHeight * 0.04))
    const topInset = Math.min(Math.max(0, options.topInset ?? 0), viewportHeight * 0.18)
    const bottomInset = Math.min(Math.max(0, options.bottomInset ?? 0), viewportHeight * 0.26)
    const safeTop = topMargin + topInset
    const safeBottom = topMargin + bottomInset
    const usableHeight = Math.max(lineHeight, Math.floor((viewportHeight - safeTop - safeBottom) * Math.max(0.2, Math.min(1, options.area))))
    const laneCount = Math.max(1, Math.floor(usableHeight / lineHeight))
    const speedFactor = Math.max(0.5, Math.min(2, options.speed))

    // Advance & prune existing active items in-place.
    let writeIdx = 0
    for (let i = 0; i < this.active.length; i++) {
      const item = this.active[i]!
      if (blocks.length && isDanmuBlocked(item.text, blocks)) {
        this.clearLaneRef(item)
        continue
      }
      if (item.mode === 1) {
        item.x -= item.vx * dt
        if (item.x + item.width < -16) {
          this.clearLaneRef(item)
          continue
        }
      } else if (videoTime >= item.expireVideoTime) {
        this.clearLaneRef(item)
        continue
      }
      item.colorHex = resolveDanmuColor(item.rawColor, item.text, item.spawnVideoTime, colorMode)
      this.active[writeIdx++] = item
    }
    this.active.length = writeIdx

    // Spawn newly due comments up to videoTime.
    let spawnedThisTick = 0
    while (this.cursor < this.comments.length) {
      const tuple = this.comments[this.cursor]!
      if (tuple[0] > videoTime) break
      this.cursor++

      // Drop stale comments if lagging far behind or already at active cap.
      if (videoTime - tuple[0] > 0.8) continue
      if (this.active.length >= MAX_ACTIVE_ITEMS || spawnedThisTick >= 12) continue

      const [t, mode, color, text] = tuple
      if (blocks.length && isDanmuBlocked(text, blocks)) continue

      const itemWidth = this.measureTextWidth(text, fontSize, measure)
      const colorHex = resolveDanmuColor(color, text, t, colorMode)

      if (mode === 1) {
        const travel = viewportWidth + itemWidth
        const duration = SCROLL_BASE_DURATION_SEC / speedFactor
        const vx = travel / Math.max(2, duration)
        const lane = this.allocateScrollLane(laneCount, viewportWidth, itemWidth, vx, videoTime)
        if (lane < 0) continue
        const lag = Math.max(0, videoTime - t)
        const item: ActiveDanmu = {
          text,
          rawColor: color,
          colorHex,
          mode: 1,
          lane,
          width: itemWidth,
          x: viewportWidth - vx * lag,
          y: safeTop + lane * lineHeight,
          vx,
          spawnVideoTime: t,
          expireVideoTime: t + duration,
        }
        this.scrollLanes[lane] = item
        this.active.push(item)
        spawnedThisTick++
      } else {
        const fixedLimit = Math.max(1, Math.min(laneCount, 6))
        const lanes = mode === 5 ? this.topLanes : this.bottomLanes
        const lane = this.allocateFixedLane(lanes, fixedLimit, videoTime)
        if (lane < 0) continue
        const y = mode === 5
          ? safeTop + lane * lineHeight
          : Math.max(safeTop, viewportHeight - safeBottom - (lane + 1) * lineHeight)
        const item: ActiveDanmu = {
          text,
          rawColor: color,
          colorHex,
          mode,
          lane,
          width: itemWidth,
          x: Math.max(8, (viewportWidth - itemWidth) / 2),
          y,
          vx: 0,
          spawnVideoTime: t,
          expireVideoTime: t + FIXED_DURATION_SEC,
        }
        lanes[lane] = item
        this.active.push(item)
        spawnedThisTick++
      }
    }

    return this.active
  }

  private paint(
    ctx: CanvasRenderingContext2D,
    viewportWidth: number,
    viewportHeight: number,
    options: DanmuRenderOptions,
  ): void {
    if (!this.active.length) {
      if (!this.lastClearedEmpty) {
        ctx.clearRect(0, 0, viewportWidth, viewportHeight)
        this.lastClearedEmpty = true
      }
      return
    }

    const fontSize = Math.max(14, Math.min(36, options.fontSize))
    this.lastClearedEmpty = false
    ctx.clearRect(0, 0, viewportWidth, viewportHeight)
    ctx.font = `600 ${fontSize}px "Inter Variable","Noto Sans SC Variable","PingFang SC","Microsoft YaHei UI",sans-serif`
    ctx.globalAlpha = Math.max(0.2, Math.min(1, options.opacity))
    ctx.textBaseline = 'top'
    ctx.lineJoin = 'round'
    ctx.lineWidth = Math.max(2.4, fontSize * 0.14)
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.78)'

    for (let i = 0; i < this.active.length; i++) {
      const item = this.active[i]!
      const x = Math.round(item.x)
      const y = Math.round(item.y)
      ctx.strokeText(item.text, x, y)
      ctx.fillStyle = item.colorHex
      ctx.fillText(item.text, x, y)
    }
    ctx.globalAlpha = 1
  }

  /**
   * Immediately applies updated visual/filter options (colorMode, opacity, blockWords, fontSize)
   * to currently active onscreen items and repaints without advancing video time — ideal while paused.
   */
  refreshOptions(
    ctx: CanvasRenderingContext2D,
    viewportWidth: number,
    viewportHeight: number,
    options: DanmuRenderOptions,
  ): void {
    if (viewportWidth <= 0 || viewportHeight <= 0) return
    const colorMode = options.colorMode ?? 'colorful'
    const blocks = this.syncBlockWords(options.blockWords)
    let writeIdx = 0
    for (let i = 0; i < this.active.length; i++) {
      const item = this.active[i]!
      if (blocks.length && isDanmuBlocked(item.text, blocks)) {
        this.clearLaneRef(item)
        continue
      }
      item.colorHex = resolveDanmuColor(item.rawColor, item.text, item.spawnVideoTime, colorMode)
      this.active[writeIdx++] = item
    }
    this.active.length = writeIdx
    this.paint(ctx, viewportWidth, viewportHeight, options)
  }

  /**
   * Renders active items onto a 2D canvas context with crisp stroke outline and zero shadowBlur overhead.
   */
  draw(
    ctx: CanvasRenderingContext2D,
    videoTime: number,
    viewportWidth: number,
    viewportHeight: number,
    options: DanmuRenderOptions,
  ): void {
    const fontSize = Math.max(14, Math.min(36, options.fontSize))
    ctx.font = `600 ${fontSize}px "Inter Variable","Noto Sans SC Variable","PingFang SC","Microsoft YaHei UI",sans-serif`
    this.step(videoTime, viewportWidth, viewportHeight, options, t => ctx.measureText(t).width)
    this.paint(ctx, viewportWidth, viewportHeight, options)
  }
}
