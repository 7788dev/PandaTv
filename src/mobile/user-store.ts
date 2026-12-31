import type { UserState } from '../contract/types'
import { extra } from '../copy.extra'
import type { PandaBridge } from '../shared/api'
import { initialUserState, parseUserState, reduceUser, savedListing, snapshotUser as snapshot } from '../shared/user-state'
import { storageRead, storageWrite } from './native-bridge'

const primaryKey = 'user-state'
const backupKey = 'user-state-backup'

export function mobileUserStore() {
  let saved: string | null
  let state: UserState | undefined
  let corrupt: string | null | undefined
  let archiveId = 0
  let queue: Promise<unknown> = Promise.resolve()
  const listeners = new Set<(state: UserState) => void>()

  function run<T>(action: () => Promise<T>): Promise<T> {
    const result = queue.then(action)
    queue = result.catch(() => {})
    return result
  }

  async function load(): Promise<UserState> {
    if (state) return state
    corrupt = undefined
    try {
      saved = await storageRead(primaryKey)
      // A missing primary with a surviving backup must enter explicit recovery.
      if (saved === null && await storageRead(backupKey) !== null) {
        corrupt = null
        throw new Error(extra.stateCorrupt)
      }
    } catch { throw new Error(extra.stateCorrupt) }
    try { return state = saved === null ? initialUserState() : parseUserState(saved) }
    catch {
      corrupt = saved
      throw new Error(extra.stateCorrupt)
    }
  }

  async function backup(): Promise<UserState | undefined> {
    try {
      const value = await storageRead(backupKey)
      return value === null ? undefined : parseUserState(value)
    } catch { return undefined }
  }

  async function persist(next: UserState, beforeWrite: (encoded: string) => Promise<void>): Promise<UserState> {
    const encoded = JSON.stringify(next)
    try { await beforeWrite(encoded) }
    catch { throw new Error(extra.saveError) }
    try {
      await storageWrite(primaryKey, encoded)
    } catch {
      // The native rename may have succeeded before the WebView lost its reply.
      // Read once inside the queue. Replaying a favorite toggle would undo it.
      let current: string | null
      try { current = await storageRead(primaryKey) }
      catch {
        state = undefined
        throw new Error(extra.saveError)
      }
      if (current !== encoded) {
        if (current !== saved) state = undefined
        throw new Error(extra.saveError)
      }
    }
    saved = encoded
    corrupt = undefined
    state = next
    for (const listener of listeners) {
      try { listener(snapshot(next)) }
      catch { console.error('User state subscriber failed') }
    }
    return snapshot(next)
  }

  const user: PandaBridge['user'] = {
    get: () => run(async () => snapshot(await load())),
    dispatch: action => run(async () => {
      const next = reduceUser(await load(), action)
      if (state === next) return snapshot(next)
      return persist(next, encoded => storageWrite(backupKey, saved ?? encoded))
    }),
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    recovery: () => run(async () => ({ needed: corrupt !== undefined, canRestore: corrupt !== undefined && !!await backup(), canExport: false })),
    recover: restore => run(async () => {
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
  const listing = (id: string) => run(async () => {
    const value = savedListing(await load(), id)
    return value && { ...value }
  })
  return { user, listing }
}
