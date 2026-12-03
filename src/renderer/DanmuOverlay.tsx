import { useEffect, useRef, type RefObject } from 'react'
import type { DanmuTuple } from '../shared/api'
import { DanmuEngine, type DanmuRenderOptions } from './danmu-engine'

interface DanmuOverlayProps {
  videoRef: RefObject<HTMLVideoElement | null>
  comments: readonly DanmuTuple[]
  enabled: boolean
  options: DanmuRenderOptions
}

/**
 * Single-canvas high-FPS danmu overlay.
 * Stops requestAnimationFrame completely when disabled, paused, or backgrounded,
 * and releases backing GPU buffers immediately on unmount or disable.
 */
export function DanmuOverlay({ videoRef, comments, enabled, options }: DanmuOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const engineRef = useRef<DanmuEngine | null>(null)
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null)
  const sizeRef = useRef({ width: 0, height: 0 })
  const optionsRef = useRef(options)
  optionsRef.current = options

  useEffect(() => {
    const engine = new DanmuEngine()
    engineRef.current = engine
    return () => {
      engine.dispose()
      engineRef.current = null
      const canvas = canvasRef.current
      if (canvas) {
        canvas.width = 0
        canvas.height = 0
      }
    }
  }, [])

  useEffect(() => {
    const engine = engineRef.current
    const video = videoRef.current
    if (!engine) return
    engine.setComments(comments, video?.currentTime ?? 0)
  }, [comments, videoRef])

  useEffect(() => {
    const canvas = canvasRef.current
    const video = videoRef.current
    const engine = engineRef.current
    if (!canvas || !video || !engine) return

    if (!enabled) {
      ctxRef.current = null
      sizeRef.current = { width: 0, height: 0 }
      canvas.width = 0
      canvas.height = 0
      return
    }

    const ctx = canvas.getContext('2d', { alpha: true })
    if (!ctx) return
    ctxRef.current = ctx

    let width = 0
    let height = 0
    let rafId = 0

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      width = Math.max(0, Math.floor(rect.width))
      height = Math.max(0, Math.floor(rect.height))
      sizeRef.current = { width, height }
      const targetW = Math.round(width * dpr)
      const targetH = Math.round(height * dpr)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    const stopLoop = () => {
      if (rafId) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const tick = () => {
      rafId = 0
      if (!enabled || document.hidden || video.paused || video.ended) return
      if (width > 0 && height > 0) {
        engine.draw(ctx, video.currentTime || 0, width, height, optionsRef.current)
      }
      rafId = requestAnimationFrame(tick)
    }

    const startLoop = () => {
      if (rafId || !enabled || document.hidden || video.paused || video.ended) return
      rafId = requestAnimationFrame(tick)
    }

    const onSeeked = () => {
      engine.reset(video.currentTime || 0)
      if (width > 0 && height > 0) {
        ctx.clearRect(0, 0, width, height)
        if (!video.paused) startLoop()
      }
    }

    const onVisibility = () => {
      if (document.hidden) stopLoop()
      else startLoop()
    }

    const observer = new ResizeObserver(() => {
      resize()
      if (width > 0 && height > 0 && !video.paused) {
        engine.draw(ctx, video.currentTime || 0, width, height, optionsRef.current)
      }
    })
    observer.observe(canvas)
    resize()

    video.addEventListener('play', startLoop)
    video.addEventListener('playing', startLoop)
    video.addEventListener('pause', stopLoop)
    video.addEventListener('ended', stopLoop)
    video.addEventListener('seeked', onSeeked)
    document.addEventListener('visibilitychange', onVisibility)

    if (!video.paused && !video.ended && !document.hidden) startLoop()

    return () => {
      stopLoop()
      observer.disconnect()
      ctxRef.current = null
      video.removeEventListener('play', startLoop)
      video.removeEventListener('playing', startLoop)
      video.removeEventListener('pause', stopLoop)
      video.removeEventListener('ended', stopLoop)
      video.removeEventListener('seeked', onSeeked)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [enabled, comments, videoRef])

  // Apply color mode, opacity, font size, and block-word changes immediately even while paused.
  useEffect(() => {
    const engine = engineRef.current
    const ctx = ctxRef.current
    const video = videoRef.current
    const { width, height } = sizeRef.current
    if (!enabled || !engine || !ctx || !video || width <= 0 || height <= 0) return
    if (video.paused || video.ended) {
      engine.refreshOptions(ctx, width, height, optionsRef.current)
    }
  }, [enabled, options.opacity, options.fontSize, options.area, options.speed, options.colorMode, options.blockWords, videoRef])

  return <canvas className="player__danmu" ref={canvasRef} aria-hidden="true" data-enabled={enabled ? '' : undefined} />
}
