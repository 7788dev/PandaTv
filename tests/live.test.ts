import { describe, expect, it } from 'vitest'
import { rewritePlaylist } from '../src/main/playback/filter'
import { LiveStore } from '../src/shared/live-store'
import { loadStations, type LiveStream, type ReadPlaylist } from '../src/shared/live-playlist'
import { replayStream } from '../src/shared/live-replay'
import { replaySlot } from '../src/shared/live'

const subscription = 'https://source.example.org/list'
const stream = 'https://media.example.org/live'
const offline: ReadPlaylist = async () => { throw new Error('offline') }
function fixture(read = offline) {
  const data = new Map<string, string>()
  const storage = {
    read: async (key: string) => data.get(key) ?? null,
    write: async (key: string, value: string) => { data.set(key, value) },
  }
  const open = () => new LiveStore(storage, read, line => line.url)
  return { store: open(), open, data, storage }
}

describe('live subscriptions', () => {
  it('restores the original SHANXI bookmark as 陕西卫视 and keeps imported station names independent', async () => {
    const { data, open } = fixture()
    const previous = 'a3ffd89c32fcafaede82a924'
    data.set('live-channel-v1', JSON.stringify({ national: previous }))
    const store = open()
    const view = await store.get()
    expect(view.selected).toBe(previous)
    expect(view.channels.find(c => c.id === previous)?.name).toBe('陕西卫视')
    expect((await store.tune(view.active, previous, 0)).url).toContain('/G_SHANXI-HQ/G_SHANXI-HQ.m3u8')
    const imported = await store.change({ type: 'save', name: '自定义', input: '山西卫视,' + stream })
    expect(imported.channels[0].name).toBe('山西卫视')
  })

  it('merges unique TXT lines within a group and preserves group identity', async () => {
    const { channels } = await loadStations([
      '新闻,#genre#', '地方,' + stream + '$高清#' + stream + '/other', '地方,' + stream,
      '其他,#genre#', '地方,' + stream, '坏地址,not-a-url',
    ].join('\n'), '', offline)
    expect(channels.map(c => c.group)).toEqual(['新闻', '其他'])
    expect(channels[0].id).not.toBe(channels[1].id)
    expect(channels[0].lines.map(l => l.label)).toEqual(['高清', '线路 2'])
  })
  it('resolves redirected lists, relative URLs, attributes, and playback headers', async () => {
    const input = JSON.stringify({ lives: [
      { name: '分组', url: subscription, ua: 'app' },
      { name: '自定', channels: [{ name: '台', urls: [stream, stream + '/2'] }] },
    ] })
    const { channels } = await loadStations(input, '', async (url, headers) => {
      expect(url.href).toBe(subscription)
      expect(headers).toEqual({ 'user-agent': 'app' })
      return { url: new URL(stream + '/guide'), text: '#EXTM3U\n#EXTINF:-1 tvg-name="台,一",\n#EXTVLCOPT:http-referrer=https://example.org/\n./channel' }
    })
    expect(channels[0]).toMatchObject({ group: '分组', name: '台,一', lines: [
      { url: stream + '/channel', referer: 'https://example.org/', agent: 'app' },
    ] })
    expect(channels[1].lines).toHaveLength(2)
  })
  it('keeps consecutive M3U mirrors with their own headers and the same replay options', async () => {
    const input = JSON.stringify({ lives: [{ name: '新闻', url: subscription, ua: 'default' }] })
    const { channels } = await loadStations(input, '', async url => ({ url, text: [
      '#EXTM3U', '#EXTINF:-1 group-title="央视" catchup-source="?start={utc}" catchup="append",综合',
      '#EXTVLCOPT:http-user-agent=first', 'one.m3u8', '# a backup', 'two.m3u8',
      '#EXTVLCOPT:http-referrer=https://example.org/', 'three.m3u8',
      '#EXTINF:-1,体育', 'sports.m3u8',
    ].join('\r\n') }))
    expect(channels.map(c => [c.group, c.name])).toEqual([['央视', '综合'], ['新闻', '体育']])
    expect(channels[0].lines.map(l => [l.url, l.agent, l.referer, l.replay?.days])).toEqual([
      ['https://source.example.org/one.m3u8', 'first', undefined, 7],
      ['https://source.example.org/two.m3u8', 'default', undefined, 7],
      ['https://source.example.org/three.m3u8', 'default', 'https://example.org/', 7],
    ])
    expect(channels[1].lines[0].replay).toBeUndefined()
  })
  it('ends a run of M3U mirrors at a TXT channel or group without splitting commas inside URLs', async () => {
    const { channels } = await loadStations(subscription, '', async url => ({ url, text: [
      '#EXTINF:-1,综合', 'main.m3u8', stream + '?pair=1,2',
      '新闻,' + stream + '/news', '#EXTINF:-1,体育', 'sports.m3u8',
      '影视,#genre#', '电影,' + stream + '/movie',
    ].join('\n') }))
    expect(channels.map(c => [c.name, c.lines.length])).toEqual([['综合', 2], ['新闻', 1], ['体育', 1], ['电影', 1]])
    expect(channels[0].lines[1].url).toBe(stream + '?pair=1,2')
    expect(channels[3].group).toBe('影视')
  })
  it('inherits M3U replay settings, with channel overrides including zero days', async () => {
    const { channels } = await loadStations([
      '#EXTM3U catchup-days="2" catchup="append" catchup-source="?from={utc}"',
      '#EXTINF:-1,甲', stream, '#EXTINF:-1 catchup-days=1,乙', stream + '/b',
      '#EXTINF:-1 catchup-days="0",丙', stream + '/c',
      '#EXTINF:-1 catchup="default" catchup-source="https://archive.example.org/{start}",丁', stream + '/d',
    ].join('\n'), '', offline)
    const [a, b, c, d] = channels.map(channel => channel.lines[0])
    const now = 1800000000
    expect(replayStream(a, now - 172800, now).url).toBe(stream + '?from=' + (now - 172800))
    expect(() => replayStream(a, now - 172801, now)).toThrow()
    expect(() => replayStream(b, now - 86401, now)).toThrow()
    expect(c.replay).toBeUndefined()
    expect(replayStream(d, now - replaySlot, now).url).toBe('https://archive.example.org/' + (now - replaySlot))
  })
  it.each([
    ['?channel=a%2Bb&lang=zh', '?from={utc}', '?channel=a%2Bb&lang=zh&from=1799998200'],
    ['', '&from={utc}', '?from=1799998200'],
    ['?a=1&', '?from={utc}', '?a=1&from=1799998200'],
    ['', '/past/{utc}.m3u8', '/past/1799998200.m3u8'],
  ])('appends replay parameters to the original stream %s and template %s', async (suffix, template, expected) => {
    const input = '#EXTM3U\n#EXTINF:-1 catchup="append" catchup-source="' + template + '",新闻\n' + stream + suffix
    const { channels } = await loadStations(input, '', offline)
    expect(replayStream(channels[0].lines[0], 1799998200, 1800000000).url).toBe(stream + expected)
  })

  it.each([true, false])('keeps the replay route when merging plain and replay lines (plain first: %s)', async plainFirst => {
    const plain = '#EXTINF:-1,新闻'
    const replay = '#EXTINF:-1 catchup="append" catchup-source="?from={utc}" catchup-days="2",新闻'
    const lines = [plainFirst ? plain : replay, plainFirst ? replay : plain, replay, replay.replace('from=', 'start=')]
    const input = ['#EXTM3U', ...lines.flatMap(value => [value, stream]), plain, stream + '|User-Agent=other'].join('\n')
    const { channels } = await loadStations(input, '', offline)
    expect(channels[0].lines.map(line => line.replay?.days)).toEqual([2, 2, undefined])
    expect(replayStream(channels[0].lines[0], 1799998200, 1800000000).url).toBe(stream + '?from=1799998200')
    expect(channels[0].lines[2].agent).toBe('other')
  })

  it('retries a failed last-channel save on the next tune even when the user stays on the same channel', async () => {
    const { store, storage, open } = fixture()
    const view = await store.change({ type: 'save', name: '测试', input: '甲,' + stream + '\n乙,' + stream + '/b' })
    const second = view.channels[1].id
    const write = storage.write
    let writes = 0
    let finish!: () => void
    const failed = new Promise<void>(resolve => { finish = resolve })
    storage.write = async (key, data) => {
      if (++writes === 1) { finish(); throw new Error('storage busy') }
      await write(key, data)
    }
    expect((await store.tune(view.active, second, 0)).url).toBe(stream + '/b')
    await failed
    expect((await store.get()).selected).toBe(second)
    await store.tune(view.active, second, 0)
    expect((await open().get()).selected).toBe(second)
    expect(writes).toBe(2)
  })

  it('resolves replay paths against the redirected playlist even after reopening the store', async () => {
    const { store, open } = fixture(async () => ({
      url: new URL('https://guide.example.org/s/list.m3u?v=2'),
      text: '#EXTM3U catchup-days="2"\n#EXTINF:-1 catchup-source="past/${utc}.m3u8?duration={duration}",电影\n' + stream,
    }))
    const view = await store.change({ type: 'save', name: '订阅', input: JSON.stringify({ lives: [{ url: subscription }] }) })
    expect(view.channels[0].replayDays).toEqual([2])
    const time = Math.floor(Date.now() / 1000) - 3600
    const result = await open().tune(view.active, view.selected, 0, time)
    expect(result.url).toBe('https://guide.example.org/s/past/' + time + '.m3u8?duration=1800')
  })
  it('keeps same-named TVBox stations in separate channel groups without treating streams as subscriptions', async () => {
    const input = JSON.stringify({ lives: [{ name: '默认', channels: [
      { name: '新闻', group: '北京', url: stream }, { name: '新闻', group: '上海', urls: [stream + '/2', stream + '/3'] },
      { name: '新闻', group: '   ', url: stream + '/4' },
    ] }] })
    const { channels, remote } = await loadStations(input, '', offline)
    expect(remote).toBe(false)
    expect(channels.map(c => [c.group, c.lines.length])).toEqual([['北京', 1], ['上海', 2], ['默认', 1]])
  })
  it('enables refresh for pasted TVBox subscriptions including those saved as local in v1', async () => {
    let name = '初始'
    const { store, open, data } = fixture(async url => ({ url, text: name + ',' + stream }))
    const input = JSON.stringify({ lives: [{ url: subscription }] })
    const view = await store.change({ type: 'save', name: '远程', input })
    expect(view.sources[1].remote).toBe(true)
    const old = JSON.parse(data.get('live-sources-v1')!)
    old.sources[0].remote = false
    data.set('live-sources-v1', JSON.stringify(old))
    const reopened = open()
    name = '已刷新'
    expect(await reopened.get()).toEqual(view)
    const updated = await reopened.change({ type: 'refresh', id: view.active })
    expect(updated.channels[0].name).toBe(name)
    expect(await reopened.input(view.active)).toBe(input)
  })
  it('treats direct HLS as one channel and distinguishes extensionless variant and media URIs', async () => {
    const text = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,URI="audio"\n#EXT-X-STREAM-INF:BANDWIDTH=30000\nmain\n#EXTINF:4,\npart'
    const { channels } = await loadStations(subscription, '体育', async () => ({ url: new URL(stream), text }))
    expect(channels).toMatchObject([{ name: '体育', lines: [{ url: stream }] }])
    const requests: [string, boolean][] = []
    rewritePlaylist(text, new URL(stream), (url, manifest) => { requests.push([url.pathname, manifest]); return '/local' })
    expect(requests).toEqual([['/audio', true], ['/main', true], ['/part', false]])
  })
  it.each([
    { text: '<html><body>Service unavailable,try-later</body></html>' },
    { text: '  <!DOCTYPE HTML>\n<head>error</head>\nRetry,/login' },
    { text: 'Please sign in,/login', headers: { 'content-type': 'text/html; charset=UTF-8' } },
  ])('rejects an HTTP 200 HTML response on import and refresh without replacing saved channels ($text)', async error => {
    let broken = false
    const { store, open, data } = fixture(async url => ({ url, ...(broken ? error : { text: '台,' + stream }) }))
    const view = await store.change({ type: 'save', name: '订阅', input: subscription })
    const saved = data.get('live-sources-v1')
    broken = true
    await expect(store.change({ type: 'refresh', id: view.active })).rejects.toThrow()
    await expect(store.change({ type: 'save', name: '', input: subscription + '/other' })).rejects.toThrow()
    expect(data.get('live-sources-v1')).toBe(saved)
    expect(await store.get()).toEqual(view)
    expect(await open().get()).toEqual(view)
  })
  it('preserves the full working subscription if one nested list returns an error page', async () => {
    let broken = false
    const { store, data } = fixture(async url => ({
      url, text: broken && url.pathname === '/second' ? '<html>unavailable,try-later</html>' : '台,' + stream,
    }))
    const input = JSON.stringify({ lives: [{ name: '一', url: subscription }, { name: '二', url: 'https://source.example.org/second' }] })
    const view = await store.change({ type: 'save', name: '', input })
    const saved = data.get('live-sources-v1')
    broken = true
    await expect(store.change({ type: 'refresh', id: view.active })).rejects.toThrow()
    expect(data.get('live-sources-v1')).toBe(saved)
    expect(await store.get()).toEqual(view)
  })
  it('restores the last channel across refresh and relaunch without publishing addresses in the guide', async () => {
    let suffix = 'old'
    const { store, open, data } = fixture(async url => ({ url, text: '台1,' + stream + '\n台2,' + stream + '/' + suffix }))
    const view = await store.change({ type: 'save', name: '订阅', input: subscription })
    expect(JSON.stringify(view)).not.toContain('https://')
    const selected = view.channels[1].id
    const before = data.get('live-sources-v1')
    await store.tune(view.active, selected, 0)
    expect(data.get('live-sources-v1')).toBe(before)
    suffix = 'new'
    await store.change({ type: 'refresh', id: view.active })
    const next = open()
    expect((await next.get()).selected).toBe(selected)
    expect((await next.tune(view.active, selected, 0)).url).toBe(stream + '/new')
    const off = await next.change({ type: 'enable', id: view.active, enabled: false })
    expect(off.active).toBe('national')
    await expect(next.tune(view.active, selected, 0)).rejects.toThrow()
    await expect(next.change({ type: 'activate', id: view.active })).rejects.toThrow()
  })
  it('serializes writes, rolls back a failed save and keeps processing later changes', async () => {
    const { store, storage } = fixture()
    const write = storage.write
    storage.write = async () => { throw new Error('disk full') }
    const save = (name: string) => store.change({ type: 'save', name, input: name + ',' + stream })
    await expect(save('一')).rejects.toThrow()
    expect((await store.get()).sources).toHaveLength(1)
    storage.write = write
    const [, view] = await Promise.all([save('一'), save('二')])
    expect(view.sources.slice(1).map(s => s.name)).toEqual(['一', '二'])
    await expect(save('二')).rejects.toThrow()
    await expect(store.tune(view.active, view.selected, -1)).rejects.toThrow()
  })
  it('bounds replay by the advertised window, the end of the slot and the seven day limit', async () => {
    const text = '#EXTM3U\n#EXTINF:-1 catchup="append" catchup-days="30" catchup-source="?from={utc}&to={utcend}&len={duration}",电影\n' + stream
    const { channels } = await loadStations(text, '', offline)
    const line: LiveStream = channels[0].lines[0]
    const now = 1800000000
    expect(line.replay?.days).toBe(7)
    expect(replayStream(line, now - replaySlot, now).url).toBe(stream + '?from=1799998200&to=1800000000&len=1800')
    for (const value of [now - 7 * 86400 - 1, now - replaySlot + 1, now, NaN, -Infinity]) {
      expect(() => replayStream(line, value, now)).toThrow()
    }
    expect(line.url).toBe(stream)
  })
})
