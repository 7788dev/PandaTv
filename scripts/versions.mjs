import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const versionPattern = /^\d+\.\d+\.\d+$/
const configName = 'versions.json'

function requiredObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${configName}: ${label} must be an object`)
  return value
}

function requiredVersion(value, label) {
  if (typeof value !== 'string' || !versionPattern.test(value)) throw new Error(`${configName}: ${label} must be x.y.z`)
  return value
}

function requiredPositiveInteger(value, label) {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${configName}: ${label} must be a positive integer`)
  return value
}

function summary(lines = [], platform) {
  if (!Array.isArray(lines) || lines.some(line => typeof line !== 'string' || /[\r\n]/.test(line))) {
    throw new Error(`${configName}: ${platform}.summary must be an array of single-line strings`)
  }
  const items = lines.map(line => line.trim()).filter(Boolean)
  if (items.length > 3) throw new Error(`${configName}: ${platform}.summary supports up to 3 lines`)
  return items
}

export function readVersions(directory = root) {
  return parseVersions(readFileSync(join(directory, configName), 'utf8'))
}

export function parseVersions(text) {
  const raw = JSON.parse(text)
  const desktop = requiredObject(raw.desktop, 'desktop')
  const android = requiredObject(raw.android, 'android')
  const tv = requiredObject(raw.tv, 'tv')
  const ios = requiredObject(raw.ios, 'ios')
  return {
    desktop: {
      version: requiredVersion(desktop.version, 'desktop.version'),
      summary: summary(desktop.summary, 'desktop'),
    },
    android: {
      version: requiredVersion(android.version, 'android.version'),
      versionCode: requiredPositiveInteger(android.versionCode, 'android.versionCode'),
      summary: summary(android.summary, 'android'),
    },
    tv: {
      version: requiredVersion(tv.version, 'tv.version'),
      versionCode: requiredPositiveInteger(tv.versionCode, 'tv.versionCode'),
      summary: summary(tv.summary, 'tv'),
    },
    ios: {
      version: requiredVersion(ios.version, 'ios.version'),
      buildNumber: requiredPositiveInteger(ios.buildNumber, 'ios.buildNumber'),
      summary: summary(ios.summary, 'ios'),
    },
  }
}

function replaceOne(text, pattern, value, label) {
  if (!pattern.test(text)) throw new Error(`Missing ${label}`)
  return text.replace(pattern, value)
}

// Desktop and mobile builds can synchronize the same files concurrently.
// Publish complete files only, so a reader never sees a truncated manifest.
function updateMirror(path, before, after) {
  if (before === after) return
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, after, { flag: 'wx' })
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

export function syncVersions(directory = root) {
  const versions = readVersions(directory)
  const packagePath = join(directory, 'package.json')
  const lockPath = join(directory, 'package-lock.json')
  const packageText = readFileSync(packagePath, 'utf8')
  const packageJson = JSON.parse(packageText)
  packageJson.version = versions.desktop.version

  const lockText = readFileSync(lockPath, 'utf8')
  const lock = JSON.parse(lockText)
  lock.version = versions.desktop.version
  if (lock.packages?.['']) lock.packages[''].version = versions.desktop.version

  const projectPath = join(directory, 'ios', 'project.yml')
  const projectText = readFileSync(projectPath, 'utf8')
  let project = projectText
  project = replaceOne(project, /^([ \t]*MARKETING_VERSION:[ \t]*)"[^"]+"/m, `$1"${versions.ios.version}"`, 'iOS MARKETING_VERSION')
  project = replaceOne(project, /^([ \t]*CURRENT_PROJECT_VERSION:[ \t]*)"[^"]+"/m, `$1"${versions.ios.buildNumber}"`, 'iOS CURRENT_PROJECT_VERSION')
  updateMirror(packagePath, packageText, JSON.stringify(packageJson, null, 2) + '\n')
  updateMirror(lockPath, lockText, JSON.stringify(lock, null, 2) + '\n')
  updateMirror(projectPath, projectText, project)
  return versions
}

function sameVersion(pattern, text, expected) {
  return pattern.test(text) && text.match(pattern)?.[1] === expected
}

export function checkVersions(directory = root) {
  const versions = readVersions(directory)
  const issues = []
  const packageJson = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
  if (packageJson.version !== versions.desktop.version) issues.push(`package.json is ${packageJson.version}, expected ${versions.desktop.version}`)
  const lock = JSON.parse(readFileSync(join(directory, 'package-lock.json'), 'utf8'))
  if (lock.version !== versions.desktop.version || lock.packages?.['']?.version !== versions.desktop.version) issues.push(`package-lock.json is not ${versions.desktop.version}`)
  const project = readFileSync(join(directory, 'ios', 'project.yml'), 'utf8')
  if (!sameVersion(/^[ \t]*MARKETING_VERSION:[ \t]*"([^"]+)"/m, project, versions.ios.version)) issues.push(`iOS MARKETING_VERSION is not ${versions.ios.version}`)
  if (!sameVersion(/^[ \t]*CURRENT_PROJECT_VERSION:[ \t]*"([^"]+)"/m, project, String(versions.ios.buildNumber))) issues.push(`iOS CURRENT_PROJECT_VERSION is not ${versions.ios.buildNumber}`)
  return issues
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const command = process.argv[2]
  if (command === 'sync') {
    const versions = syncVersions()
    console.log(`Synced ${configName}: desktop ${versions.desktop.version}, Android ${versions.android.version} (${versions.android.versionCode}), TV ${versions.tv.version} (${versions.tv.versionCode}), iOS ${versions.ios.version} (${versions.ios.buildNumber})`)
  } else if (command === 'check') {
    const issues = checkVersions()
    if (issues.length) {
      console.error(issues.join('\n'))
      process.exit(1)
    }
    console.log(`${configName} and all mirrored versions are in sync`)
  } else {
    console.error('Usage: node scripts/versions.mjs <sync|check>')
    process.exit(1)
  }
}
