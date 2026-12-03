import type { UpdateResult } from '../shared/api'
import { getNativeConfigSync, nativeAction, proxyFetch } from './native-bridge'

const RELEASES_PAGE = 'https://github.com/7788dev/PandaTv/releases/latest'
const RELEASES_API = 'https://api.github.com/repos/7788dev/PandaTv/releases/latest'

function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map(n => Number.parseInt(n, 10) || 0)
  const pb = b.replace(/^v/i, '').split('.').map(n => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

export async function checkMobileUpdate(): Promise<UpdateResult> {
  const cfg = getNativeConfigSync()
  try {
    const res = await proxyFetch(RELEASES_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `PandaMobile/${cfg.version}`,
      },
      timeoutMs: 8000,
    })
    if (res.status < 200 || res.status >= 300 || !res.text) return { status: 'unpublished' }
    const data = JSON.parse(res.text) as { tag_name?: string; assets?: Array<{ name?: string }> }
    const assets = Array.isArray(data.assets) ? data.assets : []
    const pattern = cfg.platform === 'android'
      ? /^Panda-Android-(\d+\.\d+\.\d+)\.apk$/
      : /^Panda-iOS-(\d+\.\d+\.\d+)-unsigned\.ipa$/
    const matched = assets.map(a => a.name?.match(pattern)?.[1]).find(Boolean)
    const remoteVersion = matched || data.tag_name?.replace(/^v/i, '')
    if (!remoteVersion) return { status: 'unpublished' }
    if (compareVersions(remoteVersion, cfg.version) > 0) {
      return { status: 'available', version: remoteVersion, canOpenReleases: true, canDownload: false }
    }
    return { status: 'current', version: cfg.version, canOpenReleases: true }
  } catch {
    return { status: 'unpublished' }
  }
}

export async function openMobileReleases(): Promise<void> {
  await nativeAction('open-url', { url: RELEASES_PAGE })
}
