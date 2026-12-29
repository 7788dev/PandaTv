import { expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DoubanDataSource } from '../src/main/data/douban'
import { DoubanHttp } from '../src/main/data/http'
import { DataError } from '../src/main/data/errors'
import { normalize, requiredArray, row } from '../src/main/data/normalize'
import { MetadataStore } from '../src/main/data/store'

const actor = { id: '21', title: '林小雪', type: 'celebrity', url: 'https://movie.douban.com/celebrity/21/' }
const films = ['1', '2', '3'].map(id => ({ roles: ['演员'], work: { id, title: '作品' + id, type: 'movie' } }))
const source = (fetch: typeof globalThis.fetch) => new DoubanDataSource({
  imageUrl: url => 'image:' + url, fetch, onWarning: () => {}, partialWaitMs: 0,
})

it('reports transient gaps on later search pages, refreshing only the missing page on retry', async () => {
  const starts: number[] = []
  const data = source(async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/subject_suggest')) return Response.json([])
    const start = Number(url.searchParams.get('start'))
    starts.push(start)
    const gap = start === 50 && starts.filter(value => value === start).length === 1
    return Response.json({ total: 101, items: gap ? [] : [films[start / 50].work] })
  })
  const first = await data.searchResults('作品')
  expect(first.items.map(item => item.id)).toEqual(['db-1', 'db-3'])
  expect(first.warning?.code).toBe('INVALID_RESPONSE')
  const retry = await data.searchResults('作品')
  expect(retry.items.map(item => item.id)).toEqual(['db-1', 'db-2', 'db-3'])
  expect(retry.warning).toBeUndefined()
  expect(starts).toEqual([0, 50, 100, 50])
})

it('keeps later results during a first-page gap without caching the missing first page', async () => {
  const starts: number[] = []
  const data = source(async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/subject_suggest')) return Response.json([])
    const start = Number(url.searchParams.get('start'))
    starts.push(start)
    return Response.json({ total: 51, items: starts.length === 1 ? [] : [films[start / 50].work] })
  })
  const partial = await data.searchResults('作品')
  expect(partial.items.map(item => item.id)).toEqual(['db-2'])
  expect(partial.warning?.code).toBe('INVALID_RESPONSE')
  expect((await data.search('作品')).map(item => item.id)).toEqual(['db-1', 'db-2'])
  expect(starts).toEqual([0, 50, 0])
})

it('verifies an exact catalogue series during a search gap and retries the missing page', async () => {
  const series = { title: '在途', year: 2025, genres: ['剧情'], cast: ['甲甲'] }
  const detail = { id: '42', type: 'tv', title: series.title, year: '2025' }
  let reads = 0
  const data = source(async input => {
    const path = new URL(String(input)).pathname
    if (path.endsWith('/search/movie')) return Response.json({ total: 1, items: ++reads === 1 ? [] : [detail] })
    if (path.endsWith('/tv/42')) return Response.json(detail)
    return Response.json([])
  })
  const findCredits = vi.fn(async () => [{ id: 'db-42', name: '甲甲', series }])
  const partial = await data.searchResults(series.title, findCredits)
  expect(partial.items.map(item => item.id)).toEqual(['db-42'])
  expect(partial.warning?.code).toBe('INVALID_RESPONSE')
  expect((await data.searchResults(series.title, findCredits)).warning).toBeUndefined()
  expect(findCredits).toHaveBeenCalledTimes(1)
  expect(reads).toBe(2)
})

it('accepts an empty last page if the search total shrank since the initial request', async () => {
  const data = source(async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/subject_suggest')) return Response.json([])
    return Response.json(url.searchParams.get('start') === '0'
      ? { total: 51, items: [films[0].work] }
      : { total: 50, items: [] })
  })
  const result = await data.searchResults('作品')
  expect(result.items.map(item => item.id)).toEqual(['db-1'])
  expect(result.warning).toBeUndefined()
})

it('refreshes an incomplete search preview when opening the actor page and reuses the complete page', async () => {
  const sizes: string[] = []
  const data = source(async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/search/movie')) return Response.json({ items: [] })
    if (url.pathname.endsWith('/subject_suggest')) return Response.json([actor])
    sizes.push(url.searchParams.get('count')!)
    return Response.json({ total: films.length, works: sizes.length === 1 ? films.slice(0, 2) : films })
  })
  expect((await data.searchResults(actor.title)).actors?.[0].workIds).toEqual(['db-1', 'db-2'])
  for (let i = 0; i < 2; i++) {
    expect((await data.personWorks(actor.id)).items.map(item => item.id)).toEqual(['db-1', 'db-2', 'db-3'])
  }
  expect(sizes).toEqual(['30', '30'])
})

it.each([true, false])('invalidates a shared partial response without losing the preview (preview first: %s)', async previewFirst => {
  let reads = 0
  const http = new DoubanHttp({ intervalMs: 0, fetch: async () =>
    Response.json({ works: ++reads === 1 ? films.slice(0, 1) : films, total: films.length }) })
  const url = 'https://m.douban.com/rexxar/api/v2/celebrity/21/works?start=0&count=30'
  const preview = (value: unknown) => requiredArray(value, 'works')
  const full = (value: unknown) => {
    const works = preview(value)
    if (works.length !== row(value).total) throw new DataError('INVALID_RESPONSE', 'Missing works')
    return works
  }
  const validators = previewFirst ? [preview, full] : [full, preview]
  const results = await Promise.allSettled(validators.map(validate => http.json(url, 60000, validate)))
  const [short, strict] = previewFirst ? results : results.reverse()
  expect(short).toMatchObject({ status: 'fulfilled', value: films.slice(0, 1) })
  expect(strict).toMatchObject({ status: 'rejected', reason: { code: 'INVALID_RESPONSE' } })
  expect(reads).toBe(1)
  expect(await http.json(url, 60000, full)).toEqual(films)
  expect(await http.json(url, 60000, preview)).toEqual(films)
  expect(reads).toBe(2)
})

it('skips the cancelled validator when another reader still needs the response', async () => {
  const controller = new AbortController()
  const url = 'https://m.douban.com/rexxar/api/v2/celebrity/21/works'
  const get = vi.fn(async () => Response.json({ works: films }))
  const http = new DoubanHttp({ fetch: get })
  const abandoned = vi.fn(() => { throw new DataError('INVALID_RESPONSE', 'Cancelled preview') })
  const cancelled = http.json(url, 60000, abandoned, false, 60000, controller.signal)
  const kept = http.json(url, 60000, value => requiredArray(value, 'works'))
  controller.abort()
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
  expect(await kept).toEqual(films)
  expect(abandoned).not.toHaveBeenCalled()
  expect(await http.json(url, 60000, value => requiredArray(value, 'works'))).toEqual(films)
  expect(get).toHaveBeenCalledTimes(1)
})

it('saves standalone removals and coalesces real edits without rewriting the store on empty results', async () => {
  await mkdir('.tmp', { recursive: true })
  const dir = await mkdtemp(join('.tmp', 'catalog-store-'))
  const store = new MetadataStore(dir)
  await store.ready
  const save = vi.spyOn(store, 'flush')
  vi.useFakeTimers()
  try {
    store.set([normalize(films[0].work)!])
    store.set([normalize(films[1].work)!])
    await vi.advanceTimersByTimeAsync(500)
    expect(save).toHaveBeenCalledTimes(1)
    await save.mock.results[0].value
    store.set([])
    await vi.advanceTimersByTimeAsync(500)
    expect(save).toHaveBeenCalledTimes(1)
    const record = store.get('db-1')!
    store.discard(record)
    await vi.advanceTimersByTimeAsync(500)
    expect(save).toHaveBeenCalledTimes(2)
    await save.mock.results[1].value
    const reopened = new MetadataStore(dir)
    await reopened.ready
    expect(reopened.values().map(value => value.item.id)).toEqual(['db-2'])
    store.discard(record)
    await vi.advanceTimersByTimeAsync(500)
    expect(save).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
    save.mockRestore()
    await store.flush()
    await rm(dir, { recursive: true, force: true })
  }
})

it('keeps the last readable channel index until its replacement metadata is saved', async () => {
  await mkdir('.tmp', { recursive: true })
  const dir = await mkdtemp(join('.tmp', 'catalog-index-'))
  const index = join(dir, 'channels-v1.json')
  const blocked = join(dir, `metadata-v1.json.${process.pid}.tmp`)
  const saved = JSON.stringify({ version: 1, channels: { 'movie:hot': { at: Date.now(), ids: ['db-1'] } } })
  try {
    await writeFile(index, saved)
    await writeFile(join(dir, 'metadata-v1.json'), JSON.stringify({
      version: 1, records: [{ ...normalize(films[0].work), updatedAt: Date.now() }],
    }))
    await mkdir(blocked)
    const data = new DoubanDataSource({
      cacheDir: dir, imageUrl: url => url, onWarning: () => {},
      fetch: async () => Response.json({ total: 1, items: [films[1].work] }),
    })
    expect((await data.channel('movie', { sort: 'hot' })).items[0]?.id).toBe('db-2')
    await data.flush()
    expect(data.getWarnings().some(w => w.operation === 'metadata:save')).toBe(true)
    expect(await readFile(index, 'utf8')).toBe(saved)
    await rm(blocked, { recursive: true })
    await data.flush()
    expect(JSON.parse(await readFile(index, 'utf8')).channels['movie:hot'].ids).toEqual(['db-2'])
    const reopened = new MetadataStore(dir)
    await reopened.ready
    expect(reopened.get('db-2')?.item.title).toBe('作品2')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

const photo = 'https://img1.doubanio.com/view/actor.jpg'
const backdrop = 'https://img1.doubanio.com/view/backdrop.jpg'
const subject = { id: '42', type: 'movie', title: '夏日', photos: [backdrop],
  actors: [{ id: actor.id, name: actor.title, character: '夏夏', avatar: { normal: photo } }] }

it('retains the subject still and linked actor when optional credits fail and the gallery is empty', async () => {
  const data = source(async input => {
    const { pathname } = new URL(String(input))
    if (pathname.endsWith('/credits')) return new Response('{}', { status: 404 })
    if (pathname.endsWith('/photos')) return Response.json({ photos: [] })
    return Response.json(subject)
  })
  const detail = await data.detail('db-42')
  expect(detail.backdrop).toBe('image:' + backdrop)
  expect(detail.people).toEqual([{ name: actor.title, id: actor.id, role: '夏夏', photo: 'image:' + photo }])
  expect(data.getWarnings().map(warning => warning.operation)).toEqual(['credits:42'])
})

it('fills missing principal portraits by ID and keeps the chosen order, roles and wide still', async () => {
  const wide = 'https://img1.doubanio.com/view/wide.jpg'
  const director = { name: actor.title, category: '导演', id: '22' }
  const data = source(async input => {
    const { pathname } = new URL(String(input))
    if (pathname.endsWith('/credits')) return Response.json({ items: [
      director, { name: '艺名', category: '演员', simple_character: '饰 夏夏', id: actor.id },
    ] })
    if (pathname.endsWith('/photos')) return Response.json({ photos: [
      { image: { large: { width: 1600, height: 900, url: wide } } },
    ] })
    return Response.json(subject)
  })
  const detail = await data.detail('42')
  expect(detail.people).toEqual([
    { id: '22', name: actor.title, role: '导演' },
    { id: actor.id, name: '艺名', role: '饰 夏夏', photo: 'image:' + photo },
  ])
  expect(detail.backdrop).toBe('image:' + wide)
  expect(data.getWarnings()).toEqual([])
})

it('keeps a namesake director unlinked when the subject lists only the actor ID', async () => {
  const data = source(async input => {
    const { pathname } = new URL(String(input))
    if (pathname.endsWith('/credits')) return Response.json({ items: [
      { name: actor.title, category: '导演' },
      { name: actor.title, category: '演员', id: actor.id },
    ] })
    if (pathname.endsWith('/photos')) return new Response('{}', { status: 404 })
    return Response.json(subject)
  })
  const detail = await data.detail('42')
  expect(detail.people).toEqual([
    { name: actor.title, role: '导演' },
    { id: actor.id, name: actor.title, role: '演员', photo: 'image:' + photo },
  ])
  expect(detail.backdrop).toBe('image:' + backdrop)
  expect(data.getWarnings().map(warning => warning.operation)).toEqual(['photos:42'])
})
