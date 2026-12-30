import { join } from 'node:path'
import { LiveStore } from '../../shared/live-store'
import { apiHeaders } from '../../shared/custom-route-address'
import type { CustomSource } from '../../shared/custom-routes'
import { atomicWriteAsync } from '../state'
import { readOptional } from './sources'
import { readRoute } from './custom-routes'
import type { MediaProxy } from './proxy'

export function desktopLive(directory: string, proxy: MediaProxy) {
  return new LiveStore({
    read: key => readOptional(join(directory, key + '.json')),
    write: (key, value) => atomicWriteAsync(join(directory, key + '.json'), value),
  }, (url, headers) => readRoute(url, { headers }), (line, format) => {
    const headers = apiHeaders({ 'user-agent': line.agent, referer: line.referer })
    const source: CustomSource = { key: 'iptv', name: '直播', api: line.url, priority: 0, enabled: true,
      adPaths: [], fingerprints: [], custom: { type: 0, headers } }
    return proxy.registerMedia(line.url, source, { fresh: true, preserveTimeline: true, mp4: format === 'mp4', live: format === 'hls' ? 'manifest' : 'media' })
  })
}
