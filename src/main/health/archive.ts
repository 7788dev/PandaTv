import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { emptyArchive, parseArchive, type SourceHealthArchive } from '../../shared/source-health-archive'
export * from '../../shared/source-health-archive'

export function readArchive(path: string, decayVersion: string): SourceHealthArchive {
  if (!existsSync(path)) return emptyArchive(decayVersion)
  try {
    return parseArchive(readFileSync(path, 'utf8'), decayVersion)
  } catch (error) {
    try { copyFileSync(path, `${path}.bak`) } catch { /* The unreadable original is still left in place. */ }
    if (error instanceof Error && error.message === 'SOURCE_HEALTH_VERSION') {
      try { copyFileSync(path, `${path}.unsupported-${randomUUID()}`) } catch { /* Keep running with an empty archive. */ }
    }
    return emptyArchive(decayVersion)
  }
}

export function writeArchive(path: string, archive: SourceHealthArchive): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  const rollback = `${path}.${randomUUID()}.rollback`
  try {
    writeFileSync(temporary, JSON.stringify(archive), { mode: 0o600, flag: 'wx', flush: true })
    if (existsSync(path)) copyFileSync(path, `${path}.bak`)
    try {
      renameSync(temporary, path)
    } catch (error) {
      if (!existsSync(path)) throw error
      renameSync(path, rollback)
      try { renameSync(temporary, path) }
      catch (replaceError) {
        renameSync(rollback, path)
        throw replaceError
      }
    }
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary)
    if (existsSync(rollback)) unlinkSync(rollback)
  }
}
