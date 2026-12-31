import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { UpdateDownloadProgress, UpdateResult } from '../shared/api'
import { extra } from '../copy.extra'
import { list, row } from './data/normalize'
import { getText, openPublic, validatePublicUrl } from './playback/network'
import { DOWNLOAD_PREFIXES, RELEASE_PAGE, releaseNotes, signedRelease } from '../shared/update-manifest'
import { transferUpdate, type OpenUpdate } from '../shared/update-transfer'
export { DOWNLOAD_PREFIXES, RELEASE_PAGE }

const RELEASES_API = 'https://api.github.com/repos/7788dev/PandaTv/releases'
const PAGE_SIZE = 30
const releaseTag = /^[a-z0-9][a-z0-9._-]{0,127}$/i

const WIN_INSTALLER = /^Panda-(\d{1,6}\.\d{1,6}\.\d{1,6})-Setup\.exe$/
const MAC_DMG = /^Panda-(\d{1,6}\.\d{1,6}\.\d{1,6})-mac-(arm64|x64|universal)\.dmg$/
const LINUX_APPIMAGE = /^Panda-(\d{1,6}\.\d{1,6}\.\d{1,6})-linux-(x86_64|x64|arm64)\.AppImage$/
const LINUX_DEB = /^Panda-(\d{1,6}\.\d{1,6}\.\d{1,6})-linux-(x64|amd64|arm64)\.deb$/
const ANY_DESKTOP_INSTALLER = /^Panda-\d{1,6}\.\d{1,6}\.\d{1,6}-(?:Setup\.exe|mac-(?:arm64|x64|universal)\.dmg|linux-(?:x86_64|x64|amd64|arm64)\.(?:AppImage|deb))$/

export interface UpdateAsset {
  name: string
  url: string
  size: number
  sha256: string
}

export type WindowsUpdateAsset = UpdateAsset

type CheckedUpdate = UpdateResult & { asset?: UpdateAsset }
type LaunchInstaller = (filePath: string, args: string[]) => ChildProcess

export function detectLinuxPreferDeb(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return platform === 'linux' && !env.APPIMAGE && existsSync('/usr/bin/dpkg')
}

export function matchDesktopAssetVersion(
  name: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  preferDeb = false,
): { version: string; priority: number } | undefined {
  if (platform === 'win32') {
    const m = WIN_INSTALLER.exec(name)
    return m?.[1] ? { version: m[1], priority: 2 } : undefined
  }
  if (platform === 'darwin') {
    const m = MAC_DMG.exec(name)
    if (!m?.[1] || !m[2]) return undefined
    const wanted = arch === 'arm64' ? 'arm64' : 'x64'
    if (m[2] === wanted) return { version: m[1], priority: 2 }
    if (m[2] === 'universal') return { version: m[1], priority: 1 }
    return undefined
  }
  if (platform === 'linux') {
    const wanted = arch === 'arm64' ? 'arm64' : 'x64'
    const appImage = LINUX_APPIMAGE.exec(name)
    if (appImage?.[1] && (appImage[2] === wanted || (wanted === 'x64' && appImage[2] === 'x86_64'))) {
      return { version: appImage[1], priority: preferDeb ? 1 : 2 }
    }
    const deb = LINUX_DEB.exec(name)
    if (deb?.[1] && (deb[2] === wanted || (wanted === 'x64' && deb[2] === 'amd64'))) {
      return { version: deb[1], priority: preferDeb ? 2 : 1 }
    }
  }
  return undefined
}

export function versionParts(value: unknown): number[] {
  if (typeof value !== 'string' || !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(value)) throw new Error(extra.updateFailed)
  return value.split('.').map(Number)
}

export function updateResult(current: string, published: unknown): Extract<UpdateResult, { version: string }> {
  const a = versionParts(current), b = versionParts(published)
  const first = a.findIndex((part, i) => part !== b[i])
  return { status: first >= 0 && b[first]! > a[first]! ? 'available' : 'current', version: String(published) }
}

export async function checkUpdate(
  current: string,
  endpoint = process.env.PANDA_UPDATE_URL,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  preferDeb: boolean = detectLinuxPreferDeb(platform),
): Promise<CheckedUpdate> {
  const signal = AbortSignal.timeout(12000)
  try {
    if (endpoint) {
      const url = validatePublicUrl(endpoint)
      if (url.protocol !== 'https:') throw new Error()
      const { text } = await getText(url, { signal }, 16384)
      return updateResult(current, row(JSON.parse(text)).version)
    }
    const manifest = endpoint === '' ? undefined : await signedRelease(async (source, signal) => {
      const result = await getText(source, { signal, handshakeMs: 2200 }, 32768)
      if (result.url.protocol !== 'https:') throw new Error()
      return result.text
    })
    const signed = manifest?.assets.some(asset => matchDesktopAssetVersion(asset.name, platform, arch, preferDeb)) ? manifest : undefined
    const client = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : 'linux'
    let latest: { version: string; priority: number; asset?: UpdateAsset; notes?: string } | undefined
    for (let page = 1; ; page++) {
      let releases: unknown = signed && [signed]
      if (!signed) {
        const { text, url } = await getText(`${RELEASES_API}?per_page=${PAGE_SIZE}&page=${page}`,
          { signal, headers: { Accept: 'application/vnd.github+json' } }, 2 * 1024 * 1024)
        if (url.origin !== 'https://api.github.com') throw new Error()
        releases = JSON.parse(text)
      }
      if (!Array.isArray(releases)) throw new Error()
      for (const value of releases) {
        const release = row(value)
        if (release.draft !== false || release.prerelease !== false) continue
        for (const entry of list(release.assets)) {
          const asset = row(entry)
          const { name, size, digest, browser_download_url: downloadUrl } = asset
          if (asset.state !== 'uploaded' || typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || typeof name !== 'string') continue
          const matched = matchDesktopAssetVersion(name, platform, arch, preferDeb)
          if (!matched) continue
          if (latest) {
            const cmp = updateResult(latest.version, matched.version).status
            const same = latest.version === matched.version
            if (cmp !== 'available' && !(same && matched.priority > latest.priority)) continue
          }
          const tag = release.tag_name
          const sha256 = typeof digest === 'string' ? /^sha256:([0-9a-f]{64})$/.exec(digest)?.[1] : undefined
          const assetUrl = typeof tag === 'string' && releaseTag.test(tag) ? `${RELEASE_PAGE}/download/${tag}/${name}` : undefined
          latest = {
            version: matched.version,
            priority: matched.priority,
            notes: releaseNotes(release.body, client),
            asset: assetUrl && assetUrl === downloadUrl && sha256 ? { name, url: assetUrl, size, sha256 } : undefined,
          }
        }
      }
      if (releases.length < PAGE_SIZE) break
    }
    if (!latest) return { status: 'unpublished' }
    const result = updateResult(current, latest.version)
    if (result.status === 'available' && latest.asset) {
      return { ...result, canOpenReleases: true, canDownload: true, asset: latest.asset, notes: latest.notes, size: latest.asset.size, url: latest.asset.url }
    }
    return { ...result, canOpenReleases: result.status === 'available' }
  } catch { throw new Error(extra.updateFailed) }
}

export async function verifyUpdateFile(filePath: string, asset: UpdateAsset): Promise<boolean> {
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

export async function cleanupUpdateCache(directory: string, keepName?: string, keepHash?: string): Promise<void> {
  let entries: string[]
  try { entries = await readdir(directory) } catch { return }
  await Promise.all(entries.map(async name => {
    if (name === keepName || (keepHash && name === `.panda-update-${keepHash}.part`)) return
    if (!keepName && /^\.panda-update-[0-9a-f]{64}\.part$/.test(name)) return
    if (!ANY_DESKTOP_INSTALLER.test(name) && !name.startsWith('.panda-update-')) return
    await rm(join(directory, name), { force: true }).catch(() => {})
  }))
}

const openUpdate: OpenUpdate = async (url, range, signal) => {
  const result = await openPublic(url, { signal, headers: range ? { Range: range } : {}, timeoutMs: 8500, handshakeMs: 5500 })
  const { response } = result
  if (result.url.protocol !== 'https:') {
    response.destroy()
    throw new Error(extra.updateDownloadFailed)
  }
  const length = response.headers['content-length']
  return {
    status: response.statusCode ?? 0, length: length === undefined ? undefined : Number(length),
    range: response.headers['content-range'], stream: response, close: () => response.destroy(),
  }
}

export function updatePartialPath(directory: string, asset: UpdateAsset) {
  return join(directory, `.panda-update-${asset.sha256}.part`)
}

export async function downloadUpdate(
  asset: UpdateAsset,
  destination: string,
  onProgress: (progress: UpdateDownloadProgress) => void = () => {},
  signal: AbortSignal = new AbortController().signal,
  preferred = -1,
): Promise<void> {
  await mkdir(dirname(destination), { recursive: true })
  if (await verifyUpdateFile(destination, asset)) {
    onProgress({ transferred: asset.size, total: asset.size })
    return
  }
  const temporary = updatePartialPath(dirname(destination), asset)
  const preference = join(dirname(destination), 'route.txt')
  try {
    const file = await open(temporary, 'r+').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return open(temporary, 'wx+')
    })
    try {
      await transferUpdate(asset, openUpdate, {
        size: async () => (await file.stat()).size,
        append: async (data, offset) => {
          let written = 0
          while (written < data.length) {
            const result = await file.write(data, written, data.length - written, offset + written)
            if (!result.bytesWritten) throw new Error(extra.updateDownloadFailed)
            written += result.bytesWritten
          }
        },
        reset: () => file.truncate(0),
        verify: () => verifyUpdateFile(temporary, asset),
        lastRoute: async () => Number(await readFile(preference, 'utf8')),
        rememberRoute: index => writeFile(preference, String(index)),
      }, signal, onProgress, preferred)
    } finally { await file.close() }
    signal.throwIfAborted()
    if (process.platform === 'win32') {
      await writeFile(`${temporary}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n').catch(() => {})
    } else if (process.platform === 'linux' && asset.name.endsWith('.AppImage')) {
      await chmod(temporary, 0o755)
    }
    await rename(temporary, destination)
  } catch {
    if ((await stat(temporary).catch(() => undefined))?.size === 0) await rm(temporary, { force: true })
    throw new Error(extra.updateDownloadFailed)
  }
}

export function installerArgs(installDir?: string): string[] {
  const args = ['--updated', '--currentuser']
  if (installDir) args.push(`/D=${installDir}`)
  return args
}

export async function launchUpdateInstaller(
  installerPath: string,
  asset: UpdateAsset,
  installDir?: string,
  launcher?: LaunchInstaller,
  platform: NodeJS.Platform = process.platform,
  appImagePath: string | undefined = platform === 'linux' ? process.env.APPIMAGE : undefined,
): Promise<void> {
  if (!await verifyUpdateFile(installerPath, asset)) throw new Error(extra.updateInstallFailed)
  const effectiveLauncher: LaunchInstaller = launcher ?? ((filePath, args) => spawn(filePath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  }))
  let launchTarget = installerPath
  if (platform === 'linux' && asset.name.endsWith('.AppImage')) {
    await chmod(installerPath, 0o755).catch(() => {})
    if (appImagePath) {
      const staged = `${appImagePath}.panda-new-${randomUUID()}`
      try {
        await copyFile(installerPath, staged)
        await chmod(staged, 0o755).catch(() => {})
        await rename(staged, appImagePath)
        launchTarget = appImagePath
      } catch {
        await rm(staged, { force: true }).catch(() => {})
      }
    }
  }
  const [command, args]: [string, string[]] = platform === 'darwin'
    ? ['open', [installerPath]]
    : platform === 'linux'
      ? (asset.name.endsWith('.AppImage') ? [launchTarget, []] : ['xdg-open', [installerPath]])
      : [installerPath, installerArgs(installDir)]

  await new Promise<void>((resolve, reject) => {
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      error ? reject(error) : resolve()
    }
    try {
      const child = effectiveLauncher(command, args)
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
