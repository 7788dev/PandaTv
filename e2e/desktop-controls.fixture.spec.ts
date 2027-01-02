import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import { t } from '../src/contract/copy'
import { extra } from '../src/copy.extra'
import { clickPlayerControl, fixtureDesktop, openFixturePlayer, playing, screenshot } from './quality-desktop'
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
  } finally {
    if (!success) await screenshot(desktop.page, join(desktop.dir, 'failure.png'), desktop.app).catch(() => {})
    await desktop.close(success)
  }
})

test('desktop window controls maximize and restore before entering fullscreen with an always-on clock', async () => {
  const { page } = desktop
  const state = () => page.evaluate(() => window.panda.window.getState())
  if (process.platform === 'win32') {
    await page.getByRole('button', { name: t.window.maximize }).click()
    await expect.poll(state).toMatchObject({ maximized: true })
    await page.getByRole('button', { name: t.window.restore }).click()
    await expect.poll(state).toMatchObject({ maximized: false })
  }
  await page.locator('a[href="#/settings"]').click()
  await page.getByRole('button', { name: t.settings.fullscreenClock }).click()
  await page.getByRole('menuitemradio', { name: t.settings.clockModes.always }).click()
  await expect.poll(() => page.evaluate(async () => (await window.panda.user.get()).settings.fullscreenClock)).toBe('always')
  await openFixturePlayer(page)
  const clock = page.locator('.fullscreen-clock')
  await expect(clock).toBeHidden()
  await clickPlayerControl(page, t.player.fullscreen)
  await expect.poll(state).toMatchObject({ fullscreen: true })
  await expect(clock).toHaveText(/^\d\d:\d\d$/)
  await page.mouse.move(200, 200)
  await expect(page.locator('.player')).toHaveAttribute('data-idle', '')
  await expect(clock).toBeInViewport({ ratio: .99 })
  await page.keyboard.press('Escape')
  await expect.poll(state).toMatchObject({ fullscreen: false })
  await expect(clock).toBeHidden()
  await playing(page)
})

test('desktop picture-in-picture opens and closes without replacing or pausing the film', async () => {
  const { page } = desktop
  test.skip(!await page.evaluate(() => document.pictureInPictureEnabled), 'Picture-in-picture unavailable in this runtime')
  await openFixturePlayer(page, 'db-1001')
  const video = await page.locator('.player__video').elementHandle()
  const initial = await video!.evaluate((media: HTMLVideoElement) => media.currentTime)
  await clickPlayerControl(page, t.player.pip)
  await expect.poll(() => video!.evaluate(media => document.pictureInPictureElement === media)).toBe(true)
  await playing(page, initial + .4)
  await clickPlayerControl(page, t.player.pip)
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement === null)).toBe(true)
  expect(await video!.evaluate(media => document.querySelector('.player__video') === media)).toBe(true)
  await playing(page, initial + .8)
})

test('desktop danmu area and speed persist while an empty match can be corrected', async () => {
  const { page } = desktop
  await openFixturePlayer(page)
  await clickPlayerControl(page, extra.danmuSettings)
  const panel = page.getByRole('region', { name: extra.danmuSettings })
  const status = panel.locator('.danmu-pop__status')
  await expect(status).toContainText('6 条弹幕')
  const quarter = panel.getByRole('button', { name: extra.danmuAreaQuarter, exact: true })
  const slow = panel.getByRole('button', { name: '0.75×', exact: true })
  await quarter.click()
  await slow.click()
  await expect(quarter).toHaveAttribute('aria-pressed', 'true')
  await expect(slow).toHaveAttribute('aria-pressed', 'true')
  const keyword = panel.getByRole('textbox', { name: extra.danmuSearchPlaceholder })
  await keyword.fill('不存在的剧名')
  await panel.getByRole('button', { name: extra.danmuRematch, exact: true }).click()
  await expect(status).toHaveText(extra.danmuEmpty)
  await keyword.fill('回归剧集')
  await keyword.press('Enter')
  await expect(status).toContainText('6 条弹幕')
  const source = panel.locator('.danmu-pop__sources button').filter({ hasText: '回归剧集' })
  await source.click()
  await expect(source).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => page.evaluate(async () => (await window.panda.user.get()).settings))
    .toMatchObject({ danmuArea: .25, danmuSpeed: .75 })
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await page.reload()
  await playing(page)
  await clickPlayerControl(page, extra.danmuSettings)
  await expect(quarter).toHaveAttribute('aria-pressed', 'true')
  await expect(slow).toHaveAttribute('aria-pressed', 'true')
})

test('desktop live pages both ways, clears an empty search and wraps channels in fullscreen', async () => {
  const { page } = desktop
  await page.evaluate(async () => {
    await window.panda.live.change({ type: 'save', name: '备用源', input: '新闻,https://b.media.qa.example.org/news.mp4' })
    const input = Array.from({ length: 260 }, (_, index) => '频道' + index + ',https://b.media.qa.example.org/' + index + '.mp4').join('\n')
    const list = await window.panda.live.change({ type: 'save', name: '高清源', input })
    await window.panda.live.tune(list.active, list.channels[160].id, 0)
  })
  await page.locator('.nav__item[href="#/live"]').click()
  const channel = (index: number) => page.getByRole('button', { name: '频道' + index, exact: true })
  await expect(channel(160)).toBeInViewport({ ratio: .95 })
  await expect(channel(40)).toHaveCount(0)
  await page.getByRole('button', { name: '前面的频道' }).click()
  await expect(channel(40)).toBeAttached()
  await expect(channel(259)).toHaveCount(0)
  await page.getByRole('button', { name: '更多频道' }).press('Enter')
  await channel(259).click()
  await expect(page.locator('.live-now h1')).toHaveText('频道259')
  await page.getByRole('button', { name: '搜索频道' }).click()
  await page.getByLabel('搜索频道').fill('不存在的电视频道')
  await expect(page.locator('.live-empty')).toContainText('未找到频道')
  await page.getByRole('button', { name: '查看全部' }).click()
  await expect(channel(259)).toBeInViewport({ ratio: .95 })
  const control = async (name: string) => {
    const button = page.locator('.live-controls').getByRole('button', { name, exact: true })
    await button.focus()
    await button.click()
  }
  await control(t.player.fullscreen)
  await expect(page.locator('.live-top strong')).toHaveText('频道259')
  await control('下一频道')
  await expect(page.locator('.live-top strong')).toHaveText('频道0')
  await expect(page.locator('.live-video video')).toHaveJSProperty('paused', false)
  await control('上一频道')
  await expect(page.locator('.live-top strong')).toHaveText('频道259')
  await page.keyboard.press('Escape')
  await expect(channel(259)).toBeInViewport({ ratio: .95 })
  await page.getByRole('button', { name: '选择直播源' }).click()
  await page.getByRole('menuitemradio', { name: '备用源' }).click()
  await expect(page.locator('.live-now h1')).toHaveText('新闻')
  await expect(page.locator('.live-now b')).toHaveText('直播中')
})
