import { CustomRoutes, RouteHttpError, routeUrl, type RouteRead } from '../shared/custom-routes'
import { proxyFetch, storageRead, storageWrite } from './native-bridge'

export const readRoute: RouteRead = async (url, options) => {
  const response = await proxyFetch(routeUrl(url.href).href, {
    headers: options?.headers,
    signal: options?.signal,
    timeoutMs: 6500,
    publicOnly: true,
  })
  if (response.status < 200 || response.status >= 300) throw new RouteHttpError(response.status)
  return { text: response.text, url: routeUrl(response.url) }
}

export function mobileCustomRoutes() {
  const key = 'custom-routes'
  return new CustomRoutes({ read: () => storageRead(key), write: value => storageWrite(key, value) }, readRoute)
}
