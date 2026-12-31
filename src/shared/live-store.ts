import { extra } from '../copy.extra'
import { MAX_ROUTE_NAME } from './custom-route-constants'
import { sha256Hex } from './hash'
import type { LiveApi, LiveChange, LiveView } from './live'
import { replayStream } from './live-replay'
import { checkPlaylistSize, hasNestedSubscription, liveUrl, loadStations, standardStations, type LiveStream, type ReadPlaylist, type Station } from './live-playlist'

interface Source {
  id: string
  name: string
  input: string
  remote: boolean
  enabled: boolean
  revision: number
  channels: Station[]
}
interface Saved { active: string; sources: Source[] }
interface Storage {
  read(key: string): Promise<string | null>
  write(key: string, value: string): Promise<void>
}
const libraryKey = 'live-sources-v1'
const positionKey = 'live-channel-v1'
const builtin = 'national'

export class LiveStore implements LiveApi {
  private readonly builtIn: Source = { id: builtin, name: '央视与卫视', input: '', remote: false,
    enabled: true, revision: 0, channels: standardStations() }
  private saved?: Promise<Saved>
  private last: Record<string, string> = {}
  private savedPositions = ''
  private updates = Promise.resolve()
  private positions = Promise.resolve()

  constructor(private storage: Storage, private read: ReadPlaylist,
    private wrap: (line: LiveStream, format: 'mp4' | 'hls') => string) {}

  private load() {
    return this.saved ??= this.restore().catch(() => {
      this.saved = undefined
      throw new Error(extra.liveStorage)
    })
  }

  private async restore(): Promise<Saved> {
    const raw = await this.storage.read(libraryKey)
    const saved: Saved = raw === null ? { active: builtin, sources: [] } : JSON.parse(raw)
    if (!Array.isArray(saved.sources) || saved.sources.length > 32) throw new Error(extra.liveStorage)
    for (const entry of saved.sources) {
      if (!/^[a-f0-9]{24}$/.test(entry.id) || typeof entry.input !== 'string' || typeof entry.name !== 'string' ||
        !Array.isArray(entry.channels) || !entry.channels.length) throw new Error(extra.liveStorage)
      // Earlier v1 stores marked pasted TVBox subscriptions as local. Restore refresh without a network read.
      if (!entry.remote && hasNestedSubscription(entry.input)) entry.remote = true
      for (const channel of entry.channels) {
        if (!Array.isArray(channel.lines) || !channel.lines.length || typeof channel.name !== 'string' ||
          typeof channel.group !== 'string') throw new Error(extra.liveStorage)
      }
    }
    try {
      const positions = JSON.parse(await this.storage.read(positionKey) ?? '{}')
      for (const source of [...saved.sources, this.builtIn]) {
        if (typeof positions[source.id] === 'string') this.last[source.id] = positions[source.id]
      }
    } catch { /* A missing viewing position does not invalidate the subscriptions. */ }
    this.savedPositions = JSON.stringify(this.last)
    return saved
  }

  private active(saved: Saved) {
    return saved.sources.find(s => s.id === saved.active && s.enabled) ?? this.builtIn
  }

  private view(saved: Saved): LiveView {
    const current = this.active(saved)
    const selected = current.channels.find(c => c.id === this.last[current.id]) ?? current.channels[0]
    return {
      sources: [this.builtIn, ...saved.sources].map(({ id, name, enabled, remote, revision, channels }) =>
        ({ id, name, enabled, remote, revision, count: channels.length, builtin: id === builtin })),
      active: current.id,
      selected: selected.id,
      channels: current.channels.map(({ id, name, group, lines }) => ({ id, name, group,
        lines: lines.map(line => line.label), replayDays: lines.map(line => line.replay?.days ?? 0) })),
    }
  }

  async get() { return this.view(await this.load()) }

  async input(id: string) {
    const source = (await this.load()).sources.find(s => s.id === id)
    if (!source) throw new Error(extra.liveMissing)
    return source.input
  }

  change(action: LiveChange) {
    // Serialize fetch + commit. A failed refresh must leave both disk and the current player intact.
    const update = this.updates.then(() => this.apply(action))
    this.updates = update.then(() => {}, () => {})
    return update
  }

  private async apply(action: LiveChange) {
    const saved = await this.load()
    const source = saved.sources.find(s => s.id === action.id)
    let { active, sources } = saved
    if (action.type === 'activate') {
      if (action.id !== builtin && !source?.enabled) throw new Error(extra.liveMissing)
      active = action.id
    } else if (action.type === 'save' || action.type === 'refresh') {
      if (action.id !== undefined && !source) throw new Error(extra.liveMissing)
      if (!source && sources.length >= 32) throw new Error(extra.liveLimit)
      const input = action.type === 'save' ? action.input.trim() : source!.input
      const name = action.type === 'save' ? action.name.trim().slice(0, MAX_ROUTE_NAME) : source!.name
      if (!input) throw new Error(extra.liveFormat)
      if (sources.some(s => s !== source && s.input === input)) throw new Error(extra.liveDuplicate)
      const list = await loadStations(input, name, this.read)
      const entry = { ...list, id: source?.id ?? sha256Hex(input + ':' + Date.now()).slice(0, 24),
        enabled: source?.enabled ?? true, input, revision: (source?.revision ?? 0) + 1 }
      sources = source ? sources.map(s => s === source ? entry : s) : [...sources, entry]
      if (!source) active = entry.id
    } else {
      if (!source) throw new Error(extra.liveMissing)
      if (action.type === 'remove') sources = sources.filter(s => s !== source)
      else if (action.type === 'enable' && typeof action.enabled === 'boolean') {
        sources = sources.map(s => s === source ? { ...s, enabled: action.enabled } : s)
      } else throw new Error(extra.invalidInput)
      if (!sources.some(s => s.enabled && s.id === active)) active = builtin
    }
    const next = { active, sources }
    const json = JSON.stringify(next)
    checkPlaylistSize(json, 7 * 1024 * 1024)
    try { await this.storage.write(libraryKey, json) } catch { throw new Error(extra.liveStorage) }
    this.saved = Promise.resolve(next)
    if (action.type === 'remove') delete this.last[action.id]
    return this.view(next)
  }

  async tune(source: string, channel: string, line: number, start?: number) {
    const current = this.active(await this.load())
    const stream = current.channels.find(c => c.id === channel)?.lines[line]
    if (current.id !== source || !Number.isInteger(line) || !stream) throw new Error(extra.liveMissing)
    const target = start === undefined ? stream : replayStream(stream, start, Math.floor(Date.now() / 1000))
    const format = /\.mp4$/i.test(liveUrl(target.url).pathname) ? 'mp4' as const : 'hls' as const
    const url = this.wrap(target, format)
    this.last[source] = channel
    this.positions = this.positions.then(async () => {
      const positions = JSON.stringify(this.last)
      if (positions === this.savedPositions) return
      await this.storage.write(positionKey, positions)
      this.savedPositions = positions
    }).catch(() => { /* Keep playing and retry the bookmark on the next tune. */ })
    return { url, format }
  }
}
