import { useEffect, useMemo, useRef, useState } from 'react'
import type { MediaItem } from '../contract/types'
import type { LibraryFailure, LibraryPage } from '../shared/api'
import { pageMemory } from './page-memory'

let nextRequest = 0

/** Read cached rows first, then enrich small groups; only requested pages issue network reads. */
export function usePagedLibrary(ids: string[], cacheKey: string, recovered: string[] = []) {
  const identity = useMemo(() => ids.join(',') + '|' + recovered.join(','), [ids, recovered])
  const [snapshot, setSnapshot] = useState(() => pageMemory.get(cacheKey)?.library)
  const [loading, setLoading] = useState(Boolean(ids.length && !snapshot))
  const [error, setError] = useState<unknown>(null)
  const [progress, setProgress] = useState<{ total: number; done: number; restored: number }>()
  const control = useRef<{ more: () => void; retry: (id?: string) => void; stop: () => void } | null>(null)

  useEffect(() => {
    let active = true, busy = false
    let stopped = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const request = `library-${++nextRequest}`
    const records = new Map<string, MediaItem>(snapshot?.items.map(item => [item.id, item]))
    const failed = new Map<string, LibraryFailure>(snapshot?.failures.map(failure => [failure.id, failure]))
    for (const id of recovered) failed.delete(id)
    // Keep the first unrequested ID as an anchor, even when the last visible row is removed and restored.
    const remaining: string[] = []
    let beforeLoaded = 0
    for (const id of ids) {
      if (records.has(id) || failed.has(id)) beforeLoaded = remaining.length
      else remaining.push(id)
    }
    let resume = remaining.length < ids.length
    const boundary = snapshot?.nextId ? remaining.indexOf(snapshot.nextId) : remaining.length
    // Rewatching the anchor can move it ahead of cards that are already visible.
    const insertCount = Math.max(beforeLoaded, boundary)
    // A LAN merge can prepend thousands of titles to a previously complete list.
    // Keep small edits in place, but restart paging for a bulk replacement.
    if (resume && insertCount > 30) {
      resume = false
      records.clear()
      failed.clear()
      remaining.length = 0
      remaining.push(...ids)
    }
    const inserted = resume ? remaining.splice(0, insertCount) : []
    let nextId: string | undefined = remaining[0]
    let requestedCount = 0
    let cursor: string | undefined
    const publish = () => {
      if (!active) return
      const items: MediaItem[] = []
      const failures: LibraryFailure[] = []
      for (const id of ids) {
        // The first unrequested row and everything after it have no cards yet.
        if (id === nextId) break
        const item = records.get(id)
        if (item) items.push(item)
        const failure = failed.get(id)
        if (failure) failures.push(failure)
      }
      const next = { items, failures, nextId }
      pageMemory.saveLibrary(cacheKey, next)
      setSnapshot(next)
    }
    const merge = (page: LibraryPage) => {
      for (const item of page.items) { records.set(item.id, item); failed.delete(item.id) }
      for (const failure of page.failures) failed.set(failure.id, failure)
      publish()
    }
    const enrich = async (pending: string[], track = false) => {
      let restored = 0
      for (let at = 0; active && at < pending.length; at += 6) {
        const group = pending.slice(at, at + 6)
        try {
          const page = await window.panda.data.libraryPage(group, undefined, request)
          if (!active) return
          merge(page)
          if (stopped) return
        } catch (problem) {
          if (!active || stopped) return
          for (const id of group) failed.set(id, { id, code: String((problem as { code?: string }).code ?? 'UNAVAILABLE') })
          publish()
        }
        if (track) {
          restored += group.filter(id => records.has(id)).length
          setProgress({ total: pending.length, done: at + group.length, restored })
        }
      }
    }
    const loadMissing = async (pending: string[]) => {
      await enrich(pending)
      if (!active) return
      const retry = pending.filter(id => failed.has(id))
      if (!retry.length) return
      await new Promise<void>(resolve => { retryTimer = setTimeout(resolve, 800) })
      if (active) await enrich(retry)
    }
    const run = async (retryIds?: string[], inserted = false) => {
      if (!active || busy) return
      busy = true; stopped = false; setLoading(true); setError(null)
      const batch = !inserted && retryIds && retryIds.length > 1
      if (batch) setProgress({ total: retryIds.length, done: 0, restored: 0 })
      try {
        if (retryIds) await (inserted ? loadMissing(retryIds) : enrich(retryIds, batch))
        else {
          const cached = await window.panda.data.libraryPage(remaining, cursor, request, true)
          if (!active) return
          requestedCount += cached.items.length + cached.failures.length + cached.pending.length
          cursor = cached.next ?? undefined
          nextId = cursor ? remaining[requestedCount] : undefined
          merge(cached)
          await loadMissing(cached.pending)
        }
      } catch (problem) { if (active) setError(problem) }
      finally {
        busy = false
        if (active) { setLoading(false); setProgress(undefined) }
      }
    }
    control.current = {
      more: () => { void run() },
      retry: id => { void run(id ? [id] : ids.filter(key => failed.has(key))) },
      stop: () => {
        stopped = true
        void window.panda.data.cancelLibrary(request).catch(() => {})
      },
    }
    setProgress(undefined)
    setError(null)
    if (!resume && remaining.length) {
      if (snapshot) publish()
      void run()
    } else {
      publish()
      if (inserted.length) void run(inserted, true)
      else setLoading(false)
    }
    return () => {
      active = false
      clearTimeout(retryTimer)
      void window.panda.data.cancelLibrary(request).catch(() => {})
    }
  }, [identity, cacheKey])
  const items = snapshot?.items ?? []
  const failures = snapshot?.failures ?? []
  const hasMore = Boolean(snapshot?.nextId)
  return {
    items, failures, loading, loaded: Boolean(snapshot), error, hasMore, progress,
    more: () => control.current?.more(),
    retry: (id?: string) => control.current?.retry(id),
    stop: () => control.current?.stop(),
  }
}
