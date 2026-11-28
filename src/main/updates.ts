import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { UpdateDownloadProgress, UpdateResult } from '../shared/api'
import { extra } from '../copy.extra'
import { list, row } from './data/normalize'
import { getText, openPublic, validatePublicUrl } from './playback/network'

export const RELEASE_PAGE = 'https://github.com/7788dev/PandaTv/releases'
const RELEASES_API = 'https://api.github.com/repos/7788dev/PandaTv/releases'
const DOWNLOAD_PREFIXES = ['https://ghfast.top/', 'https://gh-proxy.com/', '']
const PAGE_SIZE = 30
const installer = /^Panda-(\d{1,6}\.\d{1,6}\.\d{1,6})-Setup\.exe$/
const releaseTag = /^[a-z0-9][a-z0-9._-]{0,127}$/i

export interface WindowsUpdateAsset {
  name: string
  url: string
  size: number
  sha256: string
}

type CheckedUpdate = UpdateResult & { asset?: WindowsUpdateAsset }
type LaunchInstaller = (filePath: string, args: string[]) => ChildProcess

export function versionParts(value: unknown): number[] {
  if (typeof value !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value)) throw new Error(extra.updateFailed)
  return value.split('.').map(Number)
}
export function updateResult(current: string, published: unknown): Extract<UpdateResult, { version: string }> {
  const a = versionParts(current), b = versionParts(published)
  const first = a.findIndex((part, i) => part !== b[i])
  return { status: first >= 0 && b[first] > a[first] ? 'available' : 'current', version: String(published) }
}
export async function checkUpdate(current: string, endpoint = process.env.PANDA_UPDATE_URL): Promise<CheckedUpdate> {
  const signal = AbortSignal.timeout(8000)
  try {
    if (endpoint) {
      const url = validatePublicUrl(endpoint)
      if (url.protocol !== 'https:') throw new Error()
      const { text } = await getText(url, { signal }, 16384)
      return updateResult(current, row(JSON.parse(text)).version)
    }
    let latest: { version: string; asset?: WindowsUpdateAsset } | undefined
    for (let page = 1; ; page++) {
      const { text, url } = await getText(`${RELEASES_API}?per_page=${PAGE_SIZE}&page=${page}`,
        { signal, headers: { Accept: 'application/vnd.github+json' } }, 2 * 1024 * 1024)
      if (url.origin !== 'https://api.github.com') throw new Error()
      const releases: unknown = JSON.parse(text)
      if (!Array.isArray(releases)) throw new Error()
      for (const value of releases) {
        const release = row(value)
        if (release.draft !== false || release.prerelease !== false) continue
        for (const entry of list(release.assets)) {
          const asset = row(entry)
          const { name, size, digest, browser_download_url: downloadUrl } = asset
          if (asset.state !== 'uploaded' || typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || typeof name !== 'string') continue
          const version = installer.exec(name)?.[1]
          if (!version || (latest && updateResult(latest.version, version).status !== 'available')) continue
          const tag = release.tag_name
          const sha256 = typeof digest === 'string' ? /^sha256:([0-9a-f]{64})$/.exec(digest)?.[1] : undefined
          const url = typeof tag === 'string' && releaseTag.test(tag) ? `${RELEASE_PAGE}/download/${tag}/${name}` : undefined
          latest = { version, asset: url && url === downloadUrl && sha256 ? { name, url, size, sha256 } : undefined }
        }
      }
      if (releases.length < PAGE_SIZE) break
    }
    if (!latest) return { status: 'unpublished' }
    const result = updateResult(current, latest.version)
    if (result.status === 'available' && latest.asset) {
      return { ...result, canOpenReleases: true, canDownload: true, asset: latest.asset }
    }
    return { ...result, canOpenReleases: result.status === 'available' }
  } catch { throw new Error(extra.updateFailed) }
}

export async function verifyUpdateFile(filePath: string, asset: WindowsUpdateAsset): Promise<boolean> {
  try {
    const info = await stat(filePath)
    if (!info.isFile() || info.size !== asset.size) return false
    const hash = createHash('sha256')
    await pipeline(createReadStream(filePath), new Transform({
      transform(chunk: Buffer, _encoding, done) { hash.update(chunk); done() },
    }))
    return hash.digest('hex') === asset.sha256
  } catch {
    return false
  }
}

export async function cleanupUpdateCache(directory: string, keepName?: string): Promise<void> {
  let entries: string[]
  try { entries = await readdir(directory) } catch { return }
  await Promise.all(entries.map(async name => {
    if (name === keepName) return
    if (!installer.test(name) && !name.startsWith('.panda-update-')) return
    await rm(join(directory, name), { force: true }).catch(() => {})
  }))
}

async function writeUpdate(
  url: string,
  asset: WindowsUpdateAsset,
  temporary: string,
  onProgress?: (progress: UpdateDownloadProgress) => void,
): Promise<void> {
  const signal = AbortSignal.timeout(20 * 60_000)
  const result = await openPublic(url, { signal, timeoutMs: 15_000, handshakeMs: 7000 })
  const { response } = result
  try {
    const contentLength = response.headers['content-length']
    if (result.url.protocol !== 'https:' || response.statusCode !== 200 ||
        (contentLength !== undefined && Number(contentLength) !== asset.size)) {
      throw new Error(extra.updateDownloadFailed)
    }
    const hash = createHash('sha256')
    let size = 0
    let lastReport = 0
    onProgress?.({ transferred: 0, total: asset.size })
    const measure = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length
        if (size > asset.size) return done(new Error(extra.updateDownloadFailed))
        hash.update(chunk)
        const now = Date.now()
        if (onProgress && (size === asset.size || now - lastReport >= 100)) {
          lastReport = now
          onProgress({ transferred: size, total: asset.size })
        }
        done(null, chunk)
      },
    })
    await pipeline(response, measure, createWriteStream(temporary, { flags: 'wx' }), { signal })
    if (size !== asset.size || hash.digest('hex') !== asset.sha256) throw new Error(extra.updateDownloadFailed)
  } finally {
    response.destroy()
  }
}

export async function downloadUpdate(
  asset: WindowsUpdateAsset,
  destination: string,
  onProgress?: (progress: UpdateDownloadProgress) => void,
): Promise<void> {
  await mkdir(dirname(destination), { recursive: true })
  if (await verifyUpdateFile(destination, asset)) {
    onProgress?.({ transferred: asset.size, total: asset.size })
    return
  }
  const temporary = join(dirname(destination), `.panda-update-${randomUUID()}.part`)
  try {
    for (const prefix of DOWNLOAD_PREFIXES) {
      try {
        await writeUpdate(prefix + asset.url, asset, temporary, onProgress)
      } catch {
        await rm(temporary, { force: true })
        continue
      }
      // Preserve Windows' Internet-zone handling for the downloaded installer on NTFS.
      if (process.platform === 'win32') {
        await writeFile(`${temporary}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n').catch(() => {})
      }
      await rename(temporary, destination)
      return
    }
    throw new Error()
  } catch {
    throw new Error(extra.updateDownloadFailed)
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}

export function installerArgs(installDir?: string): string[] {
  const args = ['--updated', '--currentuser']
  if (installDir) args.push(`/D=${installDir}`)
  return args
}

export async function launchUpdateInstaller(
  installerPath: string,
  asset: WindowsUpdateAsset,
  installDir?: string,
  launcher: LaunchInstaller = (filePath, args) => spawn(filePath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  }),
): Promise<void> {
  if (!await verifyUpdateFile(installerPath, asset)) throw new Error(extra.updateInstallFailed)
  const args = installerArgs(installDir)
  await new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      error ? reject(error) : resolve()
    }
    try {
      const child = launcher(installerPath, args)
      child.once('error', () => finish(new Error(extra.updateInstallFailed)))
      child.once('spawn', () => {
        child.unref()
        finish()
      })
      if (child.pid) {
        child.unref()
        finish()
      }
    } catch {
      finish(new Error(extra.updateInstallFailed))
    }
  })
}
