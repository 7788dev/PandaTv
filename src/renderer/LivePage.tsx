import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { LiveChannel, LiveView } from '../shared/live'
import { dataAttr, ErrorState, Icon, IconButton, SelectMenu, Spinner } from './components'
import { LivePlayer } from './LivePlayer'
import { back, go, useBackHandler } from './router'
import { errorText, useNotify, useRemote } from './state'
import './styles/live.css'

type Layout = { fullscreen: boolean; rotate: boolean; mobile: boolean; detail: string | null }
export default function LivePage(props: Layout) {
  // Warm the local decoder chunk while browsing. This never requests a stream.
  useEffect(() => {
    if (window.panda.app.platform !== 'android') return
    const timer = setTimeout(() => { void import('hls.js').catch(() => {}) }, 160)
    return () => clearTimeout(timer)
  }, [])
  const initial = useRemote(() => window.panda.live.get(), [])
  const [updated, setUpdated] = useState<LiveView>()
  const view = updated ?? initial.data
  if (!view) return <main className="page">{initial.error ? <ErrorState error={initial.error} retry={initial.reload} /> : <Spinner />}</main>
  return <Guide {...props} key={view.active} view={view} update={setUpdated} />
}

// A single local mark scales from a cover to a compact switcher tile.
const ChannelButton = memo(function ChannelButton({ entry, number, current, onSelect }: {
  entry: LiveChannel; number: number; current: boolean; onSelect(id: string): void
}) {
  const national = /^CCTV[\s-]*(\d{1,2}(?:\+|K)?)(?!\d)[\s-]*(.*)$/i.exec(entry.name)
  const satellite = /^(.{2,3})卫视$/.exec(entry.name)
  return <button className="live-channel" data-national={national ? (national[2] ? 'caption' : 'solo') : undefined}
    aria-label={entry.name} aria-pressed={current} onClick={() => onSelect(entry.id)}>
    <span className="live-mark" aria-hidden="true">
      {national ? <span className="live-cctv"><span>CCTV</span>{national[1]}</span>
        : <b>{String(number).padStart(2, '0')}</b>}
    </span>
    <strong title={entry.name}>{national?.[2] ?? (satellite ? <>{satellite[1]}<span>卫视</span></> : entry.name)}</strong>
    {current ? <span className="live-signal" aria-label="当前频道"><i /><i /><i /><i /></span> : <Icon name="play" size="sm" />}
  </button>
})

function Guide({ view, update, fullscreen, rotate, mobile, detail }: Layout & { view: LiveView; update(view: LiveView): void }) {
  const { channels, sources, active } = view
  const [last, setLast] = useState(view.selected)
  const id = detail ?? last
  const watching = !mobile || Boolean(detail)
  const inDetail = useRef(watching)
  useLayoutEffect(() => { inDetail.current = watching }, [watching])
  const [group, setGroup] = useState('')
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [offset, setOffset] = useState(0)
  const [limit, setLimit] = useState(80)
  const pendingScroll = useRef({ reset: false, reveal: false })
  const [switching, setSwitching] = useState(false)
  const notify = useNotify()
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const groups = useMemo(() => [...new Set(channels.map(channel => channel.group))], [channels])
  const entries = useMemo(() => channels.map((entry, index) => ({
    entry, number: index + 1, text: (entry.name + ' ' + entry.group).toLowerCase(),
  })), [channels])
  const activeGroup = searching ? '' : group
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (term) return entries.filter(item => item.text.includes(term))
    return activeGroup ? entries.filter(item => item.entry.group === activeGroup) : entries
  }, [entries, activeGroup, query])
  const channel = channels.find(c => c.id === id) ?? channels[0]
  const enabled = sources.filter(s => s.enabled)
  const source = enabled.find(s => s.id === active)!
  const setFullscreen = (value: boolean) => void window.panda.window.fullscreen(value).catch(error => notify(errorText(error)))
  const closeSearch = useCallback(() => { setSearching(false); setQuery('') }, [])
  useBackHandler(fullscreen, () => setFullscreen(false))
  useBackHandler(searching && !fullscreen, closeSearch)
  useEffect(() => {
    if (!fullscreen) return
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setFullscreen(false) }
    }
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('keydown', key)
      if (!location.hash.startsWith('#/live')) void window.panda.window.fullscreen(false).catch(() => {})
    }
  }, [fullscreen])
  useLayoutEffect(() => { if (searching) search.current?.focus() }, [searching])
  const selectedIndex = filtered.findIndex(item => item.entry.id === channel.id)
  useLayoutEffect(() => {
    if (fullscreen) return
    pendingScroll.current.reset = true
    setOffset(0)
    setLimit(80)
  }, [activeGroup, query])
  useLayoutEffect(() => {
    pendingScroll.current.reveal = !fullscreen && selectedIndex >= 0 && !searching
  }, [id, watching, fullscreen, searching, group])
  useLayoutEffect(() => {
    const container = list.current
    const pending = pendingScroll.current
    const inRange = selectedIndex >= offset && selectedIndex < limit
    const trackWidth = mobile && watching && !searching && inRange
    if (!container || fullscreen || (!pending.reset && !pending.reveal && !trackWidth)) return
    if (pending.reveal && !inRange) {
      const start = Math.max(0, selectedIndex - 40)
      setOffset(start)
      setLimit(start + 80)
      return
    }
    let width = 0
    const observer = new ResizeObserver(([entry]) => {
      if (!trackWidth) observer.disconnect()
      if (list.current !== container) return
      const reveal = pending.reveal || (width > 0 && width !== entry.contentRect.width)
      width = entry.contentRect.width
      if (pending.reset) container.scrollTop = 0
      pending.reset = false
      pending.reveal = false
      if (!reveal) return
      const item = container.children[selectedIndex - offset + Number(offset > 0)]
      if (!item) return
      const bounds = item.getBoundingClientRect()
      const viewport = container.getBoundingClientRect()
      if (bounds.top >= viewport.top && bounds.bottom <= viewport.bottom) return
      const distant = bounds.top >= viewport.bottom || bounds.bottom <= viewport.top
      item.scrollIntoView({ block: mobile && watching && distant ? 'center' : 'nearest', inline: 'nearest' })
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [mobile, watching, id, fullscreen, searching, group, query, offset, limit, selectedIndex])
  const select = useCallback((next: string) => {
    setLast(next)
    if (searching) setGroup('')
    closeSearch()
    if (mobile) go('/live?channel=' + next, { replace: inDetail.current })
  }, [mobile, searching, closeSearch])
  function step(delta: number) {
    const index = selectedIndex
    const next = index < 0 ? (delta < 0 ? filtered.length - 1 : 0) : (index + delta + filtered.length) % filtered.length
    if (filtered[next]) select(filtered[next].entry.id)
  }
  async function activate(next: string) {
    setSwitching(true)
    try { update(await window.panda.live.change({ type: 'activate', id: next })) }
    catch (error) { notify(errorText(error)) }
    finally { setSwitching(false) }
  }
  return <main className="live" data-full={dataAttr(fullscreen)} data-rotate={dataAttr(rotate)} data-watching={dataAttr(watching)}>
    {watching && <section className="live-stage" aria-label="电视直播">
      <LivePlayer key={channel.id} source={active} channel={channel} fullscreen={fullscreen}
        leave={mobile ? () => back('/live') : undefined} toggle={() => setFullscreen(!fullscreen)}
        step={filtered.length > 1 ? step : undefined} />
    </section>}
    <section className="live-guide" aria-label="频道列表" inert={fullscreen}>
      <header>
        {searching ? <div className="live-search"><Icon name="search" size="sm" />
          <input ref={search} type="search" aria-label="搜索频道" placeholder="搜索频道" value={query}
            onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') closeSearch() }} />
          <IconButton name="close" label="退出搜索" size="sm" onClick={closeSearch} />
        </div> : <>
          {!watching && <h1>直播</h1>}
          {enabled.length > 1 && !detail ? <SelectMenu className="live-choice" label="选择直播源" disabled={switching}
            items={enabled.map(entry => ({ value: entry.id, label: entry.name }))} value={active} onChange={activate}>
            <strong>{source.name}</strong><Icon name="chevron-down" size="sm" />
          </SelectMenu> : watching && <h2>{detail ? '换台' : '电视频道'}</h2>}
          <IconButton name="search" label="搜索频道" onClick={() => setSearching(true)} />
        </>}
      </header>
      {!searching && groups.length > 1 && <nav aria-label="频道分组" className="live-groups">
        {['', ...groups].map(value => <button key={value} aria-pressed={group === value} onClick={event => {
          setGroup(value)
          event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }}>{value || '全部'}</button>)}
      </nav>}
      <div className="live-list" ref={list} onScroll={({ currentTarget }) => {
        if (currentTarget.scrollTop + currentTarget.clientHeight >= currentTarget.scrollHeight - 260 && limit < filtered.length) setLimit(limit + 80)
      }}>
        {offset > 0 && <button className="btn live-more" onClick={() => setOffset(Math.max(0, offset - 80))}>前面的频道</button>}
        {filtered.slice(offset, limit).map(({ entry, number }) =>
          <ChannelButton key={entry.id} entry={entry} number={number} current={watching && channel.id === entry.id} onSelect={select} />)}
        {limit < filtered.length && <button className="btn live-more" onClick={() => setLimit(limit + 80)}>更多频道</button>}
        {!filtered.length && <div className="live-empty"><Icon name="search-x" />未找到频道
          <button className="btn btn--sm" onClick={() => { setGroup(''); closeSearch() }}>查看全部</button></div>}
      </div>
    </section>
  </main>
}
