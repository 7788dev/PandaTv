import type { MediaItem, Playback, Quality } from '../contract/types'
import { extra } from '../copy.extra'
import type { Availability, PlaybackRuntimeRules, PlaySources } from '../shared/api'
import { hlsChapters } from '../shared/playback-chapters'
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
import { filterPlaylist } from '../main/playback/filter'
import { align } from '../shared/rules/switch-alignment'
import type { AlignInput, AlignmentResult, SourceHealthGlobalView, SourceHealthSnapshot } from '../shared/rules/types'
import type { AlignmentConfig, BudgetConfig, BufferConfig } from '../shared/rules/config'
import { proxyFetch, proxyMediaUrl, registerPlaylist } from './native-bridge'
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

interface CalibrationFile {
  alignment: AlignmentConfig
  buffer: BufferConfig
  budget: BudgetConfig
}

const CATALOGUE_TTL = 5 * 60_000
const selectionKey = (id: string, episode: number, episodeKey?: string) => [id, episodeKey ?? episode].join(':')
const PLAYBACK_HEADERS = {
  Accept: '*/*',
  'User-Agent':
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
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
  private nextSelectionId = 1

  constructor(private readonly douban: MobileDoubanService) {}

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

  private scoreSource(source: PlaySource): number {
    const stat = this.sourceStats.get(source.key)
    const base = 100 - source.priority * 3
    if (!stat) return base
    const total = stat.ok + stat.fail
    const reliability = total > 0 ? (stat.ok / total) * 40 : 20
    const penalty = stat.stall > 5 ? Math.min(25, stat.stall * 0.5) : 0
    return base + reliability - penalty
  }

  private async querySource(source: PlaySource, item: MediaItem, hints: WorkHints): Promise<Candidate[]> {
    const terms = workTerms(item.title, hints.aliases).slice(0, 3)
    const excluded = new Set(source.excludedRecordIds ?? [])
    const matched: Candidate[] = []
    const seenVod = new Set<string>()

    for (const term of terms) {
      const apiUrl = `${source.api}${source.api.includes('?') ? '&' : '?'}ac=detail&wd=${encodeURIComponent(term)}`
      try {
        const res = await proxyFetch(apiUrl, { headers: PLAYBACK_HEADERS, timeoutMs: 6500 })
        if (res.status < 200 || res.status >= 300 || !res.text) continue
        const parsed = JSON.parse(res.text) as { list?: RawVod[] }
        if (!Array.isArray(parsed.list)) continue
        for (const raw of parsed.list) {
          const vodId = String(raw.vod_id ?? '')
          if (!vodId || seenVod.has(vodId) || excluded.has(vodId)) continue
          const hit = matchRecord(item, raw, hints)
          if (!hit) continue
          const rawLines = parseLines(String(raw.vod_play_from ?? ''), String(raw.vod_play_url ?? ''))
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

  private async catalogue(id: string): Promise<Candidate[]> {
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
      const enabled = rules.sources.filter(s => s.enabled).sort((a, b) => this.scoreSource(b) - this.scoreSource(a))
      const settled = await Promise.allSettled(enabled.map(source => this.querySource(source, item, hints)))
      const items = settled
        .flatMap(r => (r.status === 'fulfilled' ? r.value : []))
        .sort((a, b) => {
          if (a.weak !== b.weak) return a.weak ? 1 : -1
          if (a.dubbed !== b.dubbed) return a.dubbed ? 1 : -1
          return this.scoreSource(b.source) - this.scoreSource(a.source)
        })
      this.catalogues.set(id, { items, expires: Date.now() + CATALOGUE_TTL })
      for (const listener of this.catalogueListeners) listener(id)
      return items
    })().finally(() => {
      this.catalogueFlights.delete(id)
    })

    this.catalogueFlights.set(id, task)
    return task
  }

  async availability(id: string): Promise<Availability> {
    const candidates = await this.catalogue(id)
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
        if (!match || seenUrl.has(match.url)) continue
        seenUrl.add(match.url)
        out.push({
          source: candidate.source,
          episode: match,
          candidateId: `${candidate.source.key}:${match.url}`,
        })
      }
    }
    return out
  }

  async sources(id: string, episode: number, episodeKey?: string): Promise<PlaySources> {
    const candidates = await this.catalogue(id)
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

  private async prepareOption(opt: ResolvedOption, quality: Quality, rules: SourceRules): Promise<Playback> {
    const referer = new URL(opt.source.api).origin + '/'
    if (opt.episode.format === 'mp4') {
      return {
        url: proxyMediaUrl(opt.episode.url, referer),
        sourceKey: opt.source.key,
        candidateId: opt.candidateId,
        format: 'mp4',
        quality,
        durationSource: 'missing',
      }
    }

    const res = await proxyFetch(opt.episode.url, {
      headers: { ...PLAYBACK_HEADERS, Referer: referer },
      timeoutMs: 9000,
    })
    if (res.status < 200 || res.status >= 300 || !res.text.includes('#EXTM3U')) {
      throw new Error(extra.sourceUnavailable)
    }

    let mediaText = res.text
    let mediaUrl = new URL(res.url || opt.episode.url)
    let chosenQuality: Quality | undefined
    let qualities: Quality[] | undefined

    const variants = manifestVariants(mediaText, mediaUrl)
    if (variants.length) {
      const sorted = [...variants].sort((a, b) => {
        const ra = a.quality ? qualityRank[a.quality] : 0
        const rb = b.quality ? qualityRank[b.quality] : 0
        if (ra !== rb) return rb - ra
        return b.bandwidth - a.bandwidth
      })
      const availableQualities = [...new Set(sorted.map(v => v.quality).filter((q): q is Quality => Boolean(q)))]
      if (availableQualities.length > 1) qualities = availableQualities
      const wantedRank = qualityRank[quality]
      const picked =
        sorted.find(v => v.quality && qualityRank[v.quality] <= wantedRank) ??
        sorted[sorted.length - 1] ??
        sorted[0]!
      chosenQuality = picked.quality
      const subRes = await proxyFetch(picked.url, {
        headers: { ...PLAYBACK_HEADERS, Referer: referer },
        timeoutMs: 9000,
      })
      if (subRes.status < 200 || subRes.status >= 300 || !subRes.text.includes('#EXTM3U')) {
        throw new Error(extra.sourceUnavailable)
      }
      mediaText = subRes.text
      mediaUrl = new URL(subRes.url || picked.url)
    }

    const filtered = filterPlaylist(mediaText, mediaUrl, opt.source, rules)
    const meta = hlsPlaylistDuration(filtered.text)
    const rewritten = rewritePlaylistUrls(filtered.text, mediaUrl, referer)
    const localPlaylistUrl = await registerPlaylist(rewritten)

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
  }

  private recordResult(sourceKey: string, ok: boolean): void {
    const stat = this.sourceStats.get(sourceKey) ?? { ok: 0, fail: 0, play: 0, stall: 0 }
    if (ok) stat.ok++
    else stat.fail++
    this.sourceStats.set(sourceKey, stat)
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
    const selectionId = this.nextSelectionId++
    const key = selectionKey(id, episode, options.episodeKey)
    this.pendingSelections.delete(key)
    this.pendingSelections.set(key, { id: selectionId, sourceKey: undefined })
    while (this.pendingSelections.size > 512) this.pendingSelections.delete(this.pendingSelections.keys().next().value!)
    try {
      const result = await this.resolveEpisode(id, episode, options)
      const current = this.pendingSelections.get(key)
      if (current?.id === selectionId) current.sourceKey = result.sourceKey
      return { ...result, selectionId }
    } catch (error) {
      if (this.pendingSelections.get(key)?.id === selectionId) this.pendingSelections.delete(key)
      throw error
    }
  }

  async acceptSwitch(id: string, episode: number, selectionId: number, episodeKey?: string): Promise<boolean> {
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
  ): Promise<Playback> {
    const [rules, candidates] = await Promise.all([this.loadRules(), this.catalogue(id)])
    if (!candidates.length) throw new Error(extra.sourceUnavailable)
    let list = this.optionsForEpisode(candidates, episode, options.episodeKey)
    if (!list.length) throw new Error(extra.noEpisode)

    const failed = new Set(options.failedCandidates ?? [])
    if (options.from) {
      const explicit = list.filter(o => o.source.key === options.from)
      if (explicit.length) list = explicit
    } else if (failed.size) {
      const remaining = list.filter(o => !failed.has(o.candidateId))
      if (remaining.length) list = remaining
      else throw new Error(extra.linesExhausted)
    }

    let lastError: unknown
    for (const opt of list.slice(0, 6)) {
      try {
        const prepared = await this.prepareOption(opt, options.quality, rules)
        this.recordResult(opt.source.key, true)
        return prepared
      } catch (err) {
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
