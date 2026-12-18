import { readFile } from 'node:fs/promises'
import { extra } from '../../copy.extra'
import { CustomRoutes, MAX_ROUTE_BYTES, RouteHttpError, routeUrl, type RouteRead } from '../../shared/custom-routes'
import { atomicWrite } from '../state'
import { getText } from './network'
import { desktopSpiders } from './tvbox-runtime'

/** Spider req() needs the original status/body and temporary response cookies. */
export const readSpiderRoute: RouteRead = (url, options) => getText(routeUrl(url.href), {
  signal: options?.signal ?? AbortSignal.timeout(10_000),
  headers: options?.headers ?? { 'User-Agent': 'okhttp/4.12.0' },
  method: options?.method,
  body: options?.body,
  allowHttpErrors: true,
}, MAX_ROUTE_BYTES)

export const readRoute: RouteRead = async (url, options) => {
  const response = await readSpiderRoute(url, options)
  if (response.status !== undefined && (response.status < 200 || response.status >= 300)) throw new RouteHttpError(response.status)
  return response
}

export function desktopCustomRoutes(path: string) {
  const spiders = desktopSpiders()
  return new CustomRoutes({
    read: async () => {
      try { return await readFile(path, 'utf8') }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    },
    write: value => atomicWrite(path, value),
  }, readRoute, spiders, {
    customRoutesUnsupportedMessage: extra.customRouteUnsupportedDevice,
  })
}
