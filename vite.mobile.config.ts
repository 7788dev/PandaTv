import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import cascadeLayers from '@csstools/postcss-cascade-layers'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const rootDir = resolve(__dirname)
const mobileRoot = resolve(rootDir, 'src/mobile')
const outDir = resolve(rootDir, 'dist-mobile')

const BUNDLED_RESOURCES = [
  'play-sources.json',
  'rule-calibration.json',
  'search-initials.json',
  'search-titles.tsv',
]

function copyMobileResources(): Plugin {
  return {
    name: 'panda-copy-mobile-resources',
    closeBundle() {
      const target = resolve(outDir, 'resources')
      const license = resolve(target, 'licenses/xmldom.txt')
      mkdirSync(dirname(license), { recursive: true })
      copyFileSync(resolve(rootDir, 'resources/licenses/_xmldom_xmldom/LICENSE'), license)
      for (const file of BUNDLED_RESOURCES) {
        copyFileSync(resolve(rootDir, 'resources', file), resolve(target, file))
      }
    },
  }
}

export default defineConfig({
  root: mobileRoot,
  base: './',
  plugins: [react(), copyMobileResources()],
  css: { postcss: { plugins: [cascadeLayers()] } },
  resolve: {
    alias: [
      {
        find: /.*\/main\/danmu\/http(?:\.ts)?$/,
        replacement: resolve(rootDir, 'src/mobile/danmu-http.ts'),
      },
      {
        find: /.*\/main\/danmu\/codec(?:\.ts)?$/,
        replacement: resolve(rootDir, 'src/mobile/danmu-codec.ts'),
      },
      {
        find: /^\.\.\/http$/,
        replacement: resolve(rootDir, 'src/mobile/danmu-http.ts'),
      },
      {
        find: /^\.\.\/codec$/,
        replacement: resolve(rootDir, 'src/mobile/danmu-codec.ts'),
      },
      {
        find: /^\.\/codec$/,
        replacement: resolve(rootDir, 'src/mobile/danmu-codec.ts'),
      },
    ],
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: ['safari15', 'chrome87'],
    minify: 'esbuild',
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        assetFileNames: 'assets/[name]-[hash][extname]',
        chunkFileNames: 'assets/[name]-[hash].js',
        entryFileNames: 'assets/[name]-[hash].js',
      },
    },
  },
})
