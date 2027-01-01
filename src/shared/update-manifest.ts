import signingKey from './update-key.json'

export const RELEASE_PAGE = 'https://github.com/7788dev/PandaTv/releases'
export const DOWNLOAD_PREFIXES = [
  'https://gh-proxy.org/',
  'https://hk.gh-proxy.com/',
  'https://edgeone.gh-proxy.com/',
  'https://ghfast.top/',
  'https://gh-proxy.com/',
  '',
] as const

type SummaryPlatform = 'desktop' | 'android' | 'ios' | 'tv'

export interface PublishedRelease {
  tag_name: string
  html_url: string
  draft: false
  prerelease: false
  body?: string
  summaries?: Partial<Record<SummaryPlatform, string>>
  assets: {
    state: 'uploaded'
    name: string
    browser_download_url: string
    digest: string
    size: number
  }[]
}

function decode(value: string) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0))
}

export async function verifyManifest(text: string, spki = signingKey.spki): Promise<PublishedRelease> {
  if (text.length > 32768) throw new Error('更新清单过大')
  const { payload, signature } = JSON.parse(text)
  if (typeof payload !== 'string' || typeof signature !== 'string') throw new Error('更新清单无效')
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
  const key = await crypto.subtle.importKey('spki', decode(spki), algorithm, false, ['verify'])
  const bytes = new TextEncoder().encode('Panda Release v1\n' + payload)
  if (!await crypto.subtle.verify(algorithm, key, decode(signature), bytes)) throw new Error('更新清单签名无效')
  const release = JSON.parse(payload)
  if (!/^v\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(release.tag_name) || release.draft !== false ||
      release.prerelease !== false || release.html_url !== RELEASE_PAGE + '/tag/' + release.tag_name ||
      !Array.isArray(release.assets) || !release.assets.length) throw new Error('更新清单无效')
  for (const asset of release.assets) {
    if (!asset || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.size) || asset.size <= 0 ||
        !/^sha256:[a-f0-9]{64}$/.test(asset.digest) ||
        asset.browser_download_url !== `${RELEASE_PAGE}/download/${release.tag_name}/${asset.name}`) throw new Error('更新包信息无效')
  }
  return release
}

// Only a valid, signed Release may bypass the GitHub API. The query bucket bounds
// stale intermediary caches. Prefer the highest tag if two edges disagree.
export async function signedRelease(
  read: (url: string, signal: AbortSignal) => Promise<string>,
  spki = signingKey.spki,
): Promise<PublishedRelease | undefined> {
  if (!globalThis.crypto?.subtle) return
  const controller = new AbortController()
  const path = RELEASE_PAGE + '/latest/download/latest.json?t=' + Math.floor(Date.now() / 300000)
  let latest: PublishedRelease | undefined
  // A valid signature also covers older releases cached by a fast mirror.
  // Give all three sources the same deadline, even after the first reply.
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  const timeout = setTimeout(finish, 3200)
  const requests = [DOWNLOAD_PREFIXES[0], DOWNLOAD_PREFIXES[3], ''].map(async prefix => {
    try {
      const release = await verifyManifest(await read(prefix + path, controller.signal), spki)
      if (controller.signal.aborted) return
      if (!latest || release.tag_name.localeCompare(latest.tag_name, 'en', { numeric: true }) > 0) latest = release
    } catch { /* An unavailable or untrusted mirror cannot supply version information. */ }
  })
  await Promise.race([done, Promise.all(requests)])
  clearTimeout(timeout)
  controller.abort()
  return latest
}

export function releaseNotes(body: unknown, summaries?: unknown, platform: SummaryPlatform = 'desktop'): string | undefined {
  const text = typeof body === 'string' ? body : ''
  // The signed manifest carries the fields directly. GitHub returns them in the release body.
  const footer = summaries === undefined && /(?:^|\n)<!-- panda-summary:([^\r\n]*) -->\s*$/.exec(text)
  if (footer) {
    try { summaries = JSON.parse(footer[1]) } catch { return }
  }
  if (summaries !== undefined) {
    const value = (summaries as Partial<Record<SummaryPlatform, unknown>> | null)?.[platform]
    if (typeof value !== 'string') return
    return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 3).join('\n') || undefined
  }
  // Releases published before per-platform summaries still have a Markdown body.
  return text.split(/\r?\n/).map(line => line.replace(/^[#*\s-]+/, '').trim())
    .filter(line => line && !/^(what's changed|full changelog|new contributors|https?:)/i.test(line))
    .slice(0, 3).map(line => line.slice(0, 100)).join('\n') || undefined
}
