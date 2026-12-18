import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import legacy, { cspHashes } from '@vitejs/plugin-legacy'
import licenses from './resources/dependency-licenses.json'

const root = resolve(__dirname)
const outDir = resolve(root, 'dist-tvbox')
export default defineConfig({
  root: resolve(root, 'src/tvbox-runtime'), base: './',
  resolve: {
    alias: [
      { find: /^\.\.\/http$/, replacement: resolve(root, 'src/mobile/danmu-http.ts') },
      { find: /^\.\.?\/codec$/, replacement: resolve(root, 'src/mobile/danmu-codec.ts') },
      { find: /^\.\/native-bridge$/, replacement: resolve(root, 'src/tvbox-runtime/danmu-bridge.ts') },
    ],
  },
  plugins: [legacy({
    targets: ['Chrome >= 39'],
    additionalLegacyPolyfills: ['abortcontroller-polyfill/dist/abortcontroller-polyfill-only'],
    additionalModernPolyfills: ['abortcontroller-polyfill/dist/abortcontroller-polyfill-only'],
    modernPolyfills: true,
  }), {
    name: 'tvbox-runtime-notices',
    transformIndexHtml(html) {
      const hashes = cspHashes.map(hash => "'sha256-" + hash + "'").join(' ')
      return html.replace("script-src 'self'", "script-src 'self' " + hashes)
    },
    closeBundle() {
    const target = resolve(outDir, 'legal')
    mkdirSync(target, { recursive: true })
    cpSync(resolve(root, 'resources/licenses'), resolve(target, 'licenses'), {
      recursive: true, filter: file => file !== resolve(root, 'resources/licenses/electron'),
    })
    const inventory = licenses.filter(row => row.name !== 'electron')
    writeFileSync(resolve(target, 'dependency-licenses.json'), JSON.stringify(inventory, null, 2))
    writeFileSync(resolve(target, 'runtime-licenses.txt'), inventory.map(row =>
      row.name + ' ' + row.version + ' · ' + row.license + '\n\n' + row.files.map(file =>
        readFileSync(resolve(root, 'resources', file), 'utf8').trim()).join('\n\n')).join('\n\n────────────\n\n'))
  } }],
  build: { outDir, emptyOutDir: true, assetsInlineLimit: 0, manifest: 'bundle-manifest.json' },
})
