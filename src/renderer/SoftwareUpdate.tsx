import { useEffect, useRef, useState } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { fmt, t } from '../contract/copy'
import { extra } from '../copy.extra'
import type { UpdateDownloadProgress, UpdateResult } from '../shared/api'
import { DOWNLOAD_PREFIXES } from '../shared/update-manifest'
import logo from './brand/logo-mark.svg?url'
import { Icon } from './components'
import { useBackHandler } from './router'
import { errorText, useConfirm, useNotify } from './state'

type Release = Extract<UpdateResult, { version: string }>
type Phase = 'available' | 'downloading' | 'paused' | 'ready' | 'failed'
const routeNames = DOWNLOAD_PREFIXES.map((prefix, i) => prefix ? `线路 ${i + 1}` : 'GitHub 直连')
const platformNames = { android: 'Android', ios: 'iPhone', ipados: 'iPad', win32: 'Windows', darwin: 'macOS', linux: 'Linux' }
const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`
const speed = (value: number) => value >= 1048576 ? mb(value) + '/s' : Math.max(1, Math.round(value / 1024)) + ' KB/s'
function remaining(seconds: number) {
  if (seconds < 60) return `约剩 ${Math.ceil(seconds)} 秒`
  if (seconds < 3600) return `约剩 ${Math.ceil(seconds / 60)} 分钟`
  return `约剩 ${Math.ceil(seconds / 3600)} 小时`
}

function Transfer({ progress, phase }: { progress: UpdateDownloadProgress; phase: Phase }) {
  const { transferred, total, bytesPerSecond = 0, route } = progress
  const percent = total > 0 ? Math.min(100, Math.floor(transferred * 100 / total)) : 0
  const running = phase === 'downloading' && progress.phase === 'downloading'
  let status = '正在下载'
  if (phase === 'paused') status = '已暂停'
  else if (phase === 'failed') status = extra.updateDownloadFailed
  else if (phase === 'ready') status = extra.updateDownloaded
  else if (progress.phase === 'probing') status = '正在选择最快线路'
  else if (progress.phase === 'switching') status = '正在切换线路'
  else if (progress.phase === 'verifying') status = '正在校验安装包'
  else if (route !== undefined && routeNames[route]) status += ' · ' + routeNames[route]
  const showSpeed = running && bytesPerSecond > 0 && transferred < total
  return <div className="update-meter">
    <div className="update-line">
      <span role="status">{status}</span><strong>{percent}%</strong>
    </div>
    <div className="update-track" role="progressbar" aria-label="更新下载进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <span style={{ width: percent + '%' }} />
    </div>
    <div className="update-line update-meta">
      <span>{mb(transferred)} / {mb(total)}</span>
      {showSpeed && <span>{speed(bytesPerSecond)} · {remaining((total - transferred) / bytesPerSecond)}</span>}
    </div>
  </div>
}

export function SoftwareUpdate({ version, platform }: { version?: string; platform: keyof typeof platformNames }) {
  const confirm = useConfirm()
  const notify = useNotify()
  const [release, setRelease] = useState<Release>()
  const [message, setMessage] = useState('')
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [open, setOpen] = useState(false)
  const [phase, setPhase] = useState<Phase>('available')
  const [progress, setProgress] = useState<UpdateDownloadProgress>({ transferred: 0, total: 0 })
  const [route, setRoute] = useState(-1)
  const [stopping, setStopping] = useState(false)
  const task = useRef<Promise<boolean> | undefined>(undefined)
  const generation = useRef(0)
  const apple = platform === 'ios' || platform === 'ipados'
  const transferring = phase === 'downloading'
  const ready = phase === 'ready'
  const installLabel = apple ? '保存 IPA' : platform === 'android' ? extra.updateInstallApk :
    platform === 'win32' ? extra.updateInstallNow : extra.updateOpenPackage
  const label = {
    available: apple ? extra.updateDownloadIpa : extra.updateDownload, paused: '继续下载',
    downloading: '暂停下载', ready: installLabel, failed: '重试下载',
  }[phase]
  const title = release && fmt(extra.updateAvailable, { v: release.version })

  useEffect(() => {
    const unsubscribe = window.panda.app.onUpdateProgress(value => { if (task.current) setProgress(value) })
    return () => {
      generation.current++
      unsubscribe()
      if (task.current) void window.panda.app.stopUpdate(false).catch(() => {})
    }
  }, [])

  async function check() {
    const id = ++generation.current
    setChecking(true)
    setMessage('')
    setRelease(undefined)
    try {
      const result = await window.panda.app.checkUpdate()
      if (id !== generation.current) return
      if (result.status === 'available') {
        setRelease(result)
        setRoute(-1)
        setPhase('available')
        setProgress({ transferred: 0, total: result.size ?? 0 })
        setOpen(true)
      } else setMessage(result.status === 'current' ? t.settings.upToDate : extra.updateUnpublished)
    } catch (error) { setMessage(errorText(error)) }
    finally { setChecking(false) }
  }

  async function install() {
    if (!release) return
    if (!apple && platform !== 'android') {
      const prompt = platform === 'win32' ? extra.updateReadyConfirm : extra.updateReadyOpenConfirm
      if (!await confirm({ title: fmt(prompt, { v: release.version }), confirm: installLabel })) return
    }
    setInstalling(true)
    try { await window.panda.app.installUpdate() }
    catch (error) { notify(errorText(error)) }
    finally { setInstalling(false) }
  }

  async function start(preferred = route) {
    if (!release || task.current) return
    const id = ++generation.current
    setPhase('downloading')
    setProgress(value => ({ transferred: value.transferred, total: value.total, phase: 'probing' }))
    const pending = window.panda.app.downloadUpdate(preferred)
    task.current = pending
    try {
      const complete = await pending
      if (id !== generation.current) return
      if (!complete) {
        setPhase('available')
        if (release.external) notify(extra.updateIpaOpened)
        return
      }
      setPhase('ready')
      setProgress(value => ({ ...value, transferred: value.total }))
      if (!apple) {
        setOpen(false)
        await install()
      }
    } catch {
      if (id === generation.current) setPhase('failed')
    } finally { if (task.current === pending) task.current = undefined }
  }

  async function stop(discard: boolean, nextRoute?: number) {
    if (stopping) return
    const pending = task.current
    const id = ++generation.current
    setStopping(true)
    try {
      await window.panda.app.stopUpdate(discard)
      await pending?.catch(() => {})
      if (id !== generation.current) return
      if (discard) {
        setProgress({ transferred: 0, total: release?.size ?? 0 })
        setPhase('available')
      } else if (nextRoute !== undefined) void start(nextRoute)
      else setPhase('paused')
    } catch (error) {
      setPhase('failed')
      notify(errorText(error))
    } finally { setStopping(false) }
  }

  function close() {
    if (stopping) return
    if (transferring) void stop(false)
    setOpen(false)
  }
  useBackHandler(open, close)

  function act() {
    if (transferring) void stop(false)
    else if (ready) void install()
    else void start()
  }
  async function copyLink(target: HTMLElement) {
    if (!release?.url) return
    const url = (DOWNLOAD_PREFIXES[route] ?? '') + release.url
    try {
      await navigator.clipboard.writeText(url)
      notify('已复制下载链接')
    } catch {
      // Older WebViews only expose selection-based copying.
      const field = document.createElement('textarea')
      field.value = url
      field.readOnly = true
      field.style.cssText = 'position:fixed;opacity:0;inset:0;pointer-events:none'
      target.parentElement?.append(field)
      try {
        field.select()
        if (!document.execCommand('copy')) throw new Error()
        notify('已复制下载链接')
      } catch { notify('复制失败，请前往发布页下载') }
      finally { field.remove(); target.focus() }
    }
  }
  const busy = stopping || installing
  const interrupted = phase === 'paused' || phase === 'failed'
  const showMeter = phase !== 'available' && !release?.external
  const showRoute = release?.canDownload && !ready && !release.external
  const openPage = () => void window.panda.app.openReleases().catch(error => notify(errorText(error)))
  return <>
    <div className="about">
      <img className="about__mark" src={logo} alt="" />
      <div>
        <div className="about__name">{t.app.name}</div>
        {version && <div className="about__version">{fmt(t.app.version, { v: version })}</div>}
      </div>
      <button className="btn btn--sm" disabled={checking || transferring || busy} onClick={() => void check()}>
        {checking ? extra.updateChecking : t.settings.checkUpdate}
      </button>
    </div>
    {message && <div className="setrow" role="status">{message}</div>}
    {release && <>
      <div className="setrow update-summary">
        <span className="setrow__label">{ready ? extra.updateDownloaded : title}</span>
        <button className="btn btn--sm" disabled={busy} onClick={() => ready ? void install() : setOpen(true)}>
          {ready ? label : interrupted ? '查看进度' : '查看更新'}
        </button>
      </div>
      <Dialog.Root open={open} onOpenChange={value => value ? setOpen(true) : close()}>
        <Dialog.Portal>
          <Dialog.Backdrop className="dialog-backdrop" />
          <Dialog.Viewport className="dialog-viewport update-viewport">
            <Dialog.Popup className="dialog software-update">
              <div className="update-info">
                <header className="update-head">
                  <img src={logo} alt="" />
                  <div>
                    <Dialog.Title className="dialog__title">{title}</Dialog.Title>
                    <Dialog.Description className="update-meta">
                      当前版本 {version} · {platformNames[platform]}{release.size ? ' · ' + mb(release.size) : ''}
                    </Dialog.Description>
                  </div>
                </header>
                {release.notes && <div className="update-notes">
                  {release.notes.split('\n').map((line, index) => <div key={index} className="truncate">{line}</div>)}
                </div>}
                {apple && <div className="update-hint"><Icon name="info" size="sm" />{extra.updateIpaHint}</div>}
              </div>
              <div className="update-controls">
                {showMeter && <Transfer phase={phase} progress={progress} />}
                <div className="update-links">
                  {release.canOpenReleases && <button onClick={openPage}>{extra.openReleases}<Icon name="external" size="sm" /></button>}
                  {release.url && <button onClick={event => void copyLink(event.currentTarget)} aria-label="复制下载链接" title="复制下载链接"><Icon name="copy" size="sm" /></button>}
                  {showRoute && <label className="update-route">
                    {routeNames[route] ?? '自动选线'}<Icon name="chevron-down" size="sm" />
                    <select aria-label="下载线路" disabled={busy} value={route} onChange={event => {
                      const next = Number(event.currentTarget.value)
                      setRoute(next)
                      if (transferring) void stop(false, next)
                    }}>
                      <option value={-1}>自动选线</option>
                      {routeNames.map((name, index) => <option key={name} value={index}>{name}</option>)}
                    </select>
                  </label>}
                </div>
                <footer className="update-actions">
                  <button className="btn" disabled={busy} onClick={() => {
                    if (transferring || interrupted) void stop(true)
                    else close()
                  }}>{transferring || interrupted ? '取消下载' : ready ? '关闭' : '稍后'}</button>
                  {release.canDownload && <button className="btn btn--primary" disabled={busy || (transferring && release.external)} onClick={act}>
                    <Icon name={ready ? (apple ? 'share' : 'check') : transferring ? 'pause' : interrupted ? 'play' : 'download'} size="sm" />
                    {label}
                  </button>}
                </footer>
              </div>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>
    </>}
  </>
}
