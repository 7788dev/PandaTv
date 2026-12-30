import { useEffect, useRef, useState } from 'react'
import type Hls from 'hls.js'
import type { LiveChannel } from '../shared/live'
import { Icon, IconButton, Spinner } from './components'
import { LiveReplay, replayWindow } from './LiveReplay'
import { clockTime, FullscreenClock } from './FullscreenClock'
import { useUser } from './state'
import { isAppleMobile } from './device'
import { playbackProgress } from './player-model'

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
  const playRequested = useRef(true)
  const [attempt, setAttempt] = useState({ line: 0, tried: 0, serial: 0, start: undefined as number | undefined })
  const [panel, setPanel] = useState(false)
  const replayButton = useRef<HTMLButtonElement>(null)
  const [behind, setBehind] = useState(false)
  const [phase, setPhase] = useState<Phase>('connecting')
  const [muted, setMuted] = useState(false)
  const [visible, setVisible] = useState(true)
  const [keyboardFocus, setKeyboardFocus] = useState(false)
  const keyboardInput = useRef(true)
  const { state } = useUser()
  const controls = visible || keyboardFocus || phase !== 'playing' || panel
  const clock = fullscreen && state.settings.fullscreenClock !== 'off'
  const hide = useRef<ReturnType<typeof setTimeout>>(undefined)
  const reveal = () => {
    setVisible(true)
    clearTimeout(hide.current)
    hide.current = setTimeout(() => setVisible(false), 3200)
  }
  const pointerInput = () => {
    keyboardInput.current = false
    if (keyboardFocus) {
      setKeyboardFocus(false)
      reveal()
    }
  }
  useEffect(() => {
    // Tab can start outside the player, and Escape closes the replay dialog in capture.
    const keyboard = () => { keyboardInput.current = true }
    window.addEventListener('keydown', keyboard, true)
    return () => {
      window.removeEventListener('keydown', keyboard, true)
      clearTimeout(hide.current)
    }
  }, [])
  useEffect(() => {
    if (!panel) return
    const trigger = replayButton.current
    return () => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [panel])
  const choose = (line: number, start?: number, autoplay = true) => {
    playRequested.current = autoplay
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
    resume(video)
  }
  useEffect(() => {
    const video = media.current!
    let hls: Hls | undefined
    let stopped = false
    let watchdog: ReturnType<typeof setInterval> | undefined
    let progress = performance.now(), position = video.currentTime
    const updateWatch = () => {
      clearInterval(watchdog)
      if (document.hidden || !playRequested.current) return
      position = video.currentTime
      progress = performance.now()
      watchdog = setInterval(checkProgress, 1000)
    }
    const paused = () => {
      playRequested.current = false
      clearInterval(watchdog)
      setPhase('paused')
    }
    const dispose = () => {
      stopped = true
      clearInterval(watchdog)
      document.removeEventListener('visibilitychange', updateWatch)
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
      video.onerror = () => { if (video.error) fail() }
      video.onended = archive ? () => choose(line) : fail
      video.onplaying = () => { if (!video.paused) { setPhase('playing'); reveal() } }
      video.onwaiting = () => { if (!video.paused && playRequested.current) setPhase('connecting') }
      video.onpause = () => { if (video.paused && !video.error && !video.ended) paused() }
      video.onplay = () => { if (!video.paused) { playRequested.current = true; updateWatch() } }
      if (Engine?.isSupported()) {
        hls = new Engine({ backBufferLength: 15, maxBufferLength: 30 })
        engine.current = hls
        hls.on(Engine.Events.ERROR, (_, data) => { if (data.fatal) fail() })
        hls.loadSource(target.url)
        hls.attachMedia(video)
      } else video.src = target.url
      if (!playRequested.current) { setPhase('paused'); return }
      try { await video.play() } catch (error) {
        if (stopped || !playRequested.current) return
        if ((error as Error).name === 'NotAllowedError') paused()
        else fail()
      }
    }
    // Buffering events can repeat without a decoded frame. Only an advancing clock resets the deadline.
    function checkProgress() {
      if (stopped || document.hidden || !playRequested.current) return
      const now = performance.now()
      const moved = playbackProgress(position, video.currentTime, video.seeking)
      if (moved !== undefined) {
        if (!archive) {
          const edge = engine.current?.liveSyncPosition
          if (edge != null) setBehind(video.currentTime < edge - 2)
        }
        position = moved
        progress = now
      } else if (now - progress >= 15000) fail()
    }
    document.addEventListener('visibilitychange', updateWatch)
    updateWatch()
    void start().catch(fail)
    return () => { if (!stopped) dispose() }
  }, [source, channel.id, channel.lines.length, attempt])

  const resume = (video: HTMLVideoElement) => {
    playRequested.current = true
    void video.play().catch(() => {
      if (media.current !== video || !video.paused || video.error) return
      playRequested.current = false
      setPhase('paused')
    })
  }
  const play = () => {
    const video = media.current!
    if (video.paused) resume(video)
    else { playRequested.current = false; video.pause() }
  }
  return <>
    <div className="live-video" data-controls={controls ? '' : undefined} data-keyboard={keyboardFocus ? '' : undefined}
      onPointerDownCapture={pointerInput} onMouseDownCapture={pointerInput} onTouchStartCapture={pointerInput}
      onFocus={() => { setKeyboardFocus(keyboardInput.current); reveal() }}
      onBlur={() => setKeyboardFocus(false)}
      onKeyDown={() => { setKeyboardFocus(true); reveal() }}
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
        <button ref={replayButton} className="live-replay-open" aria-haspopup="dialog" aria-expanded={panel}
          onClick={() => setPanel(true)}><Icon name="history" size="sm" />回放</button>
        <IconButton label={fullscreen ? '退出全屏' : '全屏'} onClick={toggle} name={fullscreen ? 'fullscreen-exit' : 'fullscreen'} side="top" />
      </div>
      {panel && media.current && <LiveReplay video={media.current} engine={engine.current} days={channel.replayDays[line]} start={archive}
        close={() => { setPanel(false); reveal() }} returnLive={returnLive} seek={seek} playArchive={time => choose(line, time)} />}
    </div>
    <div className="live-now">
      <div><h1>{channel.name}</h1><span>{archive ? <b>回放 · {clockTime(archive)}</b> : behind ? <b>回看</b> : phase === 'playing' && <b>直播中</b>}<small>{channel.group}</small></span></div>
      {channel.lines.length > 1 && <label className="live-choice"><strong>{channel.lines[line]}</strong><Icon name="chevron-down" size="sm" />
        <select aria-label="播放线路" value={line} onChange={event => choose(Number(event.target.value), undefined, playRequested.current)}>
          {channel.lines.map((label, i) => <option key={i} value={i}>{label}</option>)}
        </select></label>}
    </div>
  </>
}
