import { DOMParser } from 'linkedom'
import { headersForTarget, routeUrl } from '../shared/custom-route-address'
import type { RouteRead } from '../shared/custom-routes'
import type { SpiderResponse } from '../shared/local-spiders'
import { tvBoxMediaFormat } from '../shared/tvbox-media-format'

export async function readTvBoxPage(page: URL, headers: Record<string, string>, read: RouteRead, signal?: AbortSignal): Promise<SpiderResponse> {
  const response = await read(page, { headers, signal })
  const candidate = (url: URL, type?: string, head?: string): SpiderResponse | undefined => {
    if (head !== undefined && /^(?:text\/html|application\/(?:xhtml\+xml|json))(?:[;\s]|$)/i.test(type ?? '')) return undefined
    const format = tvBoxMediaFormat(url, type, head)
    if (!format) return undefined
    return { url: response.url, text: JSON.stringify({ url: url.href, type: format, parse: 0,
      header: { referer: response.url.href, ...headersForTarget(page, url, headers) } }) }
  }
  const direct = candidate(response.url, response.headers?.['content-type'], response.text.slice(0, 2048))
  if (direct) return direct

  // Parse the returned markup without executing scripts or making subresource requests.
  const document = new DOMParser().parseFromString(response.text, 'text/html') as unknown as Document
  let base = response.url
  const statedBase = document.querySelector('base[href]')?.getAttribute('href')
  if (statedBase) {
    try { base = routeUrl(statedBase, base.href) } catch { /* Use the response address. */ }
  }
  for (const element of Array.from(document.querySelectorAll('video[src], video source[src]')).slice(0, 32)) {
    const src = element.getAttribute('src')
    if (!src) continue
    let address: URL
    try { address = routeUrl(src, base.href) } catch { continue }
    const media = candidate(address, element.getAttribute('type') ?? undefined)
    if (media) return media
    try {
      const probe = await read(address, { signal, headers: { ...headersForTarget(page, address, headers), Range: 'bytes=0-2047' } })
      const media = candidate(probe.url, probe.headers?.['content-type'], probe.text.slice(0, 2048))
      if (media) return media
    } catch (error) { if (signal?.aborted) throw error }
  }
  throw new Error('TVBox 网页没有返回可播放的媒体')
}
