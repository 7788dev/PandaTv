import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { UserState } from '../contract/types'
import type { StateAction, StateRecovery } from '../shared/api'
import { initialUserState, parseUserState as parseState, reduceUser, validateHistory, validId } from '../shared/user-state'

export { initialUserState, reduceUser, validateHistory, validId }

export function atomicWrite(path: string, bytes: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, bytes, { mode: 0o600, flag: 'wx', flush: true })
    renameSync(temporary, path)
  } finally { if (existsSync(temporary)) unlinkSync(temporary) }
}
export class UserStore {
  private state = initialUserState()
  constructor(private readonly path: string) {
    if (!existsSync(path)) return
    try { this.state = parseState(readFileSync(path, 'utf8')) }
    catch (cause) { throw new Error('STATE_CORRUPT', { cause }) }
  }
  static recovery(path: string): StateRecovery {
    let needed = false, canRestore = false
    if (existsSync(path)) { try { parseState(readFileSync(path, 'utf8')) } catch { needed = true } }
    try { parseState(readFileSync(`${path}.bak`, 'utf8')); canRestore = true } catch { /* No usable backup. */ }
    return { needed, canRestore }
  }
  static recover(path: string, restoreBackup: boolean): UserStore {
    if (!this.recovery(path).needed) throw new Error('INVALID_INPUT')
    const next = restoreBackup ? parseState(readFileSync(`${path}.bak`, 'utf8')) : initialUserState()
    try {
      // Retain the exact original bytes before an explicit restore or reset.
      atomicWrite(`${path}.corrupt-${randomUUID()}`, readFileSync(path))
      if (existsSync(`${path}.bak`)) atomicWrite(`${path}.bak.recovery-${randomUUID()}`, readFileSync(`${path}.bak`))
      atomicWrite(path, JSON.stringify(next))
    } catch (cause) { throw new Error('STATE_WRITE_FAILED', { cause }) }
    return new UserStore(path)
  }
  static recoveryExport(path: string): string {
    if (!this.recovery(path).needed) throw new Error('INVALID_INPUT')
    return JSON.stringify({ format: 'panda-state-recovery-v1', at: new Date().toISOString(), original: readFileSync(path).toString('base64'), backup: existsSync(`${path}.bak`) ? readFileSync(`${path}.bak`).toString('base64') : undefined }, null, 2)
  }
  get(): UserState { return structuredClone(this.state) }
  dispatch(action: StateAction): UserState {
    const next = reduceUser(this.state, action)
    try {
      atomicWrite(`${this.path}.bak`, JSON.stringify(existsSync(this.path) ? this.state : next))
      atomicWrite(this.path, JSON.stringify(next))
    } catch (cause) { throw new Error('STATE_WRITE_FAILED', { cause }) }
    this.state = next
    return this.get()
  }
}
