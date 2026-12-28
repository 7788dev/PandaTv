import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Keys are generated for this run only and never copied into the test bundle.
export async function startHTTPSFixture(directory) {
  mkdirSync(directory, { recursive: true })
  const metadataPath = join(directory, 'https-fixture.json')
  rmSync(metadataPath, { force: true })
  const host = 'panda-ci.example.org'
  const body = 'panda-ci-tls-ok'
  const caPath = join(directory, 'ca.pem')
  const caKey = join(directory, 'ca-key.pem')
  const keyPath = join(directory, 'server-key.pem')
  const certPath = join(directory, 'server.pem')
  const csrPath = join(directory, 'server.csr')
  const configPath = join(directory, 'openssl.cnf')
  writeFileSync(configPath, `[req]
distinguished_name = dn
prompt = no
[dn]
CN = ${host}
[ca]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
[server]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = DNS:${host}
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
`)
  function openssl(args) {
    const result = spawnSync('openssl', args, { encoding: 'utf8', timeout: 30_000, windowsHide: true })
    if (result.error || result.status !== 0) {
      throw new Error('Unable to prepare local HTTPS fixture: ' + (result.error?.message ?? result.stderr))
    }
  }
  openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '2',
    '-config', configPath, '-extensions', 'ca', '-subj', '/CN=Panda CI fixture root',
    '-keyout', caKey, '-out', caPath])
  openssl(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-config', configPath,
    '-keyout', keyPath, '-out', csrPath])
  openssl(['x509', '-req', '-in', csrPath, '-CA', caPath, '-CAkey', caKey, '-CAcreateserial',
    '-sha256', '-days', '2', '-extfile', configPath, '-extensions', 'server', '-out', certPath])
  const movie = readFileSync(new URL('../e2e/fixtures/alignment.mp4', import.meta.url))
  const smallClip = readFileSync(new URL('../e2e/fixtures/cast.mp4', import.meta.url))
  const server = createServer({ key: readFileSync(keyPath), cert: readFileSync(certPath) }, (request, response) => {
    if (request.url === '/__fortress/play-session' && request.method === 'POST') {
      request.resume()
      response.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'play_session=fixture; Path=/; HttpOnly' })
      return response.end(JSON.stringify({ ok: true }))
    }
    if (request.url?.startsWith('/api/play?')) {
      if (request.headers.cookie !== 'play_session=fixture') return response.writeHead(403).end()
      response.writeHead(200, { 'Content-Type': 'application/json' })
      const hls = new URL(request.url, 'https://' + host).searchParams.get('variant') === 'hls'
      return response.end(JSON.stringify({ url: 'https://' + host + (hls ? '/official.m3u8' : '/official'), kind: hls ? 'hls' : 'mp4', line: 'official:s' }))
    }
    const segment = /^\/part-0[0-4]\.ts$/.test(request.url)
    if ((request.url === '/official.m3u8' || segment) &&
        !existsSync(join(directory, request.url.slice(1)))) return response.writeHead(404).end()
    // The HLS route points past a 120-byte prefix on each image-labelled segment.
    if (request.url === '/official.m3u8') {
      const manifest = readFileSync(join(directory, 'official.m3u8'), 'utf8').replace(/^part-\d+\.ts$/gm, file => {
        const length = statSync(join(directory, file)).size
        return '#EXT-X-BYTERANGE:' + length + '@120\n' + file
      })
      response.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': Buffer.byteLength(manifest) })
      return response.end(manifest)
    }
    const clip = segment ? Buffer.concat([Buffer.alloc(120), readFileSync(join(directory, request.url.slice(1)))])
      : ['/official', '/alternate.mp4'].includes(request.url) ? movie : smallClip
    // A GET-only video link on a CDN which ignores Range, including WebKit's two-byte probe.
    if (request.url === '/whole-clip' || request.url === '/official') {
      if (request.method !== 'GET') return response.writeHead(405, { Allow: 'GET' }).end()
      response.writeHead(200, {
        'Content-Type': request.url === '/official' ? 'image/jpeg' : 'application/octet-stream',
        'Content-Length': clip.length, Connection: 'close',
      }).end(clip)
      return
    }
    // Match a DRPY CDN that provides an extensionless MP4 as generic bytes.
    if ((segment || request.url === '/clip' || request.url === '/alternate.mp4') && (request.method === 'GET' || request.method === 'HEAD')) {
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')
      const start = range ? Number(range[1]) : 0
      const end = range?.[2] ? Math.min(Number(range[2]), clip.length - 1) : clip.length - 1
      if (start > end) {
        response.writeHead(416, { 'Content-Range': 'bytes */' + clip.length }).end()
        return
      }
      response.writeHead(range ? 206 : 200, {
        'Content-Type': segment ? 'image/png' : 'application/octet-stream', 'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1, Connection: 'close',
        ...(range ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + clip.length } : {}),
      }).end(clip.subarray(start, end + 1))
      return
    }
    const ok = request.method === 'GET' && request.url === '/'
    response.writeHead(ok ? 200 : 404, { 'Content-Type': 'text/plain', Connection: 'close' })
    response.end(ok ? body : 'not found')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const metadata = { url: `https://${host}/`, port: server.address().port, body }
  writeFileSync(metadataPath + '.tmp', JSON.stringify(metadata) + '\n')
  renameSync(metadataPath + '.tmp', metadataPath)
  return { server, metadata, caPath }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const directory = process.argv[2]
    if (!directory) throw new Error('Usage: node scripts/ios-https-fixture.mjs DIRECTORY')
    const { server, metadata } = await startHTTPSFixture(resolve(directory))
    console.log('Local HTTPS fixture ready: ' + JSON.stringify(metadata))
    const stop = () => {
      server.close(() => process.exit(0))
      server.closeAllConnections()
    }
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
