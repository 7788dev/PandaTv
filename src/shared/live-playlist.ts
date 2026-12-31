import { extra } from '../copy.extra'
import { configRow, routeUrl, validatePublicPort } from './custom-route-address'
import { MAX_ROUTE_BYTES } from './custom-route-constants'
import { sha256Hex } from './hash'

export interface LiveStream {
  url: string
  label: string
  agent?: string
  referer?: string
  replay?: { template: string; days: number; append: boolean; base?: string }
}
export interface Station { id: string; name: string; group: string; lines: LiveStream[] }
export type ReadPlaylist = (url: URL, headers: Record<string, string>) =>
  Promise<{ url: URL; text: string; headers?: Record<string, string> }>

const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const header = (value: unknown) => /^[\x20-\x7e]{1,1024}$/.test(text(value)) ? text(value) : undefined

export function liveUrl(value: string, base?: string) {
  const url = routeUrl(value, base)
  validatePublicPort(url)
  return url
}

export function checkPlaylistSize(value: string, max = MAX_ROUTE_BYTES) {
  if (value.length > max || new TextEncoder().encode(value).length > max) throw new Error(extra.liveSize)
}

function options(value: unknown, defaults: Partial<LiveStream> = {}) {
  const row = configRow(value)
  const fields = configRow(row.header ?? row.headers ?? row)
  return {
    agent: header(row.ua ?? fields['User-Agent'] ?? fields['user-agent']) ?? defaults.agent,
    referer: header(row.referer ?? fields.Referer ?? fields.referer) ?? defaults.referer,
  }
}

// Stop at the first comma outside a quoted attribute. The display name may contain commas too.
function m3uInfo(line: string) {
  const fields: Record<string, string> = Object.create(null)
  const parts = /(?:^|\s)([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))|,/g
  let match: RegExpExecArray | null
  while ((match = parts.exec(line))) {
    if (match[0] === ',') return { fields, name: line.slice(parts.lastIndex).trim() }
    fields[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4]
  }
  return { fields, name: '' }
}

function replayOptions(fields: Record<string, string>, base?: string): LiveStream['replay'] {
  const template = fields['catchup-source']
  const rawDays = fields['catchup-days']
  const days = rawDays && /^\d+$/.test(rawDays) ? Math.min(7, Number(rawDays)) : 7
  if (!days || !template || !/\{(?:start|utc|utcend|end|\([be]\)yyyyMMddHHmmss)\}/.test(template)) return
  const append = fields.catchup?.toLowerCase() === 'append'
  // Resolve only after substituting times. URL parsing would escape braces in path placeholders.
  return { template, days, append, ...(!append && base && !/^https?:\/\//i.test(template) && { base }) }
}

// A channel's identity survives a subscription refresh, even if its signed URLs change.
class Stations {
  readonly byName = new Map<string, Station>()
  validLines = 0
  add(name: string, group: string, raw: string, base?: string, defaults: Partial<LiveStream> = {}) {
    name = name.trim().slice(0, 160)
    group = group.trim().slice(0, 80) || '其他'
    if (!name || !raw) return
    const key = JSON.stringify([group, name])
    for (const part of raw.split(/#(?=https?:\/\/)/i)) {
      const [address, fields] = part.trim().split('|', 2)
      const [value, label] = address.split('$', 2)
      if (!value || /\s/.test(value)) continue
      let url: string
      try { url = liveUrl(value, base).href } catch { continue }
      const params = new URLSearchParams(fields)
      const agent = header(params.get('User-Agent') ?? params.get('user-agent')) ?? defaults.agent
      const referer = header(params.get('Referer') ?? params.get('referer')) ?? defaults.referer
      let channel = this.byName.get(key)
      if (!channel) {
        if (this.byName.size >= 10000) throw new Error(extra.liveSize)
        channel = { group, name, id: sha256Hex(key).slice(0, 24), lines: [] }
        this.byName.set(key, channel)
      }
      this.validLines++
      // A later copy can supply catch-up for a plain stream. Keep distinct archive routes.
      const replay = defaults.replay
      const duplicate = channel.lines.find(line => line.url === url && line.agent === agent && line.referer === referer &&
        (!line.replay || !replay || (line.replay.template === replay.template && line.replay.append === replay.append &&
          line.replay.base === replay.base && line.replay.days === replay.days)))
      if (duplicate) {
        duplicate.replay ??= replay
        continue
      }
      if (channel.lines.length >= 32) throw new Error(extra.liveSize)
      channel.lines.push({ url, label: text(label).slice(0, 40) || '线路 ' + (channel.lines.length + 1), agent, referer, replay })
    }
  }

  parse(content: string, base?: string, fallback = '', defaults: Partial<LiveStream> = {}) {
    // An error page with a comma can look like a TXT channel with a relative URL.
    if (content.startsWith('<') || /<(?:!doctype\s+html|html|head|body|script)\b/i.test(content)) return
    // A media or master playlist is one station. Its segments are never channel entries.
    if (/^#EXT-X-(?:STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE):/im.test(content)) {
      if (base) this.add(fallback || new URL(base).hostname, '直播', base, undefined, defaults)
      return
    }
    let group = fallback, name = '', channelGroup = '', headers = defaults
    let global: Record<string, string> = {}
    let replay: LiveStream['replay']
    for (const raw of content.split(/\r?\n/)) {
      const line = raw.trim()
      if (!line) continue
      if (/^#EXTM3U\b/i.test(line)) {
        global = m3uInfo(line).fields
      } else if (/^#EXTINF:/i.test(line)) {
        const info = m3uInfo(line)
        name = info.name || info.fields['tvg-name'] || ''
        channelGroup = info.fields['group-title'] || group
        replay = replayOptions({ ...global, ...info.fields }, base)
        headers = defaults
      } else if (/^#EXTGRP:/i.test(line)) {
        channelGroup = line.slice(8).trim()
        if (!name) group = channelGroup
      } else if (/^#EXTVLCOPT:http-(user-agent|referrer|referer)=/i.test(line)) {
        const value = header(line.slice(line.indexOf('=') + 1))
        if (value) headers = { ...headers, [/user-agent=/i.test(line) ? 'agent' : 'referer']: value }
      } else if (!line.startsWith('#')) {
        // Mixed lists can switch back to TXT. A comma inside a stream URL is not a separator.
        if (name && /^[^,/?]+,\s*(?:#genre#|https?:\/\/)/i.test(line)) name = ''
        if (name) {
          // Consecutive URLs share the channel and replay settings, but not VLC options.
          this.add(name, channelGroup, line, base, { ...headers, replay })
          headers = defaults
        } else {
          const comma = line.indexOf(',')
          if (comma < 1) continue
          const title = line.slice(0, comma).trim(), value = line.slice(comma + 1).trim()
          if (value.startsWith('#genre#')) group = title
          else this.add(title, group, value, base, defaults)
        }
      }
    }
  }
}

function liveSpecs(input: string) {
  let config: Record<string, unknown>
  try { config = configRow(JSON.parse(input)) } catch { throw new Error(extra.liveFormat) }
  if (!Array.isArray(config.lives)) throw new Error(extra.liveFormat)
  return config.lives.map(configRow)
}

export function hasNestedSubscription(input: string) {
  if (!input.startsWith('{')) return false
  try { return liveSpecs(input).some(spec => !Array.isArray(spec.channels) && text(spec.url)) }
  catch { return false }
}

export async function loadStations(input: string, title: string, read: ReadPlaylist) {
  checkPlaylistSize(input)
  const stations = new Stations()
  let remaining = MAX_ROUTE_BYTES * 2
  async function fetchList(url: URL, { agent, referer }: Partial<LiveStream> = {}) {
    let result: Awaited<ReturnType<ReadPlaylist>>
    try {
      result = await read(url, { ...(agent && { 'user-agent': agent }), ...(referer && { referer }) })
      liveUrl(result.url.href)
    } catch { throw new Error(extra.liveNetwork) }
    checkPlaylistSize(result.text, Math.min(remaining, MAX_ROUTE_BYTES))
    const type = result.headers?.['content-type'] ?? result.headers?.['Content-Type'] ?? ''
    if (/^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i.test(type)) throw new Error(extra.liveFormat)
    remaining -= new TextEncoder().encode(result.text).byteLength
    return result
  }
  const target = /^https?:\/\/\S+$/i.test(input) ? liveUrl(input) : undefined
  const file = target && await fetchList(target)
  const base = file?.url.href
  const content = (file?.text ?? input).trim()
  let requests = 0
  if (content.startsWith('{')) {
    for (const spec of liveSpecs(content)) {
      const group = text(spec.name) || text(spec.group)
      const headers = options(spec)
      if (Array.isArray(spec.channels)) {
        for (const item of spec.channels) {
          const ch = configRow(item)
          for (const url of Array.isArray(ch.urls) ? ch.urls : [ch.url]) {
            stations.add(text(ch.name), text(ch.group) || group, text(url), base, options(ch, headers))
          }
        }
      } else if (text(spec.url)) {
        if (++requests > 12) throw new Error(extra.liveSize)
        const nested = await fetchList(liveUrl(text(spec.url), base), headers)
        const previous = stations.validLines
        stations.parse(nested.text.trim(), nested.url.href, group, headers)
        if (stations.validLines === previous) throw new Error(extra.livePartial)
      }
    }
  } else stations.parse(content, base, /^#EXT-X-(?:STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE):/im.test(content) ? title : '')
  const channels = [...stations.byName.values()]
  if (!channels.length) throw new Error(extra.liveFormat)
  return { remote: Boolean(target) || requests > 0, channels, name: title || target?.hostname || channels[0].group }
}

// Use the same public channel paths as TV's CctvChannels.kt. No programme-guide requests.
export function standardStations() {
  const stations = new Stations()
  const add = (name: string, group: string, code: string) => {
    const path = 'G_' + code + '-HQ'
    stations.add(name, group, 'https://shangyan-livod-cdn.cmsrict.com/gitv_live/' + path + '/' + path + '.m3u8$高清')
  }
  const names = ['综合', '财经', '综艺', '中文国际', '体育', '电影', '国防军事', '电视剧', '纪录', '科教', '戏曲', '社会与法', '新闻', '少儿', '音乐', '', '农业农村']
  names.forEach((name, i) => { if (name) add('CCTV-' + (i + 1) + ' ' + name, '央视频道', 'CCTV-' + (i + 1)) })
  for (const [code, name] of Object.entries({ BEIJING: '北京', HUNAN: '湖南', ZHEJIANG: '浙江', SHENZHEN: '深圳',
    ANHUI: '安徽', SHANDONG: '山东', TIANJIN: '天津', HUBEI: '湖北', JIANGXI: '江西', HEILONGJIANG: '黑龙江',
    JILIN: '吉林', SHANXI: '陕西', HAINAN: '海南' })) add(name + '卫视', '卫视频道', code)
  const channels = [...stations.byName.values()]
  // The SHANXI feed carries 陕西卫视. Keep its original ID for saved channels and deep links.
  const shaanxi = channels.find(channel => channel.name === '陕西卫视')
  if (shaanxi) shaanxi.id = sha256Hex(JSON.stringify([shaanxi.group, '山西卫视'])).slice(0, 24)
  return channels
}
