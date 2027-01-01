export interface ClientVersion {
  version: string
  summary: string[]
  versionCode?: number
  buildNumber?: number
}

export interface VersionsConfig {
  desktop: ClientVersion
  android: ClientVersion & { versionCode: number }
  tv: ClientVersion & { versionCode: number }
  ios: ClientVersion & { buildNumber: number }
}

export function parseVersions(text: string): VersionsConfig
export function readVersions(directory?: string): VersionsConfig
export function syncVersions(directory?: string): VersionsConfig
export function checkVersions(directory?: string): string[]
