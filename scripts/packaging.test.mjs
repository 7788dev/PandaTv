import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPackageWithOptions, listPackage } from '@electron/asar'

const require = createRequire(import.meta.url)
const temp = require('temp')
const cleanup = require('panda-temp-cleanup')
const directories = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

test('preserves temp callback and synchronous cleanup of literal generated paths', async () => {
  temp.track()
  const directory = temp.mkdirSync({ prefix: 'panda-{literal}-' })
  writeFileSync(join(directory, 'file'), 'temporary')
  assert.deepEqual(temp.cleanupSync(), { files: 0, dirs: 1 })
  assert.equal(existsSync(directory), false)
  const next = await temp.mkdir({ prefix: 'panda-cleanup-' })
  mkdirSync(join(next, 'nested'))
  writeFileSync(join(next, 'nested/file'), 'temporary')
  const cleaned = await new Promise((resolve, reject) => temp.cleanup((error, result) => error ? reject(error) : resolve(result)))
  assert.deepEqual(cleaned, { files: 0, dirs: 1 })
  assert.equal(existsSync(next), false)
  await new Promise((resolve, reject) => cleanup(next, error => error ? reject(error) : resolve()))
})

test('packs ASAR and excludes an absolute ignored file under a path containing braces', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'panda-asar-'))
  directories.push(directory)
  const source = join(directory, 'source{literal}')
  mkdirSync(source)
  writeFileSync(join(source, 'index.js'), 'module.exports = 1')
  writeFileSync(join(source, 'private.txt'), 'excluded test data')
  const archive = join(directory, 'app.asar')
  await createPackageWithOptions(source, archive, { globOptions: { ignore: [join(source, 'private.txt').replaceAll('\\', '/')] } })
  const entries = listPackage(archive).map(path => path.replaceAll('\\', '/'))
  assert.deepEqual(entries, ['/index.js'])
})
