import { useEffect, useRef, useState } from 'react'
import type Hls from 'hls.js'
import type { LiveChannel } from '../shared/live'
import { Icon, IconButton, Spinner } from './components'
import { LiveReplay, replayWindow } from './LiveReplay'
import { clockTime, FullscreenClock } from './FullscreenClock'
import { useUser } from './state'
import { isAppleMobile } from './device'

type Phase = 'connecting' | 'playing' | 'paused' | 'failed'

export function LivePlayer({ source, channel, fullscreen, toggle, step, leave }: {
  source: string
  channel: LiveChannel
  fullscreen: boolean
  toggle(): void
  step?(delta: number): void
  leave?(): void
}) {
  const media = useRef<HTMLVideoElement>(null)
  const engine = useRef<Hls | undefined>(undefined)
  const [attempt, setAttempt] = useState({ line: 0, tried: 0, serial: 0, start: undefined as number | undefined })
  const [panel, setPanel] = useState(false)
  const [behind, setBehind] = useState(false)
  const [phase, setPhase] = useState<Phase>('connecting')
  const [muted, setMuted] = useState(false)
  const [visible, setVisible] = useState(true)
  const { state } = useUser()
  const controls = visible || phase !== 'playing' || panel
  const clock = fullscreen && state.settings.fullscreenClock !== 'off'
  const hide = useRef<ReturnType<typeof setTimeout>>(undefined)
  const reveal = () => {
    setVisible(true)
    clearTimeout(hide.current)
    hide.current = setTimeout(() => setVisible(false), 3200)
  }
  useEffect(() => () => clearTimeout(hide.current), [])
  const choose = (line: number, start?: number) => {
    setPanel(false)
    setBehind(false)
    setPhase('connecting')
    setAttempt(last => ({ line, tried: 0, serial: last.serial + 1, start }))
  }
  const { line, tried, start: archive } = attempt
  const seek = (time: number) => {
    const video = media.current!
    const range = replayWindow(video, engine.current)
    if (!range) return
    const current = Math.min(range.end - 0.1, Math.max(range.start, time))
    video.currentTime = current
    setBehind(current < range.edge - 1)
    return { ...range, current }
  }
  const returnLive = () => {
    const video = media.current!
    const range = replayWindow(video, engine.current)
    if (archive || !range || Number.isFinite(video.duration) && engine.current?.liveSyncPosition == null) { choose(line); return }
    seek(range.edge)
    setPanel(false)
    void video.play().catch(() => setPhase('paused'))
  }
  useEffect(() => {
    const video = media.current!
    let hls: Hls | undefined
    let stopped = false
    let watchdog: ReturnType<typeof setInterval>
    let progress = Date.now(), position = -1, paused = false
    const dispose = () => {
      stopped = true
      clearInterval(watchdog)
      video.onerror = video.onended = video.onplaying = video.onpause = video.onwaiting = video.onplay = null
      hls?.destroy()
      engine.current = undefined
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
    const fail = () => {
      if (stopped) return
      dispose()
      setPanel(false)
      setBehind(false)
      if (archive || tried + 1 >= channel.lines.length) { setPhase('failed'); return }
      setPhase('connecting')
      setAttempt({ line: (line + 1) % channel.lines.length, tried: tried + 1, serial: attempt.serial + 1, start: undefined })
    }
    async function start() {
      const target = await window.panda.live.tune(source, channel.id, line, archive)
      if (stopped) return
      const native = isAppleMobile(window.panda.app.platform) && video.canPlayType('application/vnd.apple.mpegurl')
      const Engine = target.format === 'hls' && !native ? (await import('hls.js')).default : undefined
      if (stopped) return
      video.onerror = fail
      video.onended = archive ? () => choose(line) : fail
      video.onplaying = () => { progress = Date.now(); paused = false; setPhase('playing'); reveal() }
      video.onwaiting = () => { if (!paused) setPhase('connecting') }
      video.onpause = () => { if (!video.error && !video.ended) { paused = true; setPhase('paused') } }
      video.onplay = () => { paused = false; progress = Date.now() }
      if (Engine?.isSupported()) {
        hls = new Engine({ backBufferLength: 15, maxBufferLength: 30 })
        engine.current = hls
        hls.on(Engine.Events.ERROR, (_, data) => { if (data.fatal) fail() })
        hls.loadSource(target.url)
        hls.attachMedia(video)
      } else video.src = target.url
      try { await video.play() } catch (error) {
        if (stopped || paused) return
        if ((error as Error).name === 'NotAllowedError') { paused = true; setPhase('paused') }
        else fail()
      }
    }
    // Buffering events can repeat without a decoded frame. Only an advancing clock resets the deadline.
    watchdog = setInterval(() => {
      if (paused || document.hidden || position !== video.currentTime) {
        if (!archive && !paused && position !== video.currentTime) {
          const edge = engine.current?.liveSyncPosition
          if (edge != null) setBehind(video.currentTime < edge - 2)
        }
        position = video.currentTime
        progress = Date.now()
      } else if (Date.now() - progress >= 15000) fail()
    }, 1000)
    void start().catch(fail)
    return () => { if (!stopped) dispose() }
  }, [source, channel.id, channel.lines.length, attempt])

  const play = () => {
    const video = media.current!
    if (video.paused) void video.play().catch(() => { if (media.current === video) setPhase('paused') })
    else video.pause()
  }
  return <>
    <div className="live-video" data-controls={controls ? '' : undefined}
      onPointerLeave={() => { if (!leave) setVisible(false) }}
      onPointerMove={event => { if (event.pointerType === 'mouse') reveal() }}>
      <video key={attempt.serial} ref={media} playsInline muted={muted} aria-label={channel.name}
        onClick={() => visible ? setVisible(false) : reveal()} onDoubleClick={toggle} />
      {(leave || fullscreen) && <div className="live-top" inert={panel} data-clock={clock ? '' : undefined}>
        <IconButton name="arrow-left" label={fullscreen ? '退出全屏播放' : '返回频道墙'} onClick={fullscreen ? toggle : leave} />
        {fullscreen && <strong>{channel.name}</strong>}
      </div>}
      {clock && !panel && (controls || state.settings.fullscreenClock === 'always') && <FullscreenClock />}
      {phase === 'connecting' && <div className="live-center" role="status"><Spinner />{tried ? '正在尝试备用线路' : '正在连接'}</div>}
      {phase === 'failed' && <div className="live-center"><span>{archive ? '回放暂不可用' : '频道暂不可用'}</span>
        <button className="btn btn--sm" onClick={() => choose(line, archive)}><Icon name="refresh" size="sm" />重试</button></div>}
      {phase === 'paused' && <button className="live-center live-play" aria-label="继续观看" onClick={play}><Icon name="play" size="lg" /></button>}
      <div className="live-controls" onClick={reveal} inert={panel}>
        {step && fullscreen && <IconButton name="prev" label="上一频道" onClick={() => step(-1)} side="top" />}
        <IconButton label={phase === 'playing' ? '暂停' : '播放'} disabled={phase === 'connecting' || phase === 'failed'} onClick={play}
          name={phase === 'playing' ? 'pause' : 'play'} side="top" />
        {step && <IconButton name="next" label="下一频道" onClick={() => step(1)} side="top" />}
        <IconButton label={muted ? '取消静音' : '静音'} onClick={() => setMuted(!muted)} name={muted ? 'volume-mute' : 'volume'} side="top" />
        <span />
        {(archive || behind) && <button className="live-edge" onClick={returnLive}>回到直播</button>}
        <button className="live-replay-open" onClick={() => setPanel(true)}><Icon name="history" size="sm" />回放</button>
        <IconButton label={fullscreen ? '退出全屏' : '全屏'} onClick={toggle} name={fullscreen ? 'fullscreen-exit' : 'fullscreen'} side="top" />
      </div>
      {panel && media.current && <LiveReplay video={media.current} engine={engine.current} days={channel.replayDays[line]} start={archive}
        close={() => { setPanel(false); reveal() }} returnLive={returnLive} seek={seek} playArchive={time => choose(line, time)} />}
    </div>
    <div className="live-now">
      <div><h1>{channel.name}</h1><span>{archive ? <b>回放 · {clockTime(archive)}</b> : behind ? <b>回看</b> : phase === 'playing' && <b>直播中</b>}<small>{channel.group}</small></span></div>
      {channel.lines.length > 1 && <label className="live-choice"><strong>{channel.lines[line]}</strong><Icon name="chevron-down" size="sm" />
        <select aria-label="播放线路" value={line} onChange={event => choose(Number(event.target.value))}>
          {channel.lines.map((label, i) => <option key={i} value={i}>{label}</option>)}
        </select></label>}
    </div>
  </>
}
