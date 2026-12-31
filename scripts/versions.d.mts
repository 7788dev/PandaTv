export interface ClientVersion {
  version: string
  versionCode?: number
  buildNumber?: number
}

export interface VersionsConfig {
  releaseVersion: string
  summaries?: { common: string } & Partial<Record<'windows' | 'macos' | 'linux' | 'androidPhone' | 'androidTablet' | 'tv' | 'iphone' | 'ipad', string>>
  desktop: { version: string }
  android: { version: string; versionCode: number }
  tv: { version: string; versionCode: number }
  ios: { version: string; buildNumber: number }
}

export function parseVersions(text: string): VersionsConfig
export function readVersions(directory?: string): VersionsConfig
export function syncVersions(directory?: string): VersionsConfig
export function checkVersions(directory?: string): string[]
