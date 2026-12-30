import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type Hls from 'hls.js'
import { replaySlot } from '../shared/live'
import { IconButton, wrapDialogTab } from './components'
import { clockTime } from './FullscreenClock'
import { playerPointerRatio } from './player-coordinates'
import { useBackHandler } from './router'

export function replayWindow(video: HTMLVideoElement, engine?: Hls) {
  const ranges = video.seekable
  if (!ranges.length) return
  const index = ranges.length - 1
  let start = ranges.start(index)
  let end = ranges.end(index)
  // MSE can still report a zero start after older segments have left the playlist.
  const details = engine?.latestLevelDetails
  if (details?.live) {
    start = Math.max(start, details.fragmentStart)
    end = Math.min(end, details.edge)
  }
  if (!Number.isFinite(end - start) || end - start < 2) return
  const sync = engine?.liveSyncPosition
  const edge = sync != null && sync > start && sync <= end ? sync : end - 0.25
  return { start, end, edge, current: Math.min(end, Math.max(start, video.currentTime)) }
}

const pad = (value: number) => String(value).padStart(2, '0')
const duration = (seconds: number) => pad(Math.floor(seconds / 60)) + ':' + pad(Math.floor(seconds % 60))

function archive(days: number) {
  const now = Math.floor(Date.now() / 1000)
  const groups = new Map<string, number[]>()
  const today = new Date(now * 1000).toDateString()
  for (let start = now - now % replaySlot - replaySlot; start >= now - days * 86400; start -= replaySlot) {
    const date = new Date(start * 1000)
    const label = date.toDateString() === today ? '今天' : (date.getMonth() + 1) + '/' + date.getDate()
    if (!groups.has(label)) groups.set(label, [])
    groups.get(label)!.push(start)
  }
  return groups
}

// The replay clock and touch preview change much more often than the programme list.
const ArchiveSlots = memo(function ArchiveSlots({ days, start, playArchive }: {
  days: number; start?: number; playArchive(start: number): void
}) {
  const [groups] = useState(() => archive(days))
  const [day, setDay] = useState(() => {
    const selected = start === undefined ? undefined : [...groups].find(([, times]) => times.includes(start))
    return selected?.[0] ?? [...groups.keys()][0]
  })
  const selectedDate = useRef<HTMLButtonElement>(null)
  const selectedTime = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    selectedDate.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    selectedTime.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [day])
  return <>
    <nav className="live-groups" aria-label="回放日期">{[...groups.keys()].map(label =>
      <button key={label} ref={day === label ? selectedDate : undefined}
        aria-pressed={day === label} onClick={() => setDay(label)}>{label}</button>)}</nav>
    <div key={day} className="live-slots">{groups.get(day)?.map(time =>
      <button key={time} ref={time === start ? selectedTime : undefined}
        aria-pressed={time === start} onClick={() => playArchive(time)}>
        {clockTime(time)} – {clockTime(time + replaySlot)}
      </button>)}</div>
  </>
})

export function LiveReplay({ video, engine, days, start, close, returnLive, playArchive, seek }: {
  video: HTMLVideoElement; engine?: Hls; days: number; start?: number
  close(): void; returnLive(): void; playArchive(start: number): void; seek(value: number): ReturnType<typeof replayWindow>
}) {
  const [range, setRange] = useState(() => replayWindow(video, engine))
  const panel = useRef<HTMLElement>(null)
  const drag = useRef<{ id: number; input: HTMLInputElement; time: number }>(undefined)
  const preview = (event: React.PointerEvent<HTMLInputElement>) => {
    if (!range) return
    const ratio = playerPointerRatio(event.currentTarget, event.clientX, event.clientY)
    const time = range.start + Math.max(0, Math.min(1, ratio)) * (range.end - range.start)
    drag.current = { id: event.pointerId, input: event.currentTarget, time }
    setRange({ ...range, current: time })
  }
  const cancelDrag = () => {
    if (!drag.current) return
    const { input, id } = drag.current
    drag.current = undefined
    if (input.hasPointerCapture(id)) input.releasePointerCapture(id)
    setRange(replayWindow(video, engine))
  }
  useBackHandler(true, close)
  useLayoutEffect(() => {
    panel.current?.querySelector<HTMLButtonElement>('.live-replay-close')?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    // Keep the scale fixed under the pointer and retain the committed target while buffering.
    const refresh = () => {
      if (document.hidden || drag.current || video.seeking) return
      const next = replayWindow(video, engine)
      setRange(previous => previous?.start === next?.start && previous?.end === next?.end &&
        previous?.current === next?.current ? previous : next)
    }
    let timer: ReturnType<typeof setInterval> | undefined
    const reschedule = () => {
      clearInterval(timer)
      if (document.hidden) return
      refresh()
      // A live seekable window keeps moving even when the viewer pauses.
      if (!video.paused || !Number.isFinite(video.duration) || engine?.latestLevelDetails?.live) {
        timer = setInterval(refresh, 500)
      }
    }
    const events = ['play', 'pause', 'durationchange', 'loadeddata']
    events.forEach(name => video.addEventListener(name, reschedule))
    video.addEventListener('seeked', refresh)
    document.addEventListener('visibilitychange', reschedule)
    window.addEventListener('blur', cancelDrag)
    window.addEventListener('resize', cancelDrag)
    reschedule()
    return () => {
      clearInterval(timer)
      events.forEach(name => video.removeEventListener(name, reschedule))
      video.removeEventListener('seeked', refresh)
      document.removeEventListener('visibilitychange', reschedule)
      window.removeEventListener('blur', cancelDrag)
      window.removeEventListener('resize', cancelDrag)
    }
  }, [video, engine])
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopImmediatePropagation(); event.preventDefault(); close() }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [close])
  return <div className="live-shade" onClick={close}>
    <section ref={panel} className="live-replay" role="dialog" aria-label="回放" aria-modal="true"
      onClick={event => event.stopPropagation()} onKeyDown={wrapDialogTab}>
      <header><h2>回放</h2><button className="live-edge" onClick={returnLive}>回到直播</button>
        <IconButton className="live-replay-close" name="close" label="关闭回放" size="sm" onClick={close} /></header>
      {range && <div className="live-scrub">
        <input aria-label="回放进度" aria-valuetext={duration(range.current - range.start) + ' / ' + duration(range.end - range.start)}
          type="range" min={range.start} max={range.end} value={range.current} step="0.1"
          onPointerDown={event => {
            if (drag.current || !event.isPrimary || event.button !== 0) return
            // Native mouse dragging can keep sending input after cancellation.
            // Own the whole gesture, including on rotated WebViews.
            event.preventDefault()
            if (event.pointerType !== 'touch') event.currentTarget.focus({ preventScroll: true })
            event.currentTarget.setPointerCapture(event.pointerId)
            preview(event)
          }}
          onPointerMove={event => { if (drag.current?.id === event.pointerId) preview(event) }}
          onChange={event => {
            // Keyboard, accessibility actions and WebViews without Pointer Events.
            if (!drag.current) setRange(seek(event.currentTarget.valueAsNumber))
          }}
          onPointerUp={event => {
            if (drag.current?.id !== event.pointerId) return
            const { time } = drag.current
            drag.current = undefined
            setRange(seek(time))
          }}
          onPointerCancel={event => { if (drag.current?.id === event.pointerId) cancelDrag() }}
          onLostPointerCapture={event => { if (drag.current?.id === event.pointerId) cancelDrag() }}
          onBlur={cancelDrag} />
        <div><span>{duration(Math.max(0, range.current - range.start))}</span><span>{duration(range.end - range.start)}</span></div>
      </div>}
      {!range && !days && <p>当前线路暂无可回放时段</p>}
      {days > 0 && <ArchiveSlots days={days} start={start} playArchive={playArchive} />}
    </section>
  </div>
}
