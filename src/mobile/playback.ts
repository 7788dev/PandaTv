import type { MediaItem, Playback, Quality } from '../contract/types'
import { episodeToPlay } from '../contract/rules'
import { extra } from '../copy.extra'
import type { Availability, PlaybackRuntimeRules, PlaySources } from '../shared/api'
import { customLines, needsCustomDetail, readCustomCatalogue, readCustomDetail, resolveCustomEpisode } from '../shared/custom-catalogue'
import { headersForTarget } from '../shared/custom-route-address'
import { checkRoutePool, enabledSources, isCustomSource, routeUrl, type CustomRoutes, type RoutePool } from '../shared/custom-routes'
import { hlsChapters } from '../shared/playback-chapters'
import { hlsAttributes, hlsFirstByteRange, hlsRangeOffset } from '../shared/hls'
import { sha256Hex } from '../shared/hash'
import { EMPTY_SOURCE_RULES } from '../shared/source-rules'
import {
  hasEpisodeNumber,
  classifySourceType,
  hlsPlaylistDuration,
  manifestVariants,
  matchRecord,
  numbering,
  parseLines,
  positionalKeys,
  qualityRank,
  runOf,
  sameIssue,
  workTerms,
  type Episode,
  type Line,
  type PlaySource,
  type RawVod,
  type SourceRules,
  type WorkHints,
} from '../shared/playback-rules'
import { filterPlaylist, rewritePlaylist } from '../main/playback/filter'
import { compareDelivery, playbackMargin, PLAYBACK_HEADROOM, type DeliveryScore } from '../main/playback/delivery'
import { isMp4Head } from '../main/playback/media-head'
import { align } from '../shared/rules/switch-alignment'
import type { AlignInput, AlignmentResult, FailureKind, SourceHealthSnapshot } from '../shared/rules/types'
import { resolveAlignmentConfig, resolveBudgetConfig, resolveBufferConfig, resolveHealthConfig,
  type AlignmentConfig, type BudgetConfig, type BufferConfig, type HealthConfig } from '../shared/rules/config'
import { createMediaProxy, getNativeConfigSync, proxyFetch, registerPlaylist } from './native-bridge'
import { nativeMediaUrl } from '../shared/tvbox-service'
import { readRoute } from './custom-routes'
import type { LocalSpiders } from '../shared/local-spiders'
import { mobileSourceRules } from './source-rules'
import { runPool } from './danmu-http'
import { checkAbort, consume, deadline } from './cancellation'
import { jsonBytes, MemoryCache } from './memory-cache'
import type { MobileDoubanService } from './douban'
import { MobilePlaybackState, type MobilePlaybackCalibration } from './playback-state'
import { beginPlaybackMetric } from '../shared/playback-metrics'

interface Candidate {
  source: PlaySource
  rules: SourceRules
  vodId: string
  lines: Line[]
  dubbed: boolean
  weak: boolean
}

interface CatalogueResult {
  items: Candidate[]
  single: boolean
  failed: boolean
  defaultRulesError?: Error
}

interface Catalogue extends CatalogueResult {
  complete?: Promise<CatalogueResult>
}

interface ResolvedOption {
  source: PlaySource
  rules: SourceRules
  episode: Episode
  candidateId: string
}

interface PreparedOption {
  firstMedia: string
  mediaRange?: ReturnType<typeof hlsFirstByteRange>
  mediaSeconds?: number
  format: Playback['format']
  shown?: Quality
  publish(signal: AbortSignal): Promise<Playback>
}

interface ResolveOptions {
  quality: Quality
  retry?: boolean
  userRetry?: boolean
  tryCooledLast?: boolean
  failure?: 'probe' | 'stall'
  from?: string
  episodeKey?: string
  failedCandidates?: string[]
}

interface CalibrationFile {
  alignment: AlignmentConfig
  buffer: BufferConfig
  budget: BudgetConfig
  health: HealthConfig
}

const CATALOGUE_TTL = 5 * 60_000
const CATALOGUE_GRACE_MS = 1_200
const CATALOGUE_TIMEOUT_MS = 9_000
const CATALOGUE_CONCURRENCY = 6
const STARTUP_PROBE_MS = 9_000
const CANDIDATE_PROBE_MS = 3_500
const NATIVE_STARTUP_PROBE_MS = 15_000
const NATIVE_CANDIDATE_PROBE_MS = 12_000
const STARTUP_PICTURE_WAIT_MS = 600
const OPTIONAL_TRACK_TIMEOUT_MS = 1_000
const PLAYBACK_TTL = 45_000
const selectionKey = (id: string, episode: number, episodeKey?: string) => [id, episodeKey ?? episode].join(':')
const PLAYBACK_HEADERS = {
  Accept: '*/*',
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
}

function needsNativePlugin(source: PlaySource) {
  return isCustomSource(source) && (source.custom.plugin?.kind === 'jar' || Boolean(source.custom.parserJar))
}

function candidateProbeMs(source: PlaySource) {
  const webParser = isCustomSource(source) && source.custom.parses?.some(parser => parser.type === 0)
  return needsNativePlugin(source) || webParser ? NATIVE_CANDIDATE_PROBE_MS : CANDIDATE_PROBE_MS
}

function numberedLine(line: Line) {
  return numbering(line).numeric
}

function uniqueNumberedEpisode(line: Line, number: number): Episode | undefined {
  const info = numbering(line)
  if (info.numeric) return info.byNumber.get(number)
  const matches = line.episodes.filter(entry => entry.number === number && hasEpisodeNumber(entry, line.episodes.length))
  return matches.length === 1 ? matches[0] : undefined
}

function matchesByNumber(line: Line | undefined, episode: number): boolean {
  return Boolean(line && (numberedLine(line) || uniqueNumberedEpisode(line, episode)))
}

function hasDistinctTitles(line: Line) {
  const titles = line.episodes.map(entry => entry.title)
  return titles.every(Boolean) && new Set(titles).size === titles.length
}

function catalogueReference(lines: Line[]) {
  const reliable = lines.filter(line => numberedLine(line) || hasDistinctTitles(line))
  return (reliable.length ? reliable : lines).reduce<Line | undefined>((best, line) => {
    if (!best || line.episodes.length > best.episodes.length) return line
    if (line.episodes.length === best.episodes.length && numberedLine(line) && !numberedLine(best)) return line
    return best
  }, undefined)
}

function referenceCatalogue(candidates: Candidate[]) {
  const verified = candidates.filter(candidate => !candidate.weak)
  return catalogueReference((verified.length ? verified : candidates).flatMap(candidate => candidate.lines))
}

/** Keep explicit episode numbers in their display slots and fill the gaps with named entries in source order. */
function orderMixedEpisodes(line: Line): Line {
  const entries = line.episodes
  if (numberedLine(line)) return line
  const slots = new Map<number, Episode | undefined>()
  for (const entry of entries) {
    if (hasEpisodeNumber(entry, entries.length) && entry.number! <= entries.length) {
      slots.set(entry.number!, slots.has(entry.number!) ? undefined : entry)
    }
  }
  if (!slots.size) return line
  const fixed = new Set(slots.values())
  const remaining = entries.filter(entry => !fixed.has(entry))
  let next = 0
  return { ...line, episodes: entries.map((_, i) => slots.get(i + 1) ?? remaining[next++]!) }
}

const HLS_RENDITION_TYPES = ['AUDIO', 'SUBTITLES', 'CLOSED-CAPTIONS', 'VIDEO']

class TransientMediaProbeError extends Error {
  constructor() { super(extra.sourceUnavailable) }
}

async function probeMedia(option: PreparedOption, signal: AbortSignal) {
  const limit = option.format === 'mp4' ? 16 * 1024 : 128 * 1024
  const started = performance.now()
  const range = option.mediaRange
  const response = await fetch(option.firstMedia, { headers: { Range: range?.header ?? 'bytes=0-' + (limit - 1) }, signal })
  const reader = response.body?.getReader()
  const head = new Uint8Array(16 * 1024)
  let received = 0
  let complete = false
  try {
    if (!response.ok || !reader) {
      if (response.status === 408 || response.status === 429 || response.status >= 500) throw new TransientMediaProbeError()
      throw new Error(extra.sourceUnavailable)
    }
    const length = response.headers.has('Content-Encoding') ? NaN : Number(response.headers.get('Content-Length') ?? NaN)
    let skip = range ? hlsRangeOffset(range, response.status, response.headers.get('Content-Range'), length) : 0
    const bodyLength = Number.isFinite(length) && length >= 0 ? length : limit
    const wanted = Math.min(limit, range?.length ?? bodyLength)
    while (received < wanted) {
      const chunk = await reader.read()
      if (chunk.done) {
        if (range) throw new Error(extra.sourceUnavailable)
        complete = response.status === 200
        break
      }
      const start = Math.min(skip, chunk.value.length)
      skip -= start
      const count = Math.min(chunk.value.length - start, wanted - received)
      if (received < head.length) head.set(chunk.value.subarray(start, start + Math.min(count, head.length - received)), received)
      received += count
    }
    complete ||= response.status === 200 && Number.isFinite(length) && received >= length
  } finally { void reader?.cancel().catch(() => {}) }
  const prefix = head.subarray(0, received)
  const invalid = option.format === 'mp4' ? !isMp4Head(prefix) : received < 16 ||
    /^(?:<\s*[!?a-z]|\{\s*"|\[\s*\{|#EXTM3U)/i.test(new TextDecoder().decode(prefix.subarray(0, 128)).trimStart())
  if (invalid) throw new Error(extra.sourceUnavailable)
  const total = range?.length ?? Number(response.headers.get('Content-Range')?.match(/\/(\d+)$/)?.[1] ??
    (response.status === 200 ? response.headers.get('Content-Length') : undefined))
  return playbackMargin(option.mediaSeconds, total, received, performance.now() - started, complete || received === range?.length)
}

function hlsTag(name: string, attributes: Map<string, string>): string {
  return '#EXT-X-' + name + ':' + [...attributes].map(([key, value]) => key + '=' + value).join(',')
}

function selectedMaster(manifest: { text: string; url: URL }, picked: { url: string; bandwidth: number; quality?: Quality }) {
  const lines = manifest.text.split(/\r?\n/).map(line => line.trim())
  const streamLine = lines.find((line, index) => line.startsWith('#EXT-X-STREAM-INF:') &&
    manifestVariants([line, lines[index + 1] ?? ''].join('\n'), manifest.url)
      .some(variant => variant.url === picked.url && variant.bandwidth === picked.bandwidth && variant.quality === picked.quality))
  if (!streamLine) return undefined
  const stream = hlsAttributes(streamLine)
  const renditions = lines.flatMap(line => {
    if (!line.startsWith('#EXT-X-MEDIA:')) return []
    const attributes = hlsAttributes(line)
    const type = attributes.get('TYPE') ?? ''
    const group = attributes.get('GROUP-ID')
    if (!HLS_RENDITION_TYPES.includes(type) || !group || stream.get(type) !== group) return []
    return [{ attributes, type, uri: attributes.get('URI')?.slice(1, -1) }]
  })
  if (!renditions.length) return undefined
  return { base: manifest.url, stream, renditions, headers: lines.filter(line =>
    /^#EXT-X-(?:VERSION:|INDEPENDENT-SEGMENTS$|START:|SESSION-KEY:)/.test(line)) }
}

export class MobilePlaybackService {
  private readonly sourceRules = mobileSourceRules(() => this.clearCatalogues())
  private runtimeRulesFlight?: Promise<MobilePlaybackCalibration>
  private stateFlight?: Promise<MobilePlaybackState>
  private playbackState?: MobilePlaybackState
  private closed = false
  private readonly catalogues = new MemoryCache<Catalogue>(48, 8 * 1024 * 1024)
  private readonly catalogueFlights = new Map<string, Promise<Catalogue>>()
  private readonly playbacks = new MemoryCache<{ playback: Playback; playlistRevision?: number }>(48, 512 * 1024)
  private readonly playbackFlights = new Map<string, { result: Promise<Playback>; manual: boolean }>()
  private readonly selectedSource = new MemoryCache<string>(512, 128 * 1024)
  private readonly pendingSelections = new Map<string, { id: number; sourceKey: string | undefined }>()
  private readonly catalogueListeners = new Set<(id: string) => void>()
  private poolSignal?: AbortSignal
  private nextSelectionId = 1
  private playlistRevision = 0
  private playlistPublishes = Promise.resolve()
  private readonly registeredAt = new WeakMap<Playback, number>()

  constructor(private readonly douban: MobileDoubanService, private readonly routes: CustomRoutes, private readonly spiders: LocalSpiders | undefined = routes.spiders) {}

  private clearCatalogues() {
    this.catalogues.clear()
    this.catalogueFlights.clear()
    this.playbacks.clear()
    this.playbackFlights.clear()
  }

  private async updateSourcePool(): Promise<RoutePool> {
    const pool = await this.routes.pool()
    checkRoutePool(pool)
    if (this.poolSignal !== pool.signal) {
      this.poolSignal = pool.signal
      this.clearCatalogues()
      this.selectedSource.clear()
      this.pendingSelections.clear()
    }
    return pool
  }

  onCatalogueUpdate(listener: (id: string) => void): () => void {
    this.catalogueListeners.add(listener)
    return () => { this.catalogueListeners.delete(listener) }
  }

  async builtInSources(): Promise<string[]> {
    return enabledSources((await this.sourceRules.load()).sources).map(source => source.name)
  }

  private calibration(): Promise<MobilePlaybackCalibration> {
    this.runtimeRulesFlight ??= fetch('./resources/rule-calibration.json').then(async response => {
      if (!response.ok) throw new Error(extra.sourceUnavailable)
      const raw = await response.json() as CalibrationFile
      return { health: resolveHealthConfig(raw.health), alignment: resolveAlignmentConfig(raw.alignment),
        buffer: resolveBufferConfig(raw.buffer), budget: resolveBudgetConfig(raw.budget) }
    }).catch(error => {
      this.runtimeRulesFlight = undefined
      throw error
    })
    return this.runtimeRulesFlight
  }

  private loadState(): Promise<MobilePlaybackState> {
    this.stateFlight ??= this.calibration().then(calibration => MobilePlaybackState.load(calibration)).then(state => {
      this.playbackState = state
      return state
    }).catch(error => { this.stateFlight = undefined; throw error })
    return this.stateFlight
  }

  async playbackRules(): Promise<PlaybackRuntimeRules> {
    const { alignment, buffer, budget } = await this.calibration()
    return { alignment, buffer, budget }
  }

  private scoreSource(source: PlaySource, mixed: boolean, workId: string): number {
    // Built-in priorities and imported site order use different scales.
    const base = mixed ? 100 : 100 + source.priority * (isCustomSource(source) ? 3 : -3)
    return base + (this.playbackState?.health.rankFor(source.key, workId).rank ?? 0.5) * 40
  }

  private async querySource(source: PlaySource, rules: SourceRules, item: MediaItem, hints: WorkHints, term: string, signal: AbortSignal) {
    const finish = beginPlaybackMetric('catalogue', { workId: item.id, sourceKey: source.key })
    const excluded = new Set(source.excludedRecordIds ?? [])
    const matched: Candidate[] = []
    const seenVod = new Set<string>()
    let failed = false

    const apiUrl = `${source.api}${source.api.includes('?') ? '&' : '?'}ac=detail&wd=${encodeURIComponent(term)}`
    try {
      const parsed = isCustomSource(source)
        ? await readCustomCatalogue(source, readRoute, { wd: term, pg: '1' }, signal, this.spiders)
        : await proxyFetch(apiUrl, { headers: PLAYBACK_HEADERS, timeoutMs: 6500, publicOnly: true, signal })
          .then(res => {
            if (res.status < 200 || res.status >= 300) throw new Error(extra.sourceUnavailable)
            return JSON.parse(res.text) as { list?: RawVod[] }
          })
      if (!Array.isArray(parsed.list)) throw new Error(extra.sourceUnavailable)
      let detailRequests = 0
      for (let raw of parsed.list) {
        const vodId = String(raw.vod_id ?? '')
        if (!vodId || seenVod.has(vodId) || excluded.has(vodId)) continue
        let hit = matchRecord(item, raw, hints)
        if (isCustomSource(source) && ((hit && !raw.vod_play_url) || needsCustomDetail(item, raw, hints.aliases)) && detailRequests++ < 4) {
          const exact = await readCustomDetail(source, readRoute, raw, signal, this.spiders).catch(() => { failed = true; return undefined })
          if (!exact) continue
          raw = exact
          hit = matchRecord(item, raw, hints)
        }
        if (!hit) continue
        const rawLines = isCustomSource(source) ? customLines(source, raw)
          : parseLines(String(raw.vod_play_from ?? ''), String(raw.vod_play_url ?? ''))
        const lines = hit.range ? rawLines.flatMap(l => { const r = runOf(l, hit.range!); return r ? [r] : [] }) : rawLines
        if (!lines.length) continue
        seenVod.add(vodId)
        matched.push({
          source,
          rules,
          vodId,
          lines: lines.map(orderMixedEpisodes),
          dubbed: /(?:国语|粤语|英语|日语|韩语)/.test(String(raw.vod_name ?? '')),
          weak: Boolean(hit.weak) || isCustomSource(source) && (!Number.parseInt(String(raw.vod_year ?? ''), 10) || !classifySourceType(raw.type_name ?? '')),
        })
      }
    } catch {
      failed = true
    }
    finish(signal.aborted ? 'cancelled' : failed ? 'failed' : matched.length ? 'ready' : 'rejected',
      { reason: failed ? 'catalogue-unavailable' : matched.length ? undefined : 'no-match' })
    return { items: matched, failed: failed || signal.aborted }
  }

  private async searchSources(sources: PlaySource[], rules: SourceRules, item: MediaItem, hints: WorkHints, pool: RoutePool, onAnswer: (items: Candidate[]) => void) {
    checkRoutePool(pool)
    const terms = workTerms(item.title, hints.aliases).slice(0, 3)
    if (!terms.length || !sources.length) return { items: [], failed: false }
    const custom = sources.some(isCustomSource)
    const expires = performance.now() + CATALOGUE_TIMEOUT_MS
    const budget = custom ? undefined : deadline(pool.signal, CATALOGUE_TIMEOUT_MS)
    const signal = budget?.signal ?? pool.signal
    const queue = sources.map(source => ({ source, term: 0 }))
    const found = new Map<PlaySource, Candidate[]>()
    const catalogueFailures = new Set<PlaySource>()
    let next = 0, failed = false
    const worker = async () => {
      while (next < queue.length && !signal.aborted) {
        const index = next++
        const { source, term } = queue[index]!
        // Leave time for the remaining default catalogues even if every active request hangs.
        const waves = Math.ceil((sources.length - index) / CATALOGUE_CONCURRENCY)
        const slice = custom ? deadline(signal, CATALOGUE_TIMEOUT_MS) : rules.sources.length && waves > 1
          ? deadline(signal, Math.max(1, Math.floor((expires - performance.now()) / waves))) : undefined
        try {
          const result = await this.querySource(source, rules, item, hints, terms[term]!, slice?.signal ?? signal)
          failed ||= result.failed
          if (result.failed && !signal.aborted) catalogueFailures.add(source)
          if (result.items.length) {
            found.set(source, result.items)
            onAnswer(result.items)
          } else if (term + 1 < terms.length) {
            queue.push({ source, term: term + 1 })
          }
        } finally { slice?.dispose() }
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(sources.length, CATALOGUE_CONCURRENCY) }, worker))
      // A failed detail or an earlier alias does not invalidate this source's matched records.
      if (!signal.aborted && !this.closed) for (const source of catalogueFailures) {
        if (!found.has(source)) this.playbackState?.health.recordFailure(source.key, 'catalogue', item.id, 1)
      }
      return { items: sources.flatMap(source => found.get(source) ?? []), failed: signal.aborted || failed }
    } finally {
      budget?.dispose()
    }
  }

  private async catalogue(id: string, pool: RoutePool, retry = false): Promise<Catalogue> {
    await this.loadState()
    checkRoutePool(pool)
    if (!pool.builtInEnabled && !pool.sources.length) throw new Error(extra.customRouteNoneEnabled)
    const cached = this.catalogues.get(id)
    const staleRules = pool.builtInEnabled && this.sourceRules.usingFallback
    if (cached && (!retry || (!cached.failed && !cached.complete && !staleRules))) return cached
    if (retry) this.catalogues.delete(id)
    const inflight = this.catalogueFlights.get(id)
    if (inflight) return inflight

    const task = Promise.resolve().then(async (): Promise<Catalogue> => {
      let defaultRulesError: Error | undefined
      const defaultRules = pool.builtInEnabled ? this.sourceRules.load(retry).catch(error => {
        defaultRulesError = error instanceof Error ? error : new Error(extra.defaultSourcesUnavailable)
        return EMPTY_SOURCE_RULES
      }) : Promise.resolve(EMPTY_SOURCE_RULES)
      const item = await this.douban.subject(id)
      const meta = this.douban.getMetadata(id)
      const single = item.type === 'movie'
      const hints: WorkHints = {
        single,
        aliases: meta?.aliases,
        totalEpisodes: meta?.totalEpisodes,
      }
      checkRoutePool(pool)
      const mixed = pool.builtInEnabled && pool.sources.length > 0
      const compareSource = (a: PlaySource, b: PlaySource) => Number(this.playbackState?.health.rankFor(a.key, id).cooled) - Number(this.playbackState?.health.rankFor(b.key, id).cooled) || this.scoreSource(b, mixed, id) - this.scoreSource(a, mixed, id)
      const rank = (items: Candidate[]) => {
        // Like desktop and TV, use exact catalogues when available. A nearby
        // release year or alias can describe another adaptation of the work.
        const candidates = items.some(candidate => !candidate.weak) ? items.filter(candidate => !candidate.weak) : items
        return candidates.sort((a, b) => Number(a.dubbed) - Number(b.dubbed) || compareSource(a.source, b.source))
      }
      const got: Candidate[] = []
      let first: Candidate[] | undefined
      let publish!: (result: CatalogueResult) => void
      const early = new Promise<CatalogueResult>(resolve => { publish = resolve })
      let timer: ReturnType<typeof setTimeout> | undefined
      const onAnswer = (items: Candidate[]) => {
        if (first || !items.length) return
        got.push(...items)
        if (!got.some(candidate => !candidate.weak)) return
        timer ??= setTimeout(() => {
          first = rank(got)
          publish({ items: first, single, failed: false })
        }, CATALOGUE_GRACE_MS)
      }
      const custom = this.searchSources(enabledSources([], pool).sort(compareSource), EMPTY_SOURCE_RULES, item, hints, pool, onAnswer)
      const builtIn = defaultRules.then(rules =>
        this.searchSources(enabledSources(rules.sources).sort(compareSource), rules, item, hints, pool, onAnswer))
      const complete = Promise.all([builtIn, custom]).then(groups => {
        checkRoutePool(pool)
        const items = groups.flatMap(group => group.items)
        return { items: first?.length === items.length ? first : rank(items), single,
          failed: groups.some(group => group.failed) || Boolean(defaultRulesError), defaultRulesError }
      }).finally(() => clearTimeout(timer))
      void complete.catch(() => {})
      const result = await Promise.race([early, complete])
      checkRoutePool(pool)
      const remember = (entry: Catalogue) => {
        const bytes = jsonBytes(entry.items.map(({ source, lines, vodId }) => [source.key, lines, vodId]))
        const ttl = entry.failed || (pool.builtInEnabled && this.sourceRules.usingFallback) ? 5_000 : entry.items.length ? CATALOGUE_TTL : 20_000
        this.catalogues.set(id, entry, bytes, ttl)
      }
      const catalogue: Catalogue = { ...result, ...(first ? { complete } : {}) }
      if (this.catalogueFlights.get(id) !== task) return catalogue
      remember(catalogue)
      for (const listener of this.catalogueListeners) listener(id)
      void catalogue.complete?.then(result => {
        if (pool.signal.aborted || this.catalogues.get(id) !== catalogue) return
        const changed = catalogue.items !== result.items || catalogue.failed !== result.failed
        remember(result)
        if (changed) for (const listener of this.catalogueListeners) listener(id)
      }, () => { if (this.catalogues.get(id) === catalogue) this.catalogues.delete(id) })
      return catalogue
    }).finally(() => {
      if (this.catalogueFlights.get(id) === task) this.catalogueFlights.delete(id)
    })

    this.catalogueFlights.set(id, task)
    return task
  }

  async availability(id: string, preferredEpisode?: number, episodeKey?: string): Promise<Availability> {
    const pool = await this.updateSourcePool()
    const catalogue = await this.catalogue(id, pool)
    checkRoutePool(pool)
    let result: CatalogueResult = catalogue
    let available = this.catalogueAvailability(result)
    if (catalogue.complete && (episodeKey ? !available.episodeKeys?.includes(episodeKey)
      : preferredEpisode !== undefined && episodeToPlay(available, preferredEpisode) !== preferredEpisode)) {
      result = await catalogue.complete
      checkRoutePool(pool)
      available = this.catalogueAvailability(result)
    }
    if (result.defaultRulesError && (!result.items.length || (preferredEpisode !== undefined || episodeKey !== undefined) &&
      !this.optionsForEpisode(result, preferredEpisode ?? 1, episodeKey).length)) throw result.defaultRulesError
    return available
  }

  private catalogueAvailability({ items: candidates, single }: CatalogueResult): Availability {
    if (single) return {}
    const allLines = candidates.flatMap(c => c.lines)
    const ref = referenceCatalogue(candidates)
    if (!ref) return {}
    const info = numbering(ref)
    if (numberedLine(ref)) {
      const numbers = new Set<number>()
      for (const line of allLines) {
        const counts = new Map<number, number>()
        for (const entry of line.episodes) {
          if (hasEpisodeNumber(entry, line.episodes.length)) counts.set(entry.number!, (counts.get(entry.number!) ?? 0) + 1)
        }
        for (const [number, count] of counts) if (count === 1) numbers.add(number)
      }
      const count = Math.max(0, ...numbers)
      if (count <= 1) return {}
      return {
        episodes: count,
        ...(numbers.size < count ? { episodeNumbers: [...numbers].sort((a, b) => a - b) } : {}),
      }
    }
    if (info.count <= 1) return { episodeKeys: positionalKeys(ref) }
    return {
      episodes: ref.episodes.length,
      ...(hasDistinctTitles(ref) ? { episodeTitles: ref.episodes.map(e => e.title) } : {}),
      episodeKeys: positionalKeys(ref),
    }
  }

  private optionsForEpisode({ items: candidates, single }: CatalogueResult, episode: number, episodeKey?: string, numbered = false): ResolvedOption[] {
    const allLines = candidates.flatMap(c => c.lines)
    let ref = referenceCatalogue(candidates)
    if (episodeKey) {
      const carries = (line: Line) => !numberedLine(line) && positionalKeys(line).includes(episodeKey)
      if (!ref || !carries(ref)) ref = allLines.find(carries)
      if (!ref) return []
    }
    let wantedRefEpisode: Episode | undefined
    if (ref && !numberedLine(ref)) wantedRefEpisode = ref.episodes[episodeKey ? positionalKeys(ref).indexOf(episodeKey) : episode - 1]
    const byNumber = numbered || (!episodeKey && matchesByNumber(ref, episode))

    const out: ResolvedOption[] = []
    const seenUrl = new Set<string>()
    for (const candidate of candidates) {
      for (const line of candidate.lines) {
        let match: Episode | undefined
        if (single) {
          match = episode === 1 ? line.episodes[0] : undefined
        } else if (byNumber) {
          match = uniqueNumberedEpisode(line, episode)
        } else if (ref && wantedRefEpisode) {
          if (!numberedLine(line)) {
            const key = episodeKey ?? positionalKeys(ref)[episode - 1]
            const index = key ? positionalKeys(line).indexOf(key) : -1
            match = line === ref ? wantedRefEpisode : line.episodes[index] ?? sameIssue(wantedRefEpisode, ref, line)
          }
          if (!match && hasEpisodeNumber(wantedRefEpisode, ref.episodes.length) &&
              uniqueNumberedEpisode(ref, wantedRefEpisode.number!) === wantedRefEpisode) {
            match = uniqueNumberedEpisode(line, wantedRefEpisode.number!)
          }
        }
        if (!match) continue
        const key = isCustomSource(candidate.source)
          ? JSON.stringify([candidate.source.key, match.url, match.routePlay?.flag])
          : match.url
        if (seenUrl.has(key)) continue
        seenUrl.add(key)
        out.push({
          source: candidate.source,
          rules: candidate.rules,
          episode: match,
          candidateId: isCustomSource(candidate.source) ? sha256Hex(key) : `${candidate.source.key}:${match.url}`,
        })
      }
    }
    return out
  }

  async sources(id: string, episode: number, episodeKey?: string): Promise<PlaySources> {
    const pool = await this.updateSourcePool()
    const catalogue = await this.catalogue(id, pool)
    let result: CatalogueResult = catalogue
    let options = this.optionsForEpisode(result, episode, episodeKey)
    if (!options.length && catalogue.complete) {
      result = await catalogue.complete
      options = this.optionsForEpisode(result, episode, episodeKey)
    }
    checkRoutePool(pool)
    if (!options.length && result.defaultRulesError) throw result.defaultRulesError
    const seen = new Set<string>()
    const list: Array<{ key: string; name: string }> = []
    for (const opt of options) {
      if (seen.has(opt.source.key)) continue
      seen.add(opt.source.key)
      list.push({ key: opt.source.key, name: opt.source.name })
    }
    const selKey = selectionKey(id, episode, episodeKey)
    const selected = this.selectedSource.get(selKey)
    return { current: selected && seen.has(selected) ? selected : list[0]?.key, list }
  }

  private async prepareOption(opt: ResolvedOption, quality: Quality, pool: RoutePool, signal = pool.signal): Promise<PreparedOption> {
    const custom = isCustomSource(opt.source) ? opt.source : undefined
    const sourceFields = { sourceKey: opt.source.key, candidateId: opt.candidateId, builtIn: !custom }
    const resolved = custom ? await resolveCustomEpisode(custom, opt.episode, readRoute, signal, this.spiders) : undefined
    const target = resolved ?? opt.episode
    checkRoutePool(pool)
    const headers = resolved?.headers
    const nativeBase = resolved?.nativeMedia ? target.url : undefined
    const mediaAddress = (raw: string, base?: string) => nativeBase
      ? nativeMediaUrl(new URL(raw, base ?? nativeBase).href, nativeBase) : routeUrl(raw, base)
    const referer = headers?.referer ?? new URL(custom?.custom.type === 3 ? target.url : opt.source.api).origin + '/'
    const requestHeaders = { accept: PLAYBACK_HEADERS.Accept, 'user-agent': PLAYBACK_HEADERS['User-Agent'], referer, ...headers }
    const scopedHeaders = (address: URL | string) => headersForTarget(target.url, address, requestHeaders)
    // Reuse encoded headers across adjacent segments, never across origins.
    let proxy: { origin: string; wrap: ReturnType<typeof createMediaProxy> } | undefined
    const wrapMedia = (url: URL) => {
      const address = mediaAddress(url.href)
      if (proxy?.origin !== address.origin) {
        proxy = { origin: address.origin, wrap: createMediaProxy(referer, scopedHeaders(address), nativeBase) }
      }
      return proxy.wrap(address.href)
    }
    if (target.format === 'mp4') {
      const url = wrapMedia(new URL(target.url))
      return {
        firstMedia: url,
        format: 'mp4',
        publish: async () => ({ ...sourceFields, url, format: 'mp4', quality, durationSource: 'missing' }),
      }
    }

    const readManifest = async (address: string, requestSignal = signal) => {
      const url = mediaAddress(address).href
      const res = await proxyFetch(url, {
        headers: scopedHeaders(url),
        timeoutMs: 9000,
        signal: requestSignal,
        publicOnly: !nativeBase,
      })
      // Older WebViews can complete a fetch after its signal has been aborted.
      checkAbort(requestSignal)
      if (res.status < 200 || res.status >= 300 || !res.text.trimStart().startsWith('#EXTM3U')) throw new Error(extra.sourceUnavailable)
      return { text: res.text, url: mediaAddress(res.url || url) }
    }
    let manifest = await readManifest(target.url)
    let chosenQuality: Quality | undefined
    let qualities: Quality[] | undefined
    const masters: NonNullable<ReturnType<typeof selectedMaster>>[] = []

    for (let depth = 0; depth < 4; depth++) {
      const variants = manifestVariants(manifest.text, manifest.url)
      if (!variants.length) break
      if (depth === 3) throw new Error(extra.sourceUnavailable)
      const sorted = [...variants].sort((a, b) => {
        const ra = a.quality ? qualityRank[a.quality] : 0
        const rb = b.quality ? qualityRank[b.quality] : 0
        if (ra !== rb) return rb - ra
        return b.bandwidth - a.bandwidth
      })
      const availableQualities = [...new Set(sorted.map(v => v.quality).filter((q): q is Quality => Boolean(q)))]
      if (!qualities && availableQualities.length > 1) qualities = availableQualities
      const wantedRank = qualityRank[quality]
      const picked =
        sorted.find(v => v.quality && qualityRank[v.quality] <= wantedRank) ??
        sorted[sorted.length - 1] ??
        sorted[0]!
      chosenQuality = picked.quality ?? chosenQuality
      if (manifest.text.includes('#EXT-X-MEDIA:')) {
        const master = selectedMaster(manifest, picked)
        if (master) masters.push(master)
      }
      manifest = await readManifest(picked.url)
    }

    const filtered = filterPlaylist(manifest.text, manifest.url, opt.source, opt.rules, masters.length > 0)
    const mediaPlaylist = (text: string) => {
      if (/^\s*#EXT-X-STREAM-INF:/m.test(text)) throw new Error(extra.sourceUnavailable)
      return text.replace(/^[\t ]*#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF|IMAGE-STREAM-INF|RENDITION-REPORT|CONTENT-STEERING|SESSION-DATA):[^\r\n]*/gm, '')
    }
    const media = mediaPlaylist(filtered.text)

    // The native hosts retain 32 playlists. Reserve one slot for the video and
    // one for each master before registering distinct alternate playlists.
    const tracks = new Map<string, Promise<{ text: string; local?: Promise<string> } | undefined>>()
    const readTrack = async (uri: string, base: URL, publishSignal: AbortSignal, optional: boolean) => {
      let address: string
      try { address = mediaAddress(uri, base.href).href } catch { return undefined }
      let task = tracks.get(address)
      if (!task && tracks.size + masters.length + 1 < 32) {
        const limit = optional ? deadline(publishSignal, OPTIONAL_TRACK_TIMEOUT_MS) : undefined
        task = readManifest(address, limit?.signal ?? publishSignal)
          .then(track => ({ text: rewritePlaylist(mediaPlaylist(track.text), track.url, wrapMedia) }))
          .catch(() => undefined)
          .finally(() => limit?.dispose())
        tracks.set(address, task)
      }
      return task
    }
    // Racing full playlist rewrites can exhaust the probe deadline on older WebViews.
    // Probe the first segment after filtering; only publish the winning timeline.
    const lines = media.split(/\r?\n/).map(line => line.trim())
    const first = lines.findIndex(line => line && !line.startsWith('#'))
    if (first < 0) throw new Error(extra.sourceUnavailable)
    const tags = lines.slice(0, first)
    const duration = tags.find(line => line.startsWith('#EXTINF:'))?.slice(8).split(',')[0]
    const range = tags.find(line => line.startsWith('#EXT-X-BYTERANGE:'))
    return {
      firstMedia: wrapMedia(new URL(lines[first]!, manifest.url)),
      mediaRange: range ? hlsFirstByteRange(range.slice('#EXT-X-BYTERANGE:'.length)) : undefined,
      mediaSeconds: duration ? Number(duration) : undefined,
      format: 'hls',
      shown: chosenQuality,
      publish: async publishSignal => {
        const rewritten = rewritePlaylist(media, manifest.url, wrapMedia)
        const meta = hlsPlaylistDuration(filtered.text)
        const selected = await Promise.all(masters.map(async master => ({
          ...master,
          renditions: await Promise.all(master.renditions.map(async rendition => ({
            ...rendition,
            track: rendition.uri
              ? await readTrack(rendition.uri, master.base, publishSignal, rendition.type !== 'AUDIO' && rendition.type !== 'VIDEO')
              : undefined,
          }))),
        })))
        checkAbort(publishSignal)

        let localPlaylistUrl = await registerPlaylist(rewritten, publishSignal)
        for (const master of selected.reverse()) {
          const available = master.renditions.filter(rendition => !rendition.uri || rendition.track)
          for (const type of HLS_RENDITION_TYPES) {
            if (!master.renditions.some(rendition => rendition.type === type) || available.some(rendition => rendition.type === type)) continue
            if (type === 'AUDIO' || type === 'VIDEO') throw new Error(extra.sourceUnavailable)
            master.stream.delete(type)
          }
          if (!available.length) continue
          const trackLines = await Promise.all(available.map(async ({ attributes, track }) => {
            if (track) {
              track.local ??= registerPlaylist(track.text, publishSignal)
              attributes.set('URI', `"${await track.local}"`)
            }
            return hlsTag('MEDIA', attributes)
          }))
          const header = rewritePlaylist(master.headers.join('\n'), master.base, wrapMedia)
          localPlaylistUrl = await registerPlaylist(['#EXTM3U', header, ...trackLines, hlsTag('STREAM-INF', master.stream), localPlaylistUrl].join('\n'), publishSignal)
        }

        return {
          url: localPlaylistUrl,
          ...sourceFields,
          format: 'hls',
          quality: chosenQuality ?? quality,
          ...(qualities ? { qualities } : {}),
          duration: meta.duration,
          durationSource: meta.duration !== undefined ? 'hls-extinf' : 'missing',
          manifestFingerprint: meta.fingerprint,
          ...hlsChapters(filtered.text),
        }
      },
    }
  }

  private recordResult(sourceKey: string, ok: boolean, workId: string, episode: number,
    playback?: Playback, startupMs?: number, kind: FailureKind = 'probe'): void {
    if (this.closed) return
    const health = this.playbackState?.health
    if (!ok) health?.recordFailure(sourceKey, kind, workId, episode)
    else {
      health?.recordSuccess(sourceKey, workId, episode, undefined,
        startupMs === undefined ? undefined : startupMs / 1000, playback?.quality)
      if (playback?.duration !== undefined) health?.observeDuration(workId, episode, sourceKey, playback.duration)
    }
  }

  private publishOption(option: PreparedOption, signal: AbortSignal): Promise<Playback> {
    if (option.format !== 'hls') return option.publish(signal)
    // Native playlist stores are bounded. Keep each batch contiguous so its
    // master cannot point to renditions evicted by another batch.
    const task = this.playlistPublishes.then(async () => {
      checkAbort(signal)
      const revision = ++this.playlistRevision
      const playback = await option.publish(signal)
      this.registeredAt.set(playback, revision)
      return playback
    })
    this.playlistPublishes = task.then(() => {}, () => {})
    return consume(task, signal)
  }

  private async probeStartup(options: ResolvedOption[], quality: Quality, pool: RoutePool, signal: AbortSignal,
    workId: string, episode: number): Promise<Playback | undefined> {
    const budget = deadline(signal, options.some(option => candidateProbeMs(option.source) > CANDIDATE_PROBE_MS) ? NATIVE_STARTUP_PROBE_MS : STARTUP_PROBE_MS)
    let betterPicture: ReturnType<typeof setTimeout> | undefined
    let signalReady: (() => void) | undefined
    const ready: Array<{ source: PlaySource; prepared: PreparedOption; score: DeliveryScore; elapsed: number }> = []
    const enough = Math.min(qualityRank[quality], qualityRank['1080P'])
    const probes = runPool(options, 3, async candidate => {
      const attempt = deadline(budget.signal, candidateProbeMs(candidate.source))
      const started = performance.now()
      try {
        for (let trial = 0; trial < 2; trial++) {
          const finishProbe = beginPlaybackMetric('probe', { workId, episode, sourceKey: candidate.source.key })
          let finishSegment: ReturnType<typeof beginPlaybackMetric> | undefined
          let failureKind: FailureKind = 'probe'
          try {
            checkAbort(attempt.signal)
            const prepared = await this.prepareOption(candidate, quality, pool, attempt.signal)
            checkAbort(attempt.signal)
            finishProbe('ready', { format: prepared.format })
            finishSegment = beginPlaybackMetric('first-segment', { workId, episode, sourceKey: candidate.source.key, format: prepared.format })
            failureKind = 'first-segment'
            const margin = await probeMedia(prepared, attempt.signal)
            checkAbort(attempt.signal)
            finishSegment('ready')
            const picture = prepared.shown ? Math.min(qualityRank[prepared.shown], enough) : 1.5
            ready.push({ source: candidate.source, prepared, score: { picture, margin }, elapsed: performance.now() - started })
            signalReady?.()
            break
          } catch (error) {
            const outcome = budget.signal.aborted ? 'cancelled' : 'failed'
            finishProbe(outcome)
            finishSegment?.(outcome)
            if (!budget.signal.aborted) this.recordResult(candidate.source.key, false, workId, episode, undefined, undefined, failureKind)
            // A native capability can expire while its first segment is requested. Resolve it
            // once more within this same deadline before cooling the line for later requests.
            if (trial > 0 || attempt.signal.aborted || !needsNativePlugin(candidate.source) || !(error instanceof TransientMediaProbeError)) break
          }
        }
      } finally {
        attempt.dispose()
      }
    }, budget.signal)
    const waitForReady = () => Promise.race([new Promise<void>(resolve => { signalReady = resolve }), probes])
    try {
      await consume(waitForReady(), budget.signal)
      if (ready.length && !ready.some(({ score }) => score.picture >= enough && (score.margin ?? 0) >= PLAYBACK_HEADROOM)) {
        const grace = new Promise<void>(resolve => { betterPicture = setTimeout(resolve, STARTUP_PICTURE_WAIT_MS) })
        await consume(Promise.race([grace, probes]), budget.signal)
      }
      let lastError: unknown
      while (ready.length) {
        checkRoutePool(pool)
        ready.sort((a, b) => compareDelivery(b.score, a.score) || a.elapsed - b.elapsed)
        const { source, prepared, elapsed } = ready.shift()!
        try {
          const playback = await this.publishOption(prepared, budget.signal)
          checkRoutePool(pool)
          this.recordResult(source.key, true, workId, episode, playback, elapsed)
          return playback
        } catch (error) {
          checkRoutePool(pool)
          this.recordResult(source.key, false, workId, episode)
          lastError = error
        }
        if (!ready.length) await consume(waitForReady(), budget.signal)
      }
      checkRoutePool(pool)
      if (lastError) throw lastError
      return undefined
    } finally {
      budget.dispose()
      clearTimeout(betterPicture)
    }
  }

  async playback(id: string, episode: number, quality: Quality = '1080P', episodeKey?: string): Promise<Playback> {
    return this.selectEpisode(id, episode, { quality, episodeKey })
  }

  async retryPlayback(id: string, episode: number, quality: Quality = '1080P', failure?: 'probe' | 'stall'): Promise<Playback> {
    return this.selectEpisode(id, episode, { quality, retry: true, userRetry: true, failure })
  }

  async playbackFrom(id: string, episode: number, source: string, quality: Quality = '1080P'): Promise<Playback> {
    return this.selectEpisode(id, episode, { quality, from: source })
  }

  private async selectEpisode(
    id: string, episode: number, options: ResolveOptions,
  ): Promise<Playback> {
    const { selectionId, ...playback } = await this.prepareSwitch(id, episode, options)
    await this.acceptSwitch(id, episode, selectionId, options.episodeKey)
    return playback
  }

  async prepareSwitch(
    id: string,
    episode: number,
    options: ResolveOptions,
  ): Promise<Playback & { selectionId: number }> {
    const pool = await this.updateSourcePool()
    const state = await this.loadState()
    checkRoutePool(pool)
    const selectionId = this.nextSelectionId++
    const finish = beginPlaybackMetric('resolve', { workId: id, episode })
    const key = selectionKey(id, episode, options.episodeKey)
    const previous = this.selectedSource.get(key)
    if (options.retry && previous) state.health.recordFailure(previous, options.failure ?? 'probe', id, episode)
    this.pendingSelections.delete(key)
    this.pendingSelections.set(key, { id: selectionId, sourceKey: undefined })
    while (this.pendingSelections.size > 512) this.pendingSelections.delete(this.pendingSelections.keys().next().value!)
    try {
      const result = await this.resolveCachedEpisode(id, episode, options, pool)
      finish('ready', { sourceKey: result.sourceKey, format: result.format })
      checkRoutePool(pool)
      const current = this.pendingSelections.get(key)
      if (current?.id === selectionId) current.sourceKey = result.sourceKey
      return { ...result, selectionId }
    } catch (error) {
      finish('failed')
      if (this.pendingSelections.get(key)?.id === selectionId) this.pendingSelections.delete(key)
      throw error
    }
  }

  async acceptSwitch(id: string, episode: number, selectionId: number, episodeKey?: string): Promise<boolean> {
    await this.updateSourcePool()
    const key = selectionKey(id, episode, episodeKey)
    const pending = this.pendingSelections.get(key)
    if (pending?.id !== selectionId || !pending.sourceKey) return false
    this.pendingSelections.delete(key)
    this.selectedSource.set(key, pending.sourceKey, jsonBytes([key, pending.sourceKey]))
    return true
  }

  private resolveCachedEpisode(id: string, episode: number, options: ResolveOptions, pool: RoutePool): Promise<Playback> {
    const key = JSON.stringify([id, options.episodeKey ?? episode, options.quality])
    const cached = this.playbacks.get(key)
    const cachedSourceCooled = Boolean(cached?.playback.sourceKey && options.tryCooledLast &&
      this.playbackState?.health.rankFor(cached.playback.sourceKey, id).cooled)
    if (options.from || options.retry || options.failedCandidates?.length || cachedSourceCooled) {
      this.playbacks.delete(key)
      this.playbackFlights.delete(key)
      return this.resolveEpisode(id, episode, options, pool)
    }
    if (cached && (cached.playlistRevision === undefined || cached.playlistRevision === this.playlistRevision)) {
      return Promise.resolve(cached.playback)
    }
    const pending = this.playbackFlights.get(key)
    const manual = Boolean(options.tryCooledLast)
    if (pending && (!manual || pending.manual)) return pending.result
    // A tap can arrive during the next-episode prefetch. Reuse a successful
    // prefetch, but give the new selection its own attempt if that prefetch fails.
    const resolve = () => this.resolveEpisode(id, episode, options, pool)
    const attempt = pending ? pending.result.catch(error => {
      if (pool.signal.aborted || this.playbackFlights.get(key)?.result !== task) throw error
      return resolve()
    }) : resolve()
    const task: Promise<Playback> = attempt.then(playback => {
      if (this.playbackFlights.get(key)?.result === task && !pool.signal.aborted) {
        const playlistRevision = this.registeredAt.get(playback)
        this.playbacks.set(key, { playback, playlistRevision }, jsonBytes([key, playback]), PLAYBACK_TTL)
      }
      return playback
    }).finally(() => { if (this.playbackFlights.get(key)?.result === task) this.playbackFlights.delete(key) })
    this.playbackFlights.set(key, { result: task, manual })
    return task
  }

  private async resolveEpisode(id: string, episode: number, options: ResolveOptions, pool: RoutePool): Promise<Playback> {
    const catalogue = await this.catalogue(id, pool, options.userRetry)
    checkRoutePool(pool)
    const { from, quality } = options
    const initialItems = catalogue.items
    const complete = catalogue.complete
    const reference = referenceCatalogue(initialItems)
    const numbered = !options.episodeKey && matchesByNumber(reference, episode)
    const episodeKey = options.episodeKey ?? (reference && !numbered ? positionalKeys(reference)[episode - 1] : undefined)
    const forEpisode = (result: CatalogueResult) => this.optionsForEpisode(result, episode, episodeKey, numbered)
      .filter(option => !from || option.source.key === from)
    const failed = new Set(options.failedCandidates ?? [])
    const tried = new Set<string>()
    const probe = !from && getNativeConfigSync().token
    const budget = deadline(pool.signal, pool.sources.some(source => candidateProbeMs(source) > CANDIDATE_PROBE_MS) ? NATIVE_STARTUP_PROBE_MS : STARTUP_PROBE_MS)

    let lastError: unknown
    const tryOptions = async (list: ResolvedOption[], allowCooled = false) => {
      const eligible = list.filter(opt => !tried.has(opt.candidateId) && (from || !failed.has(opt.candidateId)) &&
        (from || options.userRetry || allowCooled || !this.playbackState?.health.rankFor(opt.source.key, id).cooled))
      if (!eligible.length) return
      if (probe) {
        for (const opt of eligible) tried.add(opt.candidateId)
        try { return await this.probeStartup(eligible, quality, pool, budget.signal, id, episode) }
        catch (error) {
          checkRoutePool(pool)
          if (!budget.signal.aborted) lastError = error
        }
        return
      }
      for (const opt of eligible) {
        if (budget.signal.aborted) break
        tried.add(opt.candidateId)
        const attempt = deadline(budget.signal, candidateProbeMs(opt.source))
        const started = performance.now()
        try {
          const prepared = await this.prepareOption(opt, quality, pool, attempt.signal)
          const playback = await this.publishOption(prepared, attempt.signal)
          checkRoutePool(pool)
          this.recordResult(opt.source.key, true, id, episode, playback, performance.now() - started)
          return playback
        } catch (error) {
          checkRoutePool(pool)
          this.recordResult(opt.source.key, false, id, episode)
          if (!attempt.signal.aborted) lastError = error
        } finally {
          attempt.dispose()
        }
      }
    }

    try {
      let result: CatalogueResult = catalogue
      let list = forEpisode(result)
      const early = await tryOptions(list)
      if (early) return early
      if (complete && !budget.signal.aborted) {
        result = await consume(complete, budget.signal)
        checkRoutePool(pool)
        if (result.items !== initialItems) {
          list = forEpisode(result)
          const late = await tryOptions(list)
          if (late) return late
        }
      }
      // A failed player address does not rule out the provider's other mirrors.
      // Recovery reaches untried cooled addresses after the healthier alternatives.
      if ((failed.size || options.tryCooledLast) && !budget.signal.aborted) {
        const recovered = await tryOptions(list, true)
        if (recovered) return recovered
      }
      checkRoutePool(pool)
      if (!tried.size) {
        if (list.length) throw new Error(extra.linesExhausted)
        if (result.defaultRulesError && (!from || !pool.sources.some(source => source.key === from))) throw result.defaultRulesError
        throw new Error(result.failed || !result.items.length ? extra.sourceUnavailable : extra.noEpisode)
      }
      if (!from && tried.size && pool.sources.some(needsNativePlugin)) {
        throw new Error('TVBox 插件尚未返回可播放的媒体，请稍后重试')
      }
      throw lastError instanceof Error ? lastError : new Error(extra.sourceUnavailable)
    } catch (error) {
      checkRoutePool(pool)
      if (budget.signal.aborted) {
        throw new Error(pool.sources.some(needsNativePlugin) ? 'TVBox 插件响应超时，请稍后重试' : extra.sourceUnavailable)
      }
      throw error
    } finally {
      budget.dispose()
    }
  }

  async align(input: AlignInput): Promise<AlignmentResult> {
    const state = await this.loadState(), rules = await this.playbackRules()
    const result = align({ ...input, history: state.health.durationHistory(input.workId, input.episode,
      input.from.sourceKey, input.to.sourceKey) }, { config: rules.alignment, offsets: state.offsets })
    if (result.layer === 'rejected') state.health.recordFailure(input.to.sourceKey, 'alignment', input.workId, input.episode)
    if (result.verified) {
      if (input.from.duration !== undefined) state.health.observeDuration(input.workId, input.episode, input.from.sourceKey, input.from.duration)
      if (input.to.duration !== undefined) state.health.observeDuration(input.workId, input.episode, input.to.sourceKey, input.to.duration)
    }
    return result
  }

  async health(workId?: string): Promise<SourceHealthSnapshot> {
    return (await this.loadState()).health.snapshot(workId)
  }

  async observe(sourceKey: string, playSeconds: number, stallSeconds: number): Promise<void> {
    if (!this.closed) (await this.loadState()).health.updateLive(sourceKey, { playSeconds, stallSeconds })
  }

  async flush(): Promise<void> { await this.stateFlight?.then(state => state.flush()) }

  async close(): Promise<void> {
    this.closed = true
    await this.stateFlight?.then(state => state.close())
    this.spiders?.dispose?.()
  }
}
