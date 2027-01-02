import { Component, lazy, Suspense, useCallback, useEffect, useId, useInsertionEffect, useLayoutEffect, useRef, useState, type ErrorInfo, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { MediaItem, MediaType } from '../contract/types'
import { SCROLLED_PX, SEARCH_QUERY_MAX } from '../contract/constants'
import { fmt, t } from '../contract/copy'
import logo from './brand/logo-mark.svg?url'
import type { WindowState } from '../shared/api'
import { extra } from '../copy.extra'
import { dataAttr, EmptyState, ErrorState, Icon, IconButton, Spinner, Tip, TooltipProvider } from './components'
import { errorText, UiProvider, useNotify, useRemote, UserProvider, useUser, useWindowControlsContainer } from './state'
import { back, go, handleBack, onRouteLeave, searchPath, searchTerm, submitSearch, useBackHandler, useRoute } from './router'
import { pageMemory, pageMemoryKey, type PageAnchor } from './page-memory'
import { ChannelPage, DetailPage, HomePage, LibraryPage, mediaTypes, PersonPage, MobileWatchPage, RecoveryPage, SearchPage, SettingsPage, useClearRecords } from './pages'
import { isMobilePlatform, useDeviceLayout, type FormFactor } from './device'
import { subscribeWindowState, useFullscreenLayout } from './fullscreen-layout'
const Player = lazy(() => import('./Player'))
const LivePage = lazy(() => import('./LivePage'))

function WindowControls({ state }: { state: WindowState }) {
  const notify = useNotify()
  const container = useWindowControlsContainer()
  const run = (operation: () => Promise<void>) => void operation().catch(error => notify(errorText(error)))
  const controls = <div className="winctl">
    <button className="winctl__btn" aria-label={t.window.minimize} onClick={() => run(window.panda.window.minimize)}><Icon name="win-min" size="sm" /></button>
    <button className="winctl__btn" aria-label={state.maximized ? t.window.restore : t.window.maximize} onClick={() => run(window.panda.window.maximize)}><Icon name={state.maximized ? 'win-restore' : 'win-max'} size="sm" /></button>
    <button className="winctl__btn winctl__btn--close" aria-label={t.window.close} onClick={() => run(window.panda.window.close)}><Icon name="win-close" size="sm" /></button>
  </div>
  return container ? createPortal(controls, container) : controls
}

function Highlight({ title, query }: { title: string; query: string }) {
  const index = title.toLowerCase().indexOf(query.toLowerCase())
  return index < 0 ? title : <>{title.slice(0, index)}<mark>{title.slice(index, index + query.length)}</mark>{title.slice(index + query.length)}</>
}

function chooseSearchLink(event: MouseEvent<HTMLAnchorElement>, word: string, submit: (word: string) => void) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  submit(word)
}

function useSearchActions() {
  const { dispatch } = useUser()
  const notify = useNotify()
  const remember = (term: string) => {
    const query = searchTerm(term)
    if (query) void dispatch({ type: 'search:add', query }).catch(error => notify(errorText(error)))
  }
  const submit = (term: string) => {
    remember(term)
    submitSearch(term)
  }
  return { remember, submit }
}

function SearchDiscovery({ hot, waiting, error, retry, submit, active }: {
  hot: string[]; waiting: boolean; error: unknown; retry: () => void; submit: (word: string) => void; active?: number
}) {
  const { state } = useUser()
  const clear = useClearRecords('searches')
  const inSuggestions = active !== undefined
  return <>
    {state.searches.length > 0 && <div className="search__group">
      <div className="search__head"><span className="search__label">{t.search.recent}</span><button className="text-btn" onClick={clear}>{t.action.clear}</button></div>
      <div className="search__chips">{state.searches.map(word => <a className="chip chip--solid" key={word} href={`#${searchPath(word)}`} title={word} onClick={event => chooseSearchLink(event, word, submit)}><span>{word}</span></a>)}</div>
    </div>}
    <div className="search__group">
      <div className="search__head"><span className="search__label">{t.search.hot}</span></div>
      {waiting ? <Spinner /> : error ? <ErrorState error={error} retry={retry} /> : <div className="hotlist" role={inSuggestions ? 'listbox' : 'group'} aria-label={extra.hotSearchSource}
        style={{ '--hot-rows': Math.ceil(hot.length / 2) } as React.CSSProperties}>
        {hot.map((word, index) => <a className="hotlist__item" role={inSuggestions ? 'option' : undefined} aria-selected={inSuggestions ? index === active : undefined} id={inSuggestions ? `search-item-${index}` : undefined} href={`#${searchPath(word)}`} key={word} data-highlighted={dataAttr(index === active)} onClick={event => chooseSearchLink(event, word, submit)}>
          <span className="hotlist__rank">{index + 1}</span><span className="hotlist__title">{word}</span>
        </a>)}
      </div>}
    </div>
  </>
}

function SearchHome() {
  const hot = useRemote(() => window.panda.data.hotSearches(), [])
  const { submit } = useSearchActions()
  return <main className="page search-home">
    <h1 className="sr-only">{t.search.label}</h1>
    <SearchDiscovery hot={hot.data ?? []} waiting={hot.loading} error={hot.error} retry={hot.reload} submit={submit} />
  </main>
}

let nextSuggestion = 0
async function suggestionsFor(query: string, signal: AbortSignal) {
  const request = String(++nextSuggestion)
  const cancel = () => { void window.panda.data.cancelSuggest?.(request).catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try { return await window.panda.data.suggest(query, request) }
  finally { signal.removeEventListener('abort', cancel) }
}

function SearchBox({ currentQuery, routeKey, searchHome, phoneSearchLanding, onOpenChange, phoneRootTab }: { currentQuery: string; routeKey: string; searchHome: boolean; phoneSearchLanding: boolean; onOpenChange?(open: boolean): void; phoneRootTab?: boolean }) {
  const mobile = isMobilePlatform(window.panda?.app.platform)
  const [value, setValue] = useState(currentQuery)
  const [open, setOpen] = useState(false)
  const [debounced, setDebounced] = useState('')
  const [active, setActive] = useState(-1)
  const [online, setOnline] = useState(navigator.onLine)
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const search = useSearchActions()
  const query = searchTerm(value)
  const showPanel = open && (!searchHome || Boolean(query))
  const cancel = useCallback(() => {
    setValue(currentQuery)
    setActive(-1)
    setOpen(false)
  }, [currentQuery])
  const dismiss = useCallback(() => { cancel(); input.current?.blur() }, [cancel])
  const submit = (word: string) => { dismiss(); search.submit(word) }
  useLayoutEffect(() => {
    onOpenChange?.(open)
    return () => onOpenChange?.(false)
  }, [open, onOpenChange])
  useEffect(() => { const timer = setTimeout(() => setDebounced(query), query ? 220 : 0); return () => clearTimeout(timer) }, [query])
  const lookup = showPanel && debounced === query ? query : undefined
  const results = useRemote(async (_, signal): Promise<{ suggestions?: MediaItem[]; titles?: string[]; hot?: string[] }> => {
    if (lookup === undefined) return {}
    if (!lookup) return { hot: await window.panda.data.hotSearches() }
    if (/^[a-z0-9ü'’\s]+$/i.test(lookup.normalize('NFKC'))) return { titles: await window.panda.data.titleHints(lookup) }
    return { suggestions: await suggestionsFor(lookup, signal) }
  }, [lookup, online], false, JSON.stringify([lookup, online]))
  useLayoutEffect(() => {
    if (showPanel && panel.current) panel.current.scrollTop = 0
  }, [showPanel, query])
  useLayoutEffect(() => {
    dismiss()
    // The empty library leads here. Let desktop users type immediately, while
    // leaving recent searches unobscured by a mobile keyboard.
    if (searchHome && !mobile) input.current?.focus({ preventScroll: true })
  }, [routeKey, dismiss, searchHome, mobile])
  useBackHandler(mobile ? open : showPanel, dismiss)
  useEffect(() => {
    const pointer = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) cancel() }
    const keyboard = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      const typing = (event.target as HTMLElement)?.matches('input,textarea,[contenteditable=true]')
      if ((event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey)) || (event.key === '/' && !typing)) {
        if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]')) return
        event.preventDefault(); setOpen(true); input.current?.focus(); input.current?.select()
      }
    }
    const network = () => { setActive(-1); setOnline(navigator.onLine) }
    document.addEventListener('pointerdown', pointer)
    document.addEventListener('keydown', keyboard)
    addEventListener('online', network); addEventListener('offline', network)
    return () => { document.removeEventListener('pointerdown', pointer); document.removeEventListener('keydown', keyboard); removeEventListener('online', network); removeEventListener('offline', network) }
  }, [cancel])
  const waiting = results.loading || debounced !== query
  const suggestions = waiting ? [] : results.data?.suggestions ?? []
  const titles = waiting ? [] : results.data?.titles ?? []
  const hot = waiting ? [] : results.data?.hot ?? []
  const words = query ? titles : hot
  const submitIndex = words.length || suggestions.length
  // Enter submits the query. Down still reaches the first edition, Up the full search.
  const showSubmit = showPanel && Boolean(query) && !titles.includes(query)
  const optionCount = showPanel ? submitIndex + Number(showSubmit) : 0
  const choose = (index: number) => {
    if (showSubmit && index === submitIndex) return submit(query)
    const word = words[index]
    if (word) return submit(word)
    const item = suggestions[index]
    if (!item) return
    dismiss()
    search.remember(item.title)
    go(`/detail/${item.id}`)
  }
  return <div className="search" role="search" ref={root} data-open={dataAttr(open)} onBlur={event => { if (!root.current?.contains(event.relatedTarget as Node)) cancel() }}>
    {phoneRootTab !== undefined && (phoneRootTab && !open
      ? <a className="topbar__logo" href="#/" aria-label={t.nav.home}><img src={logo} alt="" /></a>
      : <IconButton name="arrow-left" label={t.action.back} className="topbar__back" onClick={open ? dismiss : () => back('/', { searchLanding: phoneSearchLanding })} />)}
    <label className="field" data-filled={dataAttr(value)} data-prompt={t.search.label}><Icon name="search" size="sm" className="field__icon" />
      <input className="field__input" type={phoneRootTab === undefined ? 'search' : 'text'} enterKeyHint="search" ref={input} value={value} maxLength={SEARCH_QUERY_MAX} placeholder={mobile ? extra.mobileSearchPlaceholder : extra.searchInitialsPlaceholder} aria-label={t.search.label} autoComplete="off" spellCheck={false}
        role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded={showPanel} aria-controls="search-suggestions" aria-activedescendant={active >= 0 && active < optionCount ? `search-item-${active}` : undefined}
        onChange={event => { setActive(-1); setValue(event.target.value); setOpen(true) }} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
          if (step) {
            if (!open) { event.preventDefault(); setOpen(true); return }
            if (!optionCount || waiting) return
            event.preventDefault()
            const next = active < 0 ? step > 0 ? 0 : optionCount - 1 : (active + step + optionCount) % optionCount
            setActive(next)
            panel.current?.querySelector<HTMLElement>(`#search-item-${next}`)?.scrollIntoView({ block: 'nearest' })
          } else if (event.key === 'Enter') {
            event.preventDefault()
            if (active >= 0 && active < optionCount) choose(active)
            else if (query) submit(query)
          } else if (event.key === 'Escape' && open) {
            event.preventDefault()
            if (mobile) dismiss()
            else cancel()
          }
        }} />
      {!mobile && <kbd className="kbd field__hint">{window.panda?.app.platform === 'darwin' ? '⌘ K' : 'Ctrl K'}</kbd>}<button className="field__clear" type="button" aria-label={t.action.clearInput} tabIndex={-1} onClick={() => { setActive(-1); setValue(''); input.current?.focus(); setOpen(true) }}><Icon name="close" size="sm" /></button>
    </label>
    <div id="search-suggestions" className="search__panel" ref={panel} role={query && optionCount ? 'listbox' : undefined}
      aria-label={query ? t.search.label : undefined} inert={!showPanel} data-open={dataAttr(showPanel)} data-query={dataAttr(query)}
      onMouseDown={event => event.preventDefault()} onPointerMove={event => { if (event.movementX || event.movementY) setActive(-1) }}>
      {showSubmit && <a className="suggest__submit" role="option" id={'search-item-' + submitIndex}
        aria-selected={active === submitIndex} data-highlighted={dataAttr(active === submitIndex)} href={'#' + searchPath(query)}
        onClick={event => chooseSearchLink(event, query, submit)}>
        <Icon name="search" size="sm" />
        <span className="suggest__text">{fmt(extra.searchSubmit, { query })}</span>
        {waiting && lookup ? <span className="spinner spinner--sm" role="status" aria-label={extra.loading} /> : <Icon name="arrow-right" size="sm" />}
      </a>}
      {query ? <>
        {!waiting && Boolean(results.error) && <ErrorState error={results.error} retry={results.reload} />}
        {titles.map((title, index) => <a className="suggest__item" role="option" aria-selected={active === index}
          id={'search-item-' + index} key={title} href={'#' + searchPath(title)} data-highlighted={dataAttr(active === index)}
          onClick={event => chooseSearchLink(event, title, submit)}>
          <Icon name="search" size="sm" /><span className="suggest__text">{title}</span>
        </a>)}
        {suggestions.map((item, index) => <a className="suggest__item" role="option" aria-selected={active === index}
          id={'search-item-' + index} key={item.id} href={'#/detail/' + item.id} data-highlighted={dataAttr(active === index)}
          onClick={() => {
            dismiss()
            search.remember(item.title)
          }}>
          <Icon name={item.type === 'movie' ? 'film' : 'tv'} size="sm" />
          <span className="suggest__text"><Highlight title={item.title} query={query} /></span>
          <span className="suggest__type">{t.nav[item.type]}{item.year ? ' · ' + item.year : ''}</span>
        </a>)}
      </> : showPanel && <SearchDiscovery hot={hot} waiting={waiting} error={results.error} retry={results.reload} submit={submit} active={active} />}
    </div>
  </div>
}

function isBrowseTab(path: string) {
  return path === '/' || path.startsWith('/channel/')
}

function isPersonalTab(path: string) {
  return ['/me', '/me/favorites', '/me/history', '/settings'].includes(path)
}

function Topbar({ path, query, routeKey, links, scrolled, hidden, formFactor, onSearchOpenChange }: { path: string; query: string; routeKey: string; links: TabDestinations; scrolled: boolean; hidden: boolean; formFactor: FormFactor; onSearchOpenChange(open: boolean): void }) {
  const isPhone = formFactor === 'phone'
  const searchProps = { currentQuery: query, routeKey, searchHome: path === '/search' && !query, phoneSearchLanding: isPhone }
  const showCategories = formFactor !== 'desktop' && isBrowseTab(path)
  const isRootTab = isBrowseTab(path) || path === '/live' || (formFactor !== 'desktop' && isPersonalTab(path))
  const nav = useRef<HTMLElement>(null)
  const indicator = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const tabs = nav.current
    if (!tabs) return
    const sync = () => {
      const current = tabs.querySelector<HTMLElement>('[aria-current=page]')
      if (!current || !indicator.current) return
      const { offsetLeft: left, offsetWidth: width } = current
      const { scrollLeft, clientWidth } = tabs
      if (formFactor !== 'desktop' && (left < scrollLeft || left + width > scrollLeft + clientWidth)) {
        tabs.scrollLeft = left + (width - clientWidth) / 2
      }
      indicator.current.style.setProperty('--x', `${left}px`)
      indicator.current.style.setProperty('--w', `${width}px`)
    }
    // The first observation runs after layout. Measuring here synchronously
    // would lay out the loading grid before the cached feed has arrived.
    const observer = new ResizeObserver(sync)
    observer.observe(tabs)
    if (formFactor === 'desktop') sync()
    if (formFactor === 'desktop' || document.fonts.status === 'loading') void document.fonts.ready.then(sync)
    return () => observer.disconnect()
  }, [path, formFactor])
  const categories = showCategories &&
    <nav ref={nav} className={isPhone ? 'topbar__tabs' : 'tablet-categories'} aria-label={extra.channelSwitcher}>
      {[{ path: '/', label: extra.navRecommend }, ...mediaTypes.map(type => ({ path: `/channel/${type}`, label: t.nav[type] }))].map(entry =>
        <a className={isPhone ? 'topbar__tab' : undefined} key={entry.path} href={links.channels[entry.path] ?? `#${entry.path}`} aria-current={entry.path === path ? 'page' : undefined}>{entry.label}</a>)}
      <span aria-hidden="true" className="nav__indicator" ref={indicator} />
    </nav>
  if (isPhone) {
    return <header className="topbar" inert={hidden} data-scrolled={dataAttr(scrolled)} data-has-tabs={dataAttr(showCategories)} data-topbar-hidden={dataAttr(hidden)}>
      <div className="topbar__row">
        <SearchBox {...searchProps} onOpenChange={onSearchOpenChange} phoneRootTab={isRootTab} />
      </div>
      {categories}
    </header>
  }
  if (formFactor === 'tablet') {
    const heading = path.startsWith('/me') ? t.nav.me : path === '/settings' ? t.nav.settings : path.startsWith('/person/') ? extra.personWorks : t.search.label
    return <header className="topbar tablet-topbar" inert={hidden} data-scrolled={dataAttr(scrolled)} data-topbar-hidden={dataAttr(hidden)}>
      <div className="tablet-topbar__row">
        {!isRootTab && <IconButton name="arrow-left" label={t.action.back} onClick={() => back()} />}
        {categories || (path === '/settings'
          ? <h1 className="tablet-topbar__title page__title">{heading}</h1>
          : <span className="tablet-topbar__title">{heading}</span>)}
        <SearchBox {...searchProps} />
      </div>
    </header>
  }
  return <header className="topbar" inert={hidden} data-scrolled={dataAttr(scrolled)} data-topbar-hidden={dataAttr(hidden)}>
    {isRootTab ? <a className="topbar__logo" href="#/" aria-label={t.nav.home}><img src={logo} alt="" /></a> : <IconButton name="arrow-left" label={t.action.back}
      shortcut={window.panda.app.platform === 'darwin' ? '⌘ [' : 'Alt ←'} className="topbar__back" onClick={() => handleBack()} />}
    <nav className="nav" ref={nav}>{[{ path: '/', label: t.nav.home }, ...mediaTypes.map(type => ({ path: `/channel/${type}`, label: t.nav[type] })), { path: '/live', label: '直播' }].map(entry => <a className="nav__item" key={entry.path} href={links.channels[entry.path] ?? `#${entry.path}`} aria-current={entry.path === path ? 'page' : undefined}>{entry.label}</a>)}<span className="nav__indicator" ref={indicator} /></nav>
    <div className="topbar__spacer" /><SearchBox {...searchProps} />
    <div className="topbar__actions"><Tip label={t.nav.me}><a className="icon-btn" href={links.library} aria-label={t.nav.me} aria-current={path.startsWith('/me') ? 'page' : undefined}><Icon name="user" /></a></Tip><Tip label={t.nav.settings}><a className="icon-btn" href="#/settings" aria-label={t.nav.settings} aria-current={path === '/settings' ? 'page' : undefined}><Icon name="settings" /></a></Tip></div>
  </header>
}

type TabDestinations = { channel: string; library: string; channels: Partial<Record<string, string>> }

// Remember one destination per channel in this window. Keep the original hash
// so reselecting a tab does not add a differently encoded history entry.
function useTabDestinations(path: string, hash: string) {
  const [links, setLinks] = useState<TabDestinations>({ channel: '#/channel/tv', library: '#/me', channels: {} })
  useEffect(() => {
    if (mediaTypes.some(type => path === '/channel/' + type)) {
      setLinks(previous => previous.channel === hash ? previous
        : { ...previous, channel: hash, channels: { ...previous.channels, [path]: hash } })
    } else if (['/me', '/me/history', '/me/favorites'].includes(path)) {
      setLinks(previous => previous.library === hash ? previous : { ...previous, library: hash })
    }
  }, [path, hash])
  return links
}

function mobileTabs(path: string, links: TabDestinations) {
  return [
    { href: '#/', label: t.nav.home, icon: 'home' as const, active: path === '/' },
    { href: links.channel, label: extra.navChannels, icon: 'tv' as const, active: path.startsWith('/channel/') },
    { href: '#/live', label: '直播', icon: 'cast' as const, active: path === '/live' },
    { href: links.library, label: t.nav.me, icon: 'user' as const, active: path.startsWith('/me') },
    { href: '#/settings', label: t.nav.settings, icon: 'settings' as const, active: path === '/settings' },
  ]
}

function TabletRail({ path, links }: { path: string; links: TabDestinations }) {
  return <nav className="tablet-rail" aria-label={extra.bottomNav}>
    <a className="tablet-rail__brand" href="#/" aria-label={t.nav.home}><img src={logo} alt="" /></a>
    {mobileTabs(path, links).map(tab => <a className="tablet-rail__item" key={tab.icon} href={tab.href} aria-current={tab.active ? 'page' : undefined}><Icon name={tab.icon} /><span>{tab.label}</span></a>)}
  </nav>
}

function BottomNav({ path, hidden, links }: { path: string; hidden: boolean; links: TabDestinations }) {
  return <nav className="bottom-nav" aria-label={extra.bottomNav} data-search-hidden={dataAttr(hidden)} inert={hidden}>
    {mobileTabs(path, links).map(tab => <a className="bottom-nav__item" key={tab.icon} href={tab.href} aria-current={tab.active ? 'page' : undefined}>
      <Icon name={tab.icon} />
      <span className="bottom-nav__label">{tab.label}</span>
    </a>)}
  </nav>
}

function pageLinks(viewport: HTMLElement, href: string, scope?: string) {
  const region = scope ? `[data-focus-scope="${CSS.escape(scope)}"] ` : ''
  return viewport.querySelectorAll<HTMLElement>(`${region}a[href="${CSS.escape(href)}"]`)
}

function departureAnchor(viewport: HTMLElement, pageKey: string, mobile: boolean, source?: HTMLAnchorElement): PageAnchor | undefined {
  const origin = source ?? document.activeElement
  const focused = viewport.contains(origin) ? origin?.closest<HTMLAnchorElement>('a[href]') : null
  const href = focused?.getAttribute('href')
  // Submitting a jump leaves focus on the form, but has the same destination as an episode link.
  const episode = (href ?? location.hash).match(/^#\/play\/([^/?]+)\/(\d+)(?:\?issue=([^&]+))?$/)
  if (episode && pageKey.split('?')[0] === '/detail/' + episode[1]) {
    return { episode: Number(episode[2]), issue: episode[3] }
  }
  if (!focused || !href) return
  // The carousel and other shelves may show the same film in a different order on return.
  const scope = focused.closest<HTMLElement>('[data-focus-scope]')?.dataset.focusScope
  const index = Array.from(pageLinks(viewport, href, scope)).indexOf(focused)
  const card = focused.closest<HTMLElement>('.shelf__track > .card')
  const shelfOffset = card ? card.offsetLeft - card.parentElement!.scrollLeft : undefined
  // Opening a title can add the Continue Watching shelf above the tapped row.
  const offsetY = mobile && scope && pageKey === '/' ? focused.getBoundingClientRect().top - viewport.getBoundingClientRect().top : undefined
  return { href, scope, index, shelfOffset, offsetY }
}

function restoreShelfPosition(target: HTMLElement, offset: number) {
  const card = target.closest<HTMLElement>('.shelf__track > .card')
  const track = card?.parentElement
  if (!card || !track) return
  // Reordering Continue Watching or rotating a tablet can change the card's column.
  const visibleOffset = Math.max(0, Math.min(offset, track.clientWidth - card.offsetWidth))
  const left = Math.max(0, card.offsetLeft - visibleOffset)
  if (left === track.scrollLeft) return
  const behavior = track.style.scrollBehavior
  track.style.scrollBehavior = 'auto'
  track.scrollLeft = left
  track.style.scrollBehavior = behavior
}

function PageScroll({ children, pageKey, onScroll }: { children: ReactNode; pageKey: string; onScroll: (top: number) => void }) {
  const viewport = useRef<HTMLDivElement>(null)
  const previousTop = useRef(0)
  const viewportId = useId()
  const content = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLDivElement>(null)
  const dragging = useRef<{ y: number; top: number; ratio: number } | null>(null)
  const [overflow, setOverflow] = useState(false)
  const [scrolling, setScrolling] = useState(false)
  useLayoutEffect(() => {
    const el = viewport.current
    const track = bar.current
    const handle = thumb.current
    if (!el || !track || !handle) return
    const memory = pageMemory.get(pageKey)
    const mobile = isMobilePlatform(window.panda?.app.platform)
    const desired = memory?.top ?? 0
    const anchor = memory?.anchor
    const episode = anchor && 'episode' in anchor
    let restored = desired === 0
    let focusRestored = !anchor
    let anchorObserver: MutationObserver | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let ratio = 0
    let maximum = -1
    let previousHeight = 0
    const position = (top: number) => {
      onScroll(top)
      if (mobile) return
      const value = Math.max(0, Math.min(top, maximum))
      handle.style.translate = '0 ' + value * ratio + 'px'
      if (track.getAttribute('aria-valuenow') !== String(value)) track.setAttribute('aria-valuenow', String(value))
    }
    const finishRestore = () => {
      restored = true
      focusRestored = true
      anchorObserver?.disconnect()
    }
    const restoreFocus = () => {
      if (!anchor || focusRestored || (!restored && !episode && anchor.offsetY === undefined)) return
      const target = episode
        ? el.querySelector<HTMLElement>(`a[data-episode="${CSS.escape(anchor.issue ?? String(anchor.episode))}"]`)
        : pageLinks(el, anchor.href, anchor.scope)[anchor.index]
      if (!target) return
      finishRestore()
      if (!episode && anchor.offsetY !== undefined) {
        const box = target.getBoundingClientRect()
        const viewport = el.getBoundingClientRect()
        const bottom = document.querySelector('.bottom-nav')?.getBoundingClientRect().top ?? viewport.bottom
        const top = Math.max(viewport.top, Math.min(viewport.top + anchor.offsetY, bottom - box.height))
        el.scrollTop += box.top - top
      }
      if (!episode && anchor.shelfOffset !== undefined) restoreShelfPosition(target, anchor.shelfOffset)
      // A jump can land in a shorter final range where the old scroll
      // position is unreachable. Prioritize the chosen episode.
      target.focus({ preventScroll: !episode })
    }
    const sync = () => {
      const viewportHeight = el.clientHeight
      const contentHeight = el.scrollHeight
      const delta = Math.max(0, contentHeight - viewportHeight)
      if (!restored && delta >= desired) { el.scrollTop = desired; restored = true }
      restoreFocus()
      if (mobile) return onScroll(el.scrollTop)
      const trackHeight = track.clientHeight
      const height = Math.min(trackHeight, Math.max(40, trackHeight * viewportHeight / Math.max(1, contentHeight)))
      ratio = delta ? (trackHeight - height) / delta : 0
      if (height !== previousHeight) {
        previousHeight = height
        handle.style.setProperty('--scroll-area-thumb-height', height + 'px')
      }
      if (maximum !== delta) {
        maximum = delta
        setOverflow(delta > 0)
        track.setAttribute('aria-valuemax', String(delta))
      }
      position(el.scrollTop)
    }
    const observedScroll = () => {
      const top = el.scrollTop
      if (restored) pageMemory.saveScroll(pageKey, top)
      if (restored && focusRestored) position(top)
      else sync()
      if (mobile) return
      if (timer) clearTimeout(timer)
      else setScrolling(true)
      timer = setTimeout(() => { timer = undefined; setScrolling(false) }, 500)
    }
    const leave = onRouteLeave(source => {
      previousTop.current = el.scrollTop
      if (!restored) return
      pageMemory.savePosition(pageKey, previousTop.current, departureAnchor(el, pageKey, mobile, source))
    })
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    if (content.current) observer.observe(content.current)
    // A translated page temporarily extends scrollHeight without resizing its box.
    const pageSettled = (event: AnimationEvent) => {
      if (event.target === content.current?.firstElementChild) sync()
    }
    // The track can be hidden during the first layout and measured only once visible.
    if (!mobile) {
      observer.observe(track)
      el.addEventListener('animationend', pageSettled)
      el.addEventListener('animationcancel', pageSettled)
    }
    // Most tab switches stay at the top. Even writing zero forces layout.
    if (!mobile || previousTop.current || desired || anchor) {
      el.scrollTop = desired
      sync()
    } else onScroll(0)
    // Replacing shelf skeletons with real cards may leave the page height unchanged.
    if (!focusRestored && anchor && !episode && (anchor.shelfOffset !== undefined || anchor.offsetY !== undefined)) {
      anchorObserver = new MutationObserver(restoreFocus)
      anchorObserver.observe(el, { childList: true, subtree: true })
    }
    el.addEventListener('scroll', observedScroll, { passive: true }); el.addEventListener('wheel', finishRestore, { passive: true })
    el.addEventListener('pointerdown', finishRestore, { passive: true }); el.addEventListener('keydown', finishRestore)
    return () => {
      leave()
      observer.disconnect()
      anchorObserver?.disconnect()
      el.removeEventListener('animationend', pageSettled)
      el.removeEventListener('animationcancel', pageSettled)
      el.removeEventListener('scroll', observedScroll)
      el.removeEventListener('wheel', finishRestore)
      el.removeEventListener('pointerdown', finishRestore)
      el.removeEventListener('keydown', finishRestore)
      dragging.current = null
      if (timer) { clearTimeout(timer); setScrolling(false) }
    }
  }, [pageKey])
  return <div className="scroll scroll--page"><div className="scroll__viewport" ref={viewport} id={viewportId} tabIndex={0} role="region" aria-label={extra.pageScroll}><div ref={content}>{children}</div></div>
    <div className="scroll__bar" ref={bar} hidden={!overflow} role="scrollbar" aria-orientation="vertical" aria-label={extra.pageScroll} aria-controls={viewportId} aria-valuemin={0} aria-valuemax={0} aria-valuenow={0} tabIndex={0} data-scrolling={dataAttr(scrolling)} onKeyDown={event => {
      const el = viewport.current
      if (!el) return
      const page = el.clientHeight * 0.9
      const step = event.key === 'ArrowDown' ? 40 : event.key === 'ArrowUp' ? -40 : event.key === 'PageDown' ? page : event.key === 'PageUp' ? -page : event.key === 'Home' ? -el.scrollTop : event.key === 'End' ? el.scrollHeight : undefined
      if (step === undefined) return
      event.preventDefault()
      el.scrollBy({ top: step, behavior: 'auto' })
    }} onPointerDown={event => {
      if (event.target !== event.currentTarget || !thumb.current || !viewport.current) return
      const direction = event.clientY < thumb.current.getBoundingClientRect().top ? -1 : 1
      viewport.current.scrollBy({ top: direction * viewport.current.clientHeight * 0.9,
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    }}><div className="scroll__thumb" ref={thumb} onPointerDown={event => {
      const el = viewport.current
      if (!el || !bar.current || !thumb.current) return
      event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId)
      dragging.current = { y: event.clientY, top: el.scrollTop, ratio: (el.scrollHeight - el.clientHeight) / Math.max(1, bar.current.clientHeight - thumb.current.clientHeight) }
    }} onPointerMove={event => { if (dragging.current && viewport.current) viewport.current.scrollTop = dragging.current.top + (event.clientY - dragging.current.y) * dragging.current.ratio }} onPointerUp={() => { dragging.current = null }} onPointerCancel={() => { dragging.current = null }} /></div>
  </div>
}

function AppContent() {
  const route = useRoute()
  const scrollKey = pageMemoryKey(route.path, route.query)
  const user = useUser()
  const notify = useNotify()
  const [windowState, setWindowState] = useState<WindowState>({ maximized: false, fullscreen: false })
  const [scrolled, setScrolled] = useState(false)
  const [topbarHidden, setTopbarHidden] = useState(false)
  const lastScrollTop = useRef<number | null>(null)
  useEffect(() => {
    if (!window.panda) return
    // Locking the player doesn't change the surrounding page layout.
    const unsubscribe = subscribeWindowState(next => setWindowState(previous =>
      previous.fullscreen === next.fullscreen && previous.maximized === next.maximized ? previous : next))
    const notices = window.panda.app.subscribe(value => notify(value.message))
    const offline = () => notify(t.state.offline)
    addEventListener('offline', offline)
    void window.panda.window.getState().then(setWindowState).catch(error => notify(errorText(error)))
    return () => { unsubscribe(); notices(); removeEventListener('offline', offline) }
  }, [])
  const platform = window.panda?.app.platform ?? 'win32'
  const mobile = isMobilePlatform(platform)
  const formFactor = useDeviceLayout(platform)
  const links = useTabDestinations(route.path, location.hash)
  const isPhone = formFactor === 'phone'
  const playing = route.path.match(/^\/play\/([^/]+)(?:\/(\d+))?$/)
  const detailing = route.path.match(/^\/detail\/([^/]+)$/)
  const mobileWatch = mobile && Boolean(playing || detailing)
  // The root transform, player controls and gesture coordinates must switch together.
  const rotatePlayerInPage = isPhone && window.panda.window.rotatePlayerInPage
  const fullscreenView = useFullscreenLayout(windowState.fullscreen, mobileWatch && !rotatePlayerInPage ? undefined : windowState.fullscreen)
  const appFullscreen = windowState.fullscreen && fullscreenView && !rotatePlayerInPage
  const searchQuery = route.path === '/search' ? searchTerm(route.query.get('q') ?? '') : ''
  const [phoneSearchOpen, setPhoneSearchOpen] = useState(false)
  const phoneSearchActive = isPhone && (phoneSearchOpen || route.path === '/search')
  const showTabs = mobile && isBrowseTab(route.path)
  const live = route.path === '/live'
  const liveChannel = mobile && live ? route.query.get('channel') : null
  const hidePhoneTopbar = isPhone && (isPersonalTab(route.path) || live)
  // Keep the fixed dock mounted while the search sheet is open. Removing it
  // changes --bottom-nav-h and forces every card in the page to reflow during
  // the search transition. It remains inert and visually hidden underneath
  // the fixed search sheet.
  const showBottomNav = isPhone && !liveChannel && (showTabs || hidePhoneTopbar)
  useEffect(() => {
    setTopbarHidden(false)
    lastScrollTop.current = null
  }, [route.key, formFactor])
  const handlePageScroll = (top: number) => {
    setScrolled(top > SCROLLED_PX)
    if (!mobile) {
      setTopbarHidden(false)
      lastScrollTop.current = top
      return
    }
    if (top <= 32) {
      setTopbarHidden(false)
      lastScrollTop.current = top
      return
    }
    const previous = lastScrollTop.current
    if (previous === null) {
      lastScrollTop.current = top
      return
    }
    const delta = top - previous
    if (Math.abs(delta) < 8) return
    setTopbarHidden(delta > 0)
    lastScrollTop.current = top
  }
  useEffect(() => {
    const handler = () => handleBack({ searchLanding: formFactor === 'phone' })
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.shiftKey) return
      const previous = platform === 'darwin' ? event.metaKey && !event.altKey && event.key === '['
        : event.altKey && !event.metaKey && event.key === 'ArrowLeft'
      if (!previous) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) handler()
    }
    // Modal focus managers can consume arrow keys before they bubble to the window.
    if (!mobile) window.addEventListener('keydown', shortcut, true)
    window.__pandaHandleBack = handler
    return () => {
      window.removeEventListener('keydown', shortcut, true)
      if (window.__pandaHandleBack === handler) delete window.__pandaHandleBack
    }
  }, [formFactor, mobile, platform])
  // Apply the mobile CSS selectors before tabs and scroll restoration measure
  // the destination page. Toggling the dock must not reset all mobile styles.
  useInsertionEffect(() => {
    if (!mobile) return
    const root = document.documentElement
    root.dataset.mobile = ''
    root.dataset.formFactor = formFactor
    return () => {
      delete root.dataset.mobile
      delete root.dataset.formFactor
    }
  }, [mobile, formFactor])
  useInsertionEffect(() => {
    if (!showBottomNav) return
    const root = document.documentElement
    root.dataset.bottomNav = ''
    return () => { delete root.dataset.bottomNav }
  }, [showBottomNav])
  useEffect(() => {
    if (platform !== 'android' || formFactor !== 'tablet') return
    // Edge-to-edge WebViews can keep the same viewport when the keyboard opens.
    // Observe only the panel being edited, including dialogs rendered in a portal.
    const observer = new ResizeObserver(([{ target }]) => {
      const input = document.activeElement
      if (!input || !target.contains(input)) return
      const bounds = target.getBoundingClientRect()
      const field = input.closest('label') ?? input
      const rect = field.getBoundingClientRect()
      if (rect.top < bounds.top || rect.bottom > bounds.bottom) field.scrollIntoView({ block: 'start' })
    })
    const track = () => {
      const input = document.activeElement
      if (!input?.matches('.route-settings__input, .danmu-pop__input')) return
      const panel = input.closest('.route-settings__body, .cloud-drives__credential-dialog, .danmu-pop')
      if (panel) observer.observe(panel)
    }
    const stop = () => observer.disconnect()
    document.addEventListener('focusin', track)
    document.addEventListener('focusout', stop)
    return () => {
      stop()
      document.removeEventListener('focusin', track)
      document.removeEventListener('focusout', stop)
    }
  }, [platform, formFactor])
  let page: ReactNode
  if (user.error) page = <RecoveryPage error={user.error} />
  else if (!user.ready) page = <main className="page"><Spinner /></main>
  else if (mobileWatch) {
    const watchId = playing ? playing[1] : detailing![1]
    const watchEpisode = playing ? (Number(playing[2]) || 0) : 0
    const watchKey = playing ? (route.query.get('issue') ?? undefined) : undefined
    page = <MobileWatchPage key={`${playing ? 'play' : 'detail'}:${watchId}`} id={watchId} initialEpisode={watchEpisode} initialKey={watchKey}
      tablet={formFactor === 'tablet'} startFullscreen={Boolean(playing)} fullscreen={windowState.fullscreen} fullscreenView={fullscreenView} />
  }
  else if (playing) page = <Suspense fallback={<main className="player" aria-busy="true" data-waiting="">
    <header className="player__top"><IconButton name="arrow-left" className="icon-btn--lg" label={t.action.back} onClick={() => back('/detail/' + playing[1])} /></header>
    <div className="player__center"><span className="spinner" role="status" aria-label={extra.loading} /></div>
  </main>}><Player key={route.key} id={playing[1]} episode={Number(playing[2]) || 0} requestedKey={route.query.get('issue') ?? undefined}
    manualSelection={Boolean(playing[2]) && !route.autoAdvance} /></Suspense>
  else if (live) page = <Suspense fallback={<main className="page"><Spinner /></main>}>
    <LivePage mobile={mobile} detail={liveChannel} fullscreen={windowState.fullscreen} rotate={Boolean(rotatePlayerInPage)} />
  </Suspense>
  else if (route.path === '/') page = <HomePage formFactor={formFactor} />
  else if (route.path.startsWith('/channel/') && mediaTypes.includes(route.path.slice(9) as MediaType)) page = <ChannelPage key={route.path} type={route.path.slice(9) as MediaType} params={route.query.toString()} formFactor={formFactor} />
  else if (detailing) page = <DetailPage id={detailing[1]} key={scrollKey} pageKey={scrollKey} />
  else if (/^\/person\/\d+$/.test(route.path)) page = <PersonPage id={route.path.slice(8)} key={route.path} />
  else if (route.path === '/search') page = searchQuery ? <SearchPage key={searchQuery} query={searchQuery} selectedType={route.query.get('type')} formFactor={formFactor} /> : <SearchHome />
  else if (['/me', '/me/favorites', '/me/history'].includes(route.path)) page = <LibraryPage historyTab={route.path === '/me/history'} phone={isPhone} />
  else if (route.path === '/settings') page = <SettingsPage tablet={formFactor === 'tablet'} />
  else page = <main className="page"><EmptyState text={extra.pageNotFound}><a className="btn" href="#/">{t.nav.home}</a></EmptyState></main>
  const fullStage = (Boolean(playing) || mobileWatch || live) && user.ready && !user.error
  return <div className="app" data-platform={platform} data-mobile={dataAttr(mobile)} data-form-factor={formFactor}
    data-fullscreen={dataAttr(appFullscreen)} data-topbar={hidePhoneTopbar ? 'none' : showTabs ? 'tabs' : undefined}>
    {formFactor === 'tablet' && !mobileWatch && !liveChannel && <TabletRail path={route.path} links={links} />}
    {!playing && !mobileWatch && !hidePhoneTopbar && !(live && (mobile || windowState.fullscreen)) && <Topbar path={route.path} query={searchQuery} routeKey={route.key} links={links} scrolled={scrolled} hidden={showTabs && !phoneSearchActive && topbarHidden} formFactor={formFactor} onSearchOpenChange={setPhoneSearchOpen} />}
    {fullStage ? page : <PageScroll pageKey={scrollKey} onScroll={handlePageScroll}>{page}</PageScroll>}
    {showBottomNav && <BottomNav path={route.path} links={links} hidden={phoneSearchOpen || (live && windowState.fullscreen)} />}
    {!mobile && platform !== 'darwin' && <WindowControls state={windowState} />}
  </div>
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown }
  static getDerivedStateFromError(error: unknown) { return { error } }
  componentDidCatch(_error: unknown, _info: ErrorInfo) { /* The user gets a recoverable error surface, not diagnostic internals. */ }
  render() {
    if (this.state.error) return <main className="page"><ErrorState error={this.state.error} retry={() => location.reload()} /></main>
    return this.props.children
  }
}

export function App() {
  return <AppErrorBoundary><UiProvider><TooltipProvider><UserProvider><AppContent /></UserProvider></TooltipProvider></UiProvider></AppErrorBoundary>
}
