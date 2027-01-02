import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { SEARCH_QUERY_MAX } from '../contract/constants'

type NavigationState = { pandaIndex: number; autoAdvance?: true }
let index = typeof history.state?.pandaIndex === 'number' ? history.state.pandaIndex : 0
if (!history.state || typeof history.state.pandaIndex !== 'number') {
  history.replaceState({ ...history.state, pandaIndex: index } satisfies NavigationState, '')
}

const listeners = new Set<() => void>()
type LeaveListener = (source?: HTMLAnchorElement) => void
const leaving = new Set<LeaveListener>()
type BackHandler = () => boolean
const backHandlers: BackHandler[] = []
type BackOptions = { searchLanding?: boolean }
let observedHash = location.hash
function parseRoute(hash: string) {
  const route = (hash || '#/').slice(1)
  const queryStart = route.indexOf('?')
  return {
    path: (queryStart < 0 ? route : route.slice(0, queryStart)) || '/',
    query: new URLSearchParams(queryStart < 0 ? '' : route.slice(queryStart + 1)),
  }
}
function changed(fromApp = false, source?: HTMLAnchorElement) {
  const hashChanged = location.hash !== observedHash
  if (hashChanged) {
    leaving.forEach(listener => listener(source))
    observedHash = location.hash
    // Both History API navigation and browser traversal pass through here once.
    globalThis.dispatchEvent?.(new Event('panda:routechange'))
  }
  if (typeof history.state?.pandaIndex !== 'number' || (!fromApp && hashChanged && history.state.pandaIndex === index)) {
    index += 1
    history.replaceState({ ...history.state, pandaIndex: index }, '', location.href)
  } else index = history.state.pandaIndex
  listeners.forEach(listener => listener())
}
export function onRouteLeave(listener: LeaveListener) { leaving.add(listener); return () => { leaving.delete(listener) } }
export function registerBackHandler(handler: BackHandler) {
  backHandlers.push(handler)
  return () => {
    const position = backHandlers.lastIndexOf(handler)
    if (position >= 0) backHandlers.splice(position, 1)
  }
}

// Match the visible layer before the WebView can deliver another Back event.
// A re-render of a parent must not move it above its nested dialog.
export function useBackHandler(active: boolean, dismiss: () => void) {
  const latest = useRef(dismiss)
  useLayoutEffect(() => { latest.current = dismiss })
  useLayoutEffect(() => {
    if (!active) return
    return registerBackHandler(() => {
      latest.current()
      return true
    })
  }, [active])
}

export function dismissBackLayer() {
  for (let position = backHandlers.length - 1; position >= 0; position--) {
    try {
      if (backHandlers[position]()) return true
    } catch {
      /* A broken overlay handler must not swallow the Back key. */
    }
  }
  return false
}

export function handleBack({ searchLanding = false }: BackOptions = {}): 'handled' | 'back' | 'exit' {
  if (dismissBackLayer()) return 'handled'
  if (parseRoute(location.hash).path !== '/') {
    back('/', { searchLanding })
    return 'back'
  }
  return 'exit'
}
addEventListener('hashchange', () => changed())
addEventListener('popstate', () => changed())

export function go(path: string, { replace = false, source, autoAdvance = false }: {
  replace?: boolean; source?: HTMLAnchorElement; autoAdvance?: boolean
} = {}) {
  const hash = `#${path.startsWith('/') ? path : `/${path}`}`
  if (typeof history.state?.pandaIndex === 'number' && history.state.pandaIndex !== index) index = history.state.pandaIndex
  if (!replace) {
    if (new URL(hash, location.href).hash === (location.hash || '#/')) return
    index += 1
  }
  const state: NavigationState = { ...history.state, pandaIndex: index }
  if (autoAdvance) state.autoAdvance = true
  else delete state.autoAdvance
  if (replace) history.replaceState(state, '', hash)
  else history.pushState(state, '', hash)
  changed(true, source)
}

// Hash links created by the renderer must carry an explicit history index.
// WebKit keeps the current history.state when a plain hash link is activated,
// which otherwise makes an in-app Back action fall through to the root page.
if (typeof document !== 'undefined') {
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const target = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[href^="#/"]')
    if (!target || target.target === '_blank' || target.hasAttribute('download')) return
    event.preventDefault()
    go(target.getAttribute('href')!.slice(1), { source: target })
  })
}

export function back(fallback = '/', { searchLanding = false }: BackOptions = {}) {
  const { path, query } = parseRoute(location.hash)
  if (searchLanding && path === '/search' && query.get('q')?.trim()) go('/search', { replace: true })
  else if (index > 0) history.back()
  else go(fallback, { replace: true })
}

export function searchTerm(query: string) {
  // A legacy search chip or a pasted URL can exceed the native input limit.
  return query.trim().slice(0, SEARCH_QUERY_MAX).replace(/[\uD800-\uDFFF]/gu, '').trim()
}

export function searchPath(query: string) {
  return '/search?q=' + encodeURIComponent(searchTerm(query))
}

export function submitSearch(query: string) {
  const value = searchTerm(query)
  if (value) go(searchPath(value), { replace: parseRoute(location.hash).path === '/search' })
}

export function episodePath(id: string, episode: number, key?: string) {
  return '/play/' + id + '/' + episode + (key ? '?issue=' + key : '')
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useRoute() {
  const hash = useSyncExternalStore(subscribe, () => `${index}:${location.hash || '#/'}`)
  return { ...parseRoute(hash.slice(hash.indexOf(':') + 1)), key: hash, index, autoAdvance: history.state?.autoAdvance === true }
}
