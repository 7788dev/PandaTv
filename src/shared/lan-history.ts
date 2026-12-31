import type { HistoryEntry, UserState } from '../contract/types'
import type { StateAction } from './api'
import { catalogueIdentity } from './playback-rules'
import { latestHistoryTime, readCachedListings } from './user-state'

export type SyncResult = { synced: number; failed: number }
export type HistoryExchange = (incoming?: string) => Promise<string>
export const HISTORY_MAX_BYTES = 3 * 1024 * 1024
const utf8 = new TextEncoder()

function encodeHistory(rows: HistoryEntry[], known: Set<string>) {
  // Reserve all progress first. Valid IDs, episode keys and numbers are ASCII.
  const encoded = rows.map(({ catalogue, displayTitle, ...progress }) => JSON.stringify(progress))
  let remaining = HISTORY_MAX_BYTES - 2 - Math.max(0, rows.length - 1)
  for (const row of encoded) remaining -= row.length
  if (remaining < 0) throw new Error('SYNC_SIZE')
  // Newest first within each group. Echo titles the peer supplied only with spare room.
  for (const echo of [false, true]) {
    for (const [i, row] of rows.entries()) {
      if ((!row.catalogue && !row.displayTitle) || known.has(row.id) !== echo) continue
      const full = JSON.stringify(row)
      const cost = utf8.encode(full).byteLength - encoded[i].length
      if (cost <= remaining) {
        encoded[i] = full
        remaining -= cost
      }
    }
  }
  return '[' + encoded.join(',') + ']'
}

// Never serialize the user store, media URLs, credentials or playback settings to a peer.
// Returning a snapshot only after dispatch has committed makes the response an acknowledgement.
export function historyExchange(
  get: () => Promise<UserState> | UserState,
  dispatch: (action: StateAction) => Promise<UserState>,
  cachedListing?: (id: string) => Promise<unknown>,
): HistoryExchange {
  return async incoming => {
    let snapshot: UserState
    const known = new Set<string>()
    if (incoming === undefined) snapshot = await get()
    else {
      if (!incoming || incoming.length > HISTORY_MAX_BYTES || utf8.encode(incoming).byteLength > HISTORY_MAX_BYTES) {
        throw new Error('INVALID_INPUT')
      }
      const entries: unknown = JSON.parse(incoming)
      if (!Array.isArray(entries)) throw new Error('INVALID_INPUT')
      snapshot = await dispatch({ type: 'history:merge', entries })
      for (const entry of entries) if (entry.catalogue || entry.displayTitle) known.add(entry.id)
    }
    if (!snapshot.settings.lanHistory) throw new Error('SYNC_DISABLED')
    // Clock rollback and legacy fractional timestamps are valid on disk only.
    const latest = latestHistoryTime()
    const rows = snapshot.history
      .filter(({ at, ignored }) => !ignored && Number.isSafeInteger(at) && at >= 0 && at <= latest)
      .map(({ id, episode, episodeKey, duration, position, at, catalogue, displayTitle }) =>
        ({ id, episode, episodeKey, duration, position, at, displayTitle,
          catalogue: catalogueIdentity(id, catalogue) ?? catalogueIdentity(id, snapshot.favoriteListings[id]) }))
    // Older histories may still have their title and year only in the local metadata cache.
    if (cachedListing) {
      const missing = rows.filter(row => row.id.startsWith('vod-') && !row.catalogue)
      const listings = await readCachedListings(missing.map(row => row.id), cachedListing)
      for (const row of missing) row.catalogue = listings[row.id]
    }
    return encodeHistory(rows, known)
  }
}
