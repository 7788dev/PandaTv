import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AlignmentOffsets, emptyOffsetArchive, parseOffsetArchive, type OffsetArchive } from '../../shared/alignment-offsets'
export * from '../../shared/alignment-offsets'

function readOffsets(path: string): OffsetArchive {
  if (!existsSync(path)) return emptyOffsetArchive()
  try {
    return parseOffsetArchive(readFileSync(path, 'utf8'))
  } catch {
    try { copyFileSync(path, `${path}.bak`) } catch { /* Keep running with an empty cache. */ }
    return emptyOffsetArchive()
  }
}

export class OffsetCache extends AlignmentOffsets {
  constructor(private readonly path: string, ttlDays: number, tolerance: number, now: () => number = () => Date.now()) {
    super(ttlDays, tolerance, readOffsets(path), now)
  }

  protected override save(): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      const temporary = `${this.path}.${randomUUID()}.tmp`
      try {
        writeFileSync(temporary, JSON.stringify({ ...this.archive, writtenAt: this.now() }), { mode: 0o600, flag: 'wx', flush: true })
        try {
          renameSync(temporary, this.path)
        } catch (error) {
          if (!existsSync(this.path)) throw error
          const rollback = `${this.path}.${randomUUID()}.rollback`
          renameSync(this.path, rollback)
          try { renameSync(temporary, this.path) }
          catch (replaceError) { renameSync(rollback, this.path); throw replaceError }
          unlinkSync(rollback)
        }
      } finally {
        if (existsSync(temporary)) unlinkSync(temporary)
      }
    } catch {
      /* Offset memory is a hint; playback must continue when it cannot be stored. */
    }
  }
}
