import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PausedFrameLoader, StartupSeekCheck, StartupWatchdog } from '../src/renderer/startup-watchdog'
import { needsStartupSeek, playbackHistory, playbackProgress, playbackWatch } from '../src/renderer/player-model'

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }))
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('accepts the first decodable desktop MP4 frame after zero without weakening resume or replacement seeks', () => {
  const initial = { initial: true, appleMobile: false, paused: false, reattaching: false }
  expect(needsStartupSeek(1.4, 0, 'mp4', initial)).toBe(false)
  expect(needsStartupSeek(1.4, 234, 'mp4', initial)).toBe(true)
  expect(needsStartupSeek(1.4, 0, 'hls', initial)).toBe(true)
  expect(needsStartupSeek(1.4, 0, 'mp4', { ...initial, initial: false })).toBe(true)
  expect(needsStartupSeek(1.4, 0, 'mp4', { ...initial, appleMobile: true })).toBe(true)
  expect(needsStartupSeek(0.5, 0, 'mp4', { ...initial, reattaching: true, paused: true })).toBe(true)
})

it('keeps the exact frame when a line switch happens while paused', () => {
  const pausedSwitch = { initial: false, appleMobile: false, reattaching: false, paused: true }
  expect(needsStartupSeek(0, 1.4, 'mp4', pausedSwitch)).toBe(true)
  expect(needsStartupSeek(0, 0.94, 'mp4', pausedSwitch)).toBe(true)
  expect(needsStartupSeek(0.9, 0.94, 'mp4', pausedSwitch)).toBe(false)
  expect(needsStartupSeek(0, 1.4, 'mp4', { ...pausedSwitch, paused: false })).toBe(true)
})

it('coalesces stale WebKit clock events and rechecks the current position before retrying', () => {
  const seek = new StartupSeekCheck()
  let current = 0
  const retry = vi.fn()
  const recheck = vi.fn(() => {
    if (needsStartupSeek(current, 12, 'mp4', { initial: false, appleMobile: true, reattaching: false, paused: true })) retry()
  })
  for (let i = 0; i < 5; i++) {
    seek.schedule(0, recheck)
    vi.advanceTimersByTime(25)
  }
  expect(recheck).not.toHaveBeenCalled()
  current = 12
  vi.advanceTimersByTime(1000)
  expect(recheck).toHaveBeenCalledTimes(1)
  expect(retry).not.toHaveBeenCalled()
  current = 0
  seek.schedule(0, recheck)
  vi.advanceTimersByTime(150)
  expect(retry).toHaveBeenCalledTimes(1)
  seek.schedule(1, recheck)
  seek.cancel()
  vi.advanceTimersByTime(1000)
  expect(recheck).toHaveBeenCalledTimes(2)
})

function pausedFrame() {
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 })
  const video = {
    paused: true, readyState: 1, muted: false,
    play: vi.fn(async () => { expect(video.muted).toBe(true); video.paused = false }),
    pause: vi.fn(() => { video.paused = true }),
  }
  const loader = new PausedFrameLoader(video as unknown as HTMLVideoElement, () => false)
  const fail = vi.fn()
  loader.schedule(() => true, 15_000, fail)
  return { video, loader, fail }
}

it('decodes only a missing paused frame, pauses again and restores the real mute setting', async () => {
  const { video, loader, fail } = pausedFrame()
  vi.advanceTimersByTime(599)
  expect(video.play).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(video.play).toHaveBeenCalledTimes(1)
  expect(loader.active && video.muted).toBe(true)
  video.readyState = 2
  loader.cancel()
  expect(video.paused).toBe(true)
  expect(video.muted).toBe(false)
  expect(loader.active).toBe(false)
  vi.advanceTimersByTime(16_000)
  expect(fail).not.toHaveBeenCalled()
})

it('leaves a preloaded, discarded or user-resumed source alone', async () => {
  const ready = pausedFrame(), discarded = pausedFrame(), resumed = pausedFrame()
  ready.video.readyState = 2
  discarded.loader.cancel()
  await vi.advanceTimersByTimeAsync(600)
  expect(ready.video.play).not.toHaveBeenCalled()
  expect(discarded.video.play).not.toHaveBeenCalled()
  resumed.loader.cancel(true)
  expect(resumed.video.paused).toBe(false)
  expect(resumed.video.muted).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('stops a stalled silent decode and does not retry a rejected autoplay request', async () => {
  const stalled = pausedFrame(), rejected = pausedFrame()
  rejected.video.play.mockRejectedValueOnce({ name: 'NotAllowedError' })
  await vi.advanceTimersByTimeAsync(16_000)
  expect(stalled.fail).toHaveBeenCalledTimes(1)
  expect(rejected.fail).not.toHaveBeenCalled()
  for (const { loader, video } of [stalled, rejected]) {
    expect(loader.active).toBe(false)
    expect(video.paused).toBe(true)
    expect(video.muted).toBe(false)
  }
  expect(vi.getTimerCount()).toBe(0)
})

it('suspends paused-frame decoding in the background and discards late errors from the old attempt', async () => {
  const { video, loader, fail } = pausedFrame()
  let reject!: (reason: Error) => void
  video.play.mockImplementationOnce(() => new Promise<void>((_, no) => { reject = no }))
  loader.setVisible(false)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(video.play).not.toHaveBeenCalled()
  loader.setVisible(true)
  await vi.advanceTimersByTimeAsync(600)
  expect(loader.active).toBe(true)
  loader.setVisible(false)
  expect(video.muted).toBe(false)
  expect(video.paused).toBe(true)
  await vi.advanceTimersByTimeAsync(60_000)
  loader.setVisible(true)
  await vi.advanceTimersByTimeAsync(600)
  reject(new Error('old resource'))
  await vi.advanceTimersByTimeAsync(0)
  expect(video.play).toHaveBeenCalledTimes(2)
  expect(loader.active).toBe(true)
  expect(fail).not.toHaveBeenCalled()
  loader.setVisible(false)
  loader.cancel()
  loader.setVisible(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('lets the paused WebKit clock settle even when seeked momentarily reports the target', () => {
  const seek = new StartupSeekCheck()
  let position = 150
  const check = vi.fn(() => position)
  seek.schedule(0, check, true)
  vi.advanceTimersByTime(40)
  position = 0
  seek.schedule(0, check, true)
  vi.advanceTimersByTime(390)
  expect(check).not.toHaveBeenCalled()
  position = 150
  vi.advanceTimersByTime(70)
  expect(check).toHaveBeenCalledExactlyOnceWith()
  expect(check).toHaveReturnedWith(150)
})

it('excludes a long pause from startup and resumes with the remaining active deadline', async () => {
  const fail = vi.fn(), watch = new StartupWatchdog(15000, fail)
  watch.setEnabled(true)
  await vi.advanceTimersByTimeAsync(4000)
  watch.setEnabled(false)
  await vi.advanceTimersByTimeAsync(120000)
  expect(fail).not.toHaveBeenCalled()
  watch.setEnabled(true)
  await vi.advanceTimersByTimeAsync(10999)
  expect(fail).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(fail).toHaveBeenCalledTimes(1)
})

it('keeps the remaining first-frame budget through background playback and a pause while hidden', () => {
  const fail = vi.fn(), watch = new StartupWatchdog(15_000, fail)
  watch.setEnabled(true)
  vi.advanceTimersByTime(4_000)
  watch.setVisible(false)
  watch.setEnabled(true)
  vi.advanceTimersByTime(120_000)
  watch.setEnabled(false)
  watch.setVisible(true)
  vi.advanceTimersByTime(30_000)
  expect(fail).not.toHaveBeenCalled()
  watch.setEnabled(true)
  vi.advanceTimersByTime(10_999)
  expect(fail).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(fail).toHaveBeenCalledTimes(1)
})

it('never starts a hidden load timer or re-arms a discarded one on return', () => {
  const fail = vi.fn(), watch = new StartupWatchdog(15_000, fail)
  watch.setVisible(false)
  watch.setEnabled(true)
  expect(vi.getTimerCount()).toBe(0)
  watch.finish()
  watch.setVisible(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('does not reset or duplicate the deadline on repeated play signals', async () => {
  const fail = vi.fn(), watch = new StartupWatchdog(15000, fail)
  watch.setEnabled(true)
  await vi.advanceTimersByTimeAsync(10000)
  watch.setEnabled(true)
  await vi.advanceTimersByTimeAsync(5000)
  expect(fail).toHaveBeenCalledTimes(1)
  watch.setEnabled(false); watch.setEnabled(true)
  await vi.advanceTimersByTimeAsync(30000)
  expect(fail).toHaveBeenCalledTimes(1)
})

it('cleans up both a completed startup and a destroyed player', async () => {
  const fail = vi.fn()
  for (let i = 0; i < 20; i++) {
    const watch = new StartupWatchdog(15000, fail)
    watch.setEnabled(true)
    await vi.advanceTimersByTimeAsync(100)
    watch.finish(); watch.setEnabled(true)
  }
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(30000)
  expect(fail).not.toHaveBeenCalled()
})

it('times out a hung seek after playback starts, excluding pauses, startup and finished media', () => {
  const video = { seeking: true, paused: false, ended: false }
  expect(playbackWatch(video, true, 19_999, 20_000)).toBe('seeking')
  expect(playbackWatch(video, true, 20_000, 20_000)).toBe('timeout')
  expect(playbackWatch(video, false, 60_000, 20_000)).toBe('seeking')
  expect(playbackWatch({ ...video, paused: true }, true, 60_000, 20_000)).toBe('idle')
  expect(playbackWatch({ ...video, ended: true }, true, 60_000, 20_000)).toBe('idle')
  expect(playbackWatch({ ...video, seeking: false }, true, 60_000, 20_000)).toBe('sample')
})

it('does not mistake repeated clock corrections for continued playback', () => {
  let position = 30
  for (const clock of [29.9, 30, 29.89, 30.02, 29.9, 30]) {
    const movement = playbackProgress(position, clock, false)
    expect(movement).toBeUndefined()
    position = movement ?? position
  }
  expect(playbackProgress(position, 30.1, false)).toBe(30.1)
  expect(playbackProgress(position, 5, false)).toBe(5)
})

it('keeps the current episode and resume position when playback exits before the end', () => {
  expect(playbackHistory('db-1', 3, 37.9, 120, true, 1)).toEqual({ id: 'db-1', episode: 3, position: 37, duration: 120, at: 1 })
  expect(playbackHistory('db-1', 3, 119.9, 120, true, 1)).toEqual({ id: 'db-1', episode: 4, position: 0, duration: 0, at: 1 })
  expect(playbackHistory('db-1', 3, 5, 0, true)).toBeNull()
  expect(playbackProgress(50, 50, false)).toBeUndefined()
  expect(playbackProgress(50, 51, true)).toBeUndefined()
  expect(playbackProgress(50, 51, false)).toBe(51)
})
