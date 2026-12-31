// Diagnostics can reach support bundles. Keep only known failure classes, never
// exception text (signed URLs, paths, provider payloads) or arbitrary codes.
const operationalCodes = new Set([
  'EACCES', 'EPERM', 'ENOSPC', 'EROFS', 'ENOENT', 'EMFILE', 'EBUSY', 'EIO',
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE',
  'ERR_INVALID_URL', 'ERR_INVALID_ARG_TYPE', 'ERR_FILE_NOT_FOUND',
])

export function diagnosticCode(error: unknown): string {
  if (!(error instanceof Error)) return 'UNKNOWN'
  const code = (error as NodeJS.ErrnoException).code
  if (code && operationalCodes.has(code)) return code
  if (error.name === 'AbortError') return 'CANCELLED'
  if (error.name === 'TimeoutError') return 'TIMEOUT'
  if (error instanceof SyntaxError) return 'PARSE'
  if (error instanceof TypeError) return 'TYPE'
  return 'ERROR'
}
