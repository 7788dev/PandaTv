import { expect, test } from '@playwright/test'
import { t } from '../src/contract/copy'
import { extra } from '../src/copy.extra'
import { choose, fixtureDesktop, hoverPlayerLocator, openFixturePlayer, playing } from './quality-desktop'
import { recordPerformance } from './quality-performance'

let desktop: Awaited<ReturnType<typeof fixtureDesktop>>
test.beforeEach(async ({}, info) => { desktop = await fixtureDesktop(info) })
test.afterEach(async ({}, info) => {
  if (desktop?.info !== info) return
  let success = false
  try {
    await recordPerformance(desktop.page, info)
    expect(desktop.errors).toEqual([])
    success = info.status === info.expectedStatus
  } finally { await desktop.close(success) }
})

test('desktop publishes each committed progress snapshot once across coalesced and unchanged saves', async () => {
  const { page } = desktop
  const observed = await page.evaluate(async () => {
    const user = window.panda.user
    const commits: number[] = []
    const unsubscribe = user.subscribe(state => commits.push(state.history[0]?.position ?? 0))
    const at = Date.now()
    try {
      const writes = [3, 6, 9].map(position => user.dispatch({
        type: 'history:record', entry: { id: 'db-2001', episode: 1, position, duration: 120, at },
      }))
      const saved = await Promise.all(writes)
      await user.dispatch({ type: 'settings', patch: { volume: saved[0].settings.volume } })
      await user.dispatch({ type: 'history:remove', id: 'db-2001' })
      return { commits, saved: saved.map(state => state.history[0].position) }
    } finally { unsubscribe() }
  })
  expect(observed).toEqual({ commits: [9, 0], saved: [9, 9, 9] })
})

test('desktop reports an official HTTP 403 and plays a recovered fallback on retry', async () => {
  const { page, network } = desktop
  network.state.emptyCatalogue = true
  await page.evaluate(async () => {
    await window.panda.drpy.setEnabled(true)
    location.hash = '#/detail/db-1001'
  })
  await page.locator('.detail__actions a[href="#/play/db-1001"]').click()
  const error = page.locator('.player__error')
  await expect(error.getByText(extra.drpyAccessDenied, { exact: true })).toBeVisible()
  expect(network.calls.filter(call => call.host === 'www.ikanpp.com' && call.status === 403)).toHaveLength(1)
  network.state.emptyCatalogue = false
  await error.getByRole('button', { name: '重试', exact: true }).click()
  await playing(page)
  await expect(error).toBeHidden()
  expect(await page.evaluate(async () => (await window.panda.data.sources('db-1001', 1)).current)).toMatch(/^[bc]$/)
})

test('a broken episode does not prevent choosing a working episode from the detail page', async () => {
  const { page, network } = desktop
  network.state.offlineMediaPath = '/episode-1.m3u8'
  await page.evaluate(() => { location.hash = '#/detail/db-2001' })
  await page.locator('a[data-episode="1"]').click()
  await expect(page.locator('.player__error')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('a[data-episode="2"]').click()
  await expect(page.locator('.player__ep')).toHaveText('第2集')
  await expect.poll(() => network.calls.some(call => call.path === '/episode-2.m3u8')).toBe(true)
  await playing(page)
})

test('muting just before the next episode keeps playback silent and persists the last change', async () => {
  const { page } = desktop
  await openFixturePlayer(page)
  const video = page.locator('.player__video')
  await expect(video).toHaveJSProperty('muted', false)
  await page.keyboard.press('m')
  await expect(video).toHaveJSProperty('muted', true)
  await page.keyboard.press('n')
  await expect(page).toHaveURL(/#\/play\/db-2001\/2$/)
  await playing(page)
  await expect(video).toHaveJSProperty('muted', true, { timeout: 1000 })
  await page.evaluate(() => { location.hash = '#/settings' })
  await expect(video).toHaveCount(0)
  await expect.poll(() => page.evaluate(async () => (await window.panda.user.get()).settings.muted)).toBe(true)
})

test('desktop playback moves the thumb and fill without restyling the entire seek bar', async () => {
  const { page } = desktop
  await openFixturePlayer(page, 'db-1001')
  const slider = page.locator('.seek')
  await hoverPlayerLocator(page, slider)
  const writes = await slider.evaluate(async bar => {
    const video = document.querySelector<HTMLVideoElement>('.player__video')!
    const start = video.currentTime
    let count = 0
    const observer = new MutationObserver(changes => { count += changes.length })
    observer.observe(bar, { attributeFilter: ['style'] })
    while (video.currentTime - start < 1) await new Promise(resolve => requestAnimationFrame(resolve))
    observer.disconnect()
    return count
  })
  // Hover can update its tooltip once, independently of the playback clock.
  expect(writes).toBeLessThanOrEqual(1)
  await page.keyboard.press('k')
  await expect(page.locator('.player__video')).toHaveJSProperty('paused', true)
  await slider.click({ position: { x: Math.round((await slider.boundingBox())!.width * .65), y: 10 } })
  await expect.poll(() => slider.evaluate(bar => {
    const track = bar.getBoundingClientRect()
    const thumb = bar.querySelector('.seek__thumb')!.getBoundingClientRect()
    const fill = bar.querySelector('.seek__played')!.getBoundingClientRect()
    const target = track.left + track.width * .65
    return Math.max(Math.abs(thumb.left + thumb.width / 2 - target), Math.abs(fill.right - target))
  })).toBeLessThan(2)
})

test('an interrupted timeline drag discards the preview and the late mouse release', async () => {
  const { page } = desktop
  await openFixturePlayer(page, 'db-1001')
  const video = page.locator('.player__video')
  await page.keyboard.press('k')
  await expect(video).toHaveJSProperty('paused', true)
  const position = () => video.evaluate((v: HTMLVideoElement) => v.currentTime)
  const before = await position()
  const slider = page.locator('.seek')
  const bar = (await slider.boundingBox())!
  await page.mouse.move(bar.x + bar.width * .7, bar.y + bar.height / 2)
  await page.mouse.down()
  await expect(slider).toHaveAttribute('data-dragging', '')
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await expect(slider).not.toHaveAttribute('data-dragging', '', { timeout: 1500 })
  await page.mouse.up()
  expect(await position()).toBeCloseTo(before, 1)
  await expect(slider).toHaveAttribute('aria-valuenow', String(Math.floor(before)))
  await slider.click({ position: { x: Math.round(bar.width * .5), y: 10 } })
  await expect.poll(position).toBeCloseTo(Number(await slider.getAttribute('aria-valuemax')) / 2, 0)
})

test('hidden desktop controls sleep while the movie advances and catch up when revealed', async () => {
  const { page } = desktop
  await openFixturePlayer(page, 'db-1001')
  const video = page.locator('.player__video')
  const slider = page.locator('.seek')
  await expect(page.locator('.player[data-idle]')).toBeAttached()
  const initial = await slider.getAttribute('aria-valuenow')
  const start = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
  await playing(page, start + 2)
  await expect(page.locator('.player[data-idle]')).toBeAttached()
  expect(await slider.getAttribute('aria-valuenow')).toBe(initial)
  await video.hover({ position: { x: 80, y: 80 } })
  await expect(page.locator('.player[data-idle]')).toHaveCount(0)
  await expect.poll(() => slider.evaluate(element => {
    const position = document.querySelector<HTMLVideoElement>('.player__video')!.currentTime
    return Math.abs(Number(element.getAttribute('aria-valuenow')) - Math.floor(position))
  })).toBeLessThanOrEqual(1)
})

test('a paused seek stuck on the old HLS line does not block a manual switch', async () => {
  const { page, network } = desktop
  network.state.segmentDelayMs = 350
  await openFixturePlayer(page)
  const video = page.locator('.player__video')
  await page.keyboard.press('k')
  await expect(video).toHaveJSProperty('paused', true)
  const sources = () => page.evaluate(() => window.panda.data.sources('db-2001', 1))
  const info = await sources()
  const target = info.list.find(line => line.key !== 'a' && line.key !== info.current)!
  const release = network.holdSegmentsAfterFirst(info.current)
  try {
    await page.locator('.seek').press('PageUp')
    await expect(video).toHaveJSProperty('seeking', true)
    const position = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
    expect(position).toBeGreaterThanOrEqual(60)
    await choose(page, '线路', target.name)
    await expect.poll(async () => (await sources()).current, { timeout: 8000 }).toBe(target.key)
    await expect(video).toHaveJSProperty('seeking', false)
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(position, 0)
    await expect(video).toHaveJSProperty('paused', true)
    await page.keyboard.press('k')
    await playing(page, position + .5, 12000)
  } finally { release() }
})

test('a paused seek saves bandwidth until the current episode resumes', async () => {
  const { page, network } = desktop
  await openFixturePlayer(page)
  const video = page.locator('.player__video')
  const next = () => network.calls.filter(call => call.path === '/episode-2.m3u8')
  await page.keyboard.press('k')
  await expect(video).toHaveJSProperty('paused', true)
  expect(next()).toHaveLength(0)
  for (const target of [45, 60]) {
    await video.evaluate((v: HTMLVideoElement, time) => { v.currentTime = time }, target)
    await expect(video).toHaveJSProperty('seeking', false)
    await expect(page.locator('.seek')).toHaveAttribute('aria-valuenow', String(target))
  }
  expect(next()).toHaveLength(0)
  await page.keyboard.press('k')
  await playing(page, 60)
  await expect.poll(() => next().length).toBeGreaterThan(0)
})

test('disabling autoplay saves the next episode request until autoplay is enabled', async () => {
  const { page, network } = desktop
  await page.evaluate(() => window.panda.user.dispatch({ type: 'settings', patch: { autoNext: false } }))
  await openFixturePlayer(page)
  const next = () => network.calls.filter(call => call.path === '/episode-2.m3u8')
  const video = page.locator('.player__video')
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 60 })
  await playing(page, 62)
  expect(next()).toHaveLength(0)
  await page.evaluate(() => window.panda.user.dispatch({ type: 'settings', patch: { autoNext: true } }))
  await expect.poll(() => next().length).toBeGreaterThan(0)
  await expect.poll(() => page.evaluate(async () => (await window.panda.data.sources('db-2001', 2)).current)).toBeTruthy()
  const prepared = next().length
  await page.keyboard.press('n')
  await expect(page).toHaveURL(/#\/play\/db-2001\/2$/)
  await playing(page)
  expect(next()).toHaveLength(prepared)
})

test('skipping credits saves the next available episode even when it cannot start', async () => {
  const { page, network } = desktop
  network.state.episodeNumbers = [1, 3]
  network.state.chapters = true
  network.state.offlineMediaPath = '/episode-3.m3u8'
  await page.evaluate(() => window.panda.user.dispatch({ type: 'settings', patch: { skipIntro: true, autoNext: true } }))
  await openFixturePlayer(page)
  await expect(page).toHaveURL(/#\/play\/db-2001\/3$/)
  await expect.poll(() => network.calls.some(call => call.path === network.state.offlineMediaPath && call.status === 503)).toBe(true)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+[' : 'Alt+ArrowLeft')
  await expect(page.locator('.detail__title')).toBeVisible()
  await expect.poll(() => page.evaluate(async () => (await window.panda.user.get()).history[0]), { timeout: 3000 })
    .toMatchObject({ id: 'db-2001', episode: 3, position: 0, duration: 0 })
})

test('a failed quality change preserves the paused frame and allows the same choice again', async () => {
  const { page, network } = desktop
  network.state.sources.b = 'offline'
  await openFixturePlayer(page)
  const video = page.locator('.player__video')
  const quality = page.getByRole('button', { name: t.player.quality, exact: true })
  await page.keyboard.press('k')
  await expect(video).toHaveJSProperty('paused', true)
  await expect(quality).toHaveText('1080P')
  const before = await video.evaluate((v: HTMLVideoElement) => ({ src: v.currentSrc, time: v.currentTime }))

  network.state.sources.c = 'offline'
  await choose(page, t.player.quality, '480P')
  await expect(page.getByText(extra.qualitySwitchFailed, { exact: true }).first()).toBeVisible()
  await expect(page.locator('.player__error')).toBeHidden()
  await expect(quality).toHaveText('1080P')
  await expect(video).toHaveJSProperty('currentSrc', before.src)
  await expect(video).toHaveJSProperty('paused', true)

  network.state.sources.c = 'normal'
  await choose(page, t.player.quality, '480P')
  await expect(video).toHaveJSProperty('videoHeight', 480)
  await expect(quality).toHaveText('480P')
  await expect(video).toHaveJSProperty('paused', true)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(before.time, 1)
  await page.keyboard.press('k')
  await playing(page, before.time + .25)
  await page.keyboard.press('n')
  await expect(page).toHaveURL(/#\/play\/db-2001\/2$/)
  await playing(page)
  await expect(video).toHaveJSProperty('videoHeight', 480)
  expect(await page.evaluate(async () => (await window.panda.user.get()).settings.quality)).toBe('1080P')
})

test('an HLS master changes quality in place without resolving or reattaching the stream', async () => {
  const { page, network } = desktop
  network.state.sources.b = 'offline'
  network.state.masterWithAudio = true
  await openFixturePlayer(page)
  const video = page.locator('.player__video')
  await expect(video).toHaveJSProperty('videoHeight', 1080)
  const src = await video.evaluate((v: HTMLVideoElement) => v.currentSrc)
  const probes = () => network.calls.filter(call => call.path === '/episode-1.m3u8').length
  const before = probes()
  await choose(page, t.player.quality, '480P')
  await expect(video).toHaveJSProperty('videoHeight', 480)
  await playing(page)
  await expect(video).toHaveJSProperty('currentSrc', src)
  expect(probes()).toBe(before)
})
