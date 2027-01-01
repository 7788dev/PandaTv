import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { UserState } from '../contract/types'
import type { StateAction, StateRecovery } from '../shared/api'
import { initialUserState, mergeProgress, parseUserState as parseState, reduceUser, savedListing, userSnapshot, validateHistory, validId } from '../shared/user-state'

export { initialUserState, reduceUser, validateHistory, validId }

export function atomicWrite(path: string, bytes: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, bytes, { mode: 0o600, flag: 'wx', flush: true })
    renameSync(temporary, path)
  } finally { if (existsSync(temporary)) unlinkSync(temporary) }
}

export async function atomicWriteAsync(path: string, bytes: string | Buffer) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx', flush: true })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}

interface PendingWrite {
  action: StateAction
  callers: { resolve(state: UserState): void; reject(error: unknown): void }[]
}

function readSnapshot(path: string) {
  try { return readFileSync(path) }
  catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new Error('STATE_CORRUPT', { cause })
  }
}

function recoveryFiles(path: string) {
  const original = readSnapshot(path)
  const backup = readSnapshot(`${path}.bak`)
  let needed = !original && !!backup
  if (original) {
    try { parseState(original.toString('utf8')) } catch { needed = true }
  }
  let restored: UserState | undefined
  if (backup) {
    try { restored = parseState(backup.toString('utf8')) } catch { /* Keep damaged bytes available for export. */ }
  }
  return { original, backup, needed, restored }
}

export class UserStore {
  onCommitted?: (state: UserState) => void
  private state = initialUserState()
  private persisted: boolean
  private readonly pending: PendingWrite[] = []
  private writer?: Promise<void>
  private progressTimer?: ReturnType<typeof setTimeout>

  constructor(private readonly path: string) {
    const original = readSnapshot(path)
    this.persisted = !!original
    if (!original) {
      // A first save writes the backup before the primary. Never rotate away the only copy.
      if (readSnapshot(`${path}.bak`)) throw new Error('STATE_CORRUPT')
      return
    }
    try { this.state = parseState(original.toString('utf8')) }
    catch (cause) { throw new Error('STATE_CORRUPT', { cause }) }
  }
  static recovery(path: string): StateRecovery {
    const { needed, restored } = recoveryFiles(path)
    return { needed, canRestore: !!restored }
  }
  static recover(path: string, restoreBackup: boolean): UserStore {
    const { original, backup, needed, restored } = recoveryFiles(path)
    if (!needed) throw new Error('INVALID_INPUT')
    const next = restoreBackup ? restored : initialUserState()
    if (!next) throw new Error('STATE_CORRUPT')
    try {
      // Retain the exact original bytes before an explicit restore or reset.
      if (original) atomicWrite(`${path}.corrupt-${randomUUID()}`, original)
      if (backup) atomicWrite(`${path}.bak.recovery-${randomUUID()}`, backup)
      atomicWrite(path, JSON.stringify(next))
    } catch (cause) { throw new Error('STATE_WRITE_FAILED', { cause }) }
    return new UserStore(path)
  }
  static recoveryExport(path: string): string {
    const { original, backup, needed } = recoveryFiles(path)
    if (!needed) throw new Error('INVALID_INPUT')
    return JSON.stringify({
      format: 'panda-state-recovery-v1', at: new Date().toISOString(),
      original: original?.toString('base64'), backup: backup?.toString('base64'),
    }, null, 2)
  }
  get(): UserState { return userSnapshot(this.state) }
  listing(id: string) {
    const value = savedListing(this.state, id)
    return value && { ...value }
  }

  async dispatch(action: StateAction): Promise<UserState> {
    if (action?.type === 'history:record') action = { ...action, entry: validateHistory(action.entry) }
    return new Promise((resolve, reject) => {
      const tail = this.pending.at(-1)
      // Adjacent updates for the same work have one final history entry.
      if (action?.type === 'history:record' && tail?.action.type === 'history:record' &&
          action.entry.id === tail.action.entry.id && action.entry.episode === tail.action.entry.episode &&
          action.entry.episodeKey === tail.action.entry.episodeKey) {
        tail.action = { type: 'history:record', entry: mergeProgress(tail.action.entry, action.entry) }
        tail.callers.push({ resolve, reject })
      } else this.pending.push({ action, callers: [{ resolve, reject }] })
      if (action?.type !== 'history:record') void this.flush()
      else if (!this.writer) this.progressTimer ??= setTimeout(() => void this.flush(), 150)
    })
  }

  async flush(): Promise<void> {
    clearTimeout(this.progressTimer)
    this.progressTimer = undefined
    while (this.writer || this.pending.length) {
      this.writer ??= this.writePending().finally(() => { this.writer = undefined })
      await this.writer
    }
  }

  private async writePending() {
    for (let write = this.pending.shift(); write; write = this.pending.shift()) {
      try {
        const next = reduceUser(this.state, write.action)
        if (next === this.state) {
          for (const caller of write.callers) caller.resolve(this.get())
          continue
        }
        try {
          const contents = JSON.stringify(next)
          await atomicWriteAsync(`${this.path}.bak`, this.persisted ? JSON.stringify(this.state) : contents)
          await atomicWriteAsync(this.path, contents)
        } catch (cause) { throw new Error('STATE_WRITE_FAILED', { cause }) }
        this.persisted = true
        this.state = next
        // One broadcast per commit, including migrations and LAN changes. A
        // disconnected renderer cannot turn a committed write into a failure.
        try { this.onCommitted?.(this.get()) }
        catch { console.info('[state] Subscriber unavailable') }
        for (const caller of write.callers) caller.resolve(this.get())
      } catch (error) {
        for (const caller of write.callers) caller.reject(error)
      }
    }
  }
}
