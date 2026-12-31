import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Dialog } from '@base-ui/react/dialog'
import { Menu } from '@base-ui/react/menu'
import { POPUP_OFFSET_PX } from '../contract/constants'
import { fmt, t } from '../contract/copy'
import type { HistoryEntry } from '../contract/types'
import { progressPercent } from '../contract/rules'
import { extra } from '../copy.extra'
import type { LibraryFailure } from '../shared/api'
import { HistoryRemoveButton, Icon, IconButton } from './components'
import { isMobilePlatform } from './device'
import { sameHistoryRecord } from '../shared/user-state'
import type { usePagedLibrary } from './library'
import { useBackHandler } from './router'
import { errorText, useNotify, useUser } from './state'

interface Props {
  phone: boolean
  historyTab: boolean
  history: HistoryEntry[]
  positions: Map<string, number>
  failures: LibraryFailure[]
  result: ReturnType<typeof usePagedLibrary>
  open: boolean
  setOpen: (value: boolean) => void
  retry: (id: string) => void
}

function failureText(code: string) {
  switch (code) {
    case 'NOT_FOUND': return extra.notFound
    case 'TIMEOUT': return extra.timeout
    case 'NETWORK': return t.state.offline
    case 'RATE_LIMITED': return extra.rateLimited
    default: return extra.unavailable
  }
}

function watched(row: HistoryEntry, total: boolean) {
  const episode = row.episode > 1 ? `第 ${row.episode} 集 · ` : ''
  const position = row.position < 60 ? `${Math.floor(row.position)} 秒` : `${Math.floor(row.position / 60)} 分钟`
  const length = total && row.duration >= 60 ? ` · 共 ${Math.round(row.duration / 60)} 分钟` : ''
  return `${episode}已看 ${position}${length}`
}

export function LibraryFailures({ phone, historyTab, history, positions, failures, result, open, setOpen, retry }: Props) {
  const { dispatch, state } = useUser()
  const [selection, setSelection] = useState<Map<string, HistoryEntry | undefined>>()
  const notify = useNotify()
  const desktop = !isMobilePlatform(window.panda.app.platform)
  const searchInput = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(16)
  const [saving, setSaving] = useState(false)
  const [selected, setSelected] = useState<string>()
  const count = failures.length
  const single = phone && (count === 1 ? failures[0] : failures.find(item => item.id === selected))
  const desktopSingle = desktop && count === 1 && !query
  const search = !desktopSingle && !single && (!phone || count > 5 || Boolean(query))
  const byId = useMemo(() => new Map(history.map(entry => [entry.id, entry])), [history])
  const updateSearch = (value: string) => {
    setQuery(value)
    setLimit(16)
    if (listRef.current) listRef.current.scrollTop = 0
  }
  const clearSearch = () => {
    updateSearch('')
    searchInput.current?.focus()
  }
  const close = () => {
    setOpen(false)
    setSelected(undefined)
    updateSearch('')
  }
  const back = () => {
    if (single && count > 1) setSelected(undefined)
    else close()
  }
  useBackHandler(open, back)
  const labelFor = (id: string) => {
    const row = byId.get(id)
    return row?.catalogue?.title ?? row?.displayTitle ?? state.favoriteListings[id]?.title
  }
  const term = search && query.trim().toLowerCase()
  const matches = term ? failures.filter(({ id }) =>
    id.includes(term) || labelFor(id)?.toLowerCase().includes(term)) : failures

  // Intersect with current failures on each render. A LAN reply can repair
  // catalogue metadata without advancing the playback timestamp.
  const pending = selection ? failures.filter(({ id }) => {
    if (!selection.has(id)) return false
    const before = selection.get(id)
    const current = byId.get(id)
    return before && current ? sameHistoryRecord(before, current) : before === current
  }) : []
  const askIgnore = (targets: LibraryFailure[]) => {
    setSelection(new Map(targets.map(({ id }) => [id, byId.get(id)])))
  }
  const confirming = pending.length > 0
  useEffect(() => {
    if (selection && !confirming) setSelection(undefined)
  }, [selection, confirming])
  useBackHandler(confirming, () => setSelection(undefined))

  async function ignore() {
    if (!confirming || loading || saving) return
    setSelection(undefined)
    setSaving(true)
    try {
      if (historyTab) {
        await dispatch({ type: 'history:ignore', entries: pending.map(({ id }) => byId.get(id)!) })
      } else {
        const ids = pending.map(({ id }) => id)
        await dispatch({ type: 'favorite:ignore', ids, missingListings: ids.filter(id => !state.favoriteListings[id]) })
      }
    } catch (error) { notify(errorText(error)) }
    finally { setSaving(false) }
  }

  async function removeFavorite(id: string) {
    try { await dispatch({ type: 'favorite:remove', id }); notify(t.toast.unfavorited) }
    catch (error) { notify(errorText(error)) }
  }

  const { progress, loading } = result
  const renderFailure = ({ id, code }: LibraryFailure) => {
    const index = positions.get(id)! + 1
    const row = historyTab ? byId.get(id) : undefined
    const title = labelFor(id)
    const label = title || (id.startsWith('db-') ? `影片编号 ${id.slice(3)}` : fmt(extra.libraryItem, { index }))
    const retryLabel = title ? `重试《${title}》` : fmt(extra.retryLibraryItem, { index })
    const removeLabel = title ? `移除《${title}》` : fmt(extra.removeLibraryItem, { index })
    if (desktop) return <div className="library-failure-row" key={id}>
      <span className="library-entry-art" aria-hidden="true">
        <Icon name={row && row.episode > 1 ? 'tv' : 'film'} />
        {row && row.duration > 0 && <span className="library-watch-track">
          <span style={{ width: `${progressPercent(row)}%` }} />
        </span>}
      </span>
      <span className="library-entry-info">
        <strong title={label}>{label}</strong>
        <span>{row && `${watched(row, false)} · `}{failureText(code)}</span>
      </span>
      {desktopSingle
        ? <button className="btn btn--primary btn--sm" aria-label={retryLabel} disabled={loading || saving} onClick={() => retry(id)}>
          {loading ? '正在重试…' : '重新加载'}
        </button>
        : <IconButton name="refresh" label={retryLabel} size="sm" disabled={loading || saving} onClick={() => retry(id)} />}
      <Menu.Root>
        <Menu.Trigger className="icon-btn" aria-label={`更多操作：${label}`} disabled={loading || saving}><Icon name="more" /></Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner className="library-action-menu" align="end" sideOffset={POPUP_OFFSET_PX}>
            <Menu.Popup className="menu">
              <Menu.Item className="menu__item" aria-label={`忽略《${label}》`} onClick={() => askIgnore([{ id, code }])}>
                <Icon name="eye-off" size="sm" />忽略
              </Menu.Item>
              {row ? <HistoryRemoveButton history={row} label={removeLabel} text="移除记录" menuItem /> :
                <Menu.Item className="menu__item menu__item--danger" onClick={() => void removeFavorite(id)}>
                  <Icon name="trash" size="sm" />{extra.removeFavorite}
                </Menu.Item>}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
    const retryButton = <button className={single ? 'btn btn--accent' : 'btn btn--sm'} disabled={loading || saving}
      aria-label={retryLabel} onClick={() => retry(id)}>
      {single && <Icon name="refresh" size="sm" />}{loading && single ? '正在重试…' : single ? '重新加载' : t.action.retry}
    </button>
    const remove = row
      ? <HistoryRemoveButton history={row} label={removeLabel} text={single ? '移除记录' : undefined} />
      : <button className="btn btn--sm" onClick={() => void removeFavorite(id)}>{extra.removeFavorite}</button>
    if (single) return <div className="library-failure-single" key={id}>
      <div className="library-failure-info">
        <div className="library-failure-cover"><Icon name="film" size="lg" />
          {row && <span className="card__progress"><i style={{ width: progressPercent(row) + '%' }} /></span>}
        </div>
        <div><strong>{label}</strong><p>{row ? watched(row, true) : failureText(code)}</p></div>
      </div>
      {row && <p className="library-failure-status"><Icon name="check" size="sm" />观看进度已保存 · {failureText(code)}</p>}
      {retryButton}
      {remove}
    </div>
    if (!phone) return <div className="library-failure-row" key={id}>
      <strong title={label}>{label}</strong>
      {row && <span>{watched(row, false)}</span>}
      <span>{failureText(code)}</span>
      <div>
        {retryButton}
        <button className="btn btn--sm" disabled={loading || saving} aria-label={`忽略《${label}》`}
          onClick={() => askIgnore([{ id, code }])}>忽略</button>
        {remove}
      </div>
    </div>
    return <div className="setrow" key={id}>
      <span className="setrow__label">{label}
        <span className="setrow__value">{row && watched(row, false) + ' · '}{failureText(code)}</span>
      </span>
      <div className="setrow__side">
        {retryButton}
        <button className="icon-btn" aria-label={`更多操作：${label}`} onClick={() => setSelected(id)}>
          <Icon name="more" />
        </button>
      </div>
    </div>
  }

  const desktopLayout = desktop ? {
    '--library-count': count,
    '--library-results': Math.max(1, matches.length),
  } as CSSProperties : undefined
  const searchField = search && <div className="library-failure-search">
    <Icon name="search" size="sm" />
    <input ref={searchInput} value={query} placeholder={desktop ? '搜索影片' : '搜索失败的影片'}
      aria-label="搜索失败的影片" onChange={event => updateSearch(event.target.value)} />
    {desktop && query && <button className="icon-btn icon-btn--sm" aria-label="清除搜索" onClick={clearSearch}>
      <Icon name="close" size="sm" />
    </button>}
  </div>

  return <>
    {progress && <div className="library-notice library-notice--busy">
      <div><Icon name="refresh" size="sm" />正在重试 {progress.done} / {progress.total}
        <button onClick={result.stop}>停止</button>
      </div>
      <progress value={progress.done} max={progress.total} />
      <span>已恢复 {progress.restored} 部，{progress.done - progress.restored} 部重试失败</span>
    </div>}
    {phone && !loading && <div className="library-notice">
      <Icon name="alert" size="sm" /><span>{count} 部影片信息加载失败</span>
      <button onClick={() => setOpen(true)} disabled={saving}>查看</button>
      <button onClick={() => askIgnore(failures)} disabled={saving}>忽略</button>
    </div>}
    <Dialog.Root open={open} onOpenChange={(value, details) => {
      if (desktop && !value && details.reason === 'escape-key' && query) {
        details.cancel()
        clearSearch()
      } else if (value) setOpen(true)
      else close()
    }}>
      <Dialog.Portal>
        <Dialog.Backdrop className={desktop ? 'dialog-backdrop library-manager-backdrop' : 'dialog-backdrop'} />
        <Dialog.Viewport className={phone ? 'dialog-viewport library-sheet-viewport' : 'dialog-viewport library-manager-viewport'}>
          <Dialog.Popup className={phone ? 'dialog library-sheet' : desktop ? 'dialog library-manager library-manager--desktop' : 'dialog library-manager'}
            data-history={historyTab ? '' : undefined} data-single={desktopSingle ? '' : undefined}
            initialFocus={desktop && search ? searchInput : undefined} style={desktopLayout}
            onKeyDown={event => {
              if (desktop && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
                event.preventDefault()
                searchInput.current?.select()
              }
            }}>
            <header className="about-document__head">
              {single && count > 1 && <button className="icon-btn" aria-label={t.action.back} onClick={back}>
                <Icon name="arrow-left" />
              </button>}
              <Dialog.Title className="dialog__title">
                {desktop ? (desktopSingle ? '影片信息暂未加载' : `${count} 部影片待重试`) : '影片信息加载失败'}
              </Dialog.Title>
              {!desktop && !single && <span className="library-failure-count">{count}</span>}
              {desktop && searchField}
              <Dialog.Close className={phone || desktop ? 'icon-btn' : 'btn btn--sm'} aria-label={t.action.close}>
                {phone || desktop ? <Icon name="close" size="sm" /> : t.action.close}
              </Dialog.Close>
            </header>
            {!desktop && searchField}
            {!desktop && !phone && <div className="library-failure-columns">
              <span>影片</span>{historyTab && <span>观看进度</span>}<span>失败原因</span><span>操作</span>
            </div>}
            <div className="about-document__body library-failures" ref={listRef} tabIndex={0}
              onScroll={event => {
                const list = event.currentTarget
                if (!single && limit < matches.length && list.scrollTop + list.clientHeight >= list.scrollHeight - 80) setLimit(limit + 16)
              }}>
              {single ? renderFailure(single) : matches.slice(0, limit).map(renderFailure)}
              {!single && !matches.length && <p>{desktop && <Icon name="search-x" size="lg" />}没有匹配的影片</p>}
              {!single && matches.length > limit && <button className="btn btn--sm" onClick={() => setLimit(limit + 8)}>{extra.loadMore}</button>}
            </div>
            {!single && !desktopSingle && <footer>
              {!phone && (historyTab || desktop) && <span><Icon name="check" size="sm" />{historyTab ? '观看进度已保存' : '收藏已保留'}</span>}
              {desktop && term && matches.length < count ? <button className="btn" onClick={clearSearch}>显示全部 {count} 部</button> : <>
                {!phone && <button className="btn" disabled={loading || saving} onClick={() => askIgnore(failures)}>全部忽略</button>}
                <button className="btn btn--accent" disabled={loading || saving} onClick={() => { close(); result.retry() }}>
                  <Icon name="refresh" size="sm" />全部重试
                </button>
              </>}
            </footer>}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
    <AlertDialog.Root open={confirming} onOpenChange={value => { if (!value) setSelection(undefined) }}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="dialog-backdrop" />
        <AlertDialog.Viewport className="dialog-viewport">
          <AlertDialog.Popup className="dialog-shell library-ignore">
            <div className="dialog">
              <AlertDialog.Title className="dialog__title">忽略这 {pending.length} 条记录？</AlertDialog.Title>
              <AlertDialog.Description className="dialog__desc">
                {historyTab ? '本机保留观看进度，后续同步会跳过这些记录。忽略后无法再手动重试。'
                  : '本机会保留收藏，隐藏这些记录。忽略后无法再手动重试。'}
              </AlertDialog.Description>
              <div className="dialog__actions">
                <AlertDialog.Close className="btn btn--ghost">{t.action.cancel}</AlertDialog.Close>
                <button className="btn btn--primary" disabled={loading || saving} onClick={() => void ignore()}>确认忽略</button>
              </div>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Viewport>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  </>
}
