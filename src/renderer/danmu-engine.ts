import type { DanmuColorMode } from '../contract/types'
import type { DanmuTuple } from '../shared/api'

export interface DanmuRenderOptions {
  opacity: number
  fontSize: number
  area: number
  speed: number
  topPadding?: number
  bottomPadding?: number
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
  expireVideoTime: number
}

interface DanmuLayout {
  width: number
  fontSize: number
  lineHeight: number
  top: number
  laneCount: number
  upperLanes: number
  speed: number
}

const MAX_ACTIVE_ITEMS = 80
const FIXED_DURATION_SEC = 4.0
const SCROLL_BASE_DURATION_SEC = 8.5
const MIN_LANE_GAP_PX = 28
const MAX_MEASURE_CACHE = 512

function laneLimit(mode: ActiveDanmu['mode'], layout: DanmuLayout): number {
  return mode === 1 ? layout.upperLanes : Math.min(layout.upperLanes, 6)
}

function laneRow(mode: ActiveDanmu['mode'], lane: number, layout: DanmuLayout): number {
  return mode === 4 ? layout.laneCount - 1 - lane : lane
}

function canFollow(previous: ActiveDanmu, x: number, vx: number): boolean {
  if (previous.mode !== 1) return false
  const right = previous.x + previous.width
  return right <= 0 || (x - right >= MIN_LANE_GAP_PX && x - vx * right / previous.vx >= MIN_LANE_GAP_PX)
}

export function colorIntToHex(color: number): string {
  const safe = Number.isFinite(color) ? Math.max(0, Math.min(0xffffff, Math.floor(color))) : 0xffffff
  return '#' + safe.toString(16).padStart(6, '0')
}

export function resolveDanmuColor(rawColor: number, mode: DanmuColorMode = 'colorful'): string {
  if (mode === 'white') return '#ffffff'
  const safe = Number.isFinite(rawColor) ? Math.max(0, Math.min(0xffffff, Math.floor(rawColor))) : 0xffffff
  if (mode === 'original') return colorIntToHex(safe)
  const r = (safe >> 16) & 0xff
  const g = (safe >> 8) & 0xff
  const b = safe & 0xff
  const chroma = Math.max(r, g, b) - Math.min(r, g, b)
  if (chroma < 12) return '#f6f5f3'

  // Preserve the source hue while lifting dark colors and softening saturated ones.
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
  const brightness = Math.max(196, luma * 0.75 + 255 * 0.25)
  const scale = Math.min(0.75, 84 / chroma)
  const channel = (value: number) => Math.min(255, Math.round(brightness + (value - luma) * scale))
  return colorIntToHex((channel(r) << 16) | (channel(g) << 8) | channel(b))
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
  private lanes: Array<ActiveDanmu | undefined> = []
  private layout?: DanmuLayout
  private colorMode: DanmuColorMode = 'colorful'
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
    this.lanes.length = 0
    this.lastVideoTime = videoTime
    this.cursor = lowerBoundComment(this.comments, Math.max(0, videoTime))
  }

  dispose(): void {
    this.comments = []
    this.active.length = 0
    this.lanes.length = 0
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

  private arrange(
    width: number,
    height: number,
    options: DanmuRenderOptions,
    videoTime: number,
    dt: number,
    measure?: (text: string) => number,
  ): DanmuLayout {
    const fontSize = Math.max(14, Math.min(36, options.fontSize))
    const lineHeight = Math.round(fontSize * 1.38)
    const maxPadding = Math.max(0, (height - lineHeight) / 2)
    const defaultPadding = Math.min(Math.max(12, Math.round(height * 0.04)), maxPadding)
    const top = options.topPadding ?? defaultPadding
    const bottom = options.bottomPadding ?? defaultPadding
    const usableHeight = Math.max(0, height - top - bottom)
    const laneCount = Math.floor(usableHeight / lineHeight)
    const upperLanes = Math.min(laneCount, Math.max(1, Math.floor(usableHeight * Math.max(0.2, Math.min(1, options.area)) / lineHeight)))
    const speed = Math.max(0.5, Math.min(2, options.speed))
    const previous = this.layout
    const layout = previous && previous.width === width && previous.fontSize === fontSize && previous.top === top &&
      previous.laneCount === laneCount && previous.upperLanes === upperLanes && previous.speed === speed
      ? previous
      : { width, fontSize, lineHeight, top, laneCount, upperLanes, speed }
    this.layout = layout

    const blocks = this.syncBlockWords(options.blockWords)
    const colorMode = options.colorMode ?? 'colorful'
    const recolor = colorMode !== this.colorMode
    this.colorMode = colorMode
    this.lanes.length = 0
    let kept = 0
    for (const item of this.active) {
      if (item.lane >= laneLimit(item.mode, layout) || isDanmuBlocked(item.text, blocks)) continue
      if (item.mode === 1) {
        item.x -= item.vx * dt
        if (item.x + item.width < -16) continue
      } else if (item.expireVideoTime <= videoTime) continue

      const row = laneRow(item.mode, item.lane, layout)
      if (layout !== previous && previous) {
        // Keep the comment at the same point in its journey when the picture or font resizes.
        const progress = (previous.width - item.x) / (previous.width + item.width)
        if (fontSize !== previous.fontSize) item.width = this.measureTextWidth(item.text, fontSize, measure)
        const travel = width + item.width
        item.x = item.mode === 1 ? width - progress * travel : Math.max(8, (width - item.width) / 2)
        if (item.mode === 1) item.vx = travel * speed / SCROLL_BASE_DURATION_SEC
        item.y = top + row * lineHeight

        const occupant = this.lanes[row]
        if (occupant && (item.mode !== 1 || !canFollow(occupant, item.x, item.vx))) continue
      }
      if (recolor) item.colorHex = resolveDanmuColor(item.rawColor, colorMode)
      this.lanes[row] = item
      this.active[kept++] = item
    }
    this.active.length = kept
    return layout
  }

  private allocateLane(mode: ActiveDanmu['mode'], layout: DanmuLayout, x: number, vx: number): number {
    const limit = laneLimit(mode, layout)
    for (let lane = 0; lane < limit; lane++) {
      const occupant = this.lanes[laneRow(mode, lane, layout)]
      if (!occupant || (mode === 1 && canFollow(occupant, x, vx))) return lane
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
    const layout = this.arrange(viewportWidth, viewportHeight, options, videoTime, dt, measure)
    const duration = SCROLL_BASE_DURATION_SEC / layout.speed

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

      const itemWidth = this.measureTextWidth(text, layout.fontSize, measure)
      const scrolling = mode === 1
      const vx = scrolling ? (viewportWidth + itemWidth) / duration : 0
      const x = scrolling ? viewportWidth - vx * (videoTime - t) : Math.max(8, (viewportWidth - itemWidth) / 2)
      const lane = this.allocateLane(mode, layout, x, vx)
      if (lane < 0) continue
      const row = laneRow(mode, lane, layout)
      const item: ActiveDanmu = {
        text,
        rawColor: color,
        colorHex: resolveDanmuColor(color, colorMode),
        mode,
        lane,
        width: itemWidth,
        x,
        y: layout.top + row * layout.lineHeight,
        vx,
        expireVideoTime: t + (scrolling ? duration : FIXED_DURATION_SEC),
      }
      this.lanes[row] = item
      this.active.push(item)
      spawnedThisTick++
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

    this.lastClearedEmpty = false
    ctx.clearRect(0, 0, viewportWidth, viewportHeight)
    ctx.globalAlpha = Math.max(0.2, Math.min(1, options.opacity))
    ctx.textBaseline = 'top'
    const pixelRatio = ctx.canvas.width / viewportWidth
    ctx.shadowColor = 'rgba(0, 0, 0, 0.64)'
    ctx.shadowBlur = 1.5 * pixelRatio
    ctx.shadowOffsetY = pixelRatio

    for (let i = 0; i < this.active.length; i++) {
      const item = this.active[i]!
      const x = Math.round(item.x)
      const y = Math.round(item.y)
      ctx.fillStyle = item.colorHex
      ctx.fillText(item.text, x, y)
    }
    ctx.globalAlpha = 1
  }

  private setFont(ctx: CanvasRenderingContext2D, options: DanmuRenderOptions): void {
    const fontSize = Math.max(14, Math.min(36, options.fontSize))
    ctx.font = `500 ${fontSize}px "Inter Variable","Noto Sans SC Variable","PingFang SC","Microsoft YaHei UI",sans-serif`
  }

  /**
   * Reflows and repaints active comments without advancing video time.
   */
  refreshOptions(
    ctx: CanvasRenderingContext2D,
    viewportWidth: number,
    viewportHeight: number,
    options: DanmuRenderOptions,
  ): void {
    if (viewportWidth <= 0 || viewportHeight <= 0) return
    this.setFont(ctx, options)
    this.arrange(viewportWidth, viewportHeight, options, this.lastVideoTime, 0, text => ctx.measureText(text).width)
    this.paint(ctx, viewportWidth, viewportHeight, options)
  }

  /**
   * Renders active items onto the canvas with a short shadow for contrast.
   */
  draw(
    ctx: CanvasRenderingContext2D,
    videoTime: number,
    viewportWidth: number,
    viewportHeight: number,
    options: DanmuRenderOptions,
  ): void {
    this.setFont(ctx, options)
    this.step(videoTime, viewportWidth, viewportHeight, options, t => ctx.measureText(t).width)
    this.paint(ctx, viewportWidth, viewportHeight, options)
  }
}
