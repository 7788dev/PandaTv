import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileDoubanService } from '../src/mobile/douban'

const request = vi.hoisted(() => vi.fn())
const storage = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }))
vi.mock('../src/mobile/native-bridge', () => ({
  proxyFetch: request,
  proxyImageUrl: (value: string | null) => value,
  storageRead: storage.read,
  storageWrite: storage.write,
}))

function respond(value: unknown, status = 200) {
  return { status, text: JSON.stringify(value) }
}
const work = (id: number) => ({ roles: ['演员'], work: { id: String(id), title: '作品' + id, type: 'movie' } })

describe('mobile catalogue recovery', () => {
  beforeEach(() => {
    request.mockReset()
    storage.read.mockReset().mockResolvedValue(null)
    storage.write.mockReset().mockResolvedValue(undefined)
  })

  it('publishes the home index after its records and restores it on an offline restart', async () => {
    vi.useFakeTimers()
    const files = new Map<string, string>()
    const card = { ...work(1).work, cover_url: 'https://img1.doubanio.com/view/1.jpg' }
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    request.mockImplementation(async () => respond({
      total: 1, items: [card], subject_collection_items: [card], photos: [],
    }))
    storage.read.mockImplementation(async key => files.get(key) ?? null)
    storage.write.mockImplementation(async (key, value) => {
      if (key === 'meta-store') await pending
      files.set(key, value)
    })
    try {
      const data = new MobileDoubanService()
      expect((await data.home()).hero[0]?.id).toBe('db-1')
      await vi.advanceTimersByTimeAsync(2000)
      expect(storage.write.mock.calls.map(([key]) => key)).toEqual(['meta-store'])
      release()
      await vi.advanceTimersByTimeAsync(0)
      expect([...files.keys()]).toEqual(['meta-store', 'home-v1'])
      request.mockReset().mockRejectedValue(new Error('offline'))
      const reopened = new MobileDoubanService()
      expect((await reopened.home()).hero[0]?.id).toBe('db-1')
      expect(request).not.toHaveBeenCalled()
    } finally {
      release()
      vi.useRealTimers()
    }
  })

  it('serializes overlapping saves so a slow write cannot erase newer cached titles', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    const writes: string[][] = []
    request.mockImplementation(async (url: string) => respond(work(Number(new URL(url).pathname.split('/').pop())).work))
    storage.write.mockImplementation(async (_key, value) => {
      writes.push(JSON.parse(value).map(({ item }: { item: { id: string } }) => item.id))
      if (writes.length === 1) await pending
    })
    try {
      const data = new MobileDoubanService()
      await data.subject('db-1')
      await vi.advanceTimersByTimeAsync(1600)
      await data.subject('db-2')
      await vi.advanceTimersByTimeAsync(1600)
      expect(writes).toEqual([['db-1']])
      release()
      await vi.advanceTimersByTimeAsync(0)
      expect(writes).toEqual([['db-1'], ['db-2', 'db-1']])
    } finally {
      release()
      vi.useRealTimers()
    }
  })

  it('keeps the original still if the photos endpoint has no landscape image', async () => {
    const backdrop = 'https://img1.doubanio.com/view/photo/cover.jpg'
    request.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname
      if (path.endsWith('/photos')) return respond({ photos: [] })
      if (path.endsWith('/credits')) return respond({ items: [] })
      return respond({ id: '1', type: 'movie', title: '影片', photos: [backdrop] })
    })
    const data = new MobileDoubanService()
    expect((await data.detail('db-1')).backdrop).toBe(backdrop)
    expect((await data.byIds(['db-1']))[0].backdrop).toBe(backdrop)
  })

  it('rechecks a short actor search page once, even for simultaneous profile readers', async () => {
    let reads = 0
    request.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname
      if (path.endsWith('/search/movie')) return respond({ items: [] })
      if (path.endsWith('/subject_suggest')) return respond([{ id: '21', title: '演员甲', type: 'celebrity', url: 'https://movie.douban.com/celebrity/21/' }])
      if (path.endsWith('/21/works')) return respond({ total: 3, works: (++reads === 1 ? [1] : [1, 2, 3]).map(work) })
      return respond({}, 404)
    })
    const data = new MobileDoubanService()
    expect((await data.search('演员甲')).map(item => item.id)).toEqual(['db-1'])
    const pages = await Promise.all([data.personWorks('21'), data.personWorks('21')])
    for (const page of pages) expect(page.items.map(item => item.id)).toEqual(['db-1', 'db-2', 'db-3'])
    await data.personWorks('21')
    expect(reads).toBe(2)
  })

  it('keeps usable credits if re-reading a short page fails', async () => {
    request.mockResolvedValueOnce(respond({ total: 39, works: [work(31)] })).mockResolvedValue(respond({}, 404))
    const page = await new MobileDoubanService().personWorks('21', '30')
    expect(page.items.map(item => item.id)).toEqual(['db-31'])
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('recovers the first works page from the collection if the second read fails', async () => {
    const profile = { id: '25', title: '演员甲', subtype: 'person' }
    let reads = 0
    request.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname
      if (path.endsWith('/21/works')) return ++reads === 1 ? respond({ total: 1, works: [] }) : respond({}, 404)
      if (path.endsWith('/celebrity/21')) return respond(profile)
      if (path.endsWith('/elessar/subject/25/')) return respond({ ...profile, modules: [{
        type: 'work_collections', payload: { collections: [{ title: '影视', works: [
          { roles: ['演员'], subject: { id: '42', title: '作品42', subtype: 'movie' } },
        ] }] },
      }] })
      return respond([])
    })
    const page = await new MobileDoubanService().personWorks('21')
    expect(page.items.map(item => item.id)).toEqual(['db-42'])
    expect(reads).toBe(2)
  })

  it('does not advance the works cursor past a gap and allows retry at the same offset', async () => {
    request.mockResolvedValueOnce(respond({ total: 61, works: [] })).mockResolvedValueOnce(respond({ total: 61, works: [] }))
      .mockResolvedValue(respond({ total: 31, works: [work(31)] }))
    const data = new MobileDoubanService()
    await expect(data.personWorks('21', '30')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect((await data.personWorks('21', '30')).items.map(item => item.id)).toEqual(['db-31'])
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('retries an advertised but missing first page and still accepts a genuine empty result', async () => {
    const reads: string[] = []
    request.mockImplementation(async (url: string) => {
      const target = new URL(url)
      if (!target.pathname.endsWith('/search/movie')) return respond([])
      const q = target.searchParams.get('q')!
      reads.push(q)
      if (q === '无结果') return respond({ total: 0, items: [] })
      return respond({ total: 1, items: reads.length === 1 ? [] : [work(1).work] })
    })
    const data = new MobileDoubanService()
    expect((await data.search('作品')).map(item => item.id)).toEqual(['db-1'])
    expect(await data.search('无结果')).toEqual([])
    expect(reads).toEqual(['作品', '作品', '无结果'])
  })

  it('checks exact series against details when the first search page stays missing', async () => {
    const series = { title: '在途', year: 2025, genres: ['剧情'], cast: ['甲甲'] }
    request.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname
      if (path.endsWith('/search/movie')) return respond({ total: 1, items: [] })
      if (path.endsWith('/tv/42')) return respond({ id: '42', title: series.title, type: 'tv', year: '2025' })
      return respond([])
    })
    const result = await new MobileDoubanService().searchResults(series.title, false,
      async () => [{ id: 'db-42', name: '甲甲', series }])
    expect(result.items.map(item => item.id)).toEqual(['db-42'])
    expect(result.warning?.code).toBe('INVALID_RESPONSE')
  })

  it('keeps the first search page when a later one is temporarily empty and retries only the gap', async () => {
    const reads: number[] = []
    let recovered = false
    request.mockImplementation(async (url: string) => {
      const target = new URL(url)
      if (!target.pathname.endsWith('/search/movie')) return respond([])
      const start = Number(target.searchParams.get('start'))
      reads.push(start)
      return respond({ total: 51, items: start && !recovered ? [] : [work(start + 1).work] })
    })
    const data = new MobileDoubanService()
    const first = await data.searchResults('作品')
    expect(first.items.map(item => item.id)).toEqual(['db-1'])
    expect(first.warning?.code).toBe('INVALID_RESPONSE')
    recovered = true
    expect((await data.search('作品')).map(item => item.id)).toEqual(['db-1', 'db-51'])
    expect(reads).toEqual([0, 50, 50, 50])
  })
})
