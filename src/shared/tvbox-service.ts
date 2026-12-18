export function isTvBoxMediaPath(path: string): boolean {
  return /^\/(?:__panda|api)\/spider\/media\/[a-f\d-]{36}$/.test(path)
}

export function nativeMediaUrl(raw: string, base: string): URL {
  const url = new URL(raw, base)
  if (url.origin !== new URL(base).origin || !isTvBoxMediaPath(url.pathname) || url.username || url.password || url.search || url.hash) {
    throw new Error('TVBox 插件返回了无效的本地播放地址')
  }
  return url
}
