import {
  DANMU_AREAS,
  DANMU_COLOR_MODES,
  DANMU_MAX_BLOCK_WORD_LENGTH,
  DANMU_MAX_BLOCK_WORDS,
  DANMU_SPEEDS,
  DEFAULT_SETTINGS,
  FULLSCREEN_CLOCK_MODES,
  QUALITIES,
  SPEEDS,
} from '../contract/constants'
import type { CatalogueIdentity, HistoryEntry, Settings, UserState } from '../contract/types'
import type { StateAction } from './api'
import { catalogueIdentity } from './playback-rules'

const idPattern = /^(?:db-\d{1,16}|vod-[a-f0-9]{24})$/

export function validId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !idPattern.test(value)) throw new Error('INVALID_INPUT')
}

const finite = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max

export function latestHistoryTime() { return Date.now() + 60_000 }

export function validateHistory(value: unknown, maxTime = latestHistoryTime()): HistoryEntry {
  if (!value || typeof value !== 'object') throw new Error('INVALID_INPUT')
  const e = value as HistoryEntry
  validId(e.id)
  if (
    !Number.isInteger(e.episode) ||
    !finite(e.episode, 1, 100000) ||
    !finite(e.duration, 0, 604800) ||
    !finite(e.position, 0, e.duration) ||
    !finite(e.at, 0, maxTime)
  ) {
    throw new Error('INVALID_INPUT')
  }
  if (e.episodeKey !== undefined && (typeof e.episodeKey !== 'string' || !/^[a-f0-9]{64}$/.test(e.episodeKey))) {
    throw new Error('INVALID_INPUT')
  }
  const catalogue = catalogueIdentity(e.id, e.catalogue)
  return {
    ...(catalogue && { catalogue }),
    id: e.id,
    episode: e.episode,
    position: e.position,
    duration: e.duration,
    at: e.at,
    ...(e.episodeKey ? { episodeKey: e.episodeKey } : {}),
  }
}

function normalizeBlockWordsPatch(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > DANMU_MAX_BLOCK_WORDS) return null
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') return null
    const word = item.trim()
    if (!word || word.length > DANMU_MAX_BLOCK_WORD_LENGTH) return null
    const key = word.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(word)
  }
  return out
}

function settingsPatch(value: unknown): Partial<Settings> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_INPUT')
  const result: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(value)) {
    if (key === 'danmuBlockWords') {
      const normalized = normalizeBlockWordsPatch(field)
      if (!normalized) throw new Error('INVALID_INPUT')
      result[key] = normalized
      continue
    }
    if (key === 'fullscreenClock') {
      const mode = FULLSCREEN_CLOCK_MODES.find(mode => mode === field)
      if (!mode) throw new Error('INVALID_INPUT')
      result.fullscreenClock = mode
      continue
    }
    const valid = ['autoNext', 'skipIntro', 'muted', 'danmuEnabled', 'lanHistory'].includes(key)
      ? typeof field === 'boolean'
      : key === 'volume'
        ? finite(field, 0, 1)
        : key === 'danmuOpacity'
          ? finite(field, 0.2, 1)
          : key === 'danmuFontSize'
            ? finite(field, 14, 36) && Number.isInteger(field)
            : key === 'danmuArea'
              ? (DANMU_AREAS as readonly number[]).includes(field as number)
              : key === 'danmuSpeed'
                ? (DANMU_SPEEDS as readonly number[]).includes(field as number)
                : key === 'danmuColorMode'
                  ? (DANMU_COLOR_MODES as readonly string[]).includes(field as string)
                  : key === 'speed'
                    ? SPEEDS.includes(field as Settings['speed'])
                    : key === 'quality'
                      ? QUALITIES.includes(field as Settings['quality'])
                      : false
    if (!valid) throw new Error('INVALID_INPUT')
    result[key] = field
  }
  return result
}

function loadSettings(value: unknown): Partial<Settings> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: Partial<Settings> = {}
  for (const [key, field] of Object.entries(value)) {
    try {
      Object.assign(result, settingsPatch({ [key]: field }))
    } catch {
      /* Unknown or invalid values keep the default. */
    }
  }
  return result
}

export function initialUserState(): UserState {
  return { favorites: [], favoriteListings: {}, history: [], searches: [], settings: { ...DEFAULT_SETTINGS } }
}

// State is validated when read or reduced. Copy the mutable fields for each caller.
export function userSnapshot(state: UserState): UserState {
  const favoriteListings: UserState['favoriteListings'] = {}
  for (const id of Object.keys(state.favoriteListings)) favoriteListings[id] = { ...state.favoriteListings[id] }
  const settings = { ...state.settings }
  if (settings.danmuBlockWords) settings.danmuBlockWords = settings.danmuBlockWords.slice()
  return {
    favorites: state.favorites.slice(), favoriteListings, settings, searches: state.searches.slice(),
    history: state.history.map(entry => entry.catalogue ? { ...entry, catalogue: { ...entry.catalogue } } : { ...entry }),
  }
}

export function savedListing(state: UserState, id: string) {
  return state.favoriteListings[id] ?? state.history.find(entry => entry.id === id)?.catalogue
}

// Only fill missing metadata for IDs that are still favorites when the write commits.
function withFavoriteListings(state: UserState, lookup: (id: string) => CatalogueIdentity | undefined): UserState {
  let listings = state.favoriteListings
  for (const id of state.favorites) {
    if (listings[id]) continue
    const listing = lookup(id)
    if (!listing) continue
    if (listings === state.favoriteListings) listings = { ...listings }
    listings[id] = listing
  }
  return listings === state.favoriteListings ? state : { ...state, favoriteListings: listings }
}

// Older favorites only kept the ID. Capture cached metadata while it is still available.
export async function restoreFavoriteListings(
  user: { get(): UserState | Promise<UserState>; dispatch(action: StateAction): Promise<UserState> },
  cachedListing: (id: string) => Promise<unknown>,
) {
  const state = await user.get()
  const missing = state.favorites.filter(id => id.startsWith('vod-') && !state.favoriteListings[id])
  if (!missing.length) return
  const listings: Record<string, CatalogueIdentity> = {}
  // Older profiles can contain 10,000 IDs. Bound outstanding reads and give
  // startup rendering a turn even if the cache resolves entirely in memory.
  const batchSize = 32
  let failures = 0
  for (let start = 0; start < missing.length; start += batchSize) {
    if (start && start % 256 === 0) await new Promise(resolve => setTimeout(resolve, 0))
    await Promise.all(missing.slice(start, start + batchSize).map(async id => {
      try {
        const listing = catalogueIdentity(id, await cachedListing(id))
        if (listing) listings[id] = listing
      } catch { failures++ }
    }))
  }
  if (failures) console.info('[metadata] Could not read cached favorites:', failures)
  if (Object.keys(listings).length) await user.dispatch({ type: 'favorite:restore', listings })
}

export function parseUserState(text: string): UserState {
  const saved = JSON.parse(text) as UserState
  if (!saved || !Array.isArray(saved.favorites) || !Array.isArray(saved.history) || !Array.isArray(saved.searches)) {
    throw new Error('STATE_CORRUPT')
  }
  // An invalid legacy row must not make other favorites and progress unreadable.
  const favorites = saved.favorites.filter(id => typeof id === 'string' && idPattern.test(id))
  const latest = new Map<string, HistoryEntry>()
  for (const raw of saved.history) {
    try {
      const entry = validateHistory(raw, Number.MAX_SAFE_INTEGER)
      latest.set(entry.id, mergeProgress(latest.get(entry.id), entry, 'sync'))
    } catch { /* Keep the other playable records. */ }
  }
  const history = [...latest.values()].sort((a, b) => b.at - a.at).slice(0, 10000)
  const searches = saved.searches.filter(q => typeof q === 'string' && q.length <= 200).map(q => q.trim()).filter(Boolean)
  const settings = loadSettings(saved.settings)
  return withFavoriteListings({
    favorites: [...new Set(favorites)].slice(0, 10000),
    favoriteListings: {},
    history,
    searches: [...new Set(searches)].slice(0, 8),
    settings: { ...DEFAULT_SETTINGS, ...settings },
  }, id => catalogueIdentity(id, saved.favoriteListings?.[id]) ?? latest.get(id)?.catalogue)
}

function matchesHistory(history: HistoryEntry[], expected: readonly HistoryEntry[]) {
  return history.length === expected.length && history.every((entry, index) => {
    const other = expected[index]
    return entry.id === other?.id && entry.at === other.at && entry.episode === other.episode &&
      entry.episodeKey === other.episodeKey && entry.position === other.position && entry.duration === other.duration &&
      entry.catalogue?.title === other.catalogue?.title && entry.catalogue?.year === other.catalogue?.year &&
      entry.catalogue?.catalogueFallback === other.catalogue?.catalogueFallback &&
      entry.catalogue?.hideFromRecommendations === other.catalogue?.hideFromRecommendations
  })
}

export function reduceUser(state: UserState, action: StateAction): UserState {
  if (!action || typeof action !== 'object') throw new Error('INVALID_INPUT')
  switch (action.type) {
    case 'favorite':
    case 'favorite:undo':
    case 'favorite:remove': {
      validId(action.id)
      const exists = state.favorites.includes(action.id)
      let insertion = 0
      if (action.type === 'favorite:undo') {
        if (!Number.isInteger(action.index) || action.index < 0 || action.index >= 10000) throw new Error('INVALID_INPUT')
        if (action.nextId !== undefined) validId(action.nextId)
        if (action.previousId !== undefined) validId(action.previousId)
        if (exists || state.favorites.length >= 10000) return state
        // Other removals may have shifted the saved index before this undo was applied.
        insertion = action.nextId ? state.favorites.indexOf(action.nextId) : -1
        if (insertion < 0) {
          const previous = action.previousId ? state.favorites.indexOf(action.previousId) : -1
          insertion = previous < 0 ? action.index : previous + 1
        }
      }
      if (action.type === 'favorite:remove' && !exists && !state.favoriteListings[action.id]) return state
      const favoriteListings = { ...state.favoriteListings }
      if (action.type === 'favorite:remove' || exists) {
        delete favoriteListings[action.id]
        return { ...state, favorites: state.favorites.filter(id => id !== action.id), favoriteListings }
      }
      const favorites = [...state.favorites]
      favorites.splice(insertion, 0, action.id)
      if (favorites.length > 10000) delete favoriteListings[favorites.pop()!]
      const listing = catalogueIdentity(action.id, action.catalogue) ?? savedListing(state, action.id)
      if (listing) favoriteListings[action.id] = listing
      return { ...state, favorites, favoriteListings }
    }
    case 'favorite:restore':
      return withFavoriteListings(state, id => catalogueIdentity(id, action.listings?.[id]))
    case 'history:record':
    case 'history:restore': {
      const restore = action.type === 'history:restore'
      const incoming = validateHistory(action.entry, restore ? Number.MAX_SAFE_INTEGER : undefined)
      const old = state.history.find(h => h.id === incoming.id)
      const entry = mergeProgress(old, incoming, restore ? 'restore' : 'record')
      if (entry === old) return state
      const next = {
        ...state,
        history: [entry, ...state.history.filter(h => h.id !== entry.id)]
          .sort((a, b) => b.at - a.at)
          .slice(0, 10000),
      }
      if (entry.catalogue && !state.favoriteListings[entry.id] && state.favorites.includes(entry.id)) {
        next.favoriteListings = { ...state.favoriteListings, [entry.id]: entry.catalogue }
      }
      return next
    }
    case 'history:remove': {
      validId(action.id)
      const history = state.history.filter(h => h.id !== action.id)
      return history.length === state.history.length ? state : { ...state, history }
    }
    case 'history:clear':
      // A LAN merge can commit while the confirmation is open or the clear is queued.
      if (action.expected !== undefined) {
        if (!Array.isArray(action.expected)) throw new Error('INVALID_INPUT')
        if (!matchesHistory(state.history, action.expected)) return state
      }
      return state.history.length ? { ...state, history: [] } : state
    case 'history:merge': {
      if (!state.settings.lanHistory || !Array.isArray(action.entries) || action.entries.length > 10000) throw new Error('INVALID_INPUT')
      const byId = new Map(state.history.map(entry => [entry.id, entry]))
      const latest = latestHistoryTime()
      let changed = false
      for (const raw of action.entries) {
        const entry = validateHistory(raw, latest)
        if (!Number.isSafeInteger(entry.at)) throw new Error('INVALID_INPUT')
        const old = byId.get(entry.id)
        const merged = mergeProgress(old, entry, 'sync')
        if (merged !== old) {
          byId.set(entry.id, merged)
          changed = true
        }
      }
      if (!changed) return state
      const history = [...byId.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1)).slice(0, 10000)
      return withFavoriteListings({ ...state, history }, id => byId.get(id)?.catalogue)
    }
    case 'search:add': {
      if (typeof action.query !== 'string' || action.query.length > 200) throw new Error('INVALID_INPUT')
      const query = action.query.trim()
      if (!query || state.searches[0] === query) return state
      return { ...state, searches: [query, ...state.searches.filter(q => q !== query)].slice(0, 8) }
    }
    case 'search:clear': {
      const expected = action.expected
      if (expected !== undefined) {
        if (!Array.isArray(expected)) throw new Error('INVALID_INPUT')
        if (state.searches.length !== expected.length || state.searches.some((query, index) => query !== expected[index])) return state
      }
      return state.searches.length ? { ...state, searches: [] } : state
    }
    case 'settings': {
      const patch = settingsPatch(action.patch)
      // Returning the same state skips disk writes and preserves the previous backup.
      const changed = (Object.keys(patch) as (keyof Settings)[]).some(key => {
        const previous = state.settings[key], next = patch[key]
        if (Array.isArray(previous) && Array.isArray(next)) {
          return previous.length !== next.length || previous.some((word, i) => word !== next[i])
        }
        return previous !== next
      })
      return changed ? { ...state, settings: { ...state.settings, ...patch } } : state
    }
    default:
      throw new Error('INVALID_INPUT')
  }
}

// Local saves and LAN merges use the same tie-breaks. Older rows can still supply a missing title.
export function mergeProgress(old: HistoryEntry | undefined, incoming: HistoryEntry, mode: 'record' | 'restore' | 'sync' = 'record') {
  if (!old) return incoming
  // Only actual local playback can supersede a save from before a clock rollback.
  const replace = mode === 'restore' || (mode === 'record' && old.at > latestHistoryTime())
  const winner = replace || compareProgress(incoming, old) > 0 ? incoming : old
  const catalogue = old.catalogue ?? incoming.catalogue
  return winner.catalogue || !catalogue ? winner : { ...winner, catalogue }
}

function compareProgress(a: HistoryEntry, b: HistoryEntry) {
  return a.at - b.at || a.episode - b.episode || a.position - b.position || a.duration - b.duration ||
    ((a.episodeKey ?? '') > (b.episodeKey ?? '') ? 1 : 0)
}
