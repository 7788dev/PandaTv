import { extra } from '../copy.extra'

const LOCAL_SUFFIX = /(?:^|\.)(?:localhost|local|internal|home|lan|test|invalid|onion)$/i

/** Syntactic check shared between runtimes. The transports also check resolved addresses. */
export function routeUrl(raw: string, base?: string): URL {
  if (!raw.trim()) throw new Error(extra.customRouteAddress)
  let url: URL
  try { url = new URL(raw.trim(), base) }
  catch { throw new Error(extra.customRouteAddress) }
  const host = url.hostname.replace(/\.$/, '')
  const ipv4 = /^\d+\.\d+\.\d+\.\d+$/.test(host)
  const [a, b] = ipv4 ? host.split('.').map(Number) : []
  const privateV4 = ipv4 && (a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) ||
    (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)))
  const publicHost = host.startsWith('[') ? /^\[[23][\da-f]{0,3}:/i.test(host) && !/^\[2001:db8:/i.test(host)
    : host.includes('.') && !LOCAL_SUFFIX.test(host) && !privateV4
  if (!['http:', 'https:'].includes(url.protocol) || !publicHost || url.username || url.password || url.href.length > 4096) {
    throw new Error(extra.customRouteAddress)
  }
  url.hash = ''
  return url
}

export function configRow(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function apiHeaders(value: unknown): Record<string, string> {
  if (typeof value === 'string') {
    try { value = JSON.parse(value) }
    catch { return {} }
  }
  const result: Record<string, string> = {}
  for (const [key, raw] of Object.entries(configRow(value))) {
    const name = key.toLowerCase()
    if (name !== 'user-agent' && name !== 'referer' && name !== 'accept') continue
    const header = typeof raw === 'string' ? raw.trim() : ''
    if (header && header.length <= 1024 && /^[\x20-\x7E]+$/.test(header)) result[name] = header
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b)))
}

export function looksLikeRouteAddress(input: string): boolean {
  return /^https?:\/\//i.test(input) || /^(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+\.?(?=[:/?#]|$)/u.test(input)
}

export function inputRouteAddress(input: string): URL {
  if (!looksLikeRouteAddress(input) || /[\s\\]/u.test(input)) throw new Error(extra.customRouteAddress)
  return routeUrl(/^https?:\/\//i.test(input) ? input : 'https://' + input)
}

export const isNonVodCms = (url: URL): boolean => /\/api\.php\/provide\/(?:art|actor|role|manga|website|comment)(?:\/|$)/i.test(url.pathname)

export function cmsEndpoint(address: URL): URL {
  const endpoint = routeUrl(address.href)
  endpoint.pathname = endpoint.pathname.replace(/(\/api\.php\/[^/]+\/vod(?:\/[^/]+\/[^/]+)*?)\/ac\/(?:list|detail|videolist)(?=\/|$)/i, '$1')
  for (const name of ['ac', 'wd', 'ids', 'pg']) endpoint.searchParams.delete(name)
  return endpoint
}

const hrefPattern = /\bhref\s*=\s*["']([^"'<>\s]+)["']/gi

export function publishedCmsEndpoints(document: string, page: URL): URL[] {
  const endpoints = new Map<string, URL>()
  const absolute = /(?:https?:\/\/|\/\/)[^\s<>"'`]{1,4096}/gi
  const candidates = function* () {
    for (const [url] of document.matchAll(absolute)) yield url
    for (const [, href] of document.matchAll(hrefPattern)) if (href?.startsWith('/')) yield href
  }
  for (const value of candidates()) {
    if (!/\/api\.php\/(?:provide|seacms|seaxml)\/vod(?:[/?#]|$)/i.test(value)) continue
    try {
      const url = cmsEndpoint(routeUrl(value.replace(/&amp;|&#38;/gi, '&'), page.href))
      if (/\/api\.php\/(?:provide|seacms|seaxml)\/vod(?:\/|$)/i.test(url.pathname)) endpoints.set(url.href, url)
      if (endpoints.size >= 16) break
    } catch { /* An invalid advertised address does not block the other candidates. */ }
  }
  const standard = (url: URL) => /\/provide\/vod\/?$/i.test(url.pathname) && !url.searchParams.has('at')
  return [...endpoints.values()].sort((a, b) => Number(standard(b)) - Number(standard(a))).slice(0, 4)
}

export function publishedCmsHelp(document: string, page: URL): URL | undefined {
  for (const [, href] of document.matchAll(hrefPattern)) {
    if (!/(?:^|\/)(?:help|api|caiji)(?:\.html)?\/?(?:[?#]|$)/i.test(href!)) continue
    try {
      const url = routeUrl(href!.replace(/&amp;|&#38;/gi, '&'), page.href)
      if (url.origin === page.origin && url.pathname !== page.pathname) return url
    } catch { /* Continue to the next help link. */ }
  }
  return undefined
}

export function cmsFallbacks(address: URL): URL[] {
  const path = address.pathname.replace(/\/+$/, '')
  const partial = /^(.*?)(\/api\.php)?\/(provide|seacms|seaxml)(?:\/vod)?(\/(?:at(?:\/(?:xml(?:sea)?|json))?|xml(?:sea)?|json))?$/i.exec(path)
  const missingFamily = /^(.*\/api\.php)(?:\/vod)?\/(?:at\/)?(xml(?:sea)?|json)$/i.exec(path)
  const fallbacks = new Set<string>()
  const add = (prefix: string) => {
    fallbacks.add(`${prefix}/provide/vod/`)
    fallbacks.add(`${prefix}/provide/vod/at/xml/`)
    fallbacks.add(`${prefix}/seaxml/vod/at/xml/`)
    fallbacks.add(`${prefix}/seacms/vod/at/xml/`)
    fallbacks.add(`${prefix}/Seacms/vod/`)
  }
  if (partial) {
    const [, prefix, script, family, format] = partial
    const endpoint = `${prefix}${script ?? '/api.php'}/${family}/vod/`
    if (!format) fallbacks.add(endpoint)
    const output = /(?:xmlsea|json)$/i.exec(format ?? '')?.[0].toLowerCase() ?? 'xml'
    fallbacks.add(`${endpoint}at/${output}/`)
    if (format?.toLowerCase() === '/at') fallbacks.add(endpoint)
  } else if (missingFamily) {
    fallbacks.add(`${missingFamily[1]}/provide/vod/at/${missingFamily[2]!.toLowerCase()}/`)
  } else if (/\/api\.php(?:\/vod)?$/i.test(path)) {
    add(path.replace(/\/vod$/i, ''))
  } else if (/\/inc$/i.test(path)) {
    fallbacks.add(path + '/api.php')
  } else if (!path || !path.slice(path.lastIndexOf('/') + 1).includes('.')) {
    add(`${path}/api.php`)
    fallbacks.add(`${path}/inc/api.php`)
    fallbacks.add(`${path}/api.php`)
  }
  return [...fallbacks].flatMap(pathname => {
    const candidate = new URL(address.href)
    candidate.pathname = pathname
    return candidate.href === address.href || candidate.href.length > 4096 ? [] : [candidate]
  })
}
