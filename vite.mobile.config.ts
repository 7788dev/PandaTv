import { copyFileSync, cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import cascadeLayers from '@csstools/postcss-cascade-layers'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import legacy from '@vitejs/plugin-legacy'
import licenseInventory from './resources/dependency-licenses.json'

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
      mkdirSync(target, { recursive: true })
      for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
        copyFileSync(resolve(rootDir, file), resolve(target, file))
      }
      const electronLicense = resolve(rootDir, 'resources/licenses/electron')
      cpSync(resolve(rootDir, 'resources/licenses'), resolve(target, 'licenses'), {
        recursive: true,
        filter: source => source !== electronLicense,
      })
      writeFileSync(resolve(target, 'dependency-licenses.json'), JSON.stringify(
        licenseInventory.filter(dependency => dependency.name !== 'electron'), null, 2,
      ))
      for (const file of [
        ...BUNDLED_RESOURCES, 'third-party-sources.txt', 'LICENSE-lucide.txt', 'LICENSE-pinyin-pro.txt',
      ]) {
        copyFileSync(resolve(rootDir, 'resources', file), resolve(target, file))
      }
    },
  }
}

export default defineConfig({
  root: mobileRoot,
  base: './',
  plugins: [react(), legacy({
    targets: ['Chrome >= 52'],
    additionalLegacyPolyfills: ['abortcontroller-polyfill/dist/abortcontroller-polyfill-only'],
    additionalModernPolyfills: ['abortcontroller-polyfill/dist/abortcontroller-polyfill-only'],
    modernPolyfills: true,
  }), copyMobileResources()],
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
    manifest: 'bundle-manifest.json',
    emptyOutDir: true,
    cssTarget: ['safari15', 'chrome52'],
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
