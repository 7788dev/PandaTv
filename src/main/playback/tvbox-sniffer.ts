import { randomUUID } from 'node:crypto'
import { apiHeaders, headersForTarget, routeUrl } from '../../shared/custom-route-address'
import type { SpiderResponse } from '../../shared/local-spiders'
import { tvBoxMediaFormat } from '../../shared/tvbox-media-format'
import { isPublicAddress } from './network'

let active = 0

/** Web parsers run in a separate, temporary Chromium session with no Panda bridge. */
export async function sniffTvBoxPage(page: URL, headers: Record<string, string>, signal?: AbortSignal): Promise<SpiderResponse> {
  routeUrl(page.href)
  if (signal?.aborted) throw new Error('TVBox 请求已取消')
  if (active >= 2) throw new Error('TVBox 网页解析正忙')
  const { BrowserWindow } = await import('electron')
  active++
  const browser = (() => {
    try {
      return new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, nodeIntegration: false, contextIsolation: true, partition: 'tvbox-sniff-' + randomUUID(),
    autoplayPolicy: 'no-user-gesture-required',
      } })
    } catch (error) {
      active--
      throw error
    }
  })()
  const requests = new Map<number, { url: string; headers: Record<string, string> }>()
  const network = browser.webContents.session.webRequest
  const supplied = apiHeaders(headers)
  browser.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  try {
    return await new Promise<SpiderResponse>((resolve, reject) => {
      let settled = false
      const finish = (url?: string, requestHeaders?: Record<string, string>, type?: string) => {
        if (settled) return
        if (url) {
          let media: URL
          try { media = routeUrl(url) } catch { return }
          const format = tvBoxMediaFormat(media, type)
          if (!format) return
          settled = true
          resolve({ url: page, text: JSON.stringify({ url: media.href, type: format, parse: 0,
            header: apiHeaders({ referer: page.href, ...headersForTarget(page, media, supplied), ...requestHeaders }) }) })
        } else { settled = true; reject(new Error('TVBox 网页没有返回可播放的媒体')) }
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
      }
      const abort = () => finish()
      const timer = setTimeout(() => finish(), 10_000)
      signal?.addEventListener('abort', abort, { once: true })
      network.onBeforeRequest((details, callback) => {
        if (!/^https?:/i.test(details.url)) { callback({ cancel: true }); return }
        let target: URL
        try { target = routeUrl(details.url) } catch { callback({ cancel: true }); return }
        void browser.webContents.session.resolveHost(target.hostname).then(result => {
          callback({ cancel: settled || !result.endpoints.length || result.endpoints.some(endpoint => !isPublicAddress(endpoint.address)) })
        }, () => callback({ cancel: true }))
      })
      network.onBeforeSendHeaders((details, callback) => {
        const previous = requests.get(details.id)
        const outgoing = previous ? headersForTarget(previous.url, details.url, details.requestHeaders) : details.requestHeaders
        const scoped = apiHeaders(outgoing)
        if (new URL(details.url).origin === page.origin) Object.assign(scoped, supplied)
        if (requests.size >= 512) requests.delete(requests.keys().next().value!)
        requests.set(details.id, { url: details.url, headers: scoped })
        callback({ requestHeaders: { ...Object.fromEntries(Object.entries(outgoing).filter(([name]) => !(name.toLowerCase() in scoped))), ...scoped } })
      })
      network.onHeadersReceived((details, callback) => {
        callback({})
        if (details.statusCode >= 200 && details.statusCode < 300) {
          const type = Object.entries(details.responseHeaders ?? {}).find(([key]) => key.toLowerCase() === 'content-type')?.[1]?.[0]
          finish(details.url, requests.get(details.id)?.headers, type)
          requests.delete(details.id)
        }
      })
      browser.webContents.on('dom-ready', () => {
        void browser.webContents.executeJavaScript(`document.querySelectorAll('video').forEach(v => { v.muted = true; v.play().catch(() => {}); });`).catch(() => {})
      })
      browser.on('closed', abort)
      void browser.loadURL(page.href).catch(() => {})
    })
  } finally {
    network.onBeforeRequest(null)
    network.onBeforeSendHeaders(null)
    network.onHeadersReceived(null)
    if (!browser.isDestroyed()) browser.destroy()
    active--
  }
}
