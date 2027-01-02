import { lazy, memo, startTransition, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ChannelFilters, ChannelQuery, ChannelSort, HistoryEntry, HomeFeed, MediaItem, MediaType, Page, RankBoard, Settings } from '../contract/types'
import { DEFAULT_DANMU, FULLSCREEN_CLOCK_MODES, SPEEDS } from '../contract/constants'
import { avatarText, continuing, episodeCountText, episodeRanges, episodeToPlay, groupHistory, playLabel, rangeOf, rankSub, speedLabel, statusText } from '../contract/rules'
import { fmt, t } from '../contract/copy'
import { SoftwareUpdate } from './SoftwareUpdate'
import type { Detail, SearchResults } from '../shared/api'
import { extra } from '../copy.extra'
import { Cast, ContinueCard, dataAttr, EmptyState, EpisodeCells, EpisodeRangeBar, ErrorState, FavoriteButton, HistoryRemoveButton, Icon, IconButton, MediaCard, MediaImage, MetaRow, PosterBox, SelectMenu, Shelf, SkeletonCard, SkeletonGrid, Spinner, Tabs, useRemoveFavorite } from './components'
import { EpisodePicker, EpisodePreview, useEpisodeJump } from './MobileEpisodes'
import { MobilePlayerPicker } from './MobilePlayerPicker'
import { errorText, useCatalogueRevision, useConfirm, useNotify, useRemote, useUser } from './state'
import { back, dismissBackLayer, episodePath, go, searchPath, useBackHandler, useRoute } from './router'
import { playbackPreferences } from './playback-preferences'
import { pageMemory, pageMemoryKey } from './page-memory'
import { usePagedLibrary } from './library'
import { isMobilePlatform, type FormFactor } from './device'
import { RouteSettings } from './RouteSettings'
import { LiveManager } from './LiveManager'
import { AboutNotices } from './AboutNotices'

const WatchPlayer = memo(lazy(() => import('./Player')))

/** How long a detail page is looked at before its episode is prepared. */
const DWELL_MS = 1200

export const mediaTypes: MediaType[] = ['tv', 'movie', 'variety', 'anime', 'doc']

// Mount the slide or ranking tab that owns the link before PageScroll restores focus.
function homeSelection(section: 'hero' | 'rank') {
  const anchor = pageMemory.get('/')?.anchor
  if (anchor && 'href' in anchor && anchor.scope?.startsWith(section + ':')) {
    return anchor.scope.slice(section.length + 1)
  }
}

const Hero = memo(function Hero({ items, phone = false, sideBoard }: { items: MediaItem[]; phone?: boolean; sideBoard?: RankBoard }) {
  const [selectedId, setSelectedId] = useState(() => homeSelection('hero'))
  const [paused, setPaused] = useState(false)
  const touchStart = useRef<{ x: number; y: number } | null>(null)
  const index = Math.max(0, items.findIndex(entry => entry.id === selectedId))
  const item = items[index]
  if (!item) return null
  if (phone) {
    const step = (delta: number) => {
      if (items.length < 2) return
      setSelectedId(items[(index + delta + items.length) % items.length].id)
    }
    const release = (hero: HTMLElement) => {
      delete hero.dataset.paused
      hero.style.removeProperty('transform')
      touchStart.current = null
    }
    const carousel = <section className="m-hero" data-focus-scope={`hero:${item.id}`} data-paged={dataAttr(items.length > 1)}
      onTouchStart={event => {
        const touch = event.touches[0]
        touchStart.current = event.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY } : null
        // Pausing the progress bar shouldn't render the carousel on every touch.
        event.currentTarget.dataset.paused = ''
      }}
      onTouchMove={event => {
        const start = touchStart.current
        const touch = event.touches[0]
        if (!start || !touch || items.length < 2) return
        const dx = touch.clientX - start.x
        if (Math.abs(dx) <= Math.abs(touch.clientY - start.y)) return
        // Only move the card layer. Vertical swipes stay with the native scroller.
        const offset = Math.max(-14, Math.min(14, dx * 0.14))
        event.currentTarget.style.transform = `translateX(${offset}px)`
      }}
      onTouchCancel={event => release(event.currentTarget)}
      onTouchEnd={event => {
        const start = touchStart.current
        release(event.currentTarget)
        const end = event.changedTouches[0]
        if (!start || !end) return
        const dx = end.clientX - start.x
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(end.clientY - start.y)) step(dx < 0 ? 1 : -1)
      }}>
      <a className="m-hero__card" href={`#/detail/${item.id}`} aria-label={item.title}>
        {items.map((entry, i) => <div className="hero__slide" key={entry.id} data-active={dataAttr(index === i)}><MediaImage src={entry.backdrop ?? entry.poster} className="hero__img" eager ambient={!entry.backdrop} /></div>)}
        <div className="m-hero__shade" />
        <div className="m-hero__caption" key={item.id}>
          <div className="m-hero__title">{item.title}</div>
          <div className="m-hero__sub">
            <MetaRow item={item} className="m-hero__meta" max={2} />
            {item.tagline && <span className="m-hero__tag">{item.tagline}</span>}
          </div>
        </div>
        <span className="m-hero__play" aria-hidden="true"><Icon name="play" /></span>
      </a>
      {items.length > 1 && <div className="m-hero__dots" role="group" aria-label={t.nav.home}>
        {items.map((entry, i) => <button key={entry.id} type="button" className="m-hero__dot" aria-label={entry.title} aria-current={index === i || undefined} data-active={dataAttr(index === i)} onClick={() => setSelectedId(entry.id)}>
          <i className="hero__timer" onAnimationEnd={event => { if (index === i && !touchStart.current && event.animationName === 'mobile-hero-timer') step(1) }} />
        </button>)}
      </div>}
    </section>
    if (!sideBoard) return carousel
    return <div className="m-hero-layout">
      {carousel}
      <aside className="m-hero-side" data-focus-scope={`rank:${sideBoard.title}`}>
        <header className="m-hero-side__head">
          <span>{sideBoard.title}</span>
          {sideBoard.more && <a className="text-btn" href={`#${sideBoard.more}`}>{t.action.more}<Icon name="chevron-right" size="sm" /></a>}
        </header>
        <ol className="m-hero-side__list">
          {sideBoard.items.slice(0, 5).map((entry, i) => <li key={entry.id}>
            <a className="m-hero-side__item" href={`#/detail/${entry.id}`}>
              <span className="m-hero-side__num" data-top={i < 3 ? i + 1 : undefined}>{i + 1}</span>
              <PosterBox item={entry} className="m-hero-side__poster" fallback={false} />
              <span className="m-hero-side__text">
                <span className="m-hero-side__title" title={entry.title}>{entry.title}</span>
                {rankSub(entry) && <span className="m-hero-side__sub" title={rankSub(entry) ?? undefined}>{rankSub(entry)}</span>}
              </span>
              {Boolean(entry.score) && <span className="m-hero-side__score">{entry.score!.toFixed(1)}</span>}
            </a>
          </li>)}
        </ol>
      </aside>
    </div>
  }
  return <section className="hero" data-focus-scope={`hero:${item.id}`} data-paused={dataAttr(paused)}>
    {items.map((entry, i) => <div className="hero__slide" key={entry.id} data-active={dataAttr(index === i)}><MediaImage src={entry.backdrop ?? entry.poster} className="hero__img" eager ambient={!entry.backdrop} /></div>)}
    <div className="hero__shade" />
    <div className="hero__body" key={item.id}>
      {item.kicker && <div className="hero__kicker">{item.kicker}</div>}<h1 className="hero__title" title={item.title}>{item.title}</h1><MetaRow item={item} className="hero__meta" />
      {(item.tagline || item.synopsis) && <p className="hero__tagline">{item.tagline || item.synopsis}</p>}
      <div className="hero__actions"><a className="btn btn--primary btn--lg" href={`#/play/${item.id}`}><Icon name="play" />{t.action.play}</a><a className="btn btn--glass btn--lg" href={`#/detail/${item.id}`}>{t.action.detail}</a></div>
    </div>
    {items.length > 1 && <div className="hero__pager"><button type="button" className="icon-btn hero__autoplay" aria-label={paused ? extra.carouselPlay : extra.carouselPause} onClick={() => setPaused(value => !value)}><Icon name={paused ? 'play' : 'pause'} /></button>{items.map((entry, i) => <button className="hero__thumb" key={entry.id} aria-label={entry.title} aria-current={index === i || undefined} data-active={dataAttr(index === i)} onClick={() => setSelectedId(entry.id)}>
      <MediaImage src={entry.backdrop ?? entry.poster} eager /><i className="hero__timer" onAnimationEnd={event => { if (index === i && !paused && event.animationName === 'hero-timer') setSelectedId(items[(i + 1) % items.length].id) }} />
    </button>)}</div>}
  </section>
})

function PhoneRankBoards({ boards }: { boards: Array<{ title: string; more?: string; items: MediaItem[] }> }) {
  const [selected, setSelected] = useState(() => homeSelection('rank') ?? boards[0]?.title ?? '')
  const active = boards.find(b => b.title === selected) ?? boards[0]
  if (!active) return null
  return <section className="section m-rank" data-focus-scope={`rank:${active.title}`}>
    <div className="m-rank__card">
      <header className="m-rank__head">
        <div className="m-rank__tabs" role="tablist">
          {boards.map(board => <button key={board.title} type="button" role="tab" className="m-rank__tab" aria-selected={board.title === active.title} data-active={dataAttr(board.title === active.title)} onClick={() => setSelected(board.title)}>{board.title}</button>)}
        </div>
        {active.more && <a className="text-btn m-rank__more" href={`#${active.more}`}>{t.action.more}<Icon name="chevron-right" size="sm" /></a>}
      </header>
      <ol className="rank__list fade-in" key={active.title}>
        {active.items.map((item, i) => <li key={item.id}>
          <a className="rank__item" href={`#/detail/${item.id}`}>
            <span className="rank__num" data-top={i < 3 ? i + 1 : undefined}>{i + 1}</span>
            <PosterBox item={item} className="rank__thumb" fallback={false} />
            <span className="rank__text">
              <span className="rank__name" title={item.title}>{item.title}</span>
              {rankSub(item) && <span className="rank__sub" title={rankSub(item) ?? undefined}>{rankSub(item)}</span>}
            </span>
            {Boolean(item.score) && <span className="rank__score">{item.score!.toFixed(1)}</span>}
          </a>
        </li>)}
      </ol>
    </div>
  </section>
}

function useRemovalFocus(ids: string[]) {
  const removal = useRef<{ id: string; button: HTMLButtonElement; target: HTMLElement | null } | null>(null)
  useLayoutEffect(() => {
    const pending = removal.current
    if (!pending || ids.includes(pending.id)) return
    removal.current = null
    if (document.activeElement !== pending.button && document.activeElement !== document.body) return
    if (pending.target?.isConnected) pending.target.focus()
  }, [ids])
  return (event: React.MouseEvent<HTMLElement>) => {
    removal.current = null
    // Only move keyboard focus when deleting the control that actually held it.
    if (event.detail !== 0 || !(event.target instanceof HTMLButtonElement) || event.target !== document.activeElement) return
    const button = event.target
    const id = button.dataset.removeId
    if (!id) return
    // Failed rows restore focus after the phone has mounted the rest of the page.
    if (button.closest('.library-failures')) return
    const shelf = button.closest('.shelf')
    const cards = Array.from((shelf ?? event.currentTarget).querySelectorAll<HTMLElement>('.card[data-id]'))
    const index = cards.findIndex(card => card.dataset.id === id)
    if (index < 0) return
    const neighbor = cards[index + 1] ?? cards[index - 1]
    const target = neighbor?.querySelector<HTMLElement>('.card__link')
      ?? (shelf ? event.currentTarget.closest<HTMLElement>('.scroll__viewport')
        : event.currentTarget.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))
    removal.current = { id, button, target }
  }
}

function ContinueShelf({ history }: { history: HistoryEntry[] }) {
  const { state: { favoriteListings } } = useUser()
  const entries = history.filter(entry => !entry.catalogue?.hideFromRecommendations && !favoriteListings[entry.id]?.hideFromRecommendations).slice(0, 14)
  const lookupKey = JSON.stringify(entries.map(entry => [entry.id, favoriteListings[entry.id] ?? entry.catalogue]))
  const result = useRemote(() => entries.length ? window.panda.data.byIds(entries.map(entry => entry.id)) : Promise.resolve([] as MediaItem[]), [lookupKey], true)
  if (!entries.length) return null
  if (result.error) return <section className="section"><ErrorState error={result.error} retry={result.reload} /></section>
  const byId = new Map(result.data?.filter(item => !item.hideFromRecommendations).map(item => [item.id, item]))
  const visible = entries.filter(entry => byId.has(entry.id))
  if (result.loading && !visible.length) return <Shelf title={t.home.continue} wide more="/me/history">{Array.from({ length: 5 }, (_, i) => <SkeletonCard key={i} wide />)}</Shelf>
  if (!visible.length) return null
  return <Shelf title={t.home.continue} wide more="/me/history">{visible.map(entry => <ContinueCard item={byId.get(entry.id)!} history={entry} key={entry.id} />)}</Shelf>
}

// Paint the first phone viewport before mounting offscreen rows. A saved
// scroll or focus target needs the full layout on the first render.
function usePhoneBatch(count: number, batch: number, pageKey?: string) {
  const [limit, setLimit] = useState(() => {
    if (!batch) return Infinity
    const saved = pageKey ? pageMemory.get(pageKey) : undefined
    if (saved?.top || saved?.anchor) return saved.library ? Math.max(batch, saved.library.items.length) : Infinity
    return batch
  })
  const pending = batch > 0 && limit < count
  useEffect(() => {
    if (!pending) return
    let pendingBatch = true
    const reveal = () => {
      if (!pendingBatch) return
      pendingBatch = false
      startTransition(() => setLimit(previous => Math.min(count, previous + batch)))
    }
    // Prefer one batch per paint. Some WebViews suspend frames for seconds
    // while timers and input still run, leaving even the pager unmounted.
    const frame = window.requestAnimationFrame(reveal)
    const fallback = window.setTimeout(reveal, 250)
    return () => {
      pendingBatch = false
      window.cancelAnimationFrame(frame)
      window.clearTimeout(fallback)
    }
  }, [pending, limit, count, batch])
  return pending ? limit : count
}

export const HomePage = memo(function HomePage({ formFactor }: { formFactor: FormFactor }) {
  const result = useRemote(() => window.panda.data.home(), [])
  const isPhone = formFactor === 'phone'
  const mobile = formFactor !== 'desktop'
  // Only reserve a board for the carousel while the sidebar is visible.
  const [showSidebar, setShowSidebar] = useState(false)
  useLayoutEffect(() => {
    // Legacy WebViews use a single-column hero in the mobile fallback stylesheet.
    if (formFactor !== 'tablet' || !CSS.supports('padding', 'max(1px, 2px)')) return
    const wide = window.matchMedia('(min-width: 901px) and (orientation: landscape)')
    const update = () => setShowSidebar(wide.matches)
    update()
    if (typeof wide.addEventListener !== 'function') {
      window.addEventListener('resize', update)
      return () => window.removeEventListener('resize', update)
    }
    wide.addEventListener('change', update)
    return () => wide.removeEventListener('change', update)
  }, [formFactor])
  // `home()` answers with what it has: the feed of the last read, or the top of a first read.
  // The feed read behind it, and the shelves that follow, arrive here.
  const [newer, setNewer] = useState<HomeFeed>()
  useEffect(() => window.panda.data.onHome(setNewer), [])
  const { state } = useUser()
  // The featured titles keep their place (and the slide being shown) while shelves arrive below.
  const feed = newer ?? result.data
  const hero = feed?.hero ?? []
  const shelfCount = usePhoneBatch(feed?.shelves.length ?? 0, isPhone ? 2 : 0, '/')
  const unfinished = useMemo(() => continuing(state.history), [state.history])
  const unfinishedIds = useMemo(() => unfinished.map(entry => entry.id), [unfinished])
  const onRemoval = useRemovalFocus(unfinishedIds)
  if (result.error) return <main className="page"><ErrorState error={result.error} retry={result.reload} /></main>
  if (!result.data) return <main className={`page${mobile ? '' : ' page--bleed'}`} aria-busy="true"><div className={mobile ? 'm-hero skel' : 'hero skel'} /><section className="section"><SkeletonGrid count={isPhone ? 6 : 7} /></section></main>
  const data = newer ?? result.data
  const hasShelf = data.shelves.some(shelf => shelf.kind !== 'continue' || unfinished.length > 0)
  if (!data.hero.length && !hasShelf) return <main className="page"><EmptyState text={t.channel.empty} /></main>
  const heroIds = new Set(hero.map(entry => entry.id))
  const sideBoard: RankBoard | undefined = formFactor === 'tablet' && showSidebar && hero.length > 0
    ? (() => {
      const rank = data.shelves.find(shelf => shelf.kind === 'rank')
      if (rank?.kind === 'rank') {
        const board = rank.boards.find(entry => entry.items.every(item => !heroIds.has(item.id))) ?? rank.boards[0]
        if (board) return board
      }
      const card = data.shelves.find(shelf => shelf.kind === 'poster' || shelf.kind === 'wide')
      if (card && 'items' in card) return { title: card.title, more: card.more, items: card.items.slice(0, 5) }
      return undefined
    })()
    : undefined
  return <main className={`page${!mobile && data.hero.length ? ' page--bleed' : ''}`} onClickCapture={onRemoval}
    onKeyDown={event => {
      if (event.repeat && event.key === 'Enter' && (event.target as HTMLElement).closest('.shelf--wide')) event.preventDefault()
    }}>
    <Hero items={hero} phone={mobile} sideBoard={sideBoard} />
    {data.shelves.slice(0, shelfCount).map(shelf => {
      if (shelf.kind === 'continue') return <ContinueShelf key={shelf.id} history={unfinished} />
      if (shelf.kind === 'rank') {
        if (isPhone) return <PhoneRankBoards key={shelf.id} boards={shelf.boards} />
        const boards = shelf.boards.filter(board => board !== sideBoard)
        return boards.length > 0 ? <section className="section rank" key={shelf.id}>{boards.map(board => <div className="rank__col" key={board.title} data-focus-scope={`rank:${board.title}`}><h2 className="rank__title">{board.title}</h2><ol className="rank__list">{board.items.map((item, i) => <li key={item.id}><a className="rank__item" href={`#/detail/${item.id}`}><span className="rank__num">{i + 1}</span><PosterBox item={item} className="rank__thumb" fallback={false} /><span className="rank__text"><span className="rank__name" title={item.title}>{item.title}</span>{rankSub(item) && <span className="rank__sub" title={rankSub(item) ?? undefined}>{rankSub(item)}</span>}</span>{Boolean(item.score) && <span className="rank__score">{item.score!.toFixed(1)}</span>}</a></li>)}</ol></div>)}</section> : null
      }
      if (mobile && shelf.items.length > 0) {
        const wide = shelf.kind === 'wide'
        const items = shelf.items.slice(0, isPhone ? (wide ? 4 : 6) : (wide ? 6 : 12))
        return <section className="section" key={shelf.id} data-focus-scope={shelf.id}>
          <header className="section__head"><h2 className="section__title">{shelf.title}</h2>{shelf.more && <a className="text-btn" href={`#${shelf.more}`}>{t.action.more}<Icon name="chevron-right" /></a>}</header>
          <div className={`grid grid--${wide ? 'wide' : 'poster'}`}>{items.map(item => <MediaCard item={item} wide={wide} key={item.id} />)}</div>
        </section>
      }
      return shelf.items.length > 0 && <Shelf key={shelf.id} focusScope={shelf.id} title={shelf.title} more={shelf.more} wide={shelf.kind === 'wide'}>{shelf.items.map(item => <MediaCard item={item} wide={shelf.kind === 'wide'} key={item.id} />)}</Shelf>
    })}
  </main>
})

function revealFilter(row: HTMLElement, inset = 0) {
  const active = row.querySelector<HTMLElement>('[aria-pressed="true"]')
  if (!active) return
  if (row.parentElement?.hasAttribute('data-expanded')) {
    row.scrollTop = active.offsetTop - (row.clientHeight - active.offsetHeight) / 2
  } else if (active === row.firstElementChild) {
    row.scrollLeft = 0
  } else {
    const width = row.clientWidth - inset
    if (active.offsetLeft < row.scrollLeft || active.offsetLeft + active.offsetWidth > row.scrollLeft + width) {
      row.scrollLeft = active.offsetLeft - (width - active.offsetWidth) / 2
    }
  }
}

function FilterRow({ name, values, selected, onChange, formFactor }: {
  name: 'genre' | 'region' | 'year'; values: string[]; selected?: string; onChange: (value: string) => void; formFactor: FormFactor
}) {
  const [expanded, setExpanded] = useState(false)
  const chips = useRef<HTMLDivElement>(null)
  const tablet = formFactor === 'tablet'
  const limit = name === 'region' ? 9 : 12
  // Some channels have over 100 horizontally scrolling choices. Keep the
  // selected button in its final position when opening a filtered link.
  const selectedIndex = selected ? values.indexOf(selected) : -1
  const batch = formFactor === 'phone' ? 12 : 0
  const count = usePhoneBatch(values.length, batch)
  const end = selected && selectedIndex < 0 ? values.length : Math.max(count, selectedIndex + 1)
  const shown = formFactor === 'desktop' && !expanded ? values.slice(0, limit)
    : end < values.length ? values.slice(0, end) : values
  const visible = selected && !shown.includes(selected) ? [...shown, selected] : shown
  useLayoutEffect(() => {
    const row = chips.current
    if (!row || formFactor === 'desktop') return
    if (tablet) return revealFilter(row)
    // The phone row fades out over the last 20px. Keep the selected label
    // clear of that edge when returning from details or rotating the phone.
    if (!selected) { row.scrollLeft = 0; return }
    // The first ResizeObserver delivery can lag behind the initial WebKit paint.
    revealFilter(row, 20)
    const observer = new ResizeObserver(() => revealFilter(row, 20))
    observer.observe(row)
    // Web fonts can change the width of every year without resizing the row.
    const active = row.querySelector('[aria-pressed="true"]')
    if (active) observer.observe(active)
    return () => observer.disconnect()
  }, [formFactor, tablet, selected, selectedIndex, expanded])
  const expandLabel = expanded ? t.action.collapse : t.action.expand
  const expand = (tablet || (formFactor === 'desktop' && values.length > limit)) && <button type="button" className="text-btn filters__expand"
    aria-expanded={expanded} aria-label={`${t.channel[name]} ${expandLabel}`} onClick={() => setExpanded(value => !value)}>
    {expandLabel}<Icon name={expanded && !tablet ? 'chevron-up' : 'chevron-down'} size="sm" />
  </button>
  return <div className="filters__row" role="group" aria-label={t.channel[name]} data-expanded={dataAttr(expanded)}>
    <span className="filters__label">{t.channel[name]}</span>
    <div className="filters__chips" ref={chips}>
      {['', ...visible].map(value => <button className="chip" key={value} data-wide={dataAttr(tablet && value.length > 5)} aria-pressed={(selected || '') === value} onClick={() => {
        if (tablet) setExpanded(false)
        onChange(formFactor === 'phone' && value === selected ? '' : value)
      }}>{value || t.channel.all}</button>)}
    </div>
    {expand}
  </div>
}

const channelSorts = [
  { value: 'hot', label: t.channel.sortHot }, { value: 'new', label: t.channel.sortNew }, { value: 'score', label: t.channel.sortScore },
] as const

function FilterRows({ filters, query, onChange, formFactor }: {
  filters: ChannelFilters; query: ChannelQuery; onChange: (patch: Partial<ChannelQuery>) => void; formFactor: FormFactor
}) {
  const rows = <div className="filters">
    {formFactor === 'phone' && <div className="filters__row filters__row--sort" role="group" aria-label={t.channel.sortHot}>
      <div className="filters__chips">
        {channelSorts.map(({ value, label }) => (
          <button key={value} className="chip" aria-pressed={query.sort === value} onClick={() => onChange({ sort: value })}>{label}</button>
        ))}
      </div>
      {(query.genre || query.region || query.year) && <button type="button" className="text-btn" onClick={event => {
        if (!event.detail) event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[aria-pressed=true]')?.focus()
        onChange({ genre: undefined, region: undefined, year: undefined })
      }}>{t.action.clearFilters}</button>}
    </div>}
    <FilterRow name="genre" values={filters.genres} selected={query.genre} onChange={genre => onChange({ genre })} formFactor={formFactor} />
    {filters.regions.length > 1 && <FilterRow name="region" values={filters.regions} selected={query.region} onChange={region => onChange({ region })} formFactor={formFactor} />}
    <FilterRow name="year" values={filters.years} selected={query.year} onChange={year => onChange({ year })} formFactor={formFactor} />
  </div>
  if (formFactor !== 'tablet') return rows
  return <TabletFilterPanel query={query} onChange={onChange}>{rows}</TabletFilterPanel>
}

// Toggling the panel reuses the mounted chip rows and their horizontal scroll positions.
function TabletFilterPanel({ children, query, onChange }: {
  children: ReactNode; query: ChannelQuery; onChange: (patch: Partial<ChannelQuery>) => void
}) {
  const [collapsed, setCollapsed] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = panel.current!
    // The label and expand button have fixed widths in every row. Compute one
    // column count for the panel before reading any post-resize chip positions.
    const first = root.querySelector<HTMLElement>('.filters__chips')!
    let previousWidth = 0
    const resize = () => {
      const width = first.clientWidth
      if (!width || width === previousWidth) return
      previousWidth = width
      const columns = String(Math.max(1, Math.floor(width / 78)))
      if (root.style.getPropertyValue('--filter-columns') !== columns) root.style.setProperty('--filter-columns', columns)
      root.querySelectorAll<HTMLElement>('.filters__chips').forEach(row => revealFilter(row))
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(first)
    return () => observer.disconnect()
  }, [])
  const hasFilters = Boolean(query.genre || query.region || query.year)
  return <>
    <div ref={panel} className="filters__panel" data-collapsed={dataAttr(collapsed)} inert={collapsed} aria-hidden={collapsed}>
      <div>{children}</div>
    </div>
    <div className="filters__toolbar">
      <Tabs variant="plain" value={query.sort} items={channelSorts} onChange={value => onChange({ sort: value as ChannelSort })} />
      {hasFilters && <button type="button" className="text-btn" onClick={() => onChange({ genre: undefined, region: undefined, year: undefined })}>{t.action.clearFilters}</button>}
      <button type="button" className="text-btn filters__toggle" aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
        <Icon name="filter" size="sm" />{collapsed ? extra.showFilters : extra.hideFilters}
      </button>
    </div>
  </>
}

/** A poster grid that asks for its next page as the end of the list comes into view. */
function PagedGrid({ load, cacheKey, phone = false }: { load: (cursor?: string) => Promise<Page<MediaItem>>; cacheKey: string; phone?: boolean }) {
  const [pages, setPages] = useState<Page<MediaItem>[]>(() => pageMemory.get(cacheKey)?.pages ?? [])
  const [loading, setLoading] = useState(() => !pageMemory.get(cacheKey)?.pages)
  const [error, setError] = useState<unknown>(null)
  const [revision, setRevision] = useState(0)
  const [moreLoading, setMoreLoading] = useState(false)
  const [moreError, setMoreError] = useState<unknown>(null)
  const sentinel = useRef<HTMLDivElement>(null)
  const epoch = useRef(0)
  const busy = useRef(false)
  useEffect(() => {
    const at = ++epoch.current
    busy.current = false
    if (revision === 0 && pageMemory.get(cacheKey)?.pages) return () => { epoch.current++ }
    setLoading(true); setError(null)
    void load().then(first => {
      if (at !== epoch.current) return
      const nextPages = [first]
      pageMemory.savePages(cacheKey, nextPages); setPages(nextPages)
    }, problem => { if (at === epoch.current) setError(problem) }).finally(() => { if (at === epoch.current) setLoading(false) })
    return () => { epoch.current++ }
  }, [load, cacheKey, revision])
  const next = pages[pages.length - 1]?.next
  const loadMore = useCallback(async () => {
    if (!next || busy.current || loading) return
    const at = epoch.current
    busy.current = true; setMoreLoading(true); setMoreError(null)
    try {
      const page = await load(next)
      if (at === epoch.current) setPages(previous => {
        const nextPages = [...previous, page]
        pageMemory.savePages(cacheKey, nextPages)
        return nextPages
      })
    } catch (error) { if (at === epoch.current) setMoreError(error) }
    finally { if (at === epoch.current) { busy.current = false; setMoreLoading(false) } }
  }, [next, load, loading, cacheKey])
  const items = useMemo(() => {
    const seen = new Set<string>()
    return pages.flatMap(page => page.items).filter(item => { if (seen.has(item.id)) return false; seen.add(item.id); return true })
  }, [pages])
  const visible = usePhoneBatch(items.length, phone ? 9 : 0, cacheKey)
  const complete = visible === items.length
  useEffect(() => {
    if (!complete || !next || moreError || moreLoading || !sentinel.current) return
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting ?? entry.intersectionRatio > 0)) void loadMore() }, { rootMargin: '300px' })
    observer.observe(sentinel.current)
    return () => observer.disconnect()
  }, [complete, next, moreError, moreLoading, loadMore])
  if (loading) return <SkeletonGrid count={phone ? 9 : undefined} />
  if (error) return <ErrorState error={error} retry={() => { pageMemory.reset(cacheKey); setRevision(value => value + 1) }} />
  if (!items.length && !next) return <EmptyState text={t.channel.empty} />
  return <div className="fade-in"><div className="grid grid--poster">{items.slice(0, visible).map(item => <MediaCard item={item} key={item.id} />)}</div>
    {complete && (moreError ? <ErrorState error={moreError} retry={() => void loadMore()} /> : next ? <div ref={sentinel}><Spinner /></div> : <p className="list-end">{t.channel.end}</p>)}
  </div>
}

function ChannelResults({ type, query, cacheKey, phone }: { type: MediaType; query: ChannelQuery; cacheKey: string; phone: boolean }) {
  const queryKey = JSON.stringify(query)
  const load = useCallback((cursor?: string) => window.panda.data.channel(type, query, cursor), [type, queryKey])
  return <PagedGrid key={cacheKey} cacheKey={cacheKey} load={load} phone={phone} />
}

function readChannelQuery(params: URLSearchParams): ChannelQuery {
  const sort = params.get('sort')
  return {
    sort: sort === 'new' || sort === 'score' ? sort : 'hot',
    genre: params.get('genre') || undefined,
    region: params.get('region') || undefined,
    year: params.get('year') || undefined,
  }
}

function channelQuerySearch(query: ChannelQuery) {
  return new URLSearchParams(Object.entries(query).filter(([key, value]) => Boolean(value) && !(key === 'sort' && value === 'hot')) as [string, string][]).toString()
}

export const ChannelPage = memo(function ChannelPage({ type, params, formFactor }: { type: MediaType; params: string; formFactor: FormFactor }) {
  const result = useRemote(() => window.panda.data.filters(type), [type])
  const query = readChannelQuery(new URLSearchParams(params))
  const change = (patch: Partial<ChannelQuery>) => {
    const next = { ...query, ...patch }
    const search = channelQuerySearch(next)
    go(`/channel/${type}${search ? `?${search}` : ''}`, { replace: true })
  }
  const cacheKey = pageMemoryKey(`/channel/${type}`, new URLSearchParams(channelQuerySearch(query)))
  const clear = () => change({ genre: undefined, region: undefined, year: undefined })
  return <main className="page">
    {formFactor !== 'desktop' ? <h1 className="sr-only">{t.nav[type]}</h1> : <header className="page__head">
      <h1 className="page__title">{t.nav[type]}</h1>
      <div className="page__tools">
        {(query.genre || query.region || query.year) && <button className="text-btn filters__clear" onClick={clear}>
          <Icon name="close" size="sm" />{t.action.clearFilters}
        </button>}
        <Tabs variant="plain" value={query.sort} items={channelSorts} onChange={value => change({ sort: value as ChannelSort })} />
      </div>
    </header>}
    {result.error ? <ErrorState error={result.error} retry={result.reload} /> : result.data ? <>
      <FilterRows filters={result.data} query={query} onChange={change} formFactor={formFactor} />
      <ChannelResults type={type} query={query} cacheKey={cacheKey} phone={formFactor === 'phone'} />
    </> : <SkeletonGrid count={formFactor === 'phone' ? 9 : undefined} />}
  </main>
})

function Synopsis({ text, mobileItem }: { text: string; mobileItem?: Detail }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const summary = useRef<HTMLDivElement>(null)
  const previousHeight = useRef<number | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflow, setOverflow] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const check = () => { if (!expanded) setOverflow(el.scrollHeight > el.clientHeight + 2) }
    const observer = new ResizeObserver(check)
    observer.observe(el)
    void document.fonts.ready.then(check)
    check()
    return () => observer.disconnect()
  }, [text, expanded])
  const paragraph = <p className="detail__synopsis" ref={ref} data-clamped={dataAttr(!expanded)}>{text}</p>
  useLayoutEffect(() => {
    const element = summary.current
    const from = previousHeight.current
    previousHeight.current = null
    if (!element || from === null || !element.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const to = element.getBoundingClientRect().height
    if (Math.abs(to - from) < 1) return
    const style = getComputedStyle(element)
    const animation = element.animate([{ height: from + 'px' }, { height: to + 'px' }], {
      duration: parseFloat(style.getPropertyValue('--dur-3')),
      easing: style.getPropertyValue('--ease-out').trim(),
    })
    return () => animation.cancel()
  }, [expanded, text])
  const toggle = () => {
    previousHeight.current = summary.current?.getBoundingClientRect().height ?? null
    setExpanded(value => !value)
  }
  if (!mobileItem) return <>{paragraph}{overflow && <button className="text-btn detail__more" onClick={toggle}>{expanded ? t.action.collapse : t.action.expand}</button>}</>
  const { directors, cast } = mobileItem
  const hasCredits = Boolean(directors?.length || cast?.length)
  if (!hasCredits && !text) return null
  return <div className="watch-summary" ref={summary}>
    <div className="watch-summary__intro">
      {text ? paragraph : <span>{t.detail.cast}</span>}
      {(overflow || hasCredits) && <button type="button" className="watch-summary__toggle" aria-expanded={expanded} onClick={toggle}
        aria-label={`${expanded ? t.action.collapse : t.action.expand}${text ? extra.synopsis : t.detail.cast}`}><Icon name="chevron-down" size="sm" /></button>}
    </div>
    {expanded && hasCredits && <dl className="credits fade-in">
      {directors?.length ? <div><dt>{t.detail.director}</dt><dd>{directors.join('、')}</dd></div> : null}
      {cast?.length ? <div><dt>{t.detail.starring}</dt><dd>{cast.map(person => person.name).join('、')}</dd></div> : null}
    </dl>}
  </div>
}

function EpisodeSection({ item, current, pageKey }: { item: MediaItem; current?: number; pageKey: string }) {
  const ranges = useMemo(() => episodeRanges(item.episodes ?? 0, item.episodeNumbers), [item.episodes, item.episodeNumbers])
  const [selected, setSelected] = useState(() => {
    // The player may have closed before its first frame. Restore the group independently of progress.
    const anchor = pageMemory.get(pageKey)?.anchor
    if (!anchor || !('episode' in anchor)) return
    const number = episodeToPlay(item, anchor.episode, anchor.issue)
    if (anchor.issue ? item.episodeKeys?.[number - 1] !== anchor.issue : number !== anchor.episode) return
    return { from: rangeOf(ranges, number)?.from, current }
  })
  const jump = useEpisodeJump(item, (number, key) => go(episodePath(item.id, number, key)))
  const from = selected?.current === current ? selected?.from : undefined
  const range = ranges.find(value => value.from === from) ?? rangeOf(ranges, current)
  if (!range) return null
  return <section className="section">
    <header className="section__head">
      <div className="section__title-row">
        <h2 className="section__title">{t.detail.episodes}</h2>
        <span className="watch-eps__count">{episodeCountText(item)}</span>
        {jump.trigger}
      </div>
      <EpisodeRangeBar ranges={ranges} activeFrom={range.from} onSelect={from => { jump.hide(); setSelected({ from, current }) }} />
    </header>
    {jump.form}
    <div className="section__body">
      <div className={`${item.episodeTitles?.length ? 'eplist eplist--cols' : 'eps'} fade-in`} key={range.from}>
        <EpisodeCells item={item} current={current} from={range.from} to={range.to} />
      </div>
    </div>
  </section>
}

export function MobileWatchPage({ id, initialEpisode, initialKey, tablet, startFullscreen, fullscreen, fullscreenView }: {
  id: string; initialEpisode: number; initialKey?: string; tablet: boolean; startFullscreen: boolean; fullscreen: boolean; fullscreenView: boolean
}) {
  const [episodesOpen, setEpisodesOpen] = useState(false)
  const [selected, setSelected] = useState<{ episode: number; key?: string; manual?: boolean }>(() => ({ episode: initialEpisode, key: initialKey }))
  const [currentEpisode, setCurrentEpisode] = useState<number | undefined>(initialEpisode || undefined)
  const result = useRemote(() => window.panda.data.subject(id), [id])
  const enriched = useRemote(() => window.panda.data.detail(id), [id])
  const artwork = result.data && (enriched.data ?? result.data)
  useEffect(() => { if (artwork) pageMemory.updateRecommendations([artwork]) }, [artwork])
  const rotatePlayer = window.panda.window.rotatePlayerInPage
  const stage = useRef<HTMLDivElement>(null)
  const previousView = useRef(fullscreenView)
  useLayoutEffect(() => {
    if (previousView.current === fullscreenView) return
    previousView.current = fullscreenView
    const element = stage.current
    if (!element || !rotatePlayer) return
    // Don't measure danmu while the player is between coordinate systems.
    element.dataset.turn = fullscreenView ? 'enter' : 'exit'
    if (window.panda.window.animatePlayerRotation && matchMedia('(orientation: portrait) and (prefers-reduced-motion: no-preference)').matches) {
      const finish = () => { delete element.dataset.turn }
      const ended = (event: AnimationEvent) => {
        if (event.animationName === 'player-expand' || event.animationName === 'player-collapse') finish()
      }
      element.addEventListener('animationend', ended)
      const timeout = window.setTimeout(finish, 320)
      return () => {
        element.removeEventListener('animationend', ended)
        clearTimeout(timeout)
        finish()
      }
    }
    const frame = requestAnimationFrame(() => { delete element.dataset.turn })
    return () => {
      cancelAnimationFrame(frame)
      delete element.dataset.turn
    }
  }, [fullscreenView, rotatePlayer])
  const notify = useNotify()
  const exitFullscreen = useCallback(() => {
    void window.panda.window.fullscreen(false).catch(error => notify(errorText(error)))
  }, [notify])

  useEffect(() => {
    if (startFullscreen) {
      void window.panda.window.fullscreen(true).catch(error => notify(errorText(error)))
    }
    return () => {
      void window.panda.window.fullscreen(false).catch(() => {})
    }
  }, [startFullscreen, notify])

  useBackHandler(fullscreen, exitFullscreen)
  useLayoutEffect(() => { if (fullscreen) setEpisodesOpen(false) }, [fullscreen])

  useEffect(() => {
    if (initialEpisode > 0) {
      setSelected({ episode: initialEpisode, key: initialKey })
      setCurrentEpisode(initialEpisode)
    }
  }, [initialEpisode, initialKey])

  const selectEpisode = useCallback((episode: number, key?: string, manual = true) => {
    setEpisodesOpen(false)
    setSelected({ episode, key, manual })
    setCurrentEpisode(episode || undefined)
  }, [])

  const leaveLoading = () => {
    if (dismissBackLayer()) return
    if (fullscreen) exitFullscreen()
    else back('/')
  }

  return <main className="mobile-watch" data-fullscreen={dataAttr(fullscreen)} data-fullscreen-view={dataAttr(fullscreenView)}
    data-rotate-player={dataAttr(rotatePlayer)} data-animate-rotation={dataAttr(window.panda.window.animatePlayerRotation)}>
    <div className="mobile-watch__stage" ref={stage}>
      <MediaImage src={artwork?.backdrop ?? artwork?.poster} className="mobile-watch__ambient" />
      <div className="mobile-watch__player">
        <Suspense fallback={<div className="player" data-embedded="" data-mini={dataAttr(!fullscreenView)} aria-busy="true" data-waiting="">
          <header className="player__top"><IconButton name="arrow-left" className="icon-btn--lg" label={fullscreen ? t.player.exitFullscreen : t.action.back} onClick={leaveLoading} /></header>
          <div className="player__center"><span className="spinner" role="status" aria-label={extra.loading} /></div>
        </div>}>
          <WatchPlayer
            id={id}
            episode={selected.episode}
            requestedKey={selected.key}
            embedded
            fullscreenLayout={fullscreenView}
            manualSelection={selected.manual}
            onEpisodeChange={setCurrentEpisode}
            onSelectEpisode={selectEpisode}
          />
        </Suspense>
      </div>
    </div>
    <div className="mobile-watch__info" inert={fullscreen || fullscreenView}>
      <MobileWatchInfo id={id} tablet={tablet} subject={result.data} detail={enriched.data}
        subjectError={result.error ? <ErrorState error={result.error} retry={result.reload} /> : null}
        detailError={enriched.error ? <ErrorState error={enriched.error} retry={enriched.reload} /> : null}
        currentEpisode={currentEpisode} selectEpisode={selectEpisode}
        episodesOpen={episodesOpen && !fullscreen} setEpisodesOpen={setEpisodesOpen} />
    </div>
  </main>
}

// Native rotation changes the stage twice. Keep the mounted details and their scroll position.
const MobileWatchInfo = memo(function MobileWatchInfo({
  id, tablet, subject, detail, subjectError, detailError, currentEpisode, selectEpisode, episodesOpen, setEpisodesOpen,
}: {
  id: string; tablet: boolean; subject?: MediaItem; detail?: Detail; subjectError: ReactNode; detailError: ReactNode
  currentEpisode?: number; selectEpisode: (episode: number, key?: string) => void
  episodesOpen: boolean; setEpisodesOpen: (value: boolean) => void
}) {
  const related = useRemote(() => window.panda.data.related(id), [id])
  const availability = useCatalogueQuery(id, retry => window.panda.data.availability(id, undefined, undefined, retry))
  const { state } = useUser()
  const history = state.history.find(entry => entry.id === id)
  // Opening the picker leaves the virtualized preview and its snap positions unchanged.
  const item = useMemo<Detail | undefined>(() => subject ? { ...(detail ?? subject), ...availability.data,
    ...(subject.type === 'variety' ? { unit: '期' as const } : {}) } : undefined, [subject, detail, availability.data])
  const historyEpisode = history && (availability.data ? episodeToPlay(availability.data, history.episode, history.episodeKey) : history.episode)
  const activeEpisode = currentEpisode ?? historyEpisode ?? 1
  const showEpisodes = Boolean(episodesOpen && item?.episodes)
  const episodesButton = useRef<HTMLButtonElement>(null)
  const openEpisodes = useCallback(() => startTransition(() => setEpisodesOpen(true)), [setEpisodesOpen])
  const closeEpisodes = useCallback(() => {
    setEpisodesOpen(false)
    requestAnimationFrame(() => episodesButton.current?.focus({ preventScroll: true }))
  }, [setEpisodesOpen])
  useBackHandler(episodesOpen, closeEpisodes)

  return <>
    <div className="mobile-watch__body" inert={showEpisodes} aria-hidden={showEpisodes}>
      {subjectError ? subjectError : !item ? <div className="watch-head watch-head--loading" aria-busy="true">
        <span className="skel skel--text" />
        <span className="skel skel--text skel--short" />
      </div> : <>
        <section className="watch-head">
          <div className="watch-head__row">
            <h1 className="watch-head__title">{item.title}</h1>
            <FavoriteButton item={item} compact />
          </div>
          <MetaRow item={item} className="watch-head__meta" region max={4} completion />
          <Synopsis text={item.synopsis ?? ''} mobileItem={item} />
        </section>
        {availability.loading && !availability.data && item.type !== 'movie'
          ? <section className="section"><Spinner /></section>
          : availability.error && item.type !== 'movie'
            ? <section className="section"><ErrorState error={availability.error} retry={availability.reload} /></section>
            : <EpisodePreview item={item} current={activeEpisode} onSelect={selectEpisode} tablet={tablet}
              trigger={episodesButton} onOpen={openEpisodes} />}
        <Cast people={item.people?.length ? item.people : item.cast} />
        {detailError && <section className="section">{detailError}</section>}
        {related.error
          ? <section className="section"><ErrorState error={related.error} retry={related.reload} /></section>
          : related.data?.length
            ? <section className="section"><header className="section__head"><h2 className="section__title">{t.detail.related}</h2></header><div className="grid grid--poster">{related.data.slice(0, 9).map(entry => <MediaCard key={entry.id} item={entry} />)}</div></section>
            : null}
      </>}
    </div>
    {showEpisodes && item && <section className="episode-sheet" aria-label={extra.allEpisodes} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); closeEpisodes() }
    }}>
      <EpisodePicker item={item} current={activeEpisode} onSelect={selectEpisode}
        title={<h2 className="section__title">{t.detail.episodes}</h2>}
        close={<button type="button" className="icon-btn" aria-label={t.action.close} onClick={closeEpisodes} autoFocus><Icon name="close" /></button>} />
    </section>}
  </>
})

export function DetailPage({ id, pageKey }: { id: string; pageKey: string }) {
  const [prepareAt] = useState(() => performance.now() + DWELL_MS)
  const result = useRemote(() => window.panda.data.subject(id), [id])
  const enriched = useRemote(() => window.panda.data.detail(id), [id])
  const metadata = enriched.data ?? result.data
  useEffect(() => { if (metadata) pageMemory.updateRecommendations([metadata]) }, [metadata])
  const related = useRemote(() => window.panda.data.related(id), [id])
  const availability = useCatalogueQuery(id, retry => window.panda.data.availability(id, undefined, undefined, retry))
  const { state } = useUser()
  const history = state.history.find(entry => entry.id === id)
  const preferredEpisode = history?.episode ?? 1
  const historyEpisode = availability.data ? episodeToPlay(availability.data, preferredEpisode, history?.episodeKey) : preferredEpisode
  const historyKey = availability.data?.episodeKeys?.[historyEpisode - 1]
  const hasAvailability = Boolean(availability.data)
  // Someone who stays on the page is likely to press play: the source for the episode they
  // would get is chosen meanwhile, so the picture comes at once. A failure here is not theirs to see.
  useEffect(() => {
    if (!hasAvailability) return
    const timer = setTimeout(() => void window.panda.data.playback(id, historyEpisode,
      playbackPreferences.wantedQuality(), historyKey).catch(() => {}), Math.max(0, prepareAt - performance.now()))
    return () => clearTimeout(timer)
  }, [id, prepareAt, hasAvailability, historyEpisode, historyKey])
  if (result.error) return <main className="page"><ErrorState error={result.error} retry={result.reload} /></main>
  if (!result.data) return <main className="page"><SkeletonGrid count={7} /></main>
  const item: Detail = { ...(enriched.data ?? result.data), ...availability.data }
  return <main className="page page--bleed">
    <div className="detail__backdrop"><MediaImage src={item.backdrop ?? item.poster} className="detail__bg" eager ambient={!item.backdrop} /><div className="detail__shade" /></div>
    <div className="detail__head"><PosterBox item={item} className="detail__poster" /><div className="detail__info"><div className="detail__identity"><h1 className="detail__title">{item.title}</h1>
      {item.originalTitle && item.originalTitle !== item.title && <div className="detail__orig">{item.originalTitle}</div>}<MetaRow item={item} className="detail__meta" region max={3} completion /></div>
      <div className="detail__body"><div className="detail__actions"><a className="btn btn--primary btn--lg" href={`#/play/${id}`}><Icon name="play" />{playLabel(item, history)}</a><FavoriteButton item={item} /></div>
      {item.synopsis && <Synopsis text={item.synopsis} />}
      {(item.directors?.length || item.cast?.length) ? <dl className="credits">{item.directors?.length ? <div><dt>{t.detail.director}</dt><dd>{item.directors.join(' / ')}</dd></div> : null}{item.cast?.length ? <div><dt>{t.detail.starring}</dt><dd>{item.cast.map(person => person.name).join(' / ')}</dd></div> : null}</dl> : null}</div>
    </div></div>
    {availability.loading && !availability.data && item.type !== 'movie' ? <section className="section"><Spinner /></section> : availability.error && item.type !== 'movie' ? <section className="section"><ErrorState error={availability.error} retry={availability.reload} /></section> : <EpisodeSection item={item} current={history && historyEpisode} pageKey={pageKey} />}
    <Cast people={item.people?.length ? item.people : item.cast} />
    {Boolean(enriched.error) && <section className="section"><ErrorState error={enriched.error} retry={enriched.reload} /></section>}
    {related.error ? <section className="section"><ErrorState error={related.error} retry={related.reload} /></section> : related.data?.length ? <Shelf title={t.detail.related}>{related.data.map(entry => <MediaCard key={entry.id} item={entry} />)}</Shelf> : null}
  </main>
}

export function RecoveryPage({ error }: { error: unknown }) {
  const user = useUser()
  const recovery = useRemote(() => window.panda.user.recovery(), [])
  const confirm = useConfirm()
  const notify = useNotify()
  const [busy, setBusy] = useState(false)
  const restore = async (backup: boolean) => {
    if (!await confirm({ title: backup ? extra.restoreConfirm : extra.resetConfirm, confirm: backup ? extra.restoreBackup : extra.resetData, danger: !backup })) return
    setBusy(true)
    try { await window.panda.user.recover(backup); user.reload() }
    catch (problem) { notify(errorText(problem)); recovery.reload() }
    finally { setBusy(false) }
  }
  const exportFile = async () => {
    setBusy(true)
    try { if ((await window.panda.user.exportRecovery()).status === 'saved') notify(extra.recoveryExported) }
    catch (problem) { notify(errorText(problem)) }
    finally { setBusy(false) }
  }
  if (!recovery.data?.needed) return <main className="page"><ErrorState error={recovery.error ?? error} retry={user.reload} /></main>
  return <main className="page"><header className="page__head"><h1 className="page__title">{extra.stateCorrupt}</h1></header><div className="settings__body">
    <p>{recovery.data.canExport === false ? extra.mobileRecoveryDescription : extra.recoveryDescription}</p><div className="detail__actions">
      {recovery.data.canExport !== false && <button className="btn" disabled={busy} onClick={() => void exportFile()}>{extra.exportRecovery}</button>}
      {recovery.data.canRestore && <button className="btn btn--primary" disabled={busy} onClick={() => void restore(true)}>{extra.restoreBackup}</button>}
      <button className="btn btn--danger" disabled={busy} onClick={() => void restore(false)}>{extra.resetData}</button>
      <button className="btn btn--ghost" disabled={busy} onClick={user.reload}>{t.action.retry}</button>
    </div></div></main>
}

function useCatalogueQuery<T>(id: string, load: (userRetry: boolean) => Promise<T>) {
  const revision = useCatalogueRevision(id)
  // A refresh publishes its own revision. Only the button press may bypass the cache.
  const retry = useRef(false)
  const result = useRemote(() => {
    const requested = retry.current
    retry.current = false
    return load(requested)
  }, [id, revision], true)
  return { ...result, reload: () => { retry.current = true; result.reload() } }
}

/** Profile and credits load independently. A profile retry should preserve the open work cards. */
export function PersonPage({ id }: { id: string }) {
  const person = useRemote(() => window.panda.data.person(id), [id])
  const load = useCallback((cursor?: string) => window.panda.data.personWorks(id, cursor), [id])
  return <main className="page"><header className="page__head page__head--person">
    {person.error ? <>
      <h1 className="page__title">{extra.personWorks}</h1>
      <span role="status">{extra.personInfoUnavailable}</span>
      <button className="btn btn--sm" onClick={person.reload}>{t.action.retry}</button>
    </> : <>
      <span className="cast__avatar">{person.data && <MediaImage src={person.data.photo} eager fallback={avatarText(person.data.name)} />}</span>
      <div className="page__heading"><div className="page__kicker">{extra.personWorks}</div><h1 className="page__title">{person.data?.name ?? extra.loading}</h1></div>
    </>}
  </header><PagedGrid load={load} cacheKey={`/person/${id}`} /></main>
}

export function SearchPage({ query, selectedType, formFactor }: { query: string; selectedType: string | null; formFactor: FormFactor }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    // Start Tab navigation at the results, without moving focus again as previews arrive.
    if (formFactor === 'desktop' && document.activeElement === document.body) heading.current?.focus({ preventScroll: true })
  }, [query, formFactor])
  const result = useRemote<SearchResults>(async preview => {
    if (!query) return { items: [] }
    const { data } = window.panda
    return data.searchResults ? data.searchResults(query, preview) : { items: await data.search(query) }
  }, [query], true, query)
  const data = result.data
  useEffect(() => { if (data) pageMemory.updateRecommendations(data.items) }, [data])
  const isPhone = formFactor === 'phone'
  const setType = (value: string) => {
    if (value !== (selectedType ?? '')) go(searchPath(query) + (value ? '&type=' + value : ''), { replace: true })
  }
  const { state } = useUser()
  const present = mediaTypes.filter(value => data?.items.some(item => item.type === value))
  const type = present.find(value => value === selectedType) ?? ''
  const tabs = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const row = tabs.current
    if (!row) return
    const active = row.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!active) return
    const observer = new ResizeObserver(() => {
      const bounds = row.getBoundingClientRect()
      const selected = active.getBoundingClientRect()
      if (selected.left < bounds.left || selected.right > bounds.right) {
        row.scrollLeft += selected.left - bounds.left - (bounds.width - selected.width) / 2
      }
    })
    observer.observe(row)
    observer.observe(active)
    return () => observer.disconnect()
  }, [type, isPhone, present.length])
  const rows = (data?.items ?? []).filter(item => !type || item.type === type)
  const actors = useMemo(() => (data?.actors ?? []).map(actor => ({
    ...actor, works: new Set(actor.workIds),
  })), [data?.actors])
  const credited = useMemo(() => new Set(actors.flatMap(actor => actor.workIds)), [actors])
  const other = rows.filter(item => !credited.has(item.id))
  const best = other[0]
  const hasAny = Boolean(best) || actors.length > 0
  const warning = result.error && hasAny ? errorText(result.error) : data?.warning?.message
  const warningText = formFactor === 'desktop' ? `${extra.partialSearch} · ${warning}` : extra.partialSearch
  const exact = best && best.title.toLowerCase().includes(query.trim().toLowerCase())
  const action = exact ? playLabel(best, state.history.find(entry => entry.id === best.id)) : t.action.play
  const cards = exact ? other.slice(1) : other
  return <main className="page">
    {isPhone ? <>
      <h1 className="sr-only">{query || t.search.label}</h1>
      {present.length > 1 && <div className="m-search-tabs" ref={tabs}><Tabs variant="plain" value={type} items={[{ value: '', label: t.search.all }, ...present.map(value => ({ value, label: t.nav[value] }))]} onChange={setType} /></div>}
    </> : <header className="page__head"><div className="page__heading"><div className="page__kicker">{t.search.results}</div><h1 ref={heading} tabIndex={-1} className="page__title">{query || t.search.label}</h1></div>{present.length > 1 && <div className="page__tools"><Tabs variant="plain" value={type} items={[{ value: '', label: t.search.all }, ...present.map(value => ({ value, label: t.nav[value] }))]} onChange={setType} /></div>}</header>}
    {warning && <div className="setrow search-warning" role="status" aria-busy={result.loading}>
      <span className="setrow__label">{result.loading ? extra.loading : warningText}</span>
      <button className="btn btn--sm" onClick={result.reload} disabled={result.loading}>{t.action.retry}</button>
    </div>}
    {actors.map(actor => {
      const works = rows.filter(item => actor.works.has(item.id))
      if (type && !works.length) return null
      return <section className="actor-results" key={actor.id}>
        <h2 className="actor-results__title">
          <a href={'#/person/' + actor.id}>{actor.name}</a>
          {works.length > 0 && <span>{extra.actingWorks}</span>}
          <a className="text-btn" href={'#/person/' + actor.id}>{extra.personWorks}</a>
        </h2>
        {works.length > 0 && <div className="grid grid--poster">{works.map(item => <MediaCard item={item} key={item.id} showEdition />)}</div>}
      </section>
    })}
    {actors.length > 0 && best && <h2 className="actor-results__title">{extra.otherResults}</h2>}
    {!best && actors.length ? null : !best ? result.loading ? <SkeletonGrid count={isPhone ? 6 : undefined} /> : result.error ? <ErrorState error={result.error} retry={result.reload} context={extra.searchIncomplete} /> : <EmptyState icon="search-x" text={t.search.empty}>
      <button className="btn" onClick={() => {
        const input = document.querySelector<HTMLInputElement>('.search input[role="combobox"]')
        input?.focus()
        input?.select()
      }}>{extra.editSearch}</button>
    </EmptyState> : <div className="fade-in">
      {exact && <div className="feature">
        <a className="poster feature__poster" href={`#/detail/${best.id}`} tabIndex={-1} aria-label={best.title}>
          <MediaImage src={best.poster} eager fallback={<span className="card__fallback">
            <span className="sr-only">{best.title}</span>
            <Icon name={best.type === 'movie' ? 'film' : 'tv'} size="xl" />
          </span>} />
        </a>
        <div>
          <div className="feature__heading">
            <h2 className="feature__title"><a href={`#/detail/${best.id}`} title={best.title}>{best.title}</a></h2>
            <span className="feature__kind">{t.nav[best.type]}</span>
          </div>
          <MetaRow item={best} className="feature__meta" region />
          {(best.synopsis || best.tagline) && <p className="feature__tagline">{best.synopsis || best.tagline}</p>}
          <div className="feature__actions">
            <a className="btn btn--primary" href={`#/play/${best.id}`} aria-label={action}><Icon name="play" />{isPhone && action !== t.action.play ? extra.resumeShort : action}</a>
            <a className="btn" href={`#/detail/${best.id}`}>{t.action.detail}</a>
            <FavoriteButton key={best.id} item={best} featured />
          </div>
        </div>
      </div>}
      {cards.length > 0 && <div className="grid grid--poster">{cards.map(item => <MediaCard key={item.id} item={item} showEdition />)}</div>}
    </div>}
  </main>
}

function HistorySync({ setting = false }: { setting?: boolean }) {
  const { state, dispatch } = useUser()
  const confirm = useConfirm()
  const notify = useNotify()
  const [busy, setBusy] = useState(false)
  const enabled = !!state.settings.lanHistory
  const sync = window.panda.syncHistory
  if (!sync) return null
  const run = async () => {
    if (!enabled && !await confirm({
      title: extra.historyEnable, description: extra.historyPrivacy, confirm: setting ? extra.historyAllow : extra.historyEnableNow,
    })) return
    setBusy(true)
    try {
      if (setting || !enabled) await dispatch({ type: 'settings', patch: { lanHistory: !enabled } })
      if (setting) return
      const { synced, failed } = await sync()
      notify(synced ? fmt(failed ? extra.historyPartial : extra.historySuccess, { n: synced, failed })
        : failed ? extra.historyError : extra.historyEmpty)
    } catch { notify(extra.historyError) }
    finally { setBusy(false) }
  }
  if (setting) return <div className="setrow">
    <span className="setrow__label">{extra.historySharing}</span>
    <button type="button" role="switch" className="switch" aria-label={extra.historySharing} aria-checked={enabled}
      data-checked={dataAttr(enabled)} disabled={busy} onClick={() => void run()}><span className="switch__thumb" /></button>
  </div>
  return <button type="button" className="text-btn" disabled={busy} aria-busy={busy} onClick={() => void run()}>
    {busy ? extra.historyBusy : extra.historySync}
  </button>
}

export function useClearRecords(kind: 'history' | 'searches') {
  const { state, dispatch } = useUser()
  const confirm = useConfirm()
  const notify = useNotify()
  return async ({ currentTarget: trigger }: React.MouseEvent<HTMLButtonElement>) => {
    const route = location.hash
    const active = () => kind === 'history' ? trigger.isConnected : location.hash === route
    let expected = state
    let title = kind === 'history' ? t.me.clearHistoryTitle : t.settings.clearSearchesTitle
    try {
      while (active() && expected[kind].length) {
        const description = fmt(extra.clearRecords, { n: expected[kind].length })
        if (!await confirm({ title, description, confirm: t.action.clear, danger: true }) || !active()) return
        expected = await dispatch(kind === 'history'
          ? { type: 'history:clear', expected: expected.history }
          : { type: 'search:clear', expected: expected.searches })
        if (!expected[kind].length) { notify(t.toast.cleared); return }
        title = kind === 'history' ? extra.historyChanged : extra.searchesChanged
      }
    } catch (error) { notify(errorText(error)) }
  }
}

export const LibraryPage = memo(function LibraryPage({ historyTab, phone }: { historyTab: boolean; phone: boolean }) {
  const route = useRoute()
  const { state } = useUser()
  const clearHistory = useClearRecords('history')
  const ids = useMemo(() => historyTab ? state.history.map(entry => entry.id) : state.favorites, [historyTab, state.history, state.favorites])
  const [managing, setManaging] = useState(false)
  const manageButton = useRef<HTMLButtonElement>(null)
  const onRemoval = useRemovalFocus(ids)
  const finishManaging = () => {
    setManaging(false)
    manageButton.current?.focus()
  }
  useBackHandler(managing, finishManaging)
  useEffect(() => {
    if (historyTab || !ids.length) setManaging(false)
  }, [historyTab, ids.length])
  return <main className="page" onKeyDown={event => {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
    if (managing && event.key === 'Escape') {
      event.preventDefault()
      finishManaging()
    }
  }} onClickCapture={onRemoval}>
    <h1 className="sr-only">{historyTab ? t.me.history : t.me.favorites}</h1>
    <header className="page__head"><Tabs variant="title" value={historyTab ? 'history' : 'favorites'} items={[{ value: 'favorites', label: t.me.favorites }, { value: 'history', label: t.me.history }]} onChange={value => go(value === 'history' ? '/me/history' : '/me', { replace: true })} />
    <div className="page__tools">
      {historyTab && <HistorySync />}
      {historyTab && state.history.length > 0 && <button className="text-btn" onClick={clearHistory}>{t.action.clear}</button>}
      {!historyTab && ids.length > 0 && <button ref={manageButton} className="text-btn" onClick={() => setManaging(value => !value)}>{managing ? extra.finishManaging : extra.manageFavorites}</button>}
    </div></header>
    <LibraryResults key={route.key} cacheKey={pageMemoryKey(route.path, route.query)} ids={ids} historyTab={historyTab} history={state.history} phone={phone} managing={managing} />
  </main>
})

function LibraryResults({ ids, historyTab, history, cacheKey, phone, managing }: { ids: string[]; historyTab: boolean; history: HistoryEntry[]; cacheKey: string; phone: boolean; managing: boolean }) {
  const mobile = isMobilePlatform(window.panda?.app.platform)
  const removeFavorite = useRemoveFavorite()
  const { state: { favoriteListings } } = useUser()
  const recovered = useMemo(() => historyTab
    ? history.filter(entry => entry.catalogue || favoriteListings[entry.id]).map(entry => entry.id)
    : ids.filter(id => favoriteListings[id]), [historyTab, history, favoriteListings, ids])
  const result = usePagedLibrary(ids, cacheKey, recovered)
  const visible = usePhoneBatch(result.items.length, phone ? 9 : 0, cacheKey)
  const complete = visible === result.items.length
  const items = useMemo(() => result.items.slice(0, visible), [result.items, visible])
  const removedFailure = useRef<{ id: string; index: number; button: HTMLButtonElement } | null>(null)
  const rememberFailure = (event: React.MouseEvent<HTMLElement>) => {
    const button = event.target
    if (event.detail !== 0 || !(button instanceof HTMLButtonElement) || !button.dataset.removeId) return
    const id = button.dataset.removeId
    const index = result.failures.findIndex(row => row.id === id)
    removedFailure.current = { id, index, button }
  }
  useLayoutEffect(() => {
    const removed = removedFailure.current
    if (!removed || ids.includes(removed.id) || result.loading || !complete) return
    // Wait for the library snapshot as well as the user-state notification.
    if (result.failures.some(row => row.id === removed.id)) return
    removedFailure.current = null
    if (document.activeElement !== document.body && document.activeElement !== removed.button) return
    const neighbor = result.failures[removed.index] ?? result.failures.at(-1)
    const lastCard = items.at(-1)
    const selector = neighbor ? `[data-retry-id="${CSS.escape(neighbor.id)}"]`
      : lastCard ? `.card[data-id="${CSS.escape(lastCard.id)}"] .card__link`
        : '[role="tab"][aria-selected="true"]'
    const target = document.querySelector<HTMLElement>('main ' + selector)
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [ids, items, result.failures, result.loading, complete])
  const retryTarget = useRef<{ ids: Set<string>; button: HTMLButtonElement; focus: Element | null } | null>(null)
  const retry = (button: HTMLButtonElement, id?: string) => {
    // A tap in WebKit can leave focus on the scroll container or the previous control.
    retryTarget.current = { ids: new Set(id ? [id] : result.failures.map(failure => failure.id)), button, focus: document.activeElement }
    result.retry(id)
  }
  const sentinel = useRef<HTMLDivElement>(null)
  const more = useRef(result.more)
  more.current = result.more
  useEffect(() => {
    const pending = retryTarget.current
    if (!pending || result.loading || !complete) return
    retryTarget.current = null
    if (document.activeElement !== document.body && document.activeElement !== pending.focus) return
    const restored = items.find(item => pending.ids.has(item.id))
    const target = restored
      ? document.querySelector<HTMLElement>(`.card[data-id="${CSS.escape(restored.id)}"] .card__link`)
      : pending.button
    if (!target?.isConnected) return
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [items, result.loading, complete])
  useEffect(() => {
    if (!complete || !result.hasMore || result.loading || result.error || !sentinel.current) return
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting ?? entry.intersectionRatio > 0)) more.current() }, { rootMargin: '300px' })
    observer.observe(sentinel.current)
    return () => observer.disconnect()
  }, [complete, result.hasMore, result.loading, result.error])
  const positions = useMemo(() => new Map(ids.map((id, index) => [id, index])), [ids])
  const byId = new Map(items.map(item => [item.id, item]))
  // A state update can remove a row a render before its cached card disappears.
  const shownHistory: HistoryEntry[] = []
  if (historyTab) for (const item of items) {
    const index = positions.get(item.id)
    if (index !== undefined) shownHistory.push(history[index])
  }
  const failureText = (code: string) => code === 'NOT_FOUND' ? extra.notFound : code === 'TIMEOUT' ? extra.timeout : code === 'NETWORK' ? t.state.offline : code === 'RATE_LIMITED' ? extra.rateLimited : extra.unavailable
  return <>
    {!result.loaded && result.loading ? <SkeletonGrid wide={historyTab} /> : items.length ? historyTab ? groupHistory(shownHistory).map(group =>
      <section className="group" key={group.label}><h2 className="group__label">{group.label}</h2><div className="grid grid--wide">
        {group.items.map(entry => <ContinueCard history={entry} item={byId.get(entry.id)!} key={entry.id} />)}
      </div></section>) : <div className="grid grid--poster">{items.map(item => <MediaCard item={item} key={item.id} onRemove={managing ? removeFavorite : undefined} />)}</div>
      : !ids.length ? <EmptyState icon={historyTab ? 'history' : 'bookmark'} text={historyTab ? t.me.emptyHistory : t.me.emptyFavorites}>
        <a className="btn" href="#/search"><Icon name="search" size="sm" />{extra.findTitle}</a>
      </EmptyState> : null}
    {result.failures.length > 0 && <section className="setgroup library-failures" aria-busy={result.loading} onClickCapture={rememberFailure}>
      <div className="library-failures__head">
        <h2 className="setgroup__label">{extra.partialMetadata}（{result.failures.length}）</h2>
        {result.failures.length > 1 && <button className="btn btn--sm" disabled={result.loading} onClick={event => retry(event.currentTarget)}>{extra.retryAll}</button>}
      </div>
      {result.failures.map(failure => {
      const position = positions.get(failure.id)
      if (position === undefined) return null
      const index = position + 1
      return <div className="setrow" key={failure.id}>
        <span className="setrow__label">{fmt(extra.libraryItem, { index })}
          {mobile ? <span className="setrow__value">{failureText(failure.code)}</span> : ` · ${failureText(failure.code)}`}
        </span>
        <div className="setrow__side">
          <button className="btn btn--sm" data-retry-id={failure.id} disabled={result.loading} aria-label={fmt(extra.retryLibraryItem, { index })} onClick={event => retry(event.currentTarget, failure.id)}>{t.action.retry}</button>
          {historyTab ? <HistoryRemoveButton history={history[position]} label={fmt(extra.removeLibraryItem, { index })} />
            : <button className="btn btn--sm" data-remove-id={failure.id} onClick={() => void removeFavorite(failure.id)}>{extra.removeFavorite}</button>}
        </div>
      </div>
    })}</section>}
    {Boolean(result.error) && <ErrorState error={result.error} retry={result.more} />}
    {complete && (result.loaded && result.loading ? <Spinner /> : result.hasMore && !result.error ? <div className="library-more" ref={sentinel}><button className="btn" onClick={result.more}>{extra.loadMore}</button></div> : ids.length > 0 && result.loaded && !result.error && result.failures.length === 0 ? <p className="list-end">{t.channel.end}</p> : null)}
  </>
}

const playbackSwitches = ['autoNext', 'skipIntro', 'danmuEnabled'] as const
type PlaybackSwitch = typeof playbackSwitches[number]

// Version and download progress updates shouldn't rebuild the playback menus.
const PlaybackSettings = memo(function PlaybackSettings({ mobile }: { mobile: boolean }) {
  const { state, dispatch } = useUser()
  const notify = useNotify()
  const change = (patch: Partial<Settings>) => void dispatch({ type: 'settings', patch }).catch(error => notify(errorText(error)))
  const [pending, setPending] = useState<Partial<Record<PlaybackSwitch, boolean>>>({})
  const revisions = useRef({ autoNext: 0, skipIntro: 0, danmuEnabled: 0 })
  const toggle = async (key: PlaybackSwitch, value: boolean) => {
    const revision = ++revisions.current[key]
    setPending(previous => ({ ...previous, [key]: value }))
    try { await dispatch({ type: 'settings', patch: { [key]: value } }) }
    catch (error) { notify(errorText(error)) }
    finally {
      // A reply for an earlier click must not undo a later click on the same switch.
      if (revisions.current[key] === revision) setPending(previous => ({ ...previous, [key]: undefined }))
    }
  }
  const { speed, fullscreenClock = 'controls' } = state.settings
  const Choice = mobile && typeof PointerEvent !== 'undefined' ? MobilePlayerPicker : SelectMenu
  return <section className="setgroup">
    <h2 className="setgroup__label">{mobile && <Icon name="sliders" size="sm" />}{t.settings.playback}</h2>
    {playbackSwitches.map(key => {
      const label = key === 'danmuEnabled' ? extra.danmuDefaultEnabled : t.settings[key]
      const checked = pending[key] ?? state.settings[key] ?? DEFAULT_DANMU.enabled
      return <label className="setrow" key={key}>
        <span className="setrow__label">{label}</span>
        <button type="button" role="switch" className="switch" aria-label={label} aria-checked={checked}
          aria-busy={pending[key] !== undefined} data-checked={dataAttr(checked)} onClick={() => void toggle(key, !checked)}
          onKeyDown={event => { if (event.repeat && event.key === 'Enter') event.preventDefault() }}>
          <span className="switch__thumb" />
        </button>
      </label>
    })}
    <div className="setrow">
      <span className="setrow__label">{t.settings.speed}</span>
      <Choice anchored className="select" label={t.settings.speed} items={SPEEDS.map(value => ({ value, label: speedLabel(value) }))} value={speed} onChange={speed => change({ speed })}>
        <span>{speedLabel(speed)}</span><Icon name="chevron-down" size="sm" />
      </Choice>
    </div>
    <div className="setrow">
      <span className="setrow__label">{t.settings.fullscreenClock}</span>
      <Choice anchored className="select" label={t.settings.fullscreenClock}
        items={FULLSCREEN_CLOCK_MODES.map(value => ({ value, label: t.settings.clockModes[value] }))}
        value={fullscreenClock} onChange={fullscreenClock => change({ fullscreenClock })}>
        <span>{t.settings.clockModes[fullscreenClock]}</span><Icon name="chevron-down" size="sm" />
      </Choice>
    </div>
    <RouteSettings />
    <div className="setrow"><span className="setrow__label">电视直播</span><LiveManager /></div>
  </section>
})

export const SettingsPage = memo(function SettingsPage({ tablet }: { tablet: boolean }) {
  const { state } = useUser()
  const clearHistory = useClearRecords('history')
  const clearSearches = useClearRecords('searches')
  const info = useRemote(() => window.panda.app.info(), [])
  const platform = info.data?.platform ?? window.panda.app.platform
  const mobile = isMobilePlatform(platform)
  return <main className="page settings">
    {!tablet && <header className="page__head"><h1 className="page__title">{t.settings.title}</h1></header>}
    <div className="settings__body">
    <PlaybackSettings mobile={mobile} />
    <section className="setgroup">
      <h2 className="setgroup__label">{mobile && <Icon name="history" size="sm" />}{t.settings.data}</h2>
      <HistorySync setting />
      <div className="setrow">
        <span className="setrow__label">{mobile ? extra.watchHistory : t.settings.clearHistory}</span>
        <button className="btn btn--sm" aria-label={t.settings.clearHistory} disabled={!state.history.length} onClick={clearHistory}>{t.action.clear}</button>
      </div>
      <div className="setrow">
        <span className="setrow__label">{mobile ? extra.searchHistory : t.settings.clearSearches}</span>
        <button className="btn btn--sm" aria-label={t.settings.clearSearches} disabled={!state.searches.length} onClick={clearSearches}>{t.action.clear}</button>
      </div>
    </section>
    <section className="setgroup">
      <h2 className="setgroup__label">{mobile && <Icon name="info" size="sm" />}{t.settings.about}</h2>
      <SoftwareUpdate version={info.data?.version} platform={platform} />
      {Boolean(info.error) && <ErrorState error={info.error} retry={info.reload} />}
      <AboutNotices />
    </section>
  </div></main>
})
