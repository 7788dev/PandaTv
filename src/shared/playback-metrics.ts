export type PlaybackStage = 'catalogue' | 'resolve' | 'probe' | 'first-segment' | 'first-frame' | 'startup' | 'seek' | 'switch' | 'alignment-prepare' | 'alignment' | 'stall'
export type PlaybackOutcome = 'ready' | 'failed' | 'rejected' | 'cancelled'
export interface PlaybackMetric {
  stage: PlaybackStage
  outcome: PlaybackOutcome
  at: number
  elapsedMs: number
  workId?: string
  episode?: number
  sourceKey?: string
  reason?: string
  format?: 'hls' | 'mp4'
  offsetSeconds?: number
  fromDuration?: number
  toDuration?: number
  similarity?: number
}
export type MetricContext = Pick<PlaybackMetric, 'workId' | 'episode' | 'sourceKey' | 'format'>
const LIMIT = 256
const REASONS = new Set(['duration-suspect', 'history-inconsistent', 'duration-missing', 'work-outlier',
  'frames-unavailable', 'cache-miss', 'over-budget', 'no-match', 'alignment-media-unavailable',
  'alignment-budget-exceeded', 'alignment-prepare-timeout', 'canvas-unavailable', 'canvas-security',
  'media-not-ready', 'seeking', 'empty-frame'])
const events: PlaybackMetric[] = []
let measures = 0
let measuresSupported = true
const safeId = (value?: string) => value && /^[\w-]{1,80}$/.test(value) ? value : undefined

/** Diagnostic data stays in this process and contains no media addresses or credentials. */
export function recordPlaybackMetric(metric: PlaybackMetric): void {
  if (!Number.isFinite(metric.elapsedMs) || metric.elapsedMs < 0) return
  const event: PlaybackMetric = { stage: metric.stage, outcome: metric.outcome, at: metric.at,
    elapsedMs: Math.round(metric.elapsedMs), workId: safeId(metric.workId), sourceKey: safeId(metric.sourceKey) }
  if (Number.isSafeInteger(metric.episode) && metric.episode! > 0) event.episode = metric.episode
  if (metric.format === 'hls' || metric.format === 'mp4') event.format = metric.format
  if (metric.reason && REASONS.has(metric.reason)) event.reason = metric.reason
  for (const key of ['offsetSeconds', 'fromDuration', 'toDuration', 'similarity'] as const) {
    if (Number.isFinite(metric[key])) event[key] = metric[key]
  }
  events.push(event)
  if (events.length > LIMIT) events.shift()
  // Browser probes can collect renderer phases without adding a product UI or IPC write API.
  if (typeof window !== 'undefined' && measuresSupported) {
    try {
      if (measures >= LIMIT) { performance.clearMeasures('panda.playback'); measures = 0 }
      performance.measure('panda.playback', { start: 0, duration: event.elapsedMs, detail: event })
      measures++
    } catch { measuresSupported = false }
  }
}

export function beginPlaybackMetric(stage: PlaybackStage, context: MetricContext = {}) {
  const started = performance.now()
  let finished = false
  return (outcome: PlaybackOutcome, detail: Partial<PlaybackMetric> = {}) => {
    if (finished) return
    finished = true
    recordPlaybackMetric({ ...context, ...detail, stage, outcome, at: Date.now(), elapsedMs: performance.now() - started })
  }
}

export function playbackMetrics(workId?: string): { generatedAt: number; events: PlaybackMetric[] } {
  return { generatedAt: Date.now(), events: events.filter(event => workId === undefined || event.workId === workId).map(event => ({ ...event })) }
}
