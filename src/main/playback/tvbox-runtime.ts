import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { newQuickJSAsyncWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core'
import RELEASE_ASYNC from '@jitl/quickjs-wasmfile-release-asyncify'
import { JsSpiders } from '../../shared/js-spiders'
import { readSpiderRoute } from './custom-routes'

/** Desktop and Apple only run JS spiders for DRPY; Android-only TVBox JARs are never loaded here. */
export function desktopSpiders() {
  return new JsSpiders(readSpiderRoute, async () => {
    const module = await newQuickJSAsyncWASMModuleFromVariant(newVariant(RELEASE_ASYNC, {
      wasmBinary: async () => Uint8Array.from(await readFile(join(__dirname, 'tvbox.wasm'))).buffer,
    }))
    return module.newContext()
  })
}
