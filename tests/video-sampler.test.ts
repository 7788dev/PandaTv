import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVideoSampler, frameSample, waitForSeek } from '../src/renderer/playback-alignment'

// Keep the renderer's queue, validation and fallback intact. Control only the
// browser boundary so overlapping decoder reads can finish at known times.
vi.mock('../src/renderer/frame-reader.worker?worker&inline', () => ({
  default: class {
    constructor() { return reader }
  },
}))

const reader = {
  onmessage: (_event: { data?: Uint8ClampedArray }) => {},
  onerror: () => {},
  postMessage: vi.fn(),
  terminate: vi.fn(),
}
const close = vi.fn()
const drawImage = vi.fn()
const pixels = new Uint8ClampedArray(9 * 8 * 4)
for (let x = 0; x < 72; x += 2) pixels.fill(255, x * 4, x * 4 + 4)
const video = () => ({
  currentSrc: 'test.mp4', currentTime: 5, videoWidth: 1280, videoHeight: 720, readyState: 4, seeking: false,
} as HTMLVideoElement)

beforeEach(() => {
  vi.stubGlobal('HTMLMediaElement', { HAVE_CURRENT_DATA: 2 })
  vi.stubGlobal('VideoFrame', class { close = close })
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('Worker', class {})
  vi.stubGlobal('document', { createElement: () => ({
    getContext: () => ({ drawImage, getImageData: () => ({ data: pixels }) }),
  }) })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('bounds an old seek without an anchor and releases its listeners on timeout, completion or cancellation', async () => {
  vi.useFakeTimers()
  const media = new EventTarget() as HTMLVideoElement
  const remove = vi.spyOn(media, 'removeEventListener')
  const controller = new AbortController()
  const stalled = waitForSeek(media, controller.signal, 15000)
  vi.advanceTimersByTime(15000)
  await expect(stalled).rejects.toThrow('alignment-prepare-timeout')
  const ready = waitForSeek(media, controller.signal, 15000)
  media.dispatchEvent(new Event('seeked'))
  await expect(ready).resolves.toBeUndefined()
  const cancelled = waitForSeek(media, controller.signal, 15000)
  controller.abort()
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
  expect(remove).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})

it('matches the playing and paused frame replies in submission order and cancels outstanding reads on close', async () => {
  const sampler = createVideoSampler()
  const samples = [sampler.sample(video()), sampler.sample(video()), sampler.sample(video())]
  expect(reader.postMessage).toHaveBeenCalledTimes(3)
  for (const [frame, transfers] of reader.postMessage.mock.calls) expect(transfers[0]).toBe(frame)
  reader.onmessage({ data: pixels })
  reader.onmessage({ data: new Uint8ClampedArray(pixels.length) })
  sampler.dispose()
  const invalid = { valid: false, hash: '' }
  expect(await Promise.all(samples)).toEqual([frameSample(pixels), invalid, invalid])
  expect(reader.terminate).toHaveBeenCalledOnce()
  expect(drawImage).not.toHaveBeenCalled()
})

it('falls back only for an unchanged source and position if the decoder worker stalls', async () => {
  vi.useFakeTimers()
  const sampler = createVideoSampler()
  const paused = video(), advanced = video(), replaced = video()
  const samples = [paused, advanced, replaced].map(v => sampler.sample(v))
  advanced.currentTime++
  Object.assign(replaced, { currentSrc: 'other.mp4' })
  vi.advanceTimersByTime(1500)
  expect((await Promise.all(samples)).map(frame => frame.valid)).toEqual([true, false, false])
  expect(reader.terminate).toHaveBeenCalledOnce()
  expect(drawImage).toHaveBeenCalledOnce()
  expect(drawImage.mock.calls[0][0]).toBe(paused)
})

it('closes a failed transfer and keeps sampling through the legacy path', async () => {
  reader.postMessage.mockImplementationOnce(() => { throw new Error('transfer unsupported') })
  const sampler = createVideoSampler()
  expect(await sampler.sample(video())).toEqual(frameSample(pixels))
  expect(await sampler.sample(video())).toEqual(frameSample(pixels))
  expect(close).toHaveBeenCalledOnce()
  expect(reader.postMessage).toHaveBeenCalledOnce()
  expect(drawImage).toHaveBeenCalledTimes(2)
})
