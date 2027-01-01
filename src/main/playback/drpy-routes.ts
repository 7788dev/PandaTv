import { dirname, join } from 'node:path'
import { MAX_ROUTE_BYTES } from '../../shared/custom-route-constants'
import { DRPY_RULES_CACHE, DRPY_RULES_URL } from '../../shared/drpy-manifest'
import { DrpyRoutes } from '../../shared/drpy-routes'
import { atomicWrite, atomicWriteAsync } from '../state'
import { readRoute } from './custom-routes'
import { downloadManifest, readOptional } from './sources'
import { diagnosticCode } from '../diagnostics'

export function desktopDrpyRoutes(path: string) {
  const directory = dirname(path)
  const cache = join(directory, DRPY_RULES_CACHE + '.json')
  return new DrpyRoutes({
    read: () => readOptional(path),
    write: value => atomicWrite(path, value),
  }, readRoute, {
    download: () => downloadManifest(DRPY_RULES_URL, MAX_ROUTE_BYTES),
    read: () => readOptional(cache),
    override: () => readOptional(join(directory, 'official-routes.json')),
    write: text => atomicWriteAsync(cache, text),
    report: error => console.info('[drpy]', diagnosticCode(error)),
  })
}
