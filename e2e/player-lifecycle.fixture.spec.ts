import { expect, test } from '@playwright/test'
import { t } from '../src/contract/copy'
import { extra } from '../src/copy.extra'
import { choose, fixtureDesktop, openFixturePlayer, playing } from './quality-desktop'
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
