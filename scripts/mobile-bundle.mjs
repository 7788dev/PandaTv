import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist-mobile')
const prepared = join(root, '.tmp/mobile-bundle-input.json')
const integrityName = 'bundle-integrity.json'
const destinations = { android: 'android/app/src/main/assets/web', ios: 'ios/App/WebBundle' }
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function filesIn(directory, prefix = '') {
  if (!existsSync(directory)) return []
  return readdirSync(directory).sort().flatMap(name => {
    const path = join(directory, name), entry = lstatSync(path)
    if (entry.isSymbolicLink()) throw new Error('Generated bundle cannot contain symlinks: ' + path)
    const relativePath = prefix ? prefix + '/' + name : name
    return entry.isDirectory() ? filesIn(path, relativePath) : [relativePath]
  })
}

function inputDigest() {
  const paths = ['src', 'resources'].flatMap(path => filesIn(join(root, path), path))
  paths.push('package.json', 'package-lock.json', 'versions.json', 'tsconfig.json', 'vite.mobile.config.ts',
    'LICENSE', 'THIRD_PARTY_NOTICES.md', 'scripts/mobile-bundle.mjs')
  return hash(paths.sort().map(path => path + '\0' + hash(readFileSync(join(root, path)))).join('\n'))
}

function assetsIn(directory) {
  return filesIn(directory).filter(path => path !== integrityName).map(path => {
    const bytes = readFileSync(join(directory, path))
    return { path, bytes: bytes.length, sha256: hash(bytes) }
  })
}

export function validateIntegrity(directory, expectedInput) {
  if (existsSync(directory) && lstatSync(directory).isSymbolicLink()) throw new Error('Generated bundle cannot be a symlink')
  const path = join(directory, integrityName)
  if (!existsSync(path)) throw new Error('Missing Web bundle integrity; run npm run build:mobile first')
  const integrity = JSON.parse(readFileSync(path, 'utf8'))
  if (integrity.version !== 1 || !Array.isArray(integrity.assets)) throw new Error('Invalid Web bundle integrity')
  if (expectedInput !== undefined && integrity.inputDigest !== expectedInput) {
    throw new Error('Web sources changed since the last build; run npm run build:mobile first')
  }
  if (JSON.stringify(assetsIn(directory)) !== JSON.stringify(integrity.assets)) throw new Error('Web bundle contents do not match integrity')
  return integrity
}

function inside(directory, path) {
  const resolved = resolve(directory, path)
  if (!resolved.startsWith(resolve(directory) + sep)) throw new Error('Bundle path escapes destination')
  return resolved
}

function pruneEmpty(directory) {
  for (const name of readdirSync(directory)) {
    const path = inside(directory, name)
    if (lstatSync(path).isDirectory()) {
      pruneEmpty(path)
      if (!readdirSync(path).length) rmdirSync(path)
    }
  }
}

function synchronize(platform) {
  if (!(platform in destinations)) throw new Error('Expected android or ios')
  const integrity = validateIntegrity(dist, inputDigest())
  const destination = resolve(root, destinations[platform])
  for (let ancestor = destination; ancestor !== root; ancestor = dirname(ancestor)) {
    if (!ancestor.startsWith(root + sep)) throw new Error('Generated bundle destination escapes workspace')
    if (existsSync(ancestor) && lstatSync(ancestor).isSymbolicLink()) throw new Error('Generated bundle destination cannot traverse symlinks')
  }
  mkdirSync(destination, { recursive: true })
  if (lstatSync(destination).isSymbolicLink()) throw new Error('Generated bundle destination cannot be a symlink')
  const wanted = new Set([...integrity.assets.map(asset => asset.path), integrityName])
  for (const path of filesIn(destination)) {
    if (!wanted.has(path)) rmSync(inside(destination, path))
  }
  pruneEmpty(destination)
  for (const path of wanted) {
    const source = inside(dist, path), target = inside(destination, path)
    mkdirSync(dirname(target), { recursive: true })
    if (!existsSync(target) || hash(readFileSync(target)) !== hash(readFileSync(source))) copyFileSync(source, target)
  }
  validateIntegrity(destination, integrity.inputDigest)
  console.log('Verified ' + integrity.assets.length + ' Web assets for ' + platform)
}

/** APK files use the ordinary ZIP central directory; ZIP64 is rejected explicitly. */
export function readZipEntries(bytes, prefix = 'assets/web/') {
  let end = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) { end = i; break }
  }
  if (end < 0) throw new Error('Invalid APK ZIP directory')
  const count = bytes.readUInt16LE(end + 10), offset = bytes.readUInt32LE(end + 16)
  if (count === 65535 || offset === 0xffffffff || bytes.readUInt16LE(end + 4) !== 0) throw new Error('Unsupported multi-volume or ZIP64 APK')
  const entries = new Map()
  let cursor = offset
  for (let i = 0; i < count; i++) {
    if (bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Invalid APK ZIP entry')
    const flags = bytes.readUInt16LE(cursor + 8), method = bytes.readUInt16LE(cursor + 10)
    const packed = bytes.readUInt32LE(cursor + 20), size = bytes.readUInt32LE(cursor + 24)
    const nameLength = bytes.readUInt16LE(cursor + 28), extraLength = bytes.readUInt16LE(cursor + 30), commentLength = bytes.readUInt16LE(cursor + 32)
    const localOffset = bytes.readUInt32LE(cursor + 42)
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8')
    cursor += 46 + nameLength + extraLength + commentLength
    if (!name.startsWith(prefix) || name.endsWith('/')) continue
    if (entries.has(name)) throw new Error('Duplicate APK Web asset: ' + name)
    if ((flags & 1) || (method !== 0 && method !== 8)) throw new Error('Unsupported APK Web compression')
    if (size > 64 * 1024 * 1024 || bytes.readUInt32LE(localOffset) !== 0x04034b50) throw new Error('Invalid APK Web asset size or header')
    const dataOffset = localOffset + 30 + bytes.readUInt16LE(localOffset + 26) + bytes.readUInt16LE(localOffset + 28)
    const compressed = bytes.subarray(dataOffset, dataOffset + packed)
    const data = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: size })
    if (data.length !== size) throw new Error('APK Web asset size mismatch')
    entries.set(name, data)
  }
  return entries
}

export function validateApk(bytes, directory) {
  const integrity = validateIntegrity(directory)
  const entries = readZipEntries(bytes)
  const expected = [...integrity.assets, { path: integrityName, sha256: hash(readFileSync(join(directory, integrityName))) }]
  if (entries.size !== expected.length) throw new Error('APK Web assets have missing or unexpected entries')
  for (const asset of expected) {
    const actual = entries.get('assets/web/' + asset.path)
    if (!actual || hash(actual) !== asset.sha256) throw new Error('APK Web asset mismatch: ' + asset.path)
  }
  return expected.length
}

function main([command, argument]) {
  if (command === 'prepare') {
    mkdirSync(dirname(prepared), { recursive: true })
    writeFileSync(prepared, JSON.stringify({ inputDigest: inputDigest() }))
  } else if (command === 'stamp') {
    const input = JSON.parse(readFileSync(prepared, 'utf8'))
    if (input.inputDigest !== inputDigest()) throw new Error('Web inputs changed during build; rebuild before syncing')
    writeFileSync(join(dist, integrityName), JSON.stringify({ version: 1, inputDigest: input.inputDigest, assets: assetsIn(dist) }, null, 2) + '\n')
    validateIntegrity(dist, input.inputDigest)
  } else if (command === 'sync') synchronize(argument)
  else if (command === 'verify') validateIntegrity(dist, inputDigest())
  else if (command === 'verify-apk') {
    validateIntegrity(dist, inputDigest())
    console.log('Verified ' + validateApk(readFileSync(resolve(argument)), dist) + ' packaged Web assets')
  } else throw new Error('Usage: mobile-bundle.mjs prepare|stamp|verify|sync android|sync ios|verify-apk APK')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)) } catch (error) { console.error(error.message); process.exitCode = 1 }
}
