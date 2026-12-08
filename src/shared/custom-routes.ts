import { extra } from '../copy.extra'
import { catalogueRequest, parseCustomCatalogue } from './custom-catalogue'
import { apiHeaders, cmsEndpoint, cmsFallbacks, configRow, inputRouteAddress, isNonVodCms, looksLikeRouteAddress, publishedCmsEndpoints, publishedCmsHelp, routeUrl } from './custom-route-address'
import { sha256Hex } from './hash'
import type { PlaySource } from './playback-rules'

export { routeUrl } from './custom-route-address'

export interface CustomSource extends PlaySource {
  custom: { type: 0 | 1 | 4; headers: Record<string, string> }
}

export type RouteChild = { name: string; url: string }
export interface CustomRoute {
  id: string
  name: string
  url?: string
  configText?: string
  enabled: boolean
  children: RouteChild[]
  childUrl?: string
  sources: CustomSource[]
  childSources: CustomSource[]
}
type RouteSummary = Pick<CustomRoute, 'id' | 'name' | 'enabled' | 'children' | 'childUrl'>
export interface CustomRoutesSnapshot {
  builtInEnabled: boolean
  routes: RouteSummary[]
}
export interface CustomRoutesApi {
  get(): Promise<CustomRoutesSnapshot>
  config(id: string): Promise<string>
  builtInSources(): Promise<string[]>
  add(name: string, input: string): Promise<CustomRoutesSnapshot>
  edit(id: string, name: string, input: string): Promise<CustomRoutesSnapshot>
  setEnabled(id: string | null, enabled: boolean): Promise<CustomRoutesSnapshot>
  selectChild(id: string, childUrl: string): Promise<CustomRoutesSnapshot>
  remove(id: string): Promise<CustomRoutesSnapshot>
}

export const MAX_ROUTE_BYTES = 2 * 1024 * 1024
export const MAX_ROUTE_NAME = 80
const MAX_SAVED_BYTES = 4 * 1024 * 1024
const MAX_ROUTES = 20
const MAX_CHILDREN = 50
const MAX_SITES = 32
const MAX_ADDRESSES = 8
const REQUEST_CONCURRENCY = 6
const REQUEST_TIMEOUT = 4500
const IMPORT_TIMEOUT = 18000

const entries = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

function configJson(input: string): Record<string, unknown> {
  let json = input.replace(/^\uFEFF/, '').trim()
  if (!/^(?:\{|\/[/*])/.test(json)) {
    const marker = json.indexOf('**')
    if (marker >= 0) {
      try {
        const bytes = Uint8Array.from(atob(json.slice(marker + 2).replace(/\s/g, '')), char => char.charCodeAt(0))
        json = new TextDecoder().decode(bytes)
      } catch { throw new Error(extra.customRouteFormat) }
    }
  }
  try {
    const clean = json.replace(/"(?:[^"\\]|\\[\s\S])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, token => token.startsWith('"') ? token : ' ')
    return configRow(JSON.parse(clean.replace(/"(?:[^"\\]|\\[\s\S])*"|,(?=\s*[}\]])/g, token => token === ',' ? '' : token)))
  } catch { throw new Error(extra.customRouteFormat) }
}

function siteSource(site: Record<string, unknown>, scope: string, base: string | undefined, priority: number): CustomSource {
  const type = site.type === '0' || site.type === '1' || site.type === '4' ? Number(site.type) : site.type
  if (type !== 0 && type !== 1 && type !== 4) throw new Error(extra.customRouteUnsupported)
  const api = routeUrl(text(site.api), base).href
  const headers = apiHeaders(site.header ?? site.headers)
  const key = 'custom-' + sha256Hex(JSON.stringify([scope, type, api, headers])).slice(0, 24)
  return { key, api, name: (text(site.name) || text(site.key) || new URL(api).hostname).slice(0, 48),
    enabled: true, priority, adPaths: [], fingerprints: [], custom: { type, headers } }
}

interface ParsedRoute { name: string; children: RouteChild[]; sources: CustomSource[] }

export function parseRoute(input: string, scope: string, base?: string): ParsedRoute {
  const root = configJson(input)
  const sites = entries(root.sites)
  const children: RouteChild[] = []
  for (const value of [...entries(root.urls), ...entries(root.storeHouse)]) {
    const child = configRow(value)
    try {
      const url = routeUrl(text(child.url ?? child.sourceUrl), base)
      if (children.some(row => row.url === url.href)) continue
      children.push({ name: (text(child.name ?? child.sourceName) || url.hostname).slice(0, 80), url: url.href })
      if (children.length >= MAX_CHILDREN) break
    } catch { /* A malformed sub-repository does not hide the others. */ }
  }
  const sources = [] as CustomSource[]
  for (const value of sites) {
    if (sources.length >= MAX_SITES) break
    const row = configRow(value)
    if (row.searchable === 0 || row.searchable === '0' || row.searchable === false || !text(row.api)) continue
    try {
      const source = siteSource(row, scope, base, MAX_SITES - sources.length)
      if (isNonVodCms(new URL(source.api))) continue
      if (!sources.some(item => item.key === source.key)) sources.push(source)
    } catch { /* Ignore unsupported sites in a mixed configuration. */ }
  }
  if (!sources.length && !children.length) {
    const repository = ['sites', 'urls', 'storeHouse', 'lives', 'parses', 'spider'].some(field => field in root)
    throw new Error(repository ? extra.customRouteUnsupported : extra.customRouteFormat)
  }
  return { name: text(root.name).slice(0, 80), children, sources }
}

export type RouteRead = (url: URL, options?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ text: string; url: URL }>
export class RouteHttpError extends Error {
  constructor(readonly status: number) { super(extra.customRouteNetwork) }
}
interface RouteStorage {
  read(): Promise<string | null> | string | null
  write(text: string): Promise<void> | void
}
type SavedRoutes = { builtInEnabled: boolean; routes: CustomRoute[] }
export interface RoutePool { builtInEnabled: boolean; sources: readonly CustomSource[]; signal: AbortSignal }

export function enabledSources(builtIn: readonly PlaySource[], pool?: RoutePool): PlaySource[] {
  return [...(pool?.builtInEnabled === false ? [] : builtIn.filter(source => source.enabled)), ...(pool?.sources ?? [])]
}

export function isCustomSource(source: PlaySource): source is CustomSource {
  return 'custom' in source
}

export function customMediaScope(source: PlaySource): string | undefined {
  return isCustomSource(source) ? source.key + ':' + sha256Hex(JSON.stringify(source.custom.headers)) : undefined
}

export function checkRoutePool(pool?: RoutePool): void {
  if (pool?.signal.aborted) throw new Error(extra.customRouteChanged)
}

function routeConfig(route: CustomRoute): string {
  if (route.url) return route.url
  if (route.configText !== undefined) return route.configText
  // Older imports kept the supported sites or child URLs without the pasted JSON.
  return JSON.stringify(route.children.length ? { urls: route.children } : {
    sites: route.sources.map(({ name, api, custom }) => ({
      name, api, type: custom.type, ...(Object.keys(custom.headers).length ? { headers: custom.headers } : {}),
    })),
  }, null, 2)
}

function mergeSources(groups: CustomSource[][]): CustomSource[] {
  const sources = new Map<string, CustomSource>()
  for (let index = 0; index < MAX_SITES; index++) {
    for (const group of groups) {
      const source = group[index]
      if (!source) continue
      const identity = JSON.stringify([source.api, source.custom.type, source.custom.headers])
      if (!sources.has(identity)) sources.set(identity, source)
      if (sources.size >= MAX_SITES) return [...sources.values()]
    }
  }
  return [...sources.values()]
}

type ImportAddress = { address: URL; tryHttp: boolean }

function routeInput(input: string): ImportAddress[] {
  if (!looksLikeRouteAddress(input.trimStart().split(/\r|\n/, 1)[0]!.trim())) return []
  const lines = input.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean)
  const addresses = new Map<string, ImportAddress>()
  for (const line of lines) {
    const address = inputRouteAddress(line)
    const tryHttp = !/^https?:\/\//i.test(line) && !address.search
    const previous = addresses.get(address.href)
    addresses.set(address.href, { address, tryHttp: previous ? previous.tryHttp && tryHttp : tryHttp })
    if (addresses.size > MAX_ADDRESSES) throw new Error(extra.customRouteAddressLimit)
  }
  return [...addresses.values()]
}

function importReader(transport: RouteRead): RouteRead {
  const deadline = Date.now() + IMPORT_TIMEOUT
  const slots = Array.from({ length: REQUEST_CONCURRENCY }, () => Promise.resolve())
  let count = 0
  return (url, options) => {
    const index = count++ % slots.length
    const request = slots[index]!.then(async () => {
      const remaining = Math.min(REQUEST_TIMEOUT, deadline - Date.now())
      if (remaining <= 0) throw new Error(extra.customRouteNetwork)
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), remaining)
      try { return await transport(url, { ...options, signal: controller.signal }) }
      finally { clearTimeout(timeout) }
    })
    slots[index] = request.then(() => undefined, () => undefined)
    return request
  }
}

async function readConfig(address: URL, scope: string, read: RouteRead): Promise<ParsedRoute> {
  if (isNonVodCms(address)) throw new Error(extra.customRouteUnsupported)
  let problem = extra.customRouteNetwork as string
  let unusableCatalogue = false
  let unverifiedCatalogue = false
  const verified = new Set<string>()
  const identify = async (input: string, url: URL): Promise<ParsedRoute | undefined> => {
    if (isNonVodCms(url)) { unusableCatalogue = true; return undefined }
    const catalogue = await parseCustomCatalogue(input).catch(() => undefined)
    if (!catalogue?.identified) return undefined
    const source = siteSource({ type: catalogue.type, api: cmsEndpoint(url).href }, scope, undefined, MAX_SITES)
    if (verified.has(source.key)) return undefined
    verified.add(source.key)
    const title = catalogue.list.find(row => row.vod_name?.trim())?.vod_name
    const status = await checkSite(source, read, title)
    if (status !== 'supported') {
      if (status === 'unavailable') unverifiedCatalogue = true
      else unusableCatalogue = true
      return undefined
    }
    return { name: '', children: [], sources: [source] }
  }

  const first = await read(address).catch(() => undefined)
  if (first) {
    problem = extra.customRouteFormat
    let repository: ParsedRoute | undefined
    try { repository = parseRoute(first.text, scope, first.url.href) }
    catch (error) {
      if (error instanceof Error && error.message === extra.customRouteUnsupported) throw error
    }
    if (repository) {
      const sources = await checkSites(repository.sources, read)
      if (!sources.length && !repository.children.length) throw new Error(extra.customRouteUnsupported)
      return { ...repository, sources }
    }
    const direct = await identify(first.text, first.url)
    if (direct) return direct
  }

  const endpoint = cmsEndpoint(first?.url ?? address)
  const tryExactApi = /\.php(?:\/|$)|\/vod\/?$/i.test(endpoint.pathname)
  let advertised: URL[] = []
  if (first && !tryExactApi && /^\s*<(?:!doctype\s+html|html\b)/i.test(first.text)) {
    advertised = publishedCmsEndpoints(first.text, first.url)
    const help = !advertised.length && publishedCmsHelp(first.text, first.url)
    if (help) {
      const page = await read(help).catch(() => undefined)
      if (page?.url.origin === first.url.origin) advertised = publishedCmsEndpoints(page.text, page.url)
    }
  }
  const candidates = [...(tryExactApi ? [endpoint] : advertised), ...cmsFallbacks(endpoint)]
  const unique = new Map(candidates.map(candidate => [candidate.href, candidate]))
  for (const candidate of unique.values()) {
    const xml = /\/at\/xml(?:sea)?(?:\/|$)/i.test(candidate.pathname) || /^xml(?:sea)?$/i.test(candidate.searchParams.get('at') ?? '')
    const probe = catalogueRequest(candidate.href, xml ? 0 : 1, { pg: '1', pagesize: '1' })
    if (probe.href === address.href) continue
    const result = await read(probe).catch(() => undefined)
    if (!result) continue
    problem = extra.customRouteFormat
    // Keep filters supplied by the user, and leave the probe's page size behind.
    const resolved = new URL(result.url.href)
    const pageSize = candidate.searchParams.get('pagesize')
    if (pageSize === null) resolved.searchParams.delete('pagesize')
    else resolved.searchParams.set('pagesize', pageSize)
    const direct = await identify(result.text, resolved)
    if (direct) return direct
  }
  if (unusableCatalogue) throw new Error(extra.customRouteUnsupported)
  throw new Error(unverifiedCatalogue ? extra.customRouteNetwork : problem)
}

async function readInput({ address, tryHttp }: ImportAddress, scope: string, read: RouteRead): Promise<ParsedRoute> {
  try { return await readConfig(address, scope, read) }
  catch (error) {
    if (!tryHttp || !(error instanceof Error) || error.message !== extra.customRouteNetwork) throw error
    const fallback = new URL(address.href)
    fallback.protocol = 'http:'
    return readConfig(fallback, scope, read)
  }
}

async function checkSite(source: CustomSource, read: RouteRead, title = '电影'): Promise<'supported' | 'unsupported' | 'unavailable'> {
  const probe = catalogueRequest(source.api, source.custom.type, { wd: title.trim().slice(0, 64), pg: '1', pagesize: '1' })
  let response: Awaited<ReturnType<RouteRead>>
  try { response = await read(probe, { headers: source.custom.headers }) }
  catch (error) {
    // A temporary connection failure does not establish that a site does not serve VOD.
    return error instanceof RouteHttpError && [404, 410].includes(error.status) ? 'unsupported' : 'unavailable'
  }
  if (isNonVodCms(response.url)) return 'unsupported'
  const result = await parseCustomCatalogue(response.text).catch(() => undefined)
  if (result) return result.identified || result.empty ? 'supported' : 'unsupported'
  if (source.custom.type !== 4) return 'unsupported'
  // Some HTTP spiders return category metadata in place of an empty result.
  try {
    const classes = entries(configRow(JSON.parse(response.text)).class)
    if (classes.some(value => text(configRow(value).type_name) && configRow(value).type_id != null)) return 'supported'
  } catch { /* The body does not contain a catalogue. */ }
  return 'unsupported'
}

async function checkSites(sources: CustomSource[], read: RouteRead): Promise<CustomSource[]> {
  const checked = await Promise.all(sources.map(source => checkSite(source, read)))
  return sources.filter((_source, index) => checked[index] !== 'unsupported')
}

function restore(input: string | null): SavedRoutes {
  if (input === null) return { builtInEnabled: true, routes: [] }
  const raw = configRow(JSON.parse(input))
  if ((raw.version !== 1 && raw.version !== 2 && raw.version !== 3) || !Array.isArray(raw.routes) || raw.routes.length > MAX_ROUTES) {
    throw new Error(extra.customRouteRead)
  }
  const legacy = raw.version === 1
  const builtInEnabled = raw.builtInEnabled
  if (!legacy && typeof builtInEnabled !== 'boolean') throw new Error(extra.customRouteRead)
  const routes = raw.routes.map(value => {
    const row = configRow(value)
    if (typeof row.id !== 'string' || !/^[a-f0-9]{24}$/.test(row.id) || !text(row.name) ||
      !Array.isArray(row.sources) || row.sources.length > MAX_SITES || !Array.isArray(row.children) || row.children.length > MAX_CHILDREN) {
      throw new Error(extra.customRouteRead)
    }
    const url = typeof row.url === 'string' ? routeUrl(row.url).href : undefined
    const configText = !url && typeof row.configText === 'string' ? row.configText : undefined
    const childUrl = typeof row.childUrl === 'string' ? routeUrl(row.childUrl).href : undefined
    const children = row.children.map(value => {
      const child = configRow(value)
      const url = routeUrl(text(child.url))
      return { name: text(child.name).slice(0, 80) || url.hostname, url: url.href }
    })
    if (childUrl && !children.some(entry => entry.url === childUrl)) throw new Error(extra.customRouteRead)
    const restoreSource = (value: unknown, scope: string, index: number) => {
      const source = configRow(value)
      const custom = configRow(source.custom)
      const priority = raw.version === 3 && typeof source.priority === 'number' && Number.isInteger(source.priority) &&
        source.priority >= 1 && source.priority <= MAX_SITES ? source.priority : MAX_SITES - index
      return siteSource({ ...source, type: custom.type, headers: custom.headers }, scope, undefined, priority)
    }
    const id = row.id
    const oldChild = raw.version !== 3 && childUrl !== undefined
    const savedChild = oldChild ? row.sources : row.childSources ?? []
    if (!Array.isArray(savedChild) || savedChild.length > MAX_SITES || (savedChild.length && !childUrl)) throw new Error(extra.customRouteRead)
    const sources = oldChild ? [] : row.sources.map((value, index) => restoreSource(value, id, index))
    const childSources = savedChild.map((value, index) => restoreSource(value, childUrl!, index))
    const hasSources = sources.length > 0 || childSources.length > 0
    if (!children.length && !hasSources) throw new Error(extra.customRouteRead)
    if (!legacy && (typeof row.enabled !== 'boolean' || (row.enabled && !hasSources))) throw new Error(extra.customRouteRead)
    const enabled = legacy ? row.id === raw.activeId && hasSources : row.enabled === true
    return { id, name: text(row.name).slice(0, MAX_ROUTE_NAME), url, configText, children, childUrl, sources, childSources, enabled }
  })
  return { builtInEnabled: legacy ? !routes.some(route => route.enabled) : builtInEnabled === true, routes }
}

export class CustomRoutes implements Omit<CustomRoutesApi, 'builtInSources'> {
  private saved?: SavedRoutes
  private loading?: Promise<SavedRoutes>
  private queue: Promise<unknown> = Promise.resolve()
  private poolLifetime = new AbortController()
  private sources: CustomSource[] = []

  constructor(private readonly storage: RouteStorage, private readonly readUrl: RouteRead) {}

  async pool(): Promise<RoutePool> {
    await this.load().catch(() => undefined)
    return { builtInEnabled: this.saved?.builtInEnabled ?? true, sources: this.sources, signal: this.poolLifetime.signal }
  }

  async get(): Promise<CustomRoutesSnapshot> {
    await this.queue
    return this.snapshot(await this.load())
  }

  async config(id: string): Promise<string> {
    await this.queue
    const state = await this.load()
    const route = state.routes.find(route => route.id === id)
    if (!route) throw new Error(extra.customRouteMissing)
    return routeConfig(route)
  }

  add(name: string, input: string): Promise<CustomRoutesSnapshot> {
    return this.save(name, input)
  }

  edit(id: string, name: string, input: string): Promise<CustomRoutesSnapshot> {
    return this.save(name, input, id)
  }

  private save(name: string, input: string, editingId?: string): Promise<CustomRoutesSnapshot> {
    return this.change(async state => {
      if (typeof name !== 'string' || name.length > MAX_ROUTE_NAME || typeof input !== 'string' || !input.trim() ||
        input.length > MAX_ROUTE_BYTES || new TextEncoder().encode(input).byteLength > MAX_ROUTE_BYTES) throw new Error(extra.customRouteFormat)
      const value = input.trim()
      const addresses = routeInput(value)
      const address = addresses.length === 1 && !/[\r\n]/.test(value) && /^https?:\/\//i.test(value) ? addresses[0]!.address : undefined
      const config = addresses.length ? addresses.map(entry => entry.address.href).join('\n') : value
      const seed = sha256Hex(config).slice(0, 24)
      const duplicate = state.routes.find(route => {
        if (addresses.length) {
          if (route.url) return route.url === config
          if (!route.configText || !looksLikeRouteAddress(route.configText)) return false
          return routeInput(route.configText).map(entry => entry.address.href).join('\n') === config
        }
        if (route.configText !== undefined) return route.configText === value
        return route.id === seed || routeConfig(route) === config
      })
      const previous = editingId === undefined ? duplicate : state.routes.find(route => route.id === editingId)
      if (editingId !== undefined && !previous) throw new Error(extra.customRouteMissing)
      if (editingId !== undefined && duplicate && duplicate.id !== editingId) throw new Error(extra.customRouteDuplicate)
      if (!previous && state.routes.length >= MAX_ROUTES) throw new Error(extra.customRouteLimit)
      if (editingId !== undefined && previous && (value === routeConfig(previous) || address?.href === previous.url && previous.url !== undefined)) {
        const label = name.trim() || previous.name
        if (label === previous.name) return state
        return { ...state, routes: state.routes.map(route => route === previous ? { ...route, name: label } : route) }
      }
      let id = previous?.id ?? seed
      if (!previous) {
        for (let index = 1; state.routes.some(route => route.id === id); index++) {
          id = sha256Hex(seed + ':' + index).slice(0, 24)
        }
      }
      const read = importReader(this.readUrl)
      const parsed = await Promise.all(addresses.map(input => readInput(input, id, read)))
      if (!addresses.length) {
        const pasted = parseRoute(value, id)
        parsed.push({ ...pasted, sources: await checkSites(pasted.sources, read) })
      }
      const children = [...new Map(parsed.flatMap(part => part.children).map(child => [child.url, child])).values()].slice(0, MAX_CHILDREN)
      const sources = mergeSources(parsed.map(part => part.sources))
      if (!sources.length && !children.length) throw new Error(extra.customRouteUnsupported)
      let next: CustomRoute = {
        id,
        name: name.trim() || parsed.find(part => part.name)?.name || previous?.name || addresses[0]?.address.hostname || extra.customRouteImported,
        url: address?.href,
        configText: address ? undefined : value,
        enabled: previous?.enabled ?? false,
        children,
        sources,
        childSources: [],
      }
      const selected = next.children.find(child => child.url === previous?.childUrl)
      if (selected) next = await this.loadChild(next, selected.url, read)
      else if (next.enabled && children.length) next = await this.loadDefaultChild(next, read)
      return { ...state, routes: previous ? state.routes.map(route => route.id === id ? next : route) : [...state.routes, next] }
    })
  }

  setEnabled(id: string | null, enabled: boolean): Promise<CustomRoutesSnapshot> {
    return this.change(async state => {
      if (id === null) return state.builtInEnabled === enabled ? state : { ...state, builtInEnabled: enabled }
      const route = state.routes.find(route => route.id === id)
      if (!route) throw new Error(extra.customRouteMissing)
      if (route.enabled === enabled) return state
      const next = enabled && route.children.length && !route.childUrl ? await this.loadDefaultChild(route, importReader(this.readUrl)) : route
      return { ...state, routes: state.routes.map(entry => entry.id === id ? { ...next, enabled } : entry) }
    })
  }

  selectChild(id: string, childUrl: string): Promise<CustomRoutesSnapshot> {
    return this.change(async state => {
      const route = state.routes.find(route => route.id === id)
      if (!route?.children.some(child => child.url === childUrl)) throw new Error(extra.customRouteMissing)
      if (childUrl === route.childUrl && route.childSources.length) return state
      const next = await this.loadChild(route, childUrl, importReader(this.readUrl))
      return { ...state, routes: state.routes.map(entry => entry.id === id ? next : entry) }
    })
  }

  remove(id: string): Promise<CustomRoutesSnapshot> {
    return this.change(async state => ({
      ...state,
      routes: state.routes.filter(route => route.id !== id),
    }))
  }

  private load(): Promise<SavedRoutes> {
    if (this.saved) return Promise.resolve(this.saved)
    this.loading ??= Promise.resolve().then(() => this.storage.read()).then(value => {
      const saved = restore(value)
      this.install(saved)
      return saved
    })
      .catch(() => { throw new Error(extra.customRouteRead) }).finally(() => { this.loading = undefined })
    return this.loading
  }

  private install(next: SavedRoutes): void {
    const enabled = next.routes.flatMap(route => route.enabled ? mergeSources([route.sources, route.childSources]) : [])
    const sources = [...new Map(enabled.map(source => [source.key, source])).values()]
    const changed = (this.saved?.builtInEnabled ?? true) !== next.builtInEnabled ||
      sources.length !== this.sources.length || sources.some((source, index) => source !== this.sources[index])
    this.saved = next
    if (changed) {
      this.sources = sources
      const previousLifetime = this.poolLifetime
      this.poolLifetime = new AbortController()
      previousLifetime.abort()
    }
  }

  private async loadDefaultChild(route: CustomRoute, read: RouteRead): Promise<CustomRoute> {
    const unsupported = new Set<string>()
    let networkFailure = false
    for (const { url } of route.children) {
      try {
        const next = await this.loadChild(route, url, read)
        return { ...next, children: next.children.filter(child => !unsupported.has(child.url)) }
      } catch (error) {
        if (error instanceof Error && error.message === extra.customRouteNetwork) networkFailure = true
        else unsupported.add(url)
      }
    }
    if (route.sources.length) return { ...route, children: route.children.filter(child => !unsupported.has(child.url)) }
    throw new Error(networkFailure ? extra.customRouteNetwork : extra.customRouteUnsupported)
  }

  private async loadChild(route: CustomRoute, childUrl: string, read: RouteRead): Promise<CustomRoute> {
    const loaded = await readConfig(routeUrl(childUrl), childUrl, read)
    const childSources = loaded.sources
    if (!childSources.length) throw new Error(extra.customRouteUnsupported)
    return { ...route, childUrl, childSources }
  }

  private change(update: (state: SavedRoutes) => Promise<SavedRoutes>): Promise<CustomRoutesSnapshot> {
    const operation = this.queue.then(async () => {
      const previous = await this.load()
      const next = await update(previous)
      if (next !== previous) {
        const encoded = JSON.stringify({ version: 3, ...next })
        if (new TextEncoder().encode(encoded).byteLength > MAX_SAVED_BYTES) throw new Error(extra.customRouteStorageLimit)
        try { await this.storage.write(encoded) }
        catch { throw new Error(extra.saveError) }
        this.install(next)
      }
      return this.snapshot(next)
    })
    this.queue = operation.catch(() => {})
    return operation
  }

  private snapshot(state: SavedRoutes): CustomRoutesSnapshot {
    return { builtInEnabled: state.builtInEnabled, routes: state.routes.map(({ id, name, enabled, childUrl, children }) => ({
      id, name, enabled, childUrl, children: children.map(child => ({ ...child })),
    })) }
  }
}
