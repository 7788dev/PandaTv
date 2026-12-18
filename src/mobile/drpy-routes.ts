import { DRPY_RULES_CACHE, DRPY_RULES_URL } from '../shared/drpy-manifest'
import { DrpyRoutes } from '../shared/drpy-routes'
import { readRoute } from './custom-routes'
import { storageRead, storageWrite } from './native-bridge'
import { downloadManifest } from './source-rules'

export const MOBILE_DRPY_MAX_SAVED_BYTES = 8 * 1024 * 1024

export function mobileDrpyRoutes() {
  const key = 'drpy-routes'
  return new DrpyRoutes({
    read: () => storageRead(key),
    write: value => storageWrite(key, value),
  }, readRoute, {
    download: () => downloadManifest(DRPY_RULES_URL),
    read: () => storageRead(DRPY_RULES_CACHE),
    write: text => storageWrite(DRPY_RULES_CACHE, text),
  }, { maxSavedBytes: MOBILE_DRPY_MAX_SAVED_BYTES })
}
