import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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

function request(fixture, options = {}) {
  return new Promise((resolve, reject) => {
    const request = get({ hostname: '127.0.0.1', port: fixture.metadata.port,
      servername: new URL(fixture.metadata.url).hostname, ca: readFileSync(fixture.caPath),
      agent: false, ...options }, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', chunk => { body += chunk })
      response.on('end', () => resolve({ status: response.statusCode, body }))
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
