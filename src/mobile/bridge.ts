import type { UserState } from '../contract/types'
import { DanmuService } from '../main/danmu/service'
import type { AppNotice, PandaBridge, StateAction, UpdateDownloadProgress, WindowState } from '../shared/api'
import { initialUserState, parseUserState, reduceUser } from '../shared/user-state'
import { MobileDoubanService } from './douban'
import { loadNativeConfig, nativeAction, storageRead, storageWrite } from './native-bridge'
import { MobilePlaybackService } from './playback'
import { createMobileUpdater } from './updates'

export async function installMobileBridge(): Promise<PandaBridge> {
  const cfg = await loadNativeConfig()
  const douban = new MobileDoubanService()
  const playback = new MobilePlaybackService(douban)
  const danmu = new DanmuService()
  const updater = createMobileUpdater()

  let userState: UserState = initialUserState()
  const savedUser = await storageRead('user-state')
  if (savedUser) {
    try {
      userState = parseUserState(savedUser)
    } catch {
      userState = initialUserState()
    }
  }

  const userListeners = new Set<(state: UserState) => void>()
  const windowListeners = new Set<(state: WindowState) => void>()
  const noticeListeners = new Set<(notice: AppNotice) => void>()
  const progressListeners = new Set<(progress: UpdateDownloadProgress) => void>()
  const beforeCloseListeners = new Set<() => void | Promise<void>>()

  const isPhoneDevice = () => {
    if (cfg.platform === 'ios') return true
    if (cfg.platform !== 'android' || typeof window === 'undefined') return false
    const shortSide = Math.min(window.innerWidth || 0, window.innerHeight || 0)
    return shortSide > 0 && shortSide <= 500
  }
  if (isPhoneDevice()) {
    void nativeAction('orientation', { mode: 'portrait' })
  }

  let windowState: WindowState = { maximized: false, fullscreen: false }

  const emitWindowState = () => {
    for (const listener of windowListeners) listener({ ...windowState })
  }

  const flushBeforeClose = () => {
    for (const listener of beforeCloseListeners) {
      try { void listener() } catch { /* ignore */ }
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushBeforeClose()
    })
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flushBeforeClose)
  }

  const bridge: PandaBridge = {
    data: {
      home: () => douban.home(),
      filters: type => douban.filters(type),
      channel: (type, query, cursor) => douban.channel(type, query, cursor),
      detail: id => douban.detail(id),
      subject: id => douban.subject(id),
      related: id => douban.related(id),
      byIds: ids => douban.byIds(ids),
      libraryPage: (ids, cursor, request, cachedOnly) => douban.libraryPage(ids, cursor, request, cachedOnly),
      cancelLibrary: async request => { douban.cancelLibrary(request) },
      search: q => douban.search(q),
      suggest: q => douban.suggest(q),
      titleHints: q => douban.titleHints(q),
      hotSearches: () => douban.hotSearches(),
      person: id => douban.person(id),
      personWorks: (id, cursor) => douban.personWorks(id, cursor),
      availability: id => playback.availability(id),
      playback: (id, episode, quality, episodeKey) => playback.playback(id, episode, quality, episodeKey),
      retryPlayback: (id, episode, quality) => playback.retryPlayback(id, episode, quality),
      sources: (id, episode, episodeKey) => playback.sources(id, episode, episodeKey),
      playbackRules: () => playback.playbackRules(),
      prepareSwitch: (id, episode, options) => playback.prepareSwitch(id, episode, options),
      acceptSwitch: (id, episode, selectionId) => playback.acceptSwitch(id, episode, selectionId),
      align: input => playback.align(input),
      playbackFrom: (id, episode, source, quality) => playback.playbackFrom(id, episode, source, quality),
      onHome: listener => douban.onHome(listener),
      onCatalogueUpdate: listener => playback.onCatalogueUpdate(listener),
    },
    sources: {
      health: () => playback.health(),
      observe: (sourceKey, playSeconds, stallSeconds) => playback.observe(sourceKey, playSeconds, stallSeconds),
    },
    danmu: {
      fetch: async input => {
        const subject = await douban.subject(input.id)
        const meta = douban.getMetadata(input.id)
        return danmu.fetch({
          workId: input.id,
          title: subject.title,
          originalTitle: subject.originalTitle,
          aliases: meta?.aliases,
          year: subject.year,
          type: subject.type,
          episode: input.episode,
          episodeTitle: input.episodeTitle,
          keyword: input.keyword,
          platform: input.platform,
          candidateId: input.candidateId,
          requestKey: input.requestKey ?? 'player',
        })
      },
      cancel: async requestKey => {
        danmu.cancel(requestKey ?? 'player')
      },
    },
    user: {
      get: async () => structuredClone(userState),
      dispatch: async (action: StateAction) => {
        const next = reduceUser(userState, action)
        userState = next
        await storageWrite('user-state', JSON.stringify(next))
        const snapshot = structuredClone(userState)
        for (const listener of userListeners) listener(snapshot)
        return snapshot
      },
      subscribe: listener => {
        userListeners.add(listener)
        return () => { userListeners.delete(listener) }
      },
      recovery: async () => ({ needed: false, canRestore: false }),
      recover: async () => structuredClone(userState),
      exportRecovery: async () => ({ status: 'cancelled' }),
    },
    window: {
      minimize: async () => {},
      maximize: async () => {},
      close: async () => {},
      fullscreen: async value => {
        windowState = { ...windowState, fullscreen: value }
        emitWindowState()
        await nativeAction('fullscreen', { enabled: value })
        if (isPhoneDevice()) {
          await nativeAction('orientation', { mode: value ? 'landscape' : 'portrait' })
        }
      },
      getState: async () => ({ ...windowState }),
      subscribe: listener => {
        windowListeners.add(listener)
        return () => { windowListeners.delete(listener) }
      },
    },
    app: {
      platform: cfg.platform,
      info: async () => ({ version: cfg.version, platform: cfg.platform, arch: cfg.arch }),
      checkUpdate: () => updater.checkUpdate(),
      downloadUpdate: () => updater.downloadUpdate(progress => {
        for (const listener of progressListeners) listener(progress)
      }),
      installUpdate: () => updater.installUpdate(notice => {
        for (const listener of noticeListeners) listener(notice)
      }),
      onUpdateProgress: listener => {
        progressListeners.add(listener)
        return () => { progressListeners.delete(listener) }
      },
      openReleases: () => updater.openReleases(),
      subscribe: listener => {
        noticeListeners.add(listener)
        return () => { noticeListeners.delete(listener) }
      },
      onBeforeClose: listener => {
        beforeCloseListeners.add(listener)
        return () => { beforeCloseListeners.delete(listener) }
      },
    },
  }

  window.panda = bridge
  return bridge
}
