import { afterEach, expect, it, vi } from 'vitest'
import { mobileCast } from '../src/mobile/casting'

const host = { origin: 'http://127.0.0.1:9876', token: 'test-token', arch: 'arm64', version: '1.0.0' }
const media = { deviceId: 'tv', title: '影片', url: host.origin + '/movie.mp4', format: 'mp4' as const, position: 1 }

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function bridge() {
  vi.useFakeTimers()
  const android = mobileCast({ ...host, platform: 'android' })
  const apple = mobileCast({ ...host, platform: 'ipados' })
  if (android?.kind !== 'dlna' || apple?.kind !== 'airplay') throw new Error('Missing cast bridge')
  const request = vi.fn(async (url: string, options: RequestInit) => {
    const { id } = JSON.parse(String(options.body))
    return Response.json({ id, stopped: url.endsWith('/stop'), devices: [{ id: 'tv', name: '客厅' }] })
  })
  vi.stubGlobal('fetch', request)
  return { android, apple, request }
}

it.each(['discover', 'pause', 'status', 'stop', 'airplay', 'release'] as const)('limits stalled cast requests and response bodies for %s', async action => {
  const { android, apple, request } = bridge()
  const run = () => {
    if (action === 'discover') return android.discover()
    if (action === 'airplay') return apple.prepare(media)
    if (action === 'release') return apple.stop('relay')
    return android.control('session', action)
  }
  for (const body of [false, true]) {
    request.mockImplementationOnce(async () => body ? new Response(new ReadableStream()) : new Promise<Response>(() => {}))
    const pending = run().catch(error => error)
    const signal = request.mock.calls.at(-1)![1].signal
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await Promise.race([pending, 'pending'])).toMatchObject({ code: 'TIMEOUT' })
    expect(signal?.aborted).toBe(true)
  }
  await expect(android.discover()).resolves.toEqual([{ id: 'tv', name: '客厅' }])
})

it('allows the native DLNA handshake, then stops the timed-out session by its original ID', async () => {
  const { android, request } = bridge()
  request.mockResolvedValueOnce(new Response(new ReadableStream()))
  const pending = android.start(media).catch(error => error)
  const options = request.mock.calls[0][1]
  const { id } = JSON.parse(String(options.body))
  await vi.advanceTimersByTimeAsync(17_000)
  expect(await Promise.race([pending, 'pending'])).toBe('pending')
  await vi.advanceTimersByTimeAsync(13_000)
  expect(await Promise.race([pending, 'pending'])).toMatchObject({ code: 'TIMEOUT' })
  expect(options.signal?.aborted).toBe(true)
  expect(request).toHaveBeenCalledTimes(2)
  expect(request).toHaveBeenLastCalledWith(host.origin + '/__panda/cast/stop', expect.objectContaining({
    body: JSON.stringify({ id }), keepalive: true,
  }))
  const retry = await android.start(media)
  expect(retry.id).not.toBe(id)
})

it.each(['lost', 'truncated'])('releases a DLNA session when its startup reply is %s', async failure => {
  const { android, request } = bridge()
  let active: string | undefined
  request.mockImplementation(async (url, options) => {
    const { id } = JSON.parse(String(options.body))
    if (url.endsWith('/stop') && id === active) {
      active = undefined
      return Response.json({ id, stopped: true })
    }
    if (active) return new Response(null, { status: 502 })
    active = id
    if (request.mock.calls.length > 1) return Response.json({ id })
    if (failure === 'lost') throw new TypeError('Connection lost after starting playback')
    return new Response('{"id":')
  })
  await expect(android.start(media)).rejects.toThrow()
  const { id } = JSON.parse(String(request.mock.calls[0][1].body))
  expect(request).toHaveBeenLastCalledWith(host.origin + '/__panda/cast/stop', expect.objectContaining({
    body: JSON.stringify({ id }), keepalive: true,
  }))
  const retry = await android.start(media)
  expect(retry.id).toBe(active)
  expect(retry.id).not.toBe(id)
})

it('skips cleanup when the native controller explicitly rejects a DLNA start', async () => {
  const { android, request } = bridge()
  request.mockResolvedValueOnce(new Response(null, { status: 502 }))
  await expect(android.start(media)).rejects.toThrow('Cast request failed')
  expect(request).toHaveBeenCalledTimes(1)
})

it('still releases a late receiver ID after cancelling startup', async () => {
  const { android, request } = bridge()
  let finish!: (response: Response) => void
  request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const controller = new AbortController()
  const pending = android.start(media, controller.signal)
  controller.abort()
  const { id } = JSON.parse(String(request.mock.calls[0][1].body))
  expect(request.mock.calls[1][1].body).toBe(JSON.stringify({ id }))
  finish(Response.json({ id: 'late' }))
  await pending
  expect(request).toHaveBeenLastCalledWith(host.origin + '/__panda/cast/stop', expect.objectContaining({
    body: JSON.stringify({ id: 'late' }), keepalive: true,
  }))
})

it('releases the correct AirPlay relay if a timed-out request ignores cancellation', async () => {
  const { apple, request } = bridge()
  let finish!: (response: Response) => void
  request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const pending = expect(apple.prepare(media)).rejects.toMatchObject({ code: 'TIMEOUT' })
  await vi.advanceTimersByTimeAsync(30_000)
  await pending
  finish(Response.json({ id: 'late-relay' }))
  await vi.advanceTimersByTimeAsync(0)
  expect(request).toHaveBeenLastCalledWith(host.origin + '/__panda/cast/stop', expect.objectContaining({
    body: JSON.stringify({ id: 'late-relay' }), keepalive: true,
  }))
})
