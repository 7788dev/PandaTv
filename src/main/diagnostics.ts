const knownCodes = new Set([
  'EACCES', 'EBUSY', 'EEXIST', 'EIO', 'ENOENT', 'ENOSPC', 'EPERM', 'EROFS',
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'ERR_ABORTED',
  'NETWORK', 'TIMEOUT', 'RATE_LIMITED', 'UPSTREAM', 'UNAVAILABLE', 'INVALID_RESPONSE', 'STORAGE',
])

// Exception messages can contain local paths, request headers or signed media addresses.
export function diagnosticCode(error: unknown): string {
  if (!(error instanceof Error)) return 'UNKNOWN'
  if ('code' in error && typeof error.code === 'string' && knownCodes.has(error.code)) return error.code
  if ('status' in error && typeof error.status === 'number' && Number.isInteger(error.status) &&
      error.status >= 400 && error.status < 600) return `HTTP_${error.status}`
  if (error.name === 'AbortError') return 'CANCELLED'
  if (error.name === 'TimeoutError') return 'TIMEOUT'
  if (error instanceof SyntaxError) return 'PARSE'
  return 'UNKNOWN'
}
