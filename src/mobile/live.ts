import { LiveStore } from '../shared/live-store'
import { apiHeaders } from '../shared/custom-route-address'
import { readRoute } from './custom-routes'
import { createMediaProxy, storageRead, storageWrite } from './native-bridge'

export const mobileLive = new LiveStore({ read: storageRead, write: storageWrite },
  (url, headers) => readRoute(url, { headers }), (line, format) => {
    const headers = apiHeaders({ 'user-agent': line.agent, referer: line.referer })
    return createMediaProxy(headers.referer || '', headers, undefined, format === 'hls' ? 'live-hls' : format)(line.url)
  })
