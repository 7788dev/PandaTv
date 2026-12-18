import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
export default defineConfig({
  main: { build: {
    externalizeDeps: false,
    // Preserve linkedom's try/catch fallback when optional native canvas is absent.
    rollupOptions: { external: ['canvas'] },
  }, plugins: [{ name: 'panda-tvbox-wasm', closeBundle() {
    const target = resolve(__dirname, 'out/main')
    mkdirSync(target, { recursive: true })
    copyFileSync(resolve(__dirname, 'node_modules/@jitl/quickjs-wasmfile-release-asyncify/dist/emscripten-module.wasm'), resolve(target, 'tvbox.wasm'))
  } }] },
  preload: { build: { externalizeDeps: false } },
  renderer: {
    plugins: [react()],
    build: { minify: 'esbuild', assetsInlineLimit: 0, rollupOptions: { output: { assetFileNames: 'assets/[name]-[hash][extname]' } } }
  }
})
