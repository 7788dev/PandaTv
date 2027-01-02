import type { UserState } from '../contract/types'
import { extra } from '../copy.extra'
import type { PandaBridge } from '../shared/api'
import { initialUserState, parseUserState, reduceUser, savedListing, userSnapshot } from '../shared/user-state'
import { storageRead, storageWrite } from './native-bridge'

const primaryKey = 'user-state'
const backupKey = 'user-state-backup'

export function mobileUserStore() {
  let saved: string | null
  let state: UserState | undefined
  // null means the primary is missing but there is a backup to protect.
  let corrupt: string | null | undefined
  let archiveId = 0
  let queue: Promise<unknown> = Promise.resolve()
  let reading: Promise<UserState> | undefined
  let loadAttempted = false
  const listeners = new Set<(state: UserState) => void>()

  function run<T>(action: () => Promise<T>): Promise<T> {
    const result = queue.then(action)
    queue = result.catch(() => {})
    return result
  }

  function publish(next: UserState) {
    for (const listener of listeners) {
      try { listener(userSnapshot(next)) }
      catch { console.error('User state subscriber failed') }
    }
  }

  async function load(): Promise<UserState> {
    if (state) return state
    const retry = loadAttempted
    loadAttempted = true
    corrupt = undefined
    try {
      saved = await storageRead(primaryKey)
      if (saved === null && await storageRead(backupKey) === null) state = initialUserState()
    } catch { throw new Error(extra.stateCorrupt) }
    if (saved !== null) {
      try { state = parseUserState(saved) } catch { /* Offer explicit recovery below. */ }
    }
    if (!state) {
      corrupt = saved
      throw new Error(extra.stateCorrupt)
    }
    if (retry) publish(state)
    return state
  }

  // Startup, LAN sync and favorite migration request the same snapshot. A queued
  // mutation is a barrier even when the previous read has not completed.
  function read() {
    if (reading) return reading
    const request = run(load).finally(() => { if (reading === request) reading = undefined })
    reading = request
    return request
  }

  function write(action: () => Promise<UserState>) {
    reading = undefined
    return run(action)
  }

  async function backup(): Promise<UserState | undefined> {
    try {
      const value = await storageRead(backupKey)
      return value === null ? undefined : parseUserState(value)
    } catch { return undefined }
  }

  async function persist(next: UserState, beforeWrite: (encoded: string) => Promise<void>): Promise<UserState> {
    const encoded = JSON.stringify(next)
    try { await beforeWrite(encoded) } catch { throw new Error(extra.saveError) }
    try { await storageWrite(primaryKey, encoded) }
    catch {
      // A dropped acknowledgement can follow an atomic replacement. Resolve
      // that ambiguity before the next queued action can overwrite the file.
      const actual = await storageRead(primaryKey).catch(() => undefined)
      if (actual !== encoded) {
        if (actual !== saved) state = undefined
        throw new Error(extra.saveError)
      }
    }
    saved = encoded
    corrupt = undefined
    state = next
    publish(next)
    return userSnapshot(next)
  }

  const user: PandaBridge['user'] = {
    get: () => read().then(userSnapshot),
    dispatch: action => write(async () => {
      const next = reduceUser(await load(), action)
      if (state === next) return userSnapshot(next)
      return persist(next, encoded => storageWrite(backupKey, saved ?? encoded))
    }),
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    recovery: () => run(async () => ({ needed: corrupt !== undefined, canRestore: corrupt !== undefined && !!await backup(), canExport: false })),
    recover: restore => write(async () => {
      const original = corrupt
      if (original === undefined) throw new Error(extra.stateCorrupt)
      const next = restore ? await backup() : initialUserState()
      if (!next) throw new Error(extra.stateCorrupt)
      return persist(next, async () => {
        if (original !== null) await storageWrite(`user-state-corrupt-${Date.now()}-${++archiveId}`, original)
      })
    }),
    exportRecovery: async () => ({ status: 'cancelled' }),
  }
  const listing = async (id: string) => {
    const value = savedListing(await read(), id)
    return value && { ...value }
  }
  return { user, listing }
}
