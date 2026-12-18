import type { CustomSource } from './custom-routes'
import type { Line } from './playback-rules'

export const CLOUD_DRIVE_PROVIDERS = ['quark', 'uc', 'alipan', 'pan115', 'baidu', 'tianyi', 'pan123', 'pikpak', 'mobile'] as const
export type CloudDriveProvider = typeof CLOUD_DRIVE_PROVIDERS[number]
export interface CloudDriveState {
  provider: CloudDriveProvider
  name: string
  loggedIn: boolean
  /** False when this repository's plugin has no credential bridge for the drive. */
  supported?: boolean
  userName?: string
  browserLogin: boolean
  credentialKind: string
}

const providers: Array<[CloudDriveProvider, RegExp]> = [
  ['quark', /夸克|quark/i], ['uc', /(?:\buc\b|uc网盘|uc原画|drive\.uc\.cn)/i],
  ['alipan', /阿里|阿里云盘|aliyun|alipan/i], ['pan115', /115/], ['baidu', /百度|baidu/i],
  ['tianyi', /天翼|189\.cn|tianyi/i], ['pan123', /123(?:云盘|网盘|pan|盘)|123pan|pan123|123684/i],
  ['pikpak', /pikpak/i], ['mobile', /移动(?:云盘|网盘)|移动原画|139\.com|yun\.139/i],
]

export function cloudDriveProvider(value: string): CloudDriveProvider | undefined {
  return providers.find(([, pattern]) => pattern.test(value))?.[0]
}

function shareProvider(value: string): CloudDriveProvider | undefined {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) return undefined
    const domains: Array<[CloudDriveProvider, string[]]> = [
      ['quark', ['quark.cn']], ['uc', ['uc.cn']], ['alipan', ['alipan.com', 'aliyundrive.com']],
      ['pan115', ['115.com']], ['baidu', ['pan.baidu.com', 'yun.baidu.com']], ['tianyi', ['189.cn']],
      ['pan123', ['123pan.com', '123912.com', '123684.com']], ['pikpak', ['mypikpak.com']], ['mobile', ['139.com']],
    ]
    return domains.find(([, hosts]) => hosts.some(host => url.hostname === host || url.hostname.endsWith('.' + host)))?.[0]
  } catch {
    return /^(?:quark|uc|alipan|aliyun|pan115|baidu|tianyi|pan123|pikpak|mobile)(?:[\s:*|]|$)/i.test(value)
      ? cloudDriveProvider(value) : undefined
  }
}

/** These spiders expose drive shares rather than direct video catalogues. */
export function cloudOnlySource(source: Pick<CustomSource, 'api' | 'name'>): boolean {
  return /网盘|云盘|盘搜|全盘|爱盘|原盘|盘库|盘迷|木偶|花卷|玩偶|七味|虎斑/.test(source.name)
    || /(?:csp_)?(?:AiNew|SoAi|AiQwMkv|SoKaKa|FakeAi115Share)/i.test(source.api)
    || Boolean(cloudDriveProvider(source.name))
}

export function cloudLineAllowed(line: Line, loggedIn: readonly CloudDriveProvider[], cloudOnly = false): boolean {
  const named = cloudDriveProvider(line.name)
  if (named) return loggedIn.includes(named)
  const shares = line.episodes.flatMap(entry => {
    const provider = shareProvider(entry.routePlay?.entry ?? entry.url)
    return provider ? [provider] : []
  })
  if (shares.length) return shares.every(provider => loggedIn.includes(provider))
  return !cloudOnly && !/网盘|云盘/.test(line.name)
}
