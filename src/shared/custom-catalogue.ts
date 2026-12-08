import { extra } from '../copy.extra'
import type { MediaItem } from '../contract/types'
import { apiHeaders, cmsEndpoint, configRow, routeUrl } from './custom-route-address'
import type { CustomSource, RouteRead } from './custom-routes'
import { parseLines, titleKey, type Episode, type PlayEntry, type RawVod } from './playback-rules'

type CustomVod = RawVod & { playbackBase?: string }
interface CataloguePayload { type: 0 | 1; list: CustomVod[]; pagecount: number; identified: boolean; empty: boolean }

const fields = ['vod_name', 'vod_play_from', 'vod_play_url', 'type_name', 'vod_area'] as const

function rows(values: unknown[]): RawVod[] {
  return values.slice(0, 250).flatMap(value => {
    const row = configRow(value)
    const id = row.vod_id
    const year = row.vod_year
    if ((typeof id !== 'number' && typeof id !== 'string') || !String(id).trim() || String(id).length > 4096) return []
    const result: RawVod = { vod_id: id }
    if (typeof year === 'string' || typeof year === 'number') result.vod_year = year
    for (const field of fields) if (typeof row[field] === 'string') result[field] = row[field]
    return [result]
  })
}

async function xmlCatalogue(input: string): Promise<CataloguePayload> {
  if (/<!DOCTYPE/i.test(input)) throw new Error(extra.customRouteFormat)
  const { DOMParser } = await import('@xmldom/xmldom')
  const document = new DOMParser({ onError: () => { throw new Error(extra.customRouteFormat) } }).parseFromString(input, 'application/xml')
  const root = document.documentElement
  const list = root?.getElementsByTagName('list').item(0)
  if (root?.tagName.toLowerCase() !== 'rss' || !list || list.parentNode !== root) throw new Error(extra.customRouteFormat)
  const videos = list.getElementsByTagName('video')
  const entries: RawVod[] = []
  for (let index = 0; index < Math.min(videos.length, 250); index++) {
    const video = videos.item(index)!
    const field = (name: string) => video.getElementsByTagName(name).item(0)?.textContent?.trim() ?? ''
    const lines = Array.from(video.getElementsByTagName('dd')).slice(0, 64)
    entries.push({
      vod_id: field('id'), vod_name: field('name'), vod_year: field('year'), vod_area: field('area'), type_name: field('type'),
      vod_play_from: lines.map(line => line.getAttribute('flag') ?? '').join('$$$'),
      vod_play_url: lines.map(line => line.textContent ?? '').join('$$$'),
    })
  }
  const listRows = entries.filter(row => Boolean(row.vod_id))
  const empty = !list.getElementsByTagName('*').length
  return { type: 0, list: listRows, pagecount: Number(list.getAttribute('pagecount')) || 1, empty,
    identified: empty ? ['page', 'pagecount', 'recordcount'].some(name => list.hasAttribute(name)) : listRows.some(row => Boolean(row.vod_name)) }
}

export async function parseCustomCatalogue(text: string): Promise<CataloguePayload> {
  const input = text.trim()
  if (/^(?:<\?xml\b|<rss\b)/i.test(input)) return xmlCatalogue(input)
  const raw = configRow(JSON.parse(input))
  if (!Array.isArray(raw.list)) throw new Error(extra.customRouteFormat)
  const list = rows(raw.list)
  const identified = raw.list.length ? list.some(row => Boolean(row.vod_name?.trim()))
    : raw.pagecount === 0 || raw.pagecount === '0' ||
      ((raw.total === 0 || raw.total === '0') && (raw.page != null || Array.isArray(raw.class)))
  return { type: 1, list, pagecount: Number(raw.pagecount) || 1, identified, empty: raw.list.length === 0 }
}

export function catalogueRequest(api: string, type: CustomSource['custom']['type'], params: Record<string, string>): URL {
  const address = routeUrl(api)
  const url = type === 4 ? address : cmsEndpoint(address)
  if (type !== 4 || 'ids' in params) url.searchParams.set('ac', type === 0 ? 'videolist' : 'detail')
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return url
}

export async function readCustomCatalogue(
  source: CustomSource, read: RouteRead, params: { wd: string; pg: string } | { ids: string }, signal?: AbortSignal,
): Promise<CataloguePayload> {
  const url = catalogueRequest(source.api, source.custom.type, params)
  const response = await read(url, { signal, headers: source.custom.headers })
  const catalogue = await parseCustomCatalogue(response.text)
  return {
    ...catalogue,
    list: catalogue.list.map(row => row.vod_play_url?.trim() ? { ...row, playbackBase: response.url.href } : row),
  }
}

export function needsCustomDetail(item: MediaItem, row: RawVod, aliases: string[] = []) {
  if (!row.vod_name || (row.vod_play_url && (row.vod_year || row.type_name))) return false
  const name = titleKey(row.vod_name)
  return [item.title, ...aliases].some(title => {
    const wanted = titleKey(title)
    return name.base && name.base === wanted.base && name.season === wanted.season
  })
}

export async function readCustomDetail(source: CustomSource, read: RouteRead, row: CustomVod, signal?: AbortSignal): Promise<CustomVod | undefined> {
  const ids = String(row.vod_id)
  const { list } = await readCustomCatalogue(source, read, { ids }, signal)
  const exact = list.find(value => String(value.vod_id) === ids)
  if (!exact) return undefined
  if (exact.vod_play_url?.trim()) return { ...row, ...exact }
  return { ...row, ...exact, vod_play_from: row.vod_play_from, vod_play_url: row.vod_play_url }
}

function directMedia(raw: string, base?: string): PlayEntry | undefined {
  try {
    const url = routeUrl(raw, base)
    const format = /\.m3u8$/i.test(url.pathname) ? 'hls' : /\.mp4$/i.test(url.pathname) ? 'mp4' : undefined
    return format ? { url: url.href, format } : undefined
  } catch { return undefined }
}

export function customLines(source: CustomSource, row: CustomVod) {
  const base = row.playbackBase ?? source.api
  return parseLines(row.vod_play_from ?? '', row.vod_play_url ?? '', (raw, flag) => {
    // Some SeaCMS feeds use name$url$player. Only strip the final player token when it exposes a direct URL.
    const suffix = source.custom.type === 4 ? undefined : /\$[\w.-]+$/.exec(raw)
    const full = directMedia(raw, base)
    const direct = suffix && (source.custom.type === 0 || !full || suffix[0].slice(1) === flag)
      ? directMedia(raw.slice(0, suffix.index), base) ?? full : full
    if (source.custom.type !== 4) return direct
    if (!raw || raw.length > 4096 || flag.length > 120) return undefined
    return { url: direct?.url ?? raw, format: direct?.format ?? 'hls', routePlay: { flag, entry: raw } }
  })
}

export async function resolveCustomEpisode(
  source: CustomSource, episode: Episode, read: RouteRead, signal?: AbortSignal,
): Promise<Episode & { headers: Record<string, string> }> {
  if (!episode.routePlay) return { ...episode, headers: source.custom.headers }
  const url = routeUrl(source.api)
  url.searchParams.set('flag', episode.routePlay.flag)
  url.searchParams.set('play', episode.routePlay.entry)
  try {
    const response = await read(url, { signal, headers: source.custom.headers })
    const result = configRow(JSON.parse(response.text))
    const headers = apiHeaders({ ...source.custom.headers, ...apiHeaders(result.header ?? result.headers) })
    const addresses = Array.isArray(result.url) ? result.url : [result.url]
    for (const value of addresses.slice(0, 16)) {
      const direct = typeof value === 'string' ? directMedia(value, response.url.href) : undefined
      if (direct) return { ...episode, ...direct, headers }
    }
  } catch (error) {
    if (signal?.aborted) throw error
    // Some HTTP sources already provide the playable URL in the catalogue.
  }
  const direct = directMedia(episode.url)
  if (!direct) throw new Error(extra.sourceUnavailable)
  return { ...episode, ...direct, headers: source.custom.headers }
}
