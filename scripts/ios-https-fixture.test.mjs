import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { get } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startHTTPSFixture } from './ios-https-fixture.mjs'

async function fixtureFor(t) {
  const directory = mkdtempSync(join(tmpdir(), 'panda-ci-tls-'))
  let fixture
  t.after(async () => {
    if (fixture) {
      await new Promise(resolve => {
        fixture.server.close(resolve)
        fixture.server.closeAllConnections()
      })
    }
    rmSync(directory, { recursive: true, force: true })
  })
  fixture = await startHTTPSFixture(directory)
  return { ...fixture, directory }
}

function request(fixture, { binary, ...options } = {}) {
  return new Promise((resolve, reject) => {
    const request = get({ hostname: '127.0.0.1', port: fixture.metadata.port,
      servername: new URL(fixture.metadata.url).hostname, ca: readFileSync(fixture.caPath),
      agent: false, ...options }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => {
        const body = Buffer.concat(chunks)
        resolve(binary ? { status: response.statusCode, body, headers: response.headers }
          : { status: response.statusCode, body: body.toString('utf8') })
      })
      response.on('error', reject)
    })
    request.on('error', reject)
    request.setTimeout(3000, () => request.destroy(new Error('Local HTTPS fixture timed out')))
  })
}

test('HTTPS fixture serves a trusted loopback response without Internet access', async t => {
  const fixture = await fixtureFor(t)
  assert.equal(fixture.server.address().address, '127.0.0.1')
  assert.deepEqual(JSON.parse(readFileSync(join(fixture.directory, 'https-fixture.json'), 'utf8')), fixture.metadata)
  assert.deepEqual(await request(fixture), { status: 200, body: fixture.metadata.body })
  assert.equal((await request(fixture, { path: '/missing' })).status, 404)
})

test('HTTPS fixture keeps certificate trust and hostname validation enabled', async t => {
  const fixture = await fixtureFor(t)
  await assert.rejects(request(fixture, { ca: undefined }), /certificate|issuer/i)
  await assert.rejects(request(fixture, { servername: 'wrong.example.org' }), /hostname|altnames/i)
})

test('HTTPS fixture serves the image-labelled MP4 and HLS byte ranges used by the iOS player', async t => {
  const fixture = await fixtureFor(t)
  const mp4 = await request(fixture, { path: '/official', binary: true, headers: { Range: 'bytes=0-1' } })
  assert.equal(mp4.status, 200)
  assert.equal(mp4.headers['content-type'], 'image/jpeg')
  assert.equal(mp4.body.subarray(4, 8).toString(), 'ftyp')
  const part = Buffer.alloc(188 * 3, 0x47)
  writeFileSync(join(fixture.directory, 'part-00.ts'), part)
  writeFileSync(join(fixture.directory, 'official.m3u8'), '#EXTM3U\n#EXTINF:6,\npart-00.ts\n#EXT-X-ENDLIST\n')
  const playlist = await request(fixture, { path: '/official.m3u8' })
  assert.ok(playlist.body.includes('#EXT-X-BYTERANGE:564@120\npart-00.ts'))
  const segment = await request(fixture, { path: '/part-00.ts', binary: true, headers: { Range: 'bytes=120-683' } })
  assert.equal(segment.status, 206)
  assert.equal(segment.headers['content-type'], 'image/png')
  assert.equal(segment.headers['content-range'], 'bytes 120-683/684')
  assert.deepEqual(segment.body, part)
})
