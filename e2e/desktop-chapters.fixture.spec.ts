import { expect, test } from '@playwright/test'
import { t } from '../src/contract/copy'
import { clickPlayerLocator, fixtureDesktop, hoverPlayerLocator, openFixturePlayer, playing, resize } from './quality-desktop'
import { recordPerformance } from './quality-performance'

let desktop: Awaited<ReturnType<typeof fixtureDesktop>>
test.beforeEach(async ({}, info) => {
  desktop = await fixtureDesktop(info)
  desktop.network.state.chapters = 'long'
  desktop.network.state.episodeNumbers = [1, 3]
})
test.afterEach(async ({}, info) => {
  if (desktop?.info !== info) return
  let success = false
  try {
    await recordPerformance(desktop.page, info)
    expect(desktop.errors).toEqual([])
    success = info.status === info.expectedStatus
  } finally { await desktop.close(success) }
})

async function seekTo(seconds: number) {
  const { page } = desktop
  const seek = page.locator('.seek')
  await hoverPlayerLocator(page, seek)
  const position = await seek.evaluate((bar, seconds) => ({
    x: bar.clientWidth * seconds / Number(bar.getAttribute('aria-valuemax')), y: bar.clientHeight / 2,
  }), seconds)
  await seek.click({ position })
}

test('the compact desktop countdown leaves the central resume button clickable after a manual intro skip', async () => {
  const { page, app } = desktop
  await page.evaluate(() => window.panda.user.dispatch({ type: 'settings', patch: { skipIntro: false, autoNext: true } }))
  await resize(app, 720, 480, 1.5)
  await openFixturePlayer(page)
  const video = page.locator('.player__video')
  const skip = page.getByRole('button', { name: t.player.skipIntro, exact: true })
  const next = page.locator('.upnext')
  await clickPlayerLocator(page, page.locator('.player__play'))
  await expect(video).toHaveJSProperty('paused', true)
  await seekTo(5)
  await expect(skip).toBeInViewport({ ratio: .99 })
  await skip.click()
  await expect(skip).toBeHidden()
  await expect(video).toHaveJSProperty('paused', true)
  await expect.poll(() => video.evaluate((media: HTMLVideoElement) => media.currentTime)).toBeCloseTo(12, 1)
  await seekTo(113)
  await expect(next).toHaveCSS('opacity', '1')
  await expect(next).toBeInViewport({ ratio: .99 })
  await expect(next.locator('.upnext__title')).toHaveText('第3集')
  const resume = page.locator('.player__bigplay')
  const playButton = (await resume.boundingBox())!
  const panel = (await next.boundingBox())!
  expect(panel.x).toBeGreaterThan(playButton.x + playButton.width)
  expect(await next.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await resume.click()
  await expect(video).toHaveJSProperty('paused', false)
  await next.getByRole('button', { name: t.action.cancel, exact: true }).click()
  await expect(next).toBeHidden()
  await expect(video).toHaveJSProperty('ended', true, { timeout: 15_000 })
  await expect(page).toHaveURL(/#\/play\/db-2001$/)
  await expect(page.locator('.player__ep')).toHaveText('第1集')
})

test('reduced motion keeps Play Now keyboard-accessible and the final episode has no countdown', async () => {
  const { page } = desktop
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => window.panda.user.dispatch({ type: 'settings', patch: { skipIntro: true, autoNext: true } }))
  await openFixturePlayer(page)
  const next = page.locator('.upnext')
  await playing(page, 12)
  await expect(page.locator('.player__skip')).toBeHidden()
  await seekTo(83)
  await expect(next.locator('.upnext__title')).toHaveText('第3集')
  const now = next.getByRole('button', { name: t.player.playNow, exact: true })
  await now.focus()
  await expect(now).toBeFocused()
  await now.press('Enter')
  await expect(page).toHaveURL(/#\/play\/db-2001\/3$/)
  await expect(page.locator('.player__ep')).toHaveText('第3集')
  await expect(next).toBeHidden()
  await playing(page, 12)
  await seekTo(86)
  await playing(page, 86)
  await expect(next).toBeHidden()
  await expect(page.locator('.player__video')).toHaveJSProperty('ended', true, { timeout: 10_000 })
  await expect(page).toHaveURL(/#\/play\/db-2001\/3$/)
})
