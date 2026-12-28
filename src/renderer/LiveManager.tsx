import { Dialog } from '@base-ui/react/dialog'
import { useRef, useState } from 'react'
import type { LiveChange, LiveSource, LiveView } from '../shared/live'
import { MAX_ROUTE_BYTES, MAX_ROUTE_NAME } from '../shared/custom-route-constants'
import { Icon } from './components'
import { useBackHandler } from './router'
import { errorText } from './state'

type Panel = { kind: 'list' } | { kind: 'form'; source?: LiveSource } | { kind: 'remove'; source: LiveSource }

export function LiveManager() {
  const [open, setOpen] = useState(false)
  const [panel, setPanel] = useState<Panel>({ kind: 'list' })
  const [view, setView] = useState<LiveView>()
  const [name, setName] = useState('')
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [message, setMessage] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const navigate = (next: Panel) => {
    setPanel(next)
    setFailure('')
    setMessage('')
    if (body.current) body.current.scrollTop = 0
    heading.current?.focus()
  }
  const back = () => {
    if (busy) return
    if (panel.kind === 'list') setOpen(false)
    else navigate({ kind: 'list' })
  }
  useBackHandler(open, back)
  async function run(operation: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setFailure('')
    setMessage('')
    try { await operation() } catch (error) { setFailure(errorText(error)) }
    finally { setBusy(false) }
  }
  const load = () => run(async () => setView(await window.panda.live.get()))
  const edit = (source?: LiveSource) => run(async () => {
    setInput(source ? await window.panda.live.input(source.id) : '')
    setName(source?.name ?? '')
    navigate({ kind: 'form', source })
  })
  const change = (action: LiveChange, feedback: string) => run(async () => {
    const updated = await window.panda.live.change(action)
    setView(updated)
    setInput('')
    if (panel.kind !== 'list') navigate({ kind: 'list' })
    setMessage(feedback)
  })

  return <Dialog.Root open={open} onOpenChange={(next, details) => {
    if (busy) { details.cancel(); return }
    if (!next && details.reason === 'escape-key' && panel.kind !== 'list') { details.cancel(); back(); return }
    if (next) { navigate({ kind: 'list' }); setView(undefined); void load() }
    else setInput('')
    setOpen(next)
  }} disablePointerDismissal>
    <Dialog.Trigger className="btn btn--sm live-manage"><Icon name="sliders" size="sm" />管理直播源</Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop className="dialog-backdrop" />
      <Dialog.Viewport className="dialog-viewport route-settings__viewport">
        <Dialog.Popup className="dialog route-settings__dialog live-dialog" initialFocus={heading}>
          <header className="route-settings__header">
            {panel.kind !== 'list' && <button className="icon-btn" aria-label="返回" onClick={back} disabled={busy}><Icon name="arrow-left" /></button>}
            <Dialog.Title className="dialog__title" ref={heading} tabIndex={-1}>
              {panel.kind === 'list' ? '直播源' : panel.kind === 'remove' ? '删除直播源' : panel.source ? '编辑直播源' : '添加直播源'}
            </Dialog.Title>
            {panel.kind === 'list' && <button className="btn btn--sm btn--primary" onClick={() => void edit()} disabled={busy || !view}><Icon name="plus" size="sm" />添加</button>}
            <Dialog.Close className="icon-btn" aria-label="关闭" disabled={busy}><Icon name="close" /></Dialog.Close>
          </header>
          <div className="route-settings__body" ref={body}>
            {panel.kind === 'list' && view?.sources.map(source =>
              <section className="live-entry" key={source.id}>
                <div><strong>{source.name}</strong><span>{source.builtin ? '内置' : source.remote ? '订阅' : '本地'} · {source.count} 个频道</span></div>
                <div>
                  {source.id === view.active ? <span className="live-current">使用中</span> : source.enabled &&
                    <button disabled={busy} onClick={() => void change({ type: 'activate', id: source.id }, '已切换直播源')}>切换</button>}
                  {!source.builtin && <>
                    <button disabled={busy} onClick={() => void edit(source)}>编辑</button>
                    {source.remote && <button disabled={busy} onClick={() => void change({ type: 'refresh', id: source.id }, '频道列表已更新')}>刷新</button>}
                    <button disabled={busy} onClick={() => void change({ type: 'enable', id: source.id, enabled: !source.enabled }, source.enabled ? '已停用' : '已启用')}>{source.enabled ? '停用' : '启用'}</button>
                    <button disabled={busy} className="route-settings__delete" onClick={() => navigate({ kind: 'remove', source })}>删除</button>
                  </>}
                </div>
              </section>)}
            {panel.kind === 'list' && !view && failure && <button className="btn" onClick={load}>重试</button>}
            {panel.kind === 'form' && <form className="route-settings__form live-form" onSubmit={event => {
              event.preventDefault()
              void change({ type: 'save', id: panel.source?.id, name, input }, panel.source ? '修改已保存' : '已添加并切换直播源')
            }}>
              <label>名称（可选）<input className="route-settings__input" maxLength={MAX_ROUTE_NAME} value={name} placeholder="我的直播源"
                disabled={busy} onChange={event => setName(event.target.value)} /></label>
              <label>订阅地址或频道列表<textarea className="route-settings__input" rows={6} autoCapitalize="off" autoCorrect="off" spellCheck={false}
                disabled={busy} value={input} placeholder="公网订阅地址、单频道 HLS 或 M3U / TXT / TVBox JSON" onChange={event => setInput(event.target.value)} /></label>
              <p>上限 {MAX_ROUTE_BYTES / 1048576} MB · 仅保存在本机</p>
              <button className="btn btn--primary" disabled={busy || !input.trim()}>保存</button>
            </form>}
            {panel.kind === 'remove' && <div className="live-form">
              <Dialog.Description className="dialog__desc">确认删除「{panel.source.name}」和已缓存的频道列表？</Dialog.Description>
              <button className="btn route-settings__delete" disabled={busy} onClick={() => void change({ type: 'remove', id: panel.source.id }, '已删除直播源')}>确认删除</button>
            </div>}
          </div>
          {(busy || message || failure) && <p className="live-feedback" role={failure ? 'alert' : 'status'}>{failure || (busy ? '正在处理…' : message)}</p>}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Portal>
  </Dialog.Root>
}
