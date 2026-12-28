import { useEffect, useRef, useState } from 'react'
import type Hls from 'hls.js'
import { replaySlot } from '../shared/live'
import { IconButton } from './components'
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
export function clockTime(seconds: number) {
  const date = new Date(seconds * 1000)
  return pad(date.getHours()) + ':' + pad(date.getMinutes())
}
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

export function LiveReplay({ video, engine, days, start, close, returnLive, playArchive, seek }: {
  video: HTMLVideoElement; engine?: Hls; days: number; start?: number
  close(): void; returnLive(): void; playArchive(start: number): void; seek(value: number): ReturnType<typeof replayWindow>
}) {
  const [range, setRange] = useState(() => replayWindow(video, engine))
  const [groups] = useState(() => archive(days))
  const [day, setDay] = useState([...groups.keys()][0])
  const drag = useRef<{ id: number; touch: boolean; time?: number }>(undefined)
  const previewTouch = (event: React.PointerEvent<HTMLInputElement>) => {
    const active = drag.current
    if (!range || !active?.touch || active.id !== event.pointerId) return
    // A rotated WebView range can accept taps but ignore movement along its visible track.
    const ratio = playerPointerRatio(event.currentTarget, event.clientX, event.clientY)
    const time = range.start + Math.max(0, Math.min(1, ratio)) * (range.end - range.start)
    active.time = time
    setRange({ ...range, current: time })
  }
  const cancelDrag = () => {
    if (!drag.current) return
    drag.current = undefined
    setRange(replayWindow(video, engine))
  }
  useBackHandler(true, close)
  useEffect(() => {
    // Keep the scale fixed under the pointer and retain the committed target while buffering.
    const refresh = () => {
      if (!drag.current && !video.seeking) setRange(replayWindow(video, engine))
    }
    const timer = setInterval(refresh, 500)
    video.addEventListener('seeked', refresh)
    return () => { clearInterval(timer); video.removeEventListener('seeked', refresh) }
  }, [video, engine])
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopImmediatePropagation(); event.preventDefault(); close() }
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [close])
  return <div className="live-shade" onClick={close}>
    <section className="live-replay" role="dialog" aria-label="回放" onClick={event => event.stopPropagation()}>
      <header><h2>回放</h2><button className="live-edge" onClick={returnLive}>回到直播</button>
        <IconButton name="close" label="关闭回放" size="sm" onClick={close} /></header>
      {range && <div className="live-scrub">
        <input aria-label="回放进度" type="range" min={range.start} max={range.end} value={range.current} step="0.1"
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0) return
            drag.current = { id: event.pointerId, touch: event.pointerType === 'touch' }
            event.currentTarget.setPointerCapture(event.pointerId)
            if (drag.current.touch) {
              event.preventDefault()
              previewTouch(event)
            }
          }}
          onPointerMove={previewTouch}
          onChange={event => {
            if (drag.current?.touch) return
            const time = event.currentTarget.valueAsNumber
            if (!drag.current) { setRange(seek(time)); return }
            drag.current.time = time
            setRange({ ...range, current: time })
          }}
          onPointerUp={event => {
            if (drag.current?.id !== event.pointerId) return
            const { time } = drag.current
            drag.current = undefined
            if (time !== undefined) setRange(seek(time))
          }}
          onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag} onBlur={cancelDrag} />
        <div><span>{duration(Math.max(0, range.current - range.start))}</span><span>{duration(range.end - range.start)}</span></div>
      </div>}
      {!range && !days && <p>当前线路暂无可回放时段</p>}
      {groups.size > 0 && <>
        <nav className="live-groups" aria-label="回放日期">{[...groups.keys()].map(label =>
          <button key={label} aria-pressed={day === label} onClick={() => setDay(label)}>{label}</button>)}</nav>
        <div className="live-slots">{groups.get(day)?.map(time =>
          <button key={time} aria-pressed={time === start} onClick={() => playArchive(time)}>
            {clockTime(time)} – {clockTime(time + replaySlot)}
          </button>)}</div>
      </>}
    </section>
  </div>
}
