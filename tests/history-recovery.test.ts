import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { UserStore } from '../src/main/state'
import { DoubanDataSource } from '../src/main/data/douban'
import { sha256Hex } from '../src/shared/hash'
import { initialUserState, reduceUser, restoreFavoriteListings } from '../src/shared/user-state'


it('requires explicit recovery when only the previous desktop commit survives', () => {
  const dir = mkdtempSync(join(tmpdir(), 'panda-missing-'))
  const path = join(dir, 'user.json')
  try {
    const saved = { ...initialUserState(), favorites: ['db-7'] }
    writeFileSync(path + '.bak', JSON.stringify(saved))
    expect(() => new UserStore(path)).toThrow('STATE_CORRUPT')
    expect(UserStore.recovery(path)).toEqual({ needed: true, canRestore: true })
    const exported = JSON.parse(UserStore.recoveryExport(path))
    expect(JSON.parse(Buffer.from(exported.backup, 'base64').toString())).toEqual(saved)
    expect(UserStore.recover(path, true).get()).toEqual(saved)
    expect(new UserStore(path).get()).toEqual(saved)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('preserves stable time ordering, input snapshots and the history limit during repeated saves', () => {
  let state = initialUserState()
  state.history = Array.from({ length: 10000 }, (_, i) => ({
    id: 'db-' + i, episode: 1, position: 1, duration: 90, at: 10000 - i,
  }))
  for (const [id, at] of [['db-1', 10001], ['db-4321', 8500], ['db-12345', 8500], ['db-12346', 0]] as const) {
    const entry = { id, episode: 1, position: 4, duration: 90, at }
    const expected = [entry, ...state.history.filter(row => row.id !== id)].sort((a, b) => b.at - a.at).slice(0, 10000)
    Object.freeze(state.history)
    const next = reduceUser(state, { type: 'history:record', entry })
    expect(next.history).toEqual(expected)
    if (!at) expect(next).toBe(state)
    state = next
  }
})

it('keeps the last distinct backup when repeating a search, settings or removal', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'panda-backup-'))
  const path = join(dir, 'user.json')
  try {
    const store = new UserStore(path)
    const patch = { muted: true, danmuBlockWords: ['提示'] }
    const before = await store.dispatch({ type: 'settings', patch })
    const current = await store.dispatch({ type: 'search:add', query: '电影' })
    const backup = () => JSON.parse(readFileSync(path + '.bak', 'utf8'))
    expect(backup()).toEqual(before)
    await store.dispatch({ type: 'search:add', query: ' 电影 ' })
    await store.dispatch({ type: 'settings', patch: { ...patch, danmuBlockWords: [' 提示 '] } })
    await store.dispatch({ type: 'favorite:remove', id: 'db-42' })
    await store.dispatch({ type: 'history:remove', id: 'db-42' })
    await store.dispatch({ type: 'history:clear' })
    expect(backup()).toEqual(before)
    expect(new UserStore(path).get()).toEqual(current)
    await store.dispatch({ type: 'search:clear' })
    await store.dispatch({ type: 'search:clear' })
    expect(backup()).toEqual(current)
    await store.dispatch({ type: 'settings', patch: { danmuBlockWords: ['新词'] } })
    expect(new UserStore(path).get().settings.danmuBlockWords).toEqual(['新词'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('bounds legacy favorite lookups and still restores readable titles when a cache entry fails', async () => {
  const state = initialUserState()
  const titles = Array.from({ length: 160 }, (_, i) => '旧收藏' + i)
  state.favorites = titles.map(title => 'vod-' + sha256Hex(title + '\n2026').slice(0, 24))
  const dispatch = vi.fn(async () => state)
  let active = 0, peak = 0
  await restoreFavoriteListings({ get: () => state, dispatch }, async id => {
    peak = Math.max(++active, peak)
    await Promise.resolve()
    active--
    if (id === state.favorites[2]) throw new Error('cache unavailable')
    return { title: titles[state.favorites.indexOf(id)], year: 2026 }
  })
  expect(peak).toBeLessThanOrEqual(32)
  expect(dispatch).toHaveBeenCalledOnce()
  expect(dispatch).toHaveBeenCalledWith({ type: 'favorite:restore', listings: Object.fromEntries(
    state.favorites.flatMap((id, i) => i === 2 ? [] : [[id, { title: titles[i], year: 2026 }]]),
  ) })
})

it('reopens local favorites without a cache or viewing history and forgets removed listings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'panda-favorites-'))
  const path = join(dir, 'user.json')
  const catalogue = { title: '请记住我的名字', year: 2026 }
  const id = 'vod-' + sha256Hex(catalogue.title + '\n2026').slice(0, 24)
  try {
    const store = new UserStore(path)
    await store.dispatch({ type: 'favorite', id, catalogue })
    await store.dispatch({ type: 'history:clear' })
    const reopened = new UserStore(path)
    const data = new DoubanDataSource({ imageUrl: url => url, historyListing: key => reopened.listing(key) })
    const copy = reopened.listing(id)!
    copy.title = 'changed'
    expect(reopened.listing(id)).toEqual(catalogue)
    expect(await data.byIds(reopened.get().favorites)).toMatchObject([{ id, ...catalogue }])
    await reopened.dispatch({ type: 'favorite:remove', id })
    expect(new UserStore(path).get().favoriteListings).toEqual({})

    await reopened.dispatch({ type: 'favorite', id })
    await restoreFavoriteListings(reopened, async () => ({ ...catalogue, poster: 'discard' }))
    expect(new UserStore(path).get().favoriteListings).toEqual({ [id]: catalogue })
    await reopened.dispatch({ type: 'favorite', id })
    await reopened.dispatch({ type: 'favorite:restore', listings: { [id]: catalogue } })
    expect(reopened.get().favoriteListings).toEqual({})
    await reopened.dispatch({ type: 'favorite', id })
    await reopened.dispatch({ type: 'history:restore', entry: { id, catalogue, episode: 1, position: 2, duration: 30, at: 100 } })
    await reopened.dispatch({ type: 'history:clear' })
    expect(new UserStore(path).get().favoriteListings).toEqual({ [id]: catalogue })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('preserves previously committed history in both snapshots when the clock moves backwards', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'panda-history-'))
  const path = join(dir, 'user.json')
  const now = Date.now(), future = now + 2 * 3600_000
  const clock = vi.spyOn(Date, 'now').mockReturnValue(future)
  const entry = { id: 'db-42', episode: 2, episodeKey: 'a'.repeat(64), position: 45, duration: 180, at: future }
  try {
    await new UserStore(path).dispatch({ type: 'history:record', entry })
    clock.mockReturnValue(now)
    const reopened = new UserStore(path)
    expect(reopened.get().history).toEqual([entry])
    await expect(reopened.dispatch({ type: 'history:record', entry })).rejects.toThrow('INVALID_INPUT')
    await reopened.dispatch({ type: 'favorite', id: 'db-1' })
    expect(new UserStore(path).get().history).toEqual([entry])
    expect(JSON.parse(readFileSync(path + '.bak', 'utf8')).history).toEqual([entry])
    await reopened.dispatch({ type: 'history:remove', id: entry.id })
    expect((await reopened.dispatch({ type: 'history:restore', entry })).history).toEqual([entry])
    const next = { ...entry, at: now, episode: 3, position: 12 }
    await reopened.dispatch({ type: 'history:record', entry: next })
    expect(new UserStore(path).get().history).toEqual([next])
  } finally { clock.mockRestore(); rmSync(dir, { recursive: true, force: true }) }
})

it('keeps the same progress winner and catalogue when a stale save joins a pending desktop write', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'panda-history-'))
  const path = join(dir, 'user.json')
  try {
    const store = new UserStore(path)
    const catalogue = { title: '请记住我的名字', year: 2026 }
    const id = 'vod-' + sha256Hex(catalogue.title + '\n2026').slice(0, 24)
    const entry = { id, episode: 4, position: 17, duration: 30, at: Date.now() }
    const pending = store.dispatch({ type: 'history:record', entry })
    const stale = store.dispatch({ type: 'history:record', entry: { ...entry, position: 0, catalogue } })
    await store.flush()
    await Promise.all([pending, stale])
    expect(new UserStore(path).get().history).toEqual([{ ...entry, catalogue }])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it('merges adjacent progress writes and keeps the committed backup across ordered changes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'panda-history-'))
  const path = join(dir, 'user.json')
  try {
    const store = new UserStore(path)
    await store.dispatch({ type: 'favorite', id: 'db-1' })
    const entry = { id: 'db-42', episode: 2, position: 5, duration: 180, at: Date.now() }
    const first = store.dispatch({ type: 'history:record', entry })
    const second = store.dispatch({ type: 'history:record', entry: { ...entry, position: 8 } })
    await store.flush()
    expect((await first).history[0]?.position).toBe(8)
    expect((await second).history[0]?.position).toBe(8)
    expect(JSON.parse(readFileSync(path + '.bak', 'utf8')).history).toEqual([])
    await store.dispatch({ type: 'favorite:remove', id: 'db-1' })
    expect(new UserStore(path).get()).toMatchObject({ favorites: [], history: [{ position: 8 }] })
    expect(JSON.parse(readFileSync(path + '.bak', 'utf8')).favorites).toEqual(['db-1'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
