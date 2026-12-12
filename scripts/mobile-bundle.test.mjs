import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { readZipEntries, validateApk, validateIntegrity } from './mobile-bundle.mjs'

const directories = []
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
function bundle() {
  const directory = mkdtempSync(join(tmpdir(), 'panda-bundle-'))
  directories.push(directory)
  const data = Buffer.from('current index')
  writeFileSync(join(directory, 'index.html'), data)
  const integrity = { version: 1, inputDigest: 'source', assets: [{ path: 'index.html', bytes: data.length, sha256: hash(data) }] }
  writeFileSync(join(directory, 'bundle-integrity.json'), JSON.stringify(integrity))
  return { directory, integrity, data }
}
function zip(items, method = 8) {
  const local = [], central = []
  let offset = 0
  for (const [name, data] of items) {
    const filename = Buffer.from(name), packed = method === 8 ? deflateRawSync(data) : data
    const header = Buffer.alloc(30), record = Buffer.alloc(46)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(method, 8)
    header.writeUInt32LE(packed.length, 18)
    header.writeUInt32LE(data.length, 22)
    header.writeUInt16LE(filename.length, 26)
    record.writeUInt32LE(0x02014b50)
    record.writeUInt16LE(method, 10)
    record.writeUInt32LE(packed.length, 20)
    record.writeUInt32LE(data.length, 24)
    record.writeUInt16LE(filename.length, 28)
    record.writeUInt32LE(offset, 42)
    const content = Buffer.concat([header, filename, packed])
    local.push(content)
    central.push(Buffer.concat([record, filename]))
    offset += content.length
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(items.length, 8)
  end.writeUInt16LE(items.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, directory, end])
}
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

test('rejects stale, missing, changed and unexpected Web output', () => {
  const { directory } = bundle()
  assert.equal(validateIntegrity(directory, 'source').assets.length, 1)
  assert.throws(() => validateIntegrity(directory, 'changed'), /sources changed/)
  writeFileSync(join(directory, 'extra.js'), 'old chunk')
  assert.throws(() => validateIntegrity(directory), /contents/)
  rmSync(join(directory, 'extra.js'))
  writeFileSync(join(directory, 'index.html'), 'stale index')
  assert.throws(() => validateIntegrity(directory), /contents/)
  rmSync(join(directory, 'index.html'))
  assert.throws(() => validateIntegrity(directory), /contents/)
})

for (const method of [0, 8]) test('verifies every Web asset in ZIP method ' + method, () => {
  const { directory, integrity, data } = bundle()
  const items = [['assets/web/index.html', data], ['assets/web/bundle-integrity.json', Buffer.from(JSON.stringify(integrity))],
    ['classes.dex', Buffer.from('native')]]
  assert.equal(validateApk(zip(items, method), directory), 2)
  assert.equal(readZipEntries(zip(items, method)).size, 2)
  assert.throws(() => validateApk(zip(items.slice(1), method), directory), /missing or unexpected/)
  assert.throws(() => validateApk(zip([...items, ['assets/web/old.js', data]], method), directory), /missing or unexpected/)
  assert.throws(() => validateApk(zip([...items, items[0]], method), directory), /Duplicate/)
  assert.throws(() => validateApk(zip([[items[0][0], Buffer.from('stale')], ...items.slice(1)], method), directory), /mismatch/)
})

test('rejects malformed APK directories', () => {
  assert.throws(() => readZipEntries(Buffer.from('not an APK')), /Invalid APK/)
  const bytes = zip([['assets/web/a', Buffer.from('a')]])
  bytes.writeUInt32LE(0, 0)
  assert.throws(() => readZipEntries(bytes), /header/)
})
