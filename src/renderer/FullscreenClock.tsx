import { useEffect, useState } from 'react'

export function clockTime(seconds: number) {
  const date = new Date(seconds * 1000)
  return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
}

export function FullscreenClock() {
  const [time, setTime] = useState(() => clockTime(Date.now() / 1000))
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      clearTimeout(timer)
      if (document.hidden) return
      const now = Date.now()
      setTime(clockTime(now / 1000))
      timer = setTimeout(refresh, 60_000 - now % 60_000)
    }
    refresh()
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  return <time className="fullscreen-clock" dateTime={time} aria-label={`系统时间 ${time}`}>{time}</time>
}
