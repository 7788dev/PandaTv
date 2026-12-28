import createIkan from 'virtual:panda-ikan'
import { routeUrl } from '../shared/custom-route-address'
import type { SpiderCall } from '../shared/local-spiders'
import { tvBoxDom } from '../shared/tvbox-dom'

function req(url: string, options: object = {}) {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = ({ data }) => {
      port1.close()
      if (data.error) reject(new Error(data.error))
      else resolve(data)
    }
    self.postMessage({ ...options, url }, { transfer: [port2] })
  })
}

const joinUrl = (base: string, path: string) => routeUrl(path, base).href
const pdfa = (html: string, selector: string) =>
  JSON.parse(tvBoxDom(html, selector, 'nodes')).map((node: { html: string }) => node.html)
function pdfh(html: string, selector: string) {
  const parts = selector.split('&&')
  const attr = parts.pop()!
  return tvBoxDom(html, parts.join('&&') || '*:eq(0)', attr === 'Text' ? 'text' : attr === 'Html' ? 'html' : 'attr', attr)
}
function pd(html: string, selector: string, base: string) {
  const value = pdfh(html, selector)
  return value ? joinUrl(base, value) : ''
}

self.onmessage = async ({ data: call }: MessageEvent<SpiderCall>) => {
  try {
    const spider = createIkan({ req, joinUrl, pdfa, pdfh, pd })
    await spider.init({})
    let result
    switch (call.action) {
      case 'search': result = await spider.search(call.keyword, call.quick ?? false, call.page); break
      case 'detail': result = await spider.detail(call.id); break
      case 'player': result = await spider.play(call.flag, call.id, call.flags ?? []); break
      default: throw new Error('爱看不支持此操作')
    }
    self.postMessage({ text: JSON.stringify(result) })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
