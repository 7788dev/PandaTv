import type { MobilePlatform } from '../shared/api'
import { extra } from '../copy.extra'
import { MAX_ROUTE_BYTES } from '../shared/custom-route-constants'
import { toBase64Url } from '../shared/hash'
import { apiHeaders } from '../shared/custom-route-address'
import { nativeMediaUrl } from '../shared/tvbox-service'
import { DataError } from '../main/data/errors'
import { checkAbort, consume, deadline } from './cancellation'

// The native HTTP timeout starts after the loopback server has accepted a request.
// Include waiting for that server and reading the body, even on legacy WebViews.
export async function bridgeRequest<T>(request: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal, ms = 8000): Promise<T> {
  checkAbort(parent)
  const limit = deadline(parent, ms)
  try {
    return await consume(request(limit.signal), limit.signal)
  } catch (error) {
    checkAbort(parent)
    if (limit.signal.aborted) throw new DataError('TIMEOUT', 'Request timed out', true)
    throw error
  } finally { limit.dispose() }
}

export interface NativeHostConfig {
  token: string
  platform: MobilePlatform
  version: string
  arch: string
  origin: string
  fixturePort?: number
  tablet?: boolean
  ipaTransfer?: boolean
  rotatePlayerInPage?: boolean
  animatePlayerRotation?: boolean
}

declare global {
  interface Window {
    __PANDA_NATIVE__?: Partial<NativeHostConfig>
  }
}

function detectFallbackPlatform(): MobilePlatform {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  if (/Android/i.test(ua)) return 'android'
  if (/iPad/i.test(ua) || (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    return 'ipados'
  }
  return 'ios'
}

let cachedConfig: NativeHostConfig | null = null

export async function loadNativeConfig(): Promise<NativeHostConfig> {
  if (cachedConfig) return cachedConfig
  const injected = typeof window !== 'undefined' ? window.__PANDA_NATIVE__ : undefined
  if (injected?.token && injected.platform) {
    cachedConfig = {
      token: injected.token,
      platform: injected.platform,
      version: injected.version || '1.0.0',
      arch: injected.arch || 'arm64',
      origin: injected.origin || window.location.origin,
      fixturePort: injected.fixturePort,
      tablet: injected.tablet,
      ipaTransfer: injected.ipaTransfer,
      rotatePlayerInPage: injected.rotatePlayerInPage,
      animatePlayerRotation: injected.animatePlayerRotation,
    }
    return cachedConfig
  }
  const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '')
  const native = params.get('native') === 'android'
  const parsed = await bridgeRequest(async signal => {
    const res = await fetch('/__panda/config.json', { cache: 'no-store', signal })
    // Static previews may serve the index page or a 404 for the native endpoint.
    if (!native && (res.status === 404 || (res.ok && res.headers.get('content-type')?.includes('text/html')))) return
    if (!res.ok) throw new Error(extra.appUnavailable)
    const value = await res.json() as Partial<NativeHostConfig>
    if (typeof value?.token !== 'string' || !value.token) throw new Error(extra.appUnavailable)
    return { ...value, token: value.token }
  })
  if (parsed) {
    cachedConfig = {
      token: parsed.token,
      platform: parsed.platform ?? detectFallbackPlatform(),
      version: parsed.version || '1.0.0',
      arch: parsed.arch || 'arm64',
      origin: parsed.origin || window.location.origin,
      fixturePort: parsed.fixturePort,
      tablet: parsed.tablet,
      ipaTransfer: parsed.ipaTransfer,
      rotatePlayerInPage: parsed.rotatePlayerInPage,
      animatePlayerRotation: parsed.animatePlayerRotation,
    }
    return cachedConfig
  }
  const paramPlatform = params.get('platform')
  const platform: MobilePlatform =
    paramPlatform === 'ios' || paramPlatform === 'ipados' || paramPlatform === 'android'
      ? paramPlatform
      : detectFallbackPlatform()
  cachedConfig = {
    token: params.get('token') || '',
    platform,
    version: params.get('version') || '1.2.3',
    arch: 'arm64',
    origin: typeof window !== 'undefined' ? window.location.origin : '',
    fixturePort: params.get('fixturePort') ? Number(params.get('fixturePort')) : undefined,
  }
  return cachedConfig
}

export function getNativeConfigSync(): NativeHostConfig {
  if (cachedConfig) return cachedConfig
  const injected = typeof window !== 'undefined' ? window.__PANDA_NATIVE__ : undefined
  const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '')
  const paramPlatform = params.get('platform')
  const platform: MobilePlatform =
    injected?.platform ??
    (paramPlatform === 'ios' || paramPlatform === 'ipados' || paramPlatform === 'android'
      ? paramPlatform
      : detectFallbackPlatform())
  return {
    token: injected?.token || params.get('token') || '',
    ipaTransfer: injected?.ipaTransfer,
    platform,
    version: injected?.version || params.get('version') || '1.2.3',
    arch: injected?.arch || 'arm64',
    origin: injected?.origin || (typeof window !== 'undefined' ? window.location.origin : ''),
    fixturePort: injected?.fixturePort ?? (params.get('fixturePort') ? Number(params.get('fixturePort')) : undefined),
  }
}

export interface ProxyFetchOptions {
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  followRedirects?: boolean
  binary?: boolean
  decompress?: 'auto' | 'br' | 'none'
  publicOnly?: boolean
  signal?: AbortSignal
}

export interface ProxyFetchResult {
  status: number
  url: string
  headers: Record<string, string>
  bytes: Uint8Array
  text: string
}

const utf8Decoder = new TextDecoder('utf-8')

export function proxyFetch(url: string, options: ProxyFetchOptions = {}): Promise<ProxyFetchResult> {
  return bridgeRequest(signal => fetchUpstream(url, { ...options, signal }), options.signal, (options.timeoutMs ?? 8500) + 1500)
}

async function fetchUpstream(url: string, options: ProxyFetchOptions): Promise<ProxyFetchResult> {
  const cfg = getNativeConfigSync()
  if (!cfg.token) {
    // Standalone browser fallback (only used during browser-only dev/preview).
    const res = await fetch(url, {
      method: options.method ?? 'GET',
      body: options.body,
      signal: options.signal,
      ...(options.publicOnly ? { redirect: 'error' as const } : {}),
    })
    const buf = new Uint8Array(await res.arrayBuffer())
    const headers: Record<string, string> = {}
    res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v })
    return {
      status: res.status,
      url: res.url || url,
      headers,
      bytes: buf,
      text: options.binary ? '' : utf8Decoder.decode(buf).replace(/^﻿/, ''),
    }
  }

  const res = await fetch(`${cfg.origin}/__panda/fetch`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Panda-Token': cfg.token,
    },
    body: JSON.stringify({
      url,
      method: options.method ?? 'GET',
      headers: options.headers ?? {},
      body: options.body,
      timeoutMs: options.timeoutMs ?? 8500,
      followRedirects: options.followRedirects !== false,
      decompress: options.decompress ?? 'auto',
      ...(options.publicOnly ? { publicOnly: true } : {}),
    }),
    signal: options.signal,
  })

  if (res.status === 401 || res.status === 403 || res.status === 400) {
    throw new Error(`Proxy rejected request (${res.status})`)
  }
  const upstreamStatus = Number(res.headers.get('x-upstream-status') || res.status)
  const upstreamUrl = res.headers.get('x-upstream-url') || url
  let headers: Record<string, string> = {}
  const rawHeaders = res.headers.get('x-upstream-headers')
  if (rawHeaders) {
    try {
      const parsed = JSON.parse(rawHeaders) as Record<string, string>
      for (const [k, v] of Object.entries(parsed)) headers[k.toLowerCase()] = String(v)
    } catch {
      /* Ignore malformed upstream header metadata. */
    }
  }
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (options.publicOnly && bytes.byteLength > MAX_ROUTE_BYTES) throw new Error('Upstream response too large')
  if (upstreamStatus === 0) {
    const errText = utf8Decoder.decode(bytes).trim() || 'Network request failed'
    throw new Error(errText)
  }
  const text = options.binary ? '' : utf8Decoder.decode(bytes).replace(/^﻿/, '')
  return { status: upstreamStatus, url: upstreamUrl, headers, bytes, text }
}

export function proxyImageUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null
  if (rawUrl.startsWith('data:') || rawUrl.startsWith('/') || rawUrl.startsWith('http://127.0.0.1:') || rawUrl.startsWith('http://localhost:')) {
    return rawUrl
  }
  const cfg = getNativeConfigSync()
  if (!cfg.token) return rawUrl
  return `${cfg.origin}/__panda/img/${cfg.token}?u=${encodeURIComponent(toBase64Url(rawUrl))}`
}

export function createMediaProxy(
  referer: string, customHeaders: Record<string, string>, nativeBase?: string, format?: 'mp4' | 'hls' | 'live-hls',
) {
  const cfg = getNativeConfigSync()
  const r = referer ? `&r=${encodeURIComponent(toBase64Url(referer))}` : ''
  const headers = apiHeaders(customHeaders)
  const scoped = nativeBase ? '' : '&public=1'
  const agent = headers['user-agent']
  const userAgent = agent ? `&a=${encodeURIComponent(toBase64Url(agent))}` : ''
  const accept = headers.accept ? `&accept=${encodeURIComponent(toBase64Url(headers.accept))}` : ''
  const h = Object.keys(headers).length ? `&h=${encodeURIComponent(toBase64Url(JSON.stringify(headers)))}` : ''
  // The proxy URL may have no file extension, even for a known MP4.
  const apple = cfg.platform !== 'android'
  const playlist = apple && format === 'live-hls' ? '/live.m3u8' : ''
  const mediaFormat = format === 'live-hls' ? '&live=1' : format === 'mp4' ? '&format=mp4' : ''
  const suffix = r + scoped + userAgent + accept + h + mediaFormat
  return (rawUrl: string) => {
    const url = nativeBase ? nativeMediaUrl(rawUrl, nativeBase).href : rawUrl
    if (!cfg.token) return url
    return `${cfg.origin}/__panda/seg/${cfg.token}${playlist}?u=${encodeURIComponent(toBase64Url(url))}${suffix}`
  }
}

export async function registerPlaylist(m3u8Text: string, signal?: AbortSignal): Promise<string> {
  const cfg = getNativeConfigSync()
  if (!cfg.token) {
    const blob = new Blob([m3u8Text], { type: 'application/vnd.apple.mpegurl' })
    return URL.createObjectURL(blob)
  }
  return bridgeRequest(async requestSignal => {
    const res = await fetch(`${cfg.origin}/__panda/playlist`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'X-Panda-Token': cfg.token,
      },
      body: m3u8Text,
      signal: requestSignal,
    })
    if (!res.ok) throw new Error(`Playlist registration failed (${res.status})`)
    const data = (await res.json()) as { id: string }
    if (typeof data?.id !== 'string' || !data.id) throw new Error('Invalid playlist registration')
    return `${cfg.origin}/__panda/playlist/${cfg.token}/${encodeURIComponent(data.id)}.m3u8`
  }, signal)
}

export async function storageRead(key: string): Promise<string | null> {
  const cfg = getNativeConfigSync()
  if (!cfg.token) return window.localStorage.getItem(`panda:${key}`)
  return bridgeRequest(async signal => {
    const res = await fetch(`${cfg.origin}/__panda/storage/${encodeURIComponent(key)}`, {
      headers: { 'X-Panda-Token': cfg.token },
      cache: 'no-store', signal,
    })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`Storage read failed (${res.status})`)
    return res.text()
  })
}

export async function storageWrite(key: string, value: string): Promise<void> {
  const cfg = getNativeConfigSync()
  if (!cfg.token) {
    window.localStorage.setItem(`panda:${key}`, value)
    return
  }
  const res = await bridgeRequest(signal => fetch(`${cfg.origin}/__panda/storage/${encodeURIComponent(key)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Panda-Token': cfg.token,
    },
    body: value, signal,
  }))
  if (!res.ok) throw new Error(`Storage write failed (${res.status})`)
}

export async function nativeAction(name: 'fullscreen' | 'open-url', payload: Record<string, unknown>): Promise<void> {
  const cfg = getNativeConfigSync()
  if (!cfg.token) {
    if (name === 'open-url' && typeof payload.url === 'string') window.open(payload.url, '_blank', 'noopener,noreferrer')
    return
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const response = await fetch(`${cfg.origin}/__panda/native/${name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Panda-Token': cfg.token,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    if (!response.ok && name === 'fullscreen') throw new Error(extra.fullscreenFailed)
  } catch (error) {
    if (name === 'fullscreen') throw error
  } finally {
    clearTimeout(timer)
  }
}
