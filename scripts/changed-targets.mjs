import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { parseVersions } from './versions.mjs'

const all = /^(?:\.github\/workflows\/(?:build|ci|release)\.yml$|scripts\/(?:changed-targets|ci-release|SignUpdate|versions)\b|versions\.json$)/
const playbackAssets = /^resources\/(?:drpy\/official-routes\.json|play-sources\.json|rule-calibration\.json|search-|LICENSE-pinyin-pro\.txt)/
const notices = /^(?:LICENSE$|THIRD_PARTY_NOTICES\.md$|resources\/(?:licenses\/|(?:LICENSE-lucide\.txt|dependency-licenses\.json|third-party-sources\.txt)$))/
const nodeBuild = /^(?:package(?:-lock)?\.json|\.npmrc|tsconfig\.json)$/
const mobileWeb = /^src\/(?:mobile\/|renderer\/|shared\/|contract\/|main\/(?:data\/|danmu\/|playback\/|adult\.ts$)|copy[^/]*\.ts$)|^(?:vite\.mobile\.config\.ts|playwright(?:\.mobile)?\.config\.ts)$/
const mobileTests = /^e2e\/(?:mobile[.-]|(?:global-setup|quality-performance|quality-reporter)\.ts$)/
const localSourceRules = 'scripts/local-source-rules.ts'
const tvRules = /^src\/(?:contract\/|shared\/(?:rules\/|(?:custom-route-address|hash|hls|playback-rules|source-rules|title-search)\.ts$)|main\/(?:adult\.ts$|data\/(?:normalize|taxonomy|hot-search)\.ts$|playback\/|danmu\/)|mobile\/danmu-(?:http|codec)\.ts$)/
const androidRuntime = new Set(JSON.parse(readFileSync(new URL('../android/tvbox-runtime-sources.json', import.meta.url), 'utf8'))
  .map(source => `tv/app/src/main/java/${source}`))

export function isTvParityInput(path) {
  return tvRules.test(path) || playbackAssets.test(path) || path === localSourceRules ||
    /^(?:scripts\/export-tv-vectors\b|docs\/evidence\/manifest-|tv\/app\/src\/test\/resources\/(?:media-heads|golden-vectors)\.json$)/.test(path) ||
    /^tv\/app\/src\/main\/assets\/(?:rule-calibration\.json|search-initials\.json|search-titles\.tsv|LICENSE-pinyin-pro\.txt)$/.test(path)
}

function withoutDesktopVersion(text, path) {
  const data = JSON.parse(text)
  delete data.version
  if (path === 'package-lock.json') delete data.packages[''].version
  return data
}

export function changedTargets(paths, { allowEmpty = false, readVersionFile } = {}) {
  const versionsChanged = new Set()
  const inputs = paths.filter(path => {
    if (!readVersionFile || !['versions.json', 'package.json', 'package-lock.json'].includes(path)) return true
    try {
      const before = readVersionFile('base', path)
      const after = readVersionFile('head', path)
      if (path === 'versions.json') {
        const previous = parseVersions(before)
        const next = parseVersions(after)
        for (const platform of Object.keys(next)) {
          if (!isDeepStrictEqual(previous[platform], next[platform])) versionsChanged.add(platform)
        }
        return false
      }
      if (isDeepStrictEqual(withoutDesktopVersion(before, path), withoutDesktopVersion(after, path))) {
        versionsChanged.add('desktop')
        return false
      }
    } catch { /* A missing comparison keeps the usual build scope. */ }
    return true
  })
  const globalChange = (!allowEmpty && paths.length === 0) || inputs.some(path => all.test(path) || notices.test(path))
  const nodeChange = inputs.some(path => nodeBuild.test(path))
  const mobile = globalChange || nodeChange || inputs.some(path => mobileWeb.test(path) || mobileTests.test(path) || playbackAssets.test(path))
  return {
    desktop: globalChange || nodeChange || inputs.includes(localSourceRules) || versionsChanged.has('desktop') || inputs.some(path =>
      /^(?:src\/(?!tvbox-runtime\/)|resources\/|e2e\/|tests\/|(?:vite\.mobile|electron\.vite|playwright(?:\.mobile)?|vitest)\.config\.ts$|scripts\/(?:asar-check|check-rule-literals|generate-fixture-hls))/.test(path)),
    tv: globalChange || nodeChange || inputs.includes('src/shared/update-key.json') || versionsChanged.has('tv') || inputs.some(path => isTvParityInput(path) ||
      /^(?:tv\/|src\/tvbox-runtime\/|src\/copy\.extra\.ts$|src\/shared\/(?:bundled-spiders|drpy-runtime|js-spiders|local-spiders|tvbox-js-assets|tvbox-dom|request-deadline)\.ts$|vite\.tvbox\.config\.ts$)/.test(path)),
    android: mobile || versionsChanged.has('android') || inputs.some(path =>
      path.startsWith('android/') || androidRuntime.has(path) || path === 'tv/app/src/main/assets/cacerts.pem'),
    ios: mobile || versionsChanged.has('ios') || inputs.some(path => path.startsWith('ios/') || path.startsWith('scripts/ios-') || path === 'scripts/install-xcodegen.sh'),
  }
}

// CI also rebuilds for test tooling. Only shipping inputs should force new client versions.
export function releaseImpact(paths, readVersionFile) {
  const affected = { desktop: [], android: [], ios: [], tv: [] }
  for (const path of paths) {
    if (/^(?:\.github\/|docs\/|tests\/|e2e\/|ios\/Tests\/)|\/src\/(?:androidTest|test)\/|\.test\.|^versions\.json$|^(?:vitest|playwright.*)\.config\.ts$/.test(path)) continue
    if (/^scripts\//.test(path) && path !== localSourceRules && path !== 'scripts/mobile-bundle.mjs') continue
    if (readVersionFile && /^package(?:-lock)?\.json$/.test(path) &&
        isDeepStrictEqual(withoutDesktopVersion(readVersionFile('base', path), path), withoutDesktopVersion(readVersionFile('head', path), path))) continue
    const targets = changedTargets([path])
    if (path.startsWith('src/mobile/')) targets.desktop = false
    if (path === 'scripts/mobile-bundle.mjs' || path === 'resources/drpy/ikanpp.js') targets.android = targets.ios = true
    for (const platform of Object.keys(affected)) if (targets[platform]) affected[platform].push(path)
  }
  return affected
}

export function validateRelease(paths, readVersionFile) {
  const before = parseVersions(readVersionFile('base', 'versions.json'))
  const after = parseVersions(readVersionFile('head', 'versions.json'))
  const affected = releaseImpact(paths, readVersionFile)
  const issues = []
  const compare = (next, previous) => next.localeCompare(previous, 'en', { numeric: true })
  if (!after.summaries) issues.push('Missing summaries.common')
  if (compare(after.releaseVersion, before.releaseVersion) <= 0) issues.push('Increase releaseVersion')
  for (const [platform, files] of Object.entries(affected)) {
    const old = before[platform], next = after[platform]
    const delta = compare(next.version, old.version)
    const build = platform === 'ios' ? 'buildNumber' : 'versionCode'
    const buildDelta = platform === 'desktop' ? 0 : next[build] - old[build]
    if (delta < 0 || (delta === 0 && (files.length || buildDelta > 0))) {
      issues.push(`Increase ${platform}.version above ${old.version} (${files.slice(0, 3).join(', ') || build})`)
    }
    if (platform !== 'desktop' && (buildDelta < 0 || (buildDelta === 0 && (delta > 0 || files.length)))) {
      issues.push(`Increase ${platform}.${build} above ${old[build]}`)
    }
  }
  if (issues.length) throw new Error(issues.join('\n'))
  return affected
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = readFileSync(0, 'utf8').split(/\r?\n/).filter(Boolean)
  const baseIndex = process.argv.indexOf('--base')
  const base = baseIndex === -1 ? undefined : execFileSync('git', ['rev-parse', '--verify', '--end-of-options', `${process.argv[baseIndex + 1]}^{commit}`], { encoding: 'utf8' }).trim()
  const readVersionFile = base ? (revision, path) => execFileSync('git', ['show', `${revision === 'base' ? base : 'HEAD'}:${path}`], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }) : undefined
  if (process.argv.includes('--validate-release')) {
    if (!readVersionFile) throw new Error('Release validation requires --base')
    validateRelease(paths, readVersionFile)
  }
  const targets = changedTargets(paths, { allowEmpty: process.argv.includes('--allow-empty'), readVersionFile })
  process.stdout.write(Object.entries(targets).map(([platform, build]) => platform + '=' + build + '\n').join(''))
}
