import type { UserState } from '../contract/types'
import { extra } from '../copy.extra'
import type { PandaBridge } from '../shared/api'
import { initialUserState, parseUserState, reduceUser, savedListing } from '../shared/user-state'
import { storageRead, storageWrite } from './native-bridge'

const primaryKey = 'user-state'
const backupKey = 'user-state-backup'

// State is validated at the storage boundary and by the reducer. Copy the
// mutable fields without revalidating and sorting the entire library per reader.
function snapshot(state: UserState): UserState {
  const favoriteListings: UserState['favoriteListings'] = {}
  for (const id of Object.keys(state.favoriteListings)) favoriteListings[id] = { ...state.favoriteListings[id] }
  const settings = { ...state.settings }
  if (settings.danmuBlockWords) settings.danmuBlockWords = settings.danmuBlockWords.slice()
  return {
    favorites: state.favorites.slice(), favoriteListings, settings, searches: state.searches.slice(),
    history: state.history.map(entry => entry.catalogue ? { ...entry, catalogue: { ...entry.catalogue } } : { ...entry }),
  }
}

export function mobileUserStore() {
  let saved: string | null
  let state: UserState | undefined
  let corrupt: string | undefined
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
    try { saved = await storageRead(primaryKey) }
    catch { throw new Error(extra.stateCorrupt) }
    corrupt = undefined
    try { return state = saved === null ? initialUserState() : parseUserState(saved) }
    catch {
      corrupt = saved ?? undefined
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
    try {
      await beforeWrite(encoded)
      await storageWrite(primaryKey, encoded)
    } catch { throw new Error(extra.saveError) }
    saved = encoded
    corrupt = undefined
    state = next
    for (const listener of listeners) {
      try { listener(snapshot(next)) }
      catch (error) { console.error('User state subscriber failed', error) }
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
      return persist(next, () => storageWrite(`user-state-corrupt-${Date.now()}-${++archiveId}`, original))
    }),
    exportRecovery: async () => ({ status: 'cancelled' }),
  }
  const listing = (id: string) => run(async () => {
    const value = savedListing(await load(), id)
    return value && { ...value }
  })
  return { user, listing }
}
