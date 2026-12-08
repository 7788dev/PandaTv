import type { MediaItem, Playback, Quality } from '../contract/types'
import { extra } from '../copy.extra'
import type { Availability, PlaybackRuntimeRules, PlaySources } from '../shared/api'
import { customLines, needsCustomDetail, readCustomCatalogue, readCustomDetail, resolveCustomEpisode } from '../shared/custom-catalogue'
import { checkRoutePool, enabledSources, isCustomSource, routeUrl, type CustomRoutes, type RoutePool } from '../shared/custom-routes'
import { hlsChapters } from '../shared/playback-chapters'
import { sha256Hex } from '../shared/hash'
import {
  hlsPlaylistDuration,
  manifestVariants,
  matchRecord,
  numbering,
  parseLines,
  positionalKeys,
  qualityRank,
  referenceLine,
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
import type { AlignInput, AlignmentResult, SourceHealthGlobalView, SourceHealthSnapshot } from '../shared/rules/types'
import type { AlignmentConfig, BudgetConfig, BufferConfig } from '../shared/rules/config'
import { getNativeConfigSync, proxyFetch, proxyMediaUrl, registerPlaylist } from './native-bridge'
import { readRoute } from './custom-routes'
import { runPool } from './danmu-http'
import type { MobileDoubanService } from './douban'

interface Candidate {
  source: PlaySource
  vodId: string
  lines: Line[]
  dubbed: boolean
  weak: boolean
}

interface Catalogue {
  items: Candidate[]
  expires: number
}

interface ResolvedOption {
  source: PlaySource
  episode: Episode
  candidateId: string
}

interface PreparedOption {
  firstMedia: string
  mediaSeconds?: number
  format: Playback['format']
  shown?: Quality
  publish(): Promise<Playback>
}

interface CalibrationFile {
  alignment: AlignmentConfig
  buffer: BufferConfig
  budget: BudgetConfig
}

const CATALOGUE_TTL = 5 * 60_000
const STARTUP_PROBE_MS = 9_000
const STARTUP_PICTURE_WAIT_MS = 600
const selectionKey = (id: string, episode: number, episodeKey?: string) => [id, episodeKey ?? episode].join(':')
const PLAYBACK_HEADERS = {
  Accept: '*/*',
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
}

const HLS_RENDITION_TYPES = ['AUDIO', 'SUBTITLES', 'CLOSED-CAPTIONS', 'VIDEO']

async function probeMedia(option: PreparedOption, signal: AbortSignal) {
  const limit = option.format === 'mp4' ? 16 * 1024 : 128 * 1024
  const started = performance.now()
  const response = await fetch(option.firstMedia, { headers: { Range: 'bytes=0-' + (limit - 1) }, signal })
  const reader = response.body?.getReader()
  const head = new Uint8Array(16 * 1024)
  let received = 0
  let complete = false
  try {
    if (!response.ok || !reader) throw new Error(extra.sourceUnavailable)
    while (received < limit) {
      const chunk = await reader.read()
      if (chunk.done) { complete = response.status === 200; break }
      const length = Math.min(chunk.value.length, limit - received)
      if (received < head.length) head.set(chunk.value.subarray(0, Math.min(length, head.length - received)), received)
      received += length
    }
  } finally { void reader?.cancel().catch(() => {}) }
  const prefix = head.subarray(0, received)
  const invalid = option.format === 'mp4' ? !isMp4Head(prefix) : received < 16 ||
    /^(?:<\s*[!?a-z]|\{\s*"|\[\s*\{|#EXTM3U)/i.test(new TextDecoder().decode(prefix.subarray(0, 128)).trimStart())
  if (invalid) throw new Error(extra.sourceUnavailable)
  const total = Number(response.headers.get('Content-Range')?.match(/\/(\d+)$/)?.[1] ??
    (response.status === 200 ? response.headers.get('Content-Length') : undefined))
  return playbackMargin(option.mediaSeconds, total, received, performance.now() - started, complete)
}

function hlsAttributes(line: string): Map<string, string> {
  const list = line.slice(line.indexOf(':') + 1)
  return new Map(Array.from(list.matchAll(/(?:^|,)\s*([A-Z0-9-]+)=("[^"]*"|[^,]*)/g), match => [match[1]!, match[2]!.trim()]))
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

function rewritePlaylistUrls(m3u8Text: string, base: URL, referer?: string): string {
  const lines = m3u8Text.split(/\r?\n/)
  const out: string[] = []
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-KEY:') || line.startsWith('#EXT-X-MAP:')) {
        out.push(
          line.replace(/URI="([^"]+)"/g, (_full, uri: string) => {
            try {
              const resolved = new URL(uri, base).href
              return `URI="${proxyMediaUrl(resolved, referer)}"`
            } catch {
              return `URI="${uri}"`
            }
          }),
        )
      } else {
        out.push(line)
      }
    } else {
      try {
        const resolved = new URL(line, base).href
        out.push(proxyMediaUrl(resolved, referer))
      } catch {
        out.push(line)
      }
    }
  }
  return out.join('\n') + '\n'
}

export class MobilePlaybackService {
  private rulesFlight?: Promise<SourceRules>
  private runtimeRulesFlight?: Promise<PlaybackRuntimeRules>
  private readonly catalogues = new Map<string, Catalogue>()
  private readonly catalogueFlights = new Map<string, Promise<Candidate[]>>()
  private readonly selectedSource = new Map<string, string>()
  private readonly pendingSelections = new Map<string, { id: number; sourceKey: string | undefined }>()
  private readonly sourceStats = new Map<string, { ok: number; fail: number; play: number; stall: number }>()
  private readonly catalogueListeners = new Set<(id: string) => void>()
  private poolSignal?: AbortSignal
  private nextSelectionId = 1

  constructor(private readonly douban: MobileDoubanService, private readonly routes: CustomRoutes) {}

  private async updateSourcePool(): Promise<RoutePool> {
    const pool = await this.routes.pool()
    checkRoutePool(pool)
    if (this.poolSignal !== pool.signal) {
      this.poolSignal = pool.signal
      this.catalogues.clear()
      this.catalogueFlights.clear()
      this.selectedSource.clear()
      this.pendingSelections.clear()
    }
    return pool
  }

  onCatalogueUpdate(listener: (id: string) => void): () => void {
    this.catalogueListeners.add(listener)
    return () => { this.catalogueListeners.delete(listener) }
  }

  private async loadRules(): Promise<SourceRules> {
    if (!this.rulesFlight) {
      this.rulesFlight = fetch('./resources/play-sources.json')
        .then(res => {
          if (!res.ok) throw new Error('play-sources.json unavailable')
          return res.json() as Promise<SourceRules>
        })
        .catch(err => {
          this.rulesFlight = undefined
          throw err
        })
    }
    return this.rulesFlight
  }

  async builtInSources(): Promise<string[]> {
    return enabledSources((await this.loadRules()).sources).map(source => source.name)
  }

  async playbackRules(): Promise<PlaybackRuntimeRules> {
    if (!this.runtimeRulesFlight) {
      this.runtimeRulesFlight = fetch('./resources/rule-calibration.json')
        .then(res => res.json() as Promise<CalibrationFile>)
        .then(raw => ({
          alignment: {
            basisVersion: raw.alignment.basisVersion,
            ratioTolerance: raw.alignment.ratioTolerance!,
            absoluteToleranceSec: raw.alignment.absoluteToleranceSec!,
            historyConsistencyRatio: raw.alignment.historyConsistencyRatio!,
            workSpreadFactor: raw.alignment.workSpreadFactor!,
            windowSeconds: raw.alignment.windowSeconds!,
            sampleLimit: raw.alignment.sampleLimit!,
            frameBudgetMs: raw.alignment.frameBudgetMs!,
            similarityThreshold: raw.alignment.similarityThreshold!,
            offsetTtlDays: raw.alignment.offsetTtlDays!,
            takeoverHeadroomFactor: raw.alignment.takeoverHeadroomFactor!,
          },
          buffer: {
            startupTargetSec: raw.buffer.startupTargetSec!,
            startupWindowSec: raw.buffer.startupWindowSec!,
            playingLowSec: raw.buffer.playingLowSec!,
            playingRiseWindowSec: raw.buffer.playingRiseWindowSec!,
            seekLowSec: raw.buffer.seekLowSec!,
            stallPositionSec: raw.buffer.stallPositionSec!,
          },
          budget: {
            maxSwitchesPerEpisode: raw.budget.maxSwitchesPerEpisode!,
            minIntervalSec: raw.budget.minIntervalSec!,
            failedSourceCooldownSec: raw.budget.failedSourceCooldownSec!,
          },
        }))
    }
    return this.runtimeRulesFlight
  }

  private scoreSource(source: PlaySource, mixed: boolean): number {
    const stat = this.sourceStats.get(source.key)
    // Built-in priorities and imported site order use different scales.
    const base = mixed ? 100 : 100 + source.priority * (isCustomSource(source) ? 3 : -3)
    if (!stat) return base
    const total = stat.ok + stat.fail
    const reliability = total > 0 ? (stat.ok / total) * 40 : 20
    const penalty = stat.stall > 5 ? Math.min(25, stat.stall * 0.5) : 0
    return base + reliability - penalty
  }

  private async querySource(source: PlaySource, item: MediaItem, hints: WorkHints, signal: AbortSignal): Promise<Candidate[]> {
    const terms = workTerms(item.title, hints.aliases).slice(0, 3)
    const excluded = new Set(source.excludedRecordIds ?? [])
    const matched: Candidate[] = []
    const seenVod = new Set<string>()

    for (const term of terms) {
      if (signal.aborted) break
      const apiUrl = `${source.api}${source.api.includes('?') ? '&' : '?'}ac=detail&wd=${encodeURIComponent(term)}`
      try {
        const parsed = isCustomSource(source)
          ? await readCustomCatalogue(source, readRoute, { wd: term, pg: '1' }, signal)
          : await proxyFetch(apiUrl, { headers: PLAYBACK_HEADERS, timeoutMs: 6500, signal })
            .then(res => res.status >= 200 && res.status < 300 && res.text ? JSON.parse(res.text) as { list?: RawVod[] } : {})
        if (!Array.isArray(parsed.list)) continue
        let detailRequests = 0
        for (let raw of parsed.list) {
          const vodId = String(raw.vod_id ?? '')
          if (!vodId || seenVod.has(vodId) || excluded.has(vodId)) continue
          let hit = matchRecord(item, raw, hints)
          if (isCustomSource(source) && ((hit && !raw.vod_play_url) || needsCustomDetail(item, raw, hints.aliases)) && detailRequests++ < 4) {
            const exact = await readCustomDetail(source, readRoute, raw, signal).catch(() => undefined)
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
            vodId,
            lines,
            dubbed: /(?:国语|粤语|英语|日语|韩语)/.test(String(raw.vod_name ?? '')),
            weak: Boolean(hit.weak),
          })
        }
        if (matched.length) break
      } catch {
        /* Try next search term or ignore slow source. */
      }
    }
    return matched
  }

  private async searchSources(sources: PlaySource[], item: MediaItem, hints: WorkHints, pool: RoutePool) {
    const query = (source: PlaySource, signal: AbortSignal) => this.querySource(source, item, hints, signal).catch(() => [])
    if (!pool.sources.length) return Promise.all(sources.map(source => query(source, pool.signal)))
    const controller = new AbortController()
    const abort = () => controller.abort()
    pool.signal.addEventListener('abort', abort, { once: true })
    const deadline = setTimeout(abort, 9000)
    try {
      return await runPool(sources, 12, source => query(source, controller.signal), controller.signal)
    } finally {
      clearTimeout(deadline)
      pool.signal.removeEventListener('abort', abort)
    }
  }

  private async catalogue(id: string, pool: RoutePool): Promise<Candidate[]> {
    checkRoutePool(pool)
    if (!pool.builtInEnabled && !pool.sources.length) throw new Error(extra.customRouteNoneEnabled)
    const cached = this.catalogues.get(id)
    if (cached && cached.expires > Date.now()) return cached.items
    const inflight = this.catalogueFlights.get(id)
    if (inflight) return inflight

    const task = (async () => {
      const [rules, item] = await Promise.all([this.loadRules(), this.douban.subject(id)])
      const meta = this.douban.getMetadata(id)
      const hints: WorkHints = {
        single: item.type === 'movie',
        aliases: meta?.aliases,
        totalEpisodes: meta?.totalEpisodes,
      }
      checkRoutePool(pool)
      const mixed = pool.builtInEnabled && pool.sources.length > 0
      const enabled = enabledSources(rules.sources, pool).sort((a, b) => this.scoreSource(b, mixed) - this.scoreSource(a, mixed))
      const settled = await this.searchSources(enabled, item, hints, pool)
      checkRoutePool(pool)
      const items = settled
        .flat()
        .sort((a, b) => {
          if (a.weak !== b.weak) return a.weak ? 1 : -1
          if (a.dubbed !== b.dubbed) return a.dubbed ? 1 : -1
          return this.scoreSource(b.source, mixed) - this.scoreSource(a.source, mixed)
        })
      this.catalogues.set(id, { items, expires: Date.now() + (pool.sources.length && !items.length ? 20_000 : CATALOGUE_TTL) })
      for (const listener of this.catalogueListeners) listener(id)
      return items
    })().finally(() => {
      if (this.catalogueFlights.get(id) === task) this.catalogueFlights.delete(id)
    })

    this.catalogueFlights.set(id, task)
    return task
  }

  async availability(id: string): Promise<Availability> {
    const pool = await this.updateSourcePool()
    const candidates = await this.catalogue(id, pool)
    checkRoutePool(pool)
    const allLines = candidates.flatMap(c => c.lines)
    const ref = referenceLine(allLines)
    if (!ref) return {}
    const info = numbering(ref)
    if (info.count <= 1) return {}
    if (info.numeric) {
      const numbers = [...info.byNumber.keys()].sort((a, b) => a - b)
      const contiguous = numbers.every((n, i) => n === i + 1)
      return {
        episodes: numbers[numbers.length - 1],
        ...(contiguous ? {} : { episodeNumbers: numbers }),
      }
    }
    return {
      episodes: ref.episodes.length,
      ...(info.titled ? { episodeTitles: ref.episodes.map(e => e.title) } : {}),
      episodeKeys: positionalKeys(ref),
    }
  }

  private optionsForEpisode(candidates: Candidate[], episode: number, episodeKey?: string): ResolvedOption[] {
    const allLines = candidates.flatMap(c => c.lines)
    const ref = referenceLine(allLines)
    const refInfo = ref ? numbering(ref) : undefined
    let wantedRefEpisode: Episode | undefined
    if (ref && refInfo && !refInfo.numeric) {
      const keys = positionalKeys(ref)
      const idx = episodeKey ? keys.indexOf(episodeKey) : episode - 1
      wantedRefEpisode = idx >= 0 ? ref.episodes[idx] : undefined
    }

    const out: ResolvedOption[] = []
    const seenUrl = new Set<string>()
    for (const candidate of candidates) {
      for (const line of candidate.lines) {
        const info = numbering(line)
        let match: Episode | undefined
        if (info.numeric) {
          match = info.byNumber.get(episode)
        } else if (ref && wantedRefEpisode) {
          match = line === ref ? wantedRefEpisode : sameIssue(wantedRefEpisode, ref, line)
        } else {
          match = line.episodes[episode - 1]
        }
        if (!match) continue
        const key = isCustomSource(candidate.source)
          ? JSON.stringify([candidate.source.key, match.url, match.routePlay?.flag])
          : match.url
        if (seenUrl.has(key)) continue
        seenUrl.add(key)
        out.push({
          source: candidate.source,
          episode: match,
          candidateId: isCustomSource(candidate.source) ? sha256Hex(key) : `${candidate.source.key}:${match.url}`,
        })
      }
    }
    return out
  }

  async sources(id: string, episode: number, episodeKey?: string): Promise<PlaySources> {
    const pool = await this.updateSourcePool()
    const candidates = await this.catalogue(id, pool)
    checkRoutePool(pool)
    const options = this.optionsForEpisode(candidates, episode, episodeKey)
    const seen = new Set<string>()
    const list: Array<{ key: string; name: string }> = []
    for (const opt of options) {
      if (seen.has(opt.source.key)) continue
      seen.add(opt.source.key)
      list.push({ key: opt.source.key, name: opt.source.name })
    }
    const selKey = selectionKey(id, episode, episodeKey)
    return { current: this.selectedSource.get(selKey) ?? list[0]?.key, list }
  }

  private async prepareOption(opt: ResolvedOption, quality: Quality, rules: SourceRules, pool: RoutePool, signal = pool.signal): Promise<PreparedOption> {
    const custom = isCustomSource(opt.source) ? opt.source : undefined
    const resolved = custom ? await resolveCustomEpisode(custom, opt.episode, readRoute, signal) : undefined
    const target = resolved ?? opt.episode
    checkRoutePool(pool)
    const headers = resolved?.headers
    const referer = headers?.referer ?? new URL(opt.source.api).origin + '/'
    const requestHeaders = custom
      ? { accept: PLAYBACK_HEADERS.Accept, 'user-agent': PLAYBACK_HEADERS['User-Agent'], referer, ...headers }
      : { ...PLAYBACK_HEADERS, Referer: referer }
    if (target.format === 'mp4') {
      const url = proxyMediaUrl(target.url, referer, headers)
      return {
        firstMedia: url,
        format: 'mp4',
        publish: async () => ({ url, sourceKey: opt.source.key, candidateId: opt.candidateId, format: 'mp4', quality, durationSource: 'missing' }),
      }
    }

    const readManifest = async (address: string, requestSignal = signal) => {
      const url = custom ? routeUrl(address).href : address
      const res = await proxyFetch(url, {
        headers: requestHeaders,
        timeoutMs: 9000,
        signal: requestSignal,
        publicOnly: Boolean(custom),
      })
      if (res.status < 200 || res.status >= 300 || !res.text.trimStart().startsWith('#EXTM3U')) throw new Error(extra.sourceUnavailable)
      return { text: res.text, url: custom ? routeUrl(res.url || url) : new URL(res.url || url) }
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

    const filtered = filterPlaylist(manifest.text, manifest.url, opt.source, rules, masters.length > 0)
    const meta = hlsPlaylistDuration(filtered.text)
    const wrapMedia = (url: URL) => proxyMediaUrl(custom ? routeUrl(url.href).href : url.href, referer, headers)
    const rewriteMedia = (text: string, base: URL) => {
      if (/^\s*#EXT-X-STREAM-INF:/m.test(text)) throw new Error(extra.sourceUnavailable)
      return rewritePlaylist(text.replace(/^[\t ]*#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF|IMAGE-STREAM-INF|RENDITION-REPORT|CONTENT-STEERING|SESSION-DATA):[^\r\n]*/gm, ''),
        base, wrapMedia)
    }
    const rewritten = custom || masters.length > 0
      ? rewriteMedia(filtered.text, manifest.url)
      : rewritePlaylistUrls(filtered.text, manifest.url, referer)

    // The native hosts retain 32 playlists. Reserve one slot for the video and
    // one for each master before registering distinct alternate playlists.
    const tracks = new Map<string, Promise<{ text: string; local?: Promise<string> } | undefined>>()
    const readTrack = async (uri: string, base: URL) => {
      let address: string
      try { address = custom ? routeUrl(uri, base.href).href : new URL(uri, base).href } catch { return undefined }
      let task = tracks.get(address)
      if (!task && tracks.size + masters.length + 1 < 32) {
        task = readManifest(address, pool.signal).then(track => ({ text: rewriteMedia(track.text, track.url) })).catch(() => undefined)
        tracks.set(address, task)
      }
      return task
    }
    const lines = rewritten.split(/\r?\n/).map(line => line.trim())
    const first = lines.findIndex(line => line && !line.startsWith('#'))
    if (first < 0) throw new Error(extra.sourceUnavailable)
    const duration = lines.slice(0, first).find(line => line.startsWith('#EXTINF:'))?.slice(8).split(',')[0]
    return {
      firstMedia: lines[first]!,
      mediaSeconds: duration ? Number(duration) : undefined,
      format: 'hls',
      shown: chosenQuality,
      publish: async () => {
        const selected = await Promise.all(masters.map(async master => ({
          ...master,
          renditions: await Promise.all(master.renditions.map(async rendition => ({
            ...rendition,
            track: rendition.uri ? await readTrack(rendition.uri, master.base) : undefined,
          }))),
        })))
        checkRoutePool(pool)

        let localPlaylistUrl = await registerPlaylist(rewritten)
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
              track.local ??= registerPlaylist(track.text)
              attributes.set('URI', `"${await track.local}"`)
            }
            return hlsTag('MEDIA', attributes)
          }))
          const header = rewritePlaylist(master.headers.join('\n'), master.base, wrapMedia)
          localPlaylistUrl = await registerPlaylist(['#EXTM3U', header, ...trackLines, hlsTag('STREAM-INF', master.stream), localPlaylistUrl].join('\n'))
        }

        return {
          url: localPlaylistUrl,
          sourceKey: opt.source.key,
          candidateId: opt.candidateId,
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

  private recordResult(sourceKey: string, ok: boolean): void {
    const stat = this.sourceStats.get(sourceKey) ?? { ok: 0, fail: 0, play: 0, stall: 0 }
    if (ok) stat.ok++
    else stat.fail++
    this.sourceStats.set(sourceKey, stat)
  }

  private async probeStartup(options: ResolvedOption[], quality: Quality, rules: SourceRules, pool: RoutePool): Promise<Playback | undefined> {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    pool.signal.addEventListener('abort', cancel, { once: true })
    const deadline = setTimeout(cancel, STARTUP_PROBE_MS)
    let betterPicture: ReturnType<typeof setTimeout> | undefined
    let signalReady: (() => void) | undefined
    const ready: Array<{ source: PlaySource; prepared: PreparedOption; score: DeliveryScore; elapsed: number }> = []
    const enough = Math.min(qualityRank[quality], qualityRank['1080P'])
    const probes = Promise.all(options.map(async candidate => {
      const started = performance.now()
      try {
        const prepared = await this.prepareOption(candidate, quality, rules, pool, controller.signal)
        const margin = await probeMedia(prepared, controller.signal)
        if (controller.signal.aborted) return
        const picture = prepared.shown ? Math.min(qualityRank[prepared.shown], enough) : 1.5
        ready.push({ source: candidate.source, prepared, score: { picture, margin }, elapsed: performance.now() - started })
        signalReady?.()
      } catch {
        if (!controller.signal.aborted) this.recordResult(candidate.source.key, false)
      }
    }))
    const waitForReady = () => Promise.race([new Promise<void>(resolve => { signalReady = resolve }), probes])
    try {
      await waitForReady()
      if (ready.length && !ready.some(({ score }) => score.picture >= enough && (score.margin ?? 0) >= PLAYBACK_HEADROOM)) {
        const grace = new Promise<void>(resolve => { betterPicture = setTimeout(resolve, STARTUP_PICTURE_WAIT_MS) })
        await Promise.race([grace, probes])
      }
      let lastError: unknown
      while (ready.length) {
        checkRoutePool(pool)
        ready.sort((a, b) => compareDelivery(b.score, a.score) || a.elapsed - b.elapsed)
        const { source, prepared } = ready.shift()!
        try {
          const playback = await prepared.publish()
          checkRoutePool(pool)
          this.recordResult(source.key, true)
          return playback
        } catch (error) {
          checkRoutePool(pool)
          this.recordResult(source.key, false)
          lastError = error
        }
        if (!ready.length) await waitForReady()
      }
      checkRoutePool(pool)
      if (lastError) throw lastError
      return undefined
    } finally {
      cancel()
      clearTimeout(deadline)
      clearTimeout(betterPicture)
      pool.signal.removeEventListener('abort', cancel)
    }
  }

  async playback(id: string, episode: number, quality: Quality = '1080P', episodeKey?: string): Promise<Playback> {
    return this.selectEpisode(id, episode, { quality, episodeKey })
  }

  async retryPlayback(id: string, episode: number, quality: Quality = '1080P'): Promise<Playback> {
    return this.selectEpisode(id, episode, { quality, retry: true })
  }

  async playbackFrom(id: string, episode: number, source: string, quality: Quality = '1080P'): Promise<Playback> {
    return this.selectEpisode(id, episode, { quality, from: source })
  }

  private async selectEpisode(
    id: string, episode: number, options: { quality: Quality; episodeKey?: string; from?: string; retry?: boolean },
  ): Promise<Playback> {
    const { selectionId, ...playback } = await this.prepareSwitch(id, episode, options)
    await this.acceptSwitch(id, episode, selectionId, options.episodeKey)
    return playback
  }

  async prepareSwitch(
    id: string,
    episode: number,
    options: {
      quality: Quality
      retry?: boolean
      userRetry?: boolean
      failure?: 'probe' | 'stall'
      from?: string
      episodeKey?: string
      failedCandidates?: string[]
    },
  ): Promise<Playback & { selectionId: number }> {
    const pool = await this.updateSourcePool()
    const selectionId = this.nextSelectionId++
    const key = selectionKey(id, episode, options.episodeKey)
    this.pendingSelections.delete(key)
    this.pendingSelections.set(key, { id: selectionId, sourceKey: undefined })
    while (this.pendingSelections.size > 512) this.pendingSelections.delete(this.pendingSelections.keys().next().value!)
    try {
      const result = await this.resolveEpisode(id, episode, options, pool)
      checkRoutePool(pool)
      const current = this.pendingSelections.get(key)
      if (current?.id === selectionId) current.sourceKey = result.sourceKey
      return { ...result, selectionId }
    } catch (error) {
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
    this.selectedSource.set(key, pending.sourceKey)
    return true
  }

  private async resolveEpisode(
    id: string,
    episode: number,
    options: { quality: Quality; retry?: boolean; from?: string; episodeKey?: string; failedCandidates?: string[] },
    pool: RoutePool,
  ): Promise<Playback> {
    const [rules, candidates] = await Promise.all([this.loadRules(), this.catalogue(id, pool)])
    checkRoutePool(pool)
    if (!candidates.length) throw new Error(extra.sourceUnavailable)
    let list = this.optionsForEpisode(candidates, episode, options.episodeKey)
    if (!list.length) throw new Error(extra.noEpisode)

    const failed = new Set(options.failedCandidates ?? [])
    if (options.from) {
      list = list.filter(o => o.source.key === options.from)
      if (!list.length) throw new Error(extra.noEpisode)
    } else if (failed.size) {
      const remaining = list.filter(o => !failed.has(o.candidateId))
      if (remaining.length) list = remaining
      else throw new Error(extra.linesExhausted)
    }

    let lastError: unknown
    const eligible = list.slice(0, 6)
    if (!options.from && !options.retry && !failed.size && getNativeConfigSync().token) {
      for (let offset = 0; offset < eligible.length; offset += 3) {
        try {
          const playback = await this.probeStartup(eligible.slice(offset, offset + 3), options.quality, rules, pool)
          if (playback) return playback
        } catch (error) {
          checkRoutePool(pool)
          lastError = error
        }
      }
      throw lastError instanceof Error ? lastError : new Error(extra.sourceUnavailable)
    }
    for (const opt of eligible) {
      try {
        const prepared = await this.prepareOption(opt, options.quality, rules, pool)
        const playback = await prepared.publish()
        checkRoutePool(pool)
        this.recordResult(opt.source.key, true)
        return playback
      } catch (err) {
        checkRoutePool(pool)
        this.recordResult(opt.source.key, false)
        lastError = err
      }
    }
    throw lastError instanceof Error ? lastError : new Error(extra.sourceUnavailable)
  }

  async align(input: AlignInput): Promise<AlignmentResult> {
    const rules = await this.playbackRules()
    return align({ ...input, history: { sourceSamples: [], workRatios: [] } }, { config: rules.alignment })
  }

  async health(): Promise<SourceHealthSnapshot> {
    const rules = await this.playbackRules()
    const globals: SourceHealthGlobalView[] = []
    for (const [sourceKey, stat] of this.sourceStats.entries()) {
      const total = stat.ok + stat.fail
      const score = total > 0 ? Math.round((stat.ok / total) * 100) / 100 : 0.5
      globals.push({
        sourceKey,
        score,
        cooled: false,
        success: stat.ok,
        failure: { catalogue: 0, probe: stat.fail, firstSegment: 0, stall: 0, alignment: 0 },
        playSeconds: stat.play,
        stallSeconds: stat.stall,
        startupMedian: null,
        shownQuality: null,
        lastFailureKind: stat.fail > 0 ? 'probe' : null,
      })
    }
    return {
      generatedAt: Date.now(),
      config: {
        basisVersion: rules.alignment.basisVersion,
        decayVersion: '1',
        maxSwitchesPerEpisode: rules.budget.maxSwitchesPerEpisode,
        minIntervalSec: rules.budget.minIntervalSec,
        failedSourceCooldownSec: rules.budget.failedSourceCooldownSec,
      },
      globals,
      works: [],
    }
  }

  async observe(sourceKey: string, playSeconds: number, stallSeconds: number): Promise<void> {
    const stat = this.sourceStats.get(sourceKey) ?? { ok: 0, fail: 0, play: 0, stall: 0 }
    stat.play += Math.max(0, playSeconds)
    stat.stall += Math.max(0, stallSeconds)
    this.sourceStats.set(sourceKey, stat)
  }
}
