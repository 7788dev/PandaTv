import { expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { checkUpdateLayout } from './update-fixture'
import { fmt, t } from '../src/contract/copy'
import { extra } from '../src/copy.extra'
import { initialUserState } from '../src/shared/user-state'
import { sha256Hex } from '../src/shared/hash'
import bundledRules from '../resources/play-sources.json'
import drpyRules from '../resources/drpy/official-routes.json'
import { CLOUD_DRIVE_PROVIDERS } from '../src/shared/cloud-drives'
import { createTempRun } from '../scripts/temp-manager.cjs'
import { readPerformanceReport, recordPerformance } from './quality-performance'
import { castVideo, checkChannelSearch, dragReplayBack, liveFixture, mobileBundle, mobileFixture, origin, primary } from './mobile-fixture'

const work = 'db-1001'
const backup = 'user-state-backup'

test('update layout uses the native route picker without PointerEvent', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android WebView runtime')
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'PointerEvent') })
  await checkUpdateLayout(page, origin, 'web-phone-legacy')
  await expect(page.getByRole('combobox', { name: '下载线路' })).toBeVisible()
})

for (const tablet of [false, true]) {
  test('update layout supports pause and resume on ' + (tablet ? 'tablet' : 'phone'), async ({ page, browserName }) => {
    await page.setViewportSize(tablet ? { width: 1194, height: 834 } : { width: 390, height: 844 })
    const apple = browserName === 'webkit'
    const profile = apple ? tablet ? 'ipad' : 'iphone' : tablet ? 'web-tablet' : 'web-phone'
    const host = await videoHost(Buffer.alloc(6 * 1048576), undefined, undefined, 65536)
    try { await checkUpdateLayout(page, host.origin, profile) } finally { host.close() }
  })

  test('IPTV ' + (tablet ? 'tablet' : 'phone') + ' manages sources, plays, rotates and restores the selected channel', async ({ page, browserName }) => {
    const portrait = tablet ? { width: 820, height: 1180 } : { width: 320, height: 640 }
    await page.setViewportSize(portrait)
    const host = await videoHost()
    page.once('close', host.close)
    const { files } = await mobileFixture(page, browserName === 'webkit' ? (tablet ? 'ipados' : 'ios') : 'android', host.origin)
    await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())
    await page.goto(host.origin + '/#/live')
    await expect(page.getByRole('button', { name: 'CCTV-1 综合' })).toBeVisible()
    await expect(page.getByRole('button', { name: '陕西卫视', exact: true })).toBeVisible()
    await expect(page.locator('.live-manage, .live-video, .live-choice')).toHaveCount(0)
    const cover = await page.locator('.live-channel').first().boundingBox()
    expect(cover!.width / cover!.height).toBeCloseTo(16 / 9, 1)
    const secondRow = await page.locator('.live-channel').nth(tablet ? 3 : 2).boundingBox()
    expect(secondRow!.y).toBeGreaterThan(cover!.y + cover!.height)
    const wordmark = page.locator('.live-cctv').first()
    await expect(wordmark).toBeInViewport()
    const mark = (await wordmark.boundingBox())!
    expect(mark.x).toBeGreaterThan(cover!.x + .06 * cover!.width)
    expect(mark.x + mark.width).toBeLessThan(cover!.x + .94 * cover!.width)
    expect(mark.y).toBeGreaterThan(cover!.y)
    expect(mark.y + mark.height).toBeLessThan(cover!.y + cover!.height)
    const capture = async (name: string) => {
      if (browserName === 'chromium' && process.env.PANDA_LIVE_PREVIEW) {
        await page.screenshot({ path: '.tmp/live-' + name + (tablet ? '-tablet' : '-phone') + '.png' })
      }
    }
    await capture('wall')
    if (!tablet) {
      await page.setViewportSize({ width: 390, height: 844 })
      await capture('normal')
      await page.getByRole('button', { name: '卫视频道', exact: true }).tap()
      await expect(page.locator('.live-channel').first()).toHaveAccessibleName('北京卫视')
      await capture('stations')
      await page.getByRole('button', { name: '搜索频道' }).tap()
      await page.getByRole('searchbox', { name: '搜索频道' }).fill('CCTV-1 综合')
      await expect(page.locator('.live-channel').first()).toHaveAccessibleName('CCTV-1 综合')
      await page.getByRole('button', { name: '退出搜索' }).tap()
      await expect(page.getByRole('button', { name: '卫视频道', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.live-channel').first()).toHaveAccessibleName('北京卫视')
      await page.getByRole('button', { name: '全部', exact: true }).tap()
      await page.setViewportSize(portrait)
    }
    if (tablet) {
      for (const width of [620, 820, 1180]) {
        await page.setViewportSize({ width, height: width > 820 ? 820 : 1180 })
        const columns = await page.locator('.live-list').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)
        expect(columns).toBe(width === 620 ? 2 : width === 820 ? 3 : 5)
        await expect(page.locator('.live-channel').nth(columns - 1)).toBeInViewport({ ratio: .98 })
      }
      await capture('wide-wall')
      await page.setViewportSize(portrait)
    }
    await page.locator('a[href="#/settings"]').tap()
    await page.getByRole('button', { name: '管理直播源' }).tap()
    const dialog = page.locator('.live-dialog')
    await dialog.getByRole('button', { name: '添加', exact: true }).tap()
    await dialog.locator('input').fill('家里的电视')
    await dialog.locator('textarea').fill('无效列表')
    await dialog.getByRole('button', { name: '保存' }).tap()
    await expect(dialog.getByRole('alert')).toContainText('没有识别到频道')
    const input = '#EXTM3U\n#EXTINF:-1 group-title="体育",足球\nhttps://fixture.example.org/sport.mp4\n' +
      '#EXTINF:-1 group-title="影视" catchup-source="https://fixture.example.org/archive.mp4?start={utc}" catchup-days="2",电影\nhttps://fixture.example.org/movie.mp4'
    await dialog.locator('textarea').fill(input)
    await dialog.getByRole('button', { name: '保存' }).tap()
    await expect(dialog).toContainText('2 个频道')
    await dialog.getByRole('button', { name: '关闭' }).tap()
    await page.locator('a[href="#/live"]').tap()
    await expect(page.locator('.live-video')).toHaveCount(0)
    await page.getByRole('button', { name: '足球' }).tap()
    await expect(page.locator('.live-now h1')).toHaveText('足球')
    const video = page.locator('.live-video video')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState > 0)).toBe(true)
    await page.getByRole('button', { name: '搜索频道' }).tap()
    const channelSearch = await checkChannelSearch(page)
    await channelSearch.fill('电影')
    await expect(page.locator('.live-channel')).toHaveCount(1)
    await page.locator('.live-channel').tap()
    await expect(page.locator('.live-now h1')).toHaveText('电影')
    await expect.poll(() => files.has('live-channel-v1')).toBe(true)
    if (!tablet) {
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.seekable.length)).toBeGreaterThan(0)
      await page.getByRole('button', { name: '回放', exact: true }).tap()
      const panel = page.getByRole('dialog', { name: '回放' })
      await expect(panel.getByRole('slider')).toBeInViewport()
      // Picking a time should not require scrolling a panel inside a 180px-tall player.
      await expect(panel.locator('.live-slots button').first()).toBeInViewport({ ratio: .95 })
      await expect(panel.getByRole('button', { name: '关闭回放' })).toBeInViewport({ ratio: .95 })
      await capture('inline-replay')
      if (browserName === 'chromium') await dragReplayBack(page)
      await panel.getByRole('button', { name: '关闭回放' }).tap()
    }
    await page.setViewportSize({ width: portrait.height, height: portrait.width })
    await expect(page.locator('.live-channel').last()).toBeInViewport()
    await expect.poll(() => page.evaluate(() => document.querySelector('.live-guide')!.getBoundingClientRect().left > 0)).toBe(true)
    await expect(video).toBeInViewport()
    await expect(page.locator('.live-manage')).toHaveCount(0)
    await expect(page.locator('.fullscreen-clock')).toHaveCount(0)
    await page.getByRole('button', { name: '全屏', exact: true }).tap()
    await expect(page.locator('.live[data-full]')).toBeVisible()
    await expect(page.locator('.live-video .fullscreen-clock')).toHaveText(/^\d{2}:\d{2}$/)
    await page.getByRole('button', { name: '回放', exact: true }).tap()
    await expect(page.getByRole('slider', { name: '回放进度' })).toBeVisible()
    await page.getByRole('slider', { name: '回放进度' }).tap()
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(8)
    await capture('replay')
    if (browserName === 'chromium') await dragReplayBack(page)
    const dates = page.getByRole('navigation', { name: '回放日期' })
    const previousDay = dates.getByRole('button').nth(1)
    const day = await previousDay.innerText()
    await previousDay.tap()
    const slot = page.locator('.live-slots button').last()
    const programme = await slot.innerText()
    await slot.tap()
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState > 0)).toBe(true)
    await expect.poll(async () => {
      const url = new URL(await video.evaluate((v: HTMLVideoElement) => v.currentSrc))
      return Buffer.from(url.searchParams.get('u')!, 'base64url').toString()
    }).toMatch(/\/archive\.mp4\?start=\d+$/)
    await page.getByRole('button', { name: '回放', exact: true }).tap()
    await expect(dates.locator('[aria-pressed=true]')).toHaveText(day)
    const selectedSlot = page.locator('.live-slots [aria-pressed=true]')
    await expect(selectedSlot).toHaveText(programme)
    await expect(selectedSlot).toBeInViewport({ ratio: .95 })
    await page.getByRole('button', { name: '关闭回放' }).tap()
    await page.getByRole('button', { name: '回到直播' }).tap()
    await expect(page.locator('.live-edge')).toHaveCount(0)
    await page.getByRole('button', { name: '退出全屏', exact: true }).tap()
    await page.reload()
    await expect(page.locator('.live-now h1')).toHaveText('电影')
    await page.setViewportSize(portrait)
    await page.getByRole('button', { name: '返回频道墙' }).tap()
    await expect(page.locator('.live-video')).toHaveCount(0)
    await page.locator('a[href="#/settings"]').tap()
    await page.getByRole('button', { name: '管理直播源' }).tap()
    await dialog.getByRole('button', { name: '编辑' }).tap()
    await expect(dialog.locator('textarea')).toHaveValue(input)
    await dialog.locator('input').fill('新版频道')
    await dialog.getByRole('button', { name: '保存' }).tap()
    await expect(dialog).toContainText('新版频道')
    await dialog.getByRole('button', { name: '停用' }).tap()
    await dialog.getByRole('button', { name: '启用' }).tap()
    await dialog.getByRole('button', { name: '切换' }).tap()
    await dialog.getByRole('button', { name: '删除', exact: true }).tap()
    await dialog.getByRole('button', { name: '确认删除' }).tap()
    await expect(dialog).toContainText('已删除直播源')
    await dialog.getByRole('button', { name: '关闭' }).tap()
    const manifests = browserName === 'chromium' ? await liveFixture(page, host.origin) : undefined
    await page.locator('a[href="#/live"]').tap()
    await page.getByRole('button', { name: 'CCTV-1 综合' }).tap()
    await expect(page.locator('.live-now h1')).toContainText('CCTV-1')
    const satellite = page.getByRole('button', { name: '北京卫视', exact: true })
    expect((await satellite.textContent())?.match(/北京/g)).toHaveLength(1)
    if (manifests) {
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth), { timeout: 12000 }).toBeGreaterThan(0)
      await expect.poll(manifests).toBeGreaterThan(1)
    }
    await capture('detail')
    await page.setViewportSize({ width: portrait.height, height: portrait.width })
    await expect(page.locator('.live-channel').first()).toBeInViewport()
    await capture('wide-detail')
    if (tablet) {
      for (const size of [{ width: 780, height: 610 }, { width: 700, height: 980 }]) {
        await page.setViewportSize(size)
        await expect(page.locator('.live-channel').first()).toBeInViewport({ ratio: .95 })
        const player = (await video.boundingBox())!
        const guide = (await page.locator('.live-guide').boundingBox())!
        if (size.width > size.height) expect(player.x + player.width).toBeLessThan(guide.x)
        else expect(player.y + player.height).toBeLessThan(guide.y)
      }
    }
  })
}

for (const legacy of [false, true]) test(`IPTV touch controls disappear after a tap and remain available to the keyboard${legacy ? ' on legacy Android' : ''}`, async ({ page, browserName }) => {
  test.skip(legacy && browserName !== 'chromium', 'Android WebView runtime')
  const host = await videoHost(readFileSync(join('e2e', 'fixtures', 'alignment.mp4')))
  page.once('close', host.close)
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  if (legacy) await useLegacyBundle(page, host.origin)
  await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())
  await page.goto(host.origin + '/#/live')
  await page.locator('.live-channel').first().waitFor()
  await page.evaluate(async () => {
    await window.panda.live.change({ type: 'save', name: '测试', input: '新闻,https://fixture.example.org/live.mp4' })
  })
  await page.reload()
  await page.getByRole('button', { name: '新闻', exact: true }).tap()
  await expect(page.locator('.live-now b')).toHaveText('直播中', { timeout: 12_000 })
  const controls = page.locator('.live-controls')
  const video = page.locator('.live-video video')
  await controls.getByRole('button', { name: '静音', exact: true }).tap()
  await expect(video).toHaveJSProperty('muted', true)
  await expect(page.locator('.live-video[data-controls]')).toHaveCount(0, { timeout: 5500 })
  await expect(controls).toHaveCSS('opacity', '0', { timeout: 1200 })
  await video.tap()
  await expect(controls).toHaveCSS('opacity', '1')
  const replay = controls.getByRole('button', { name: '回放', exact: true })
  await replay.tap()
  await page.keyboard.press('Escape')
  await expect(replay).toBeFocused()
  // The player must retain keyboard focus past its idle deadline even on
  // engines without :has() or :focus-visible.
  await page.waitForTimeout(3600)
  await expect(replay).toBeFocused()
  await expect(page.locator('.live-video')).toHaveAttribute('data-controls', '', { timeout: 1000 })
  await expect(controls).toHaveCSS('opacity', '1')
  await expect(replay).toHaveCSS('outline-style', 'solid')
  await expect(replay).toHaveCSS('outline-offset', '-2px')
  await controls.getByRole('button', { name: '取消静音', exact: true }).tap()
  await expect(video).toHaveJSProperty('muted', false)
  await expect(controls).toHaveCSS('opacity', '0', { timeout: 5500 })
})

test('IPTV Android phone drags a live replay along the rotated fullscreen track', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android in-page rotation')
  await page.setViewportSize({ width: 390, height: 844 })
  const host = await videoHost()
  page.once('close', host.close)
  await mobileFixture(page, 'android', host.origin)
  await page.route(host.origin + '/__panda/config.json', route => route.fulfill({ json: {
    token: 'test-token', platform: 'android', origin: host.origin, version: '1.2.5', rotatePlayerInPage: true,
  } }))
  const manifests = await liveFixture(page, host.origin)
  await page.goto(host.origin + '/#/live')
  await page.getByRole('button', { name: 'CCTV-1 综合' }).tap()
  await expect.poll(manifests, { timeout: 12000 }).toBeGreaterThan(1)
  await page.getByRole('button', { name: '全屏', exact: true }).tap()
  await page.locator('.live[data-full][data-rotate] .live-replay-open').tap()
  const slider = page.getByRole('slider', { name: '回放进度' })
  await expect(slider).toBeInViewport()
  const box = (await slider.boundingBox())!
  expect(box.height).toBeGreaterThan(box.width)
  await dragReplayBack(page)
})

test('IPTV restores a distant channel without mounting every cover and keeps long names inside', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await mobileFixture(page, 'android')
  await page.goto(origin + '/#/live')
  await expect(page.locator('.live-channel').first()).toBeVisible()
  await page.evaluate(async () => {
    const input = Array.from({ length: 1200 }, (_, i) =>
      '高清频道' + i + '特别节目'.repeat(6) + ',https://media.example.org/' + i + '.mp4').join('\n')
    const list = await window.panda.live.change({ type: 'save', name: '频道', input })
    await window.panda.live.tune(list.active, list.channels[1150].id, 0)
  })
  await page.reload()
  const station = page.getByRole('button', { name: /^高清频道1150/ })
  await expect(station).toBeInViewport({ ratio: .95 })
  expect(await page.locator('.live-channel').count()).toBeLessThanOrEqual(160)
  expect(await station.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1)).toBe(true)
  await page.getByRole('button', { name: '搜索频道' }).tap()
  const channelSearch = await checkChannelSearch(page)
  await channelSearch.fill('高清频道1078')
  await expect(page.locator('.live-channel')).toHaveCount(1)
  await page.getByRole('button', { name: '退出搜索' }).tap()
  await expect(station).toBeInViewport({ ratio: .95 })
  await page.getByRole('button', { name: '选择直播源' }).tap()
  const selected = page.getByRole('menuitemradio', { name: '频道', exact: true })
  await expect(selected).toBeChecked()
  await expect(selected.locator('.menu__check')).toBeInViewport()
  await page.getByRole('menuitemradio', { name: '央视与卫视' }).tap()
  await expect(page.locator('.live-channel').first()).toHaveAccessibleName('CCTV-1 综合')
  await expect(page.locator('.live-video')).toHaveCount(0)
})

for (const platform of ['android', 'ipados'] as const) {
  test(platform + ' history sync prompts once, merges progress and stops on opt-out', async ({ page }) => {
    await page.setViewportSize(platform === 'android' ? { width: 320, height: 685 } : { width: 1024, height: 768 })
    const { files } = await mobileFixture(page, platform)
    const actions: string[] = []
    const row = { id: work, at: Date.now(), episode: 2, position: 15, duration: 60 }
    const id = 'cf2e011a-b8f5-4a78-838b-a58be414606d'
    const replies: unknown[] = []
    await page.route(origin + '/__panda/history-sync', async route => {
      const body = route.request().postDataJSON()
      actions.push(body.action)
      if (body.action === 'reply') replies.push(JSON.parse(body.data))
      if (body.action === 'read') return route.fulfill({ json: { data: JSON.stringify([row]) } })
      if (body.action === 'sync') {
        if (actions.filter(action => action === 'sync').length === 2) return route.fulfill({ status: 503 })
        await page.evaluate(id => window.__pandaHistory!(id), id)
        return route.fulfill({ json: { synced: 1, failed: 0 } })
      }
      return route.fulfill({ json: {} })
    })
    await page.goto(origin + '/#/me/history')
    const button = page.getByRole('button', { name: '同步', exact: true })
    await button.click()
    await expect(page.getByText('开启后，同一局域网内已启用的 Panda 客户端都能读取和合并你的观看记录', { exact: true })).toBeVisible()
    await page.locator('.dialog').getByText('取消').click()
    expect(actions).toEqual([])
    await button.click()
    await page.locator('.dialog').getByText('开启并同步').click()
    await expect.poll(() => replies.length).toBe(1)
    expect(JSON.parse(files.get(primary)!).history).toEqual([row])
    await button.click()
    await expect(page.getByText(extra.historyError)).toBeVisible()
    await button.click()
    await expect.poll(() => replies.length).toBe(2)
    expect(replies).toEqual([[row], [row]])
    await page.evaluate(() => { location.hash = '/settings' })
    const setting = page.getByRole('switch', { name: '局域网同步' })
    await expect(setting).toBeChecked()
    await setting.click()
    await expect(setting).not.toBeChecked()
    await expect.poll(() => actions.at(-1)).toBe('stop')
    expect(actions).toEqual(['start', 'sync', 'read', 'reply', 'sync', 'start', 'sync', 'read', 'reply', 'stop'])
    expect(JSON.parse(files.get(primary)!).settings.lanHistory).toBe(false)
  })
}

test('a delayed mute acknowledgement cannot discard a later mute after an intervening unmute', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  files.set(primary, JSON.stringify(initialUserState()))
  const first = gate()
  const second = gate()
  const writes: boolean[] = []
  await page.route(origin + '/__panda/storage/' + primary, async route => {
    if (route.request().method() === 'PUT') {
      const muted = route.request().postDataJSON().settings.muted
      if (muted !== (writes.at(-1) ?? false)) {
        writes.push(muted)
        if (writes.length === 1) await first.wait
        if (writes.length === 2) await second.wait
      }
    }
    await route.fallback()
  })
  await openInlinePlayer(page)
  const video = page.locator('.player__video')
  try {
    await page.keyboard.press('m')
    await expect.poll(() => writes.length).toBe(1)
    await page.keyboard.press('m')
    await expect(video).toHaveJSProperty('muted', false)
    // The unmute must enter the serialized write queue before the final toggle.
    await page.waitForTimeout(300)
    await page.keyboard.press('m')
    first.open()
    await expect.poll(() => writes.length).toBe(2)
    await expect(video).toHaveJSProperty('muted', true)
    await page.waitForTimeout(300)
  } finally {
    first.open()
    second.open()
  }
  await expect.poll(() => writes).toEqual([true, false, true])
  await expect.poll(() => page.evaluate(async () => (await window.panda.user.get()).settings.muted)).toBe(true)
  expect(JSON.parse(files.get(primary)!).settings.muted).toBe(true)
})

test('changing episodes while mute is saving keeps the next video silent from its first frame', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1)
  const held = gate()
  let pending = false
  await page.route('**/__panda/storage/user-state', async route => {
    const request = route.request()
    if (!pending && request.method() === 'PUT' && request.postDataJSON().settings.muted) {
      pending = true
      await held.wait
    }
    return route.fallback()
  })
  await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())
  await page.route(host.origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.pathname.endsWith('/1001')) return route.fulfill({ json: {
      id: '1001', title: '回归剧集', type: 'tv', year: '2023', episodes_count: 2,
    } })
    if (url.hostname === 'a.fixture.example.org') return route.fulfill({ json: { list: [{
      vod_id: '10', vod_name: '回归剧集', vod_year: '2023', type_name: '电视剧', vod_play_from: 'fixture',
      vod_play_url: '第1集$https://media.fixture.example.org/1.mp4#第2集$https://media.fixture.example.org/2.mp4',
    }] } })
    return route.fallback()
  })
  await openInlinePlayer(page, host.origin)
  const video = page.locator('.player__video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  await page.keyboard.press('m')
  await expect(video).toHaveJSProperty('muted', true)
  try {
    await expect.poll(() => pending).toBe(true)
    await video.evaluate(first => {
      document.addEventListener('loadeddata', event => {
        const next = event.target
        if (next instanceof HTMLVideoElement && next !== first && next.matches('.player__video')) {
          document.body.dataset.nextMuted = String(next.muted)
        }
      }, true)
    })
    await page.getByRole('link', { name: '第2集', exact: true }).tap()
    await expect(page.locator('body')).toHaveAttribute('data-next-muted', 'true', { timeout: 5500 })
    await expect(video).toHaveJSProperty('muted', true)
  } finally { held.open() }
  await page.evaluate(() => { location.hash = '#/settings' })
  await expect(video).toHaveCount(0)
  expect((await page.evaluate(() => window.panda.user.get())).settings.muted).toBe(true)
  expect(JSON.parse(files.get(primary)!).settings.muted).toBe(true)
})

test('settings and library ask again before clearing history changed over LAN', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const state = initialUserState()
  const original = { id: work, episode: 1, position: 10, duration: 30, at: 100 }
  const incoming = { ...original, id: 'db-1002', at: 200 }
  state.settings.lanHistory = true
  state.history = [original]
  files.set(primary, JSON.stringify(state))
  const history = () => JSON.parse(files.get(primary)!).history
  await page.route(origin + '/__panda/history-sync', route => route.fulfill({
    json: route.request().postDataJSON().action === 'read' ? { data: JSON.stringify([incoming]) } : {},
  }))
  const sync = () => page.evaluate(() => window.__pandaHistory!('cf2e011a-b8f5-4a78-838b-a58be414606d'))
  const dialog = page.getByRole('alertdialog')
  const confirm = dialog.getByRole('button', { name: t.action.clear, exact: true })
  const cancel = dialog.getByRole('button', { name: t.action.cancel })

  await openSettings(page)
  await page.getByRole('button', { name: t.settings.clearHistory }).tap()
  await expect(dialog).toContainText(fmt(extra.clearRecords, { n: 1 }))
  await sync()
  await confirm.tap()
  await expect(dialog).toHaveAccessibleName(extra.historyChanged)
  await expect(dialog).toContainText(fmt(extra.clearRecords, { n: 2 }))
  await expect(cancel).toBeFocused()
  await cancel.tap()
  await expect(dialog).toBeHidden()
  expect(history()).toEqual([incoming, original])

  await page.evaluate(() => { location.hash = '#/me/history' })
  await page.locator('.page__tools').getByRole('button', { name: t.action.clear }).tap()
  await expect(dialog).toHaveAccessibleName(t.me.clearHistoryTitle)
  incoming.position = 20
  await sync()
  await confirm.tap()
  await expect(dialog).toHaveAccessibleName(extra.historyChanged)
  expect(history()).toEqual([incoming, original])
  await confirm.tap()
  await expect(dialog).toBeHidden()
  await expect.poll(history).toEqual([])
})

test('leaving a paused video preserves newer progress received over LAN', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())
  sources.splice(1)
  const state = initialUserState()
  state.settings.lanHistory = true
  files.set(primary, JSON.stringify(state))
  const history = () => JSON.parse(files.get(primary)!).history
  const entry = { id: work, episode: 1, position: 17, duration: 30, at: 0 }
  await page.route(host.origin + '/__panda/history-sync', route => route.fulfill({
    json: route.request().postDataJSON().action === 'read' ? { data: JSON.stringify([entry]) } : {},
  }))

  await openInlinePlayer(page, host.origin)

  const video = page.locator('.player__video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.5)
  // Use the media pause event even if the inline controls have auto-hidden.
  await video.evaluate((v: HTMLVideoElement) => v.pause())
  await expect(video).toHaveJSProperty('paused', true)
  await expect(page.locator('.player')).toHaveAttribute('data-paused', '')
  await expect.poll(() => history().length).toBe(1)
  await expect.poll(() => page.evaluate(() => Date.now())).toBeGreaterThan(history()[0].at)
  entry.at = await page.evaluate(() => Date.now())
  await page.evaluate(() => window.__pandaHistory!('cf2e011a-b8f5-4a78-838b-a58be414606d'))
  expect(history()).toEqual([entry])
  await page.locator('.player__top button').first().click()
  await expect(page.locator('video')).toHaveCount(0)
  await page.evaluate(() => window.panda.user.dispatch({ type: 'search:clear' }))
  expect(history()).toEqual([entry])
})

function gate() {
  let open!: () => void
  const wait = new Promise<void>(resolve => { open = resolve })
  return { open, wait }
}

async function touchSwipe(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, release: 'still' | 'moving' = 'still') {
  const session = await page.context().newCDPSession(page)
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
    for (let step = 1; step <= 12; step++) {
      await page.waitForTimeout(16)
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{
        x: from.x + (to.x - from.x) * step / 12,
        y: from.y + (to.y - from.y) * step / 12,
      }] })
    }
    if (release === 'still') await page.waitForTimeout(250)
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally {
    await session.detach()
  }
}

async function videoHost(content: Buffer | ((url: URL) => Buffer) = castVideo, beforeResponse?: (url: URL) => Promise<boolean>,
  disconnect?: { afterBytes: number; when: Promise<void>; matches: (url: URL) => boolean }, chunkSize?: number) {
  const server = createServer(async (request, response) => {
    // Match the native shells' per-request connection lifecycle.
    const headers = { Connection: 'close', 'Access-Control-Allow-Origin': '*' }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, { ...headers, 'Access-Control-Allow-Headers': 'Range' }).end()
      return
    }
    const url = new URL(request.url!, 'http://127.0.0.1')
    if (beforeResponse && !await beforeResponse(url)) {
      response.writeHead(503, headers).end()
      return
    }
    const media = typeof content === 'function' ? content(url) : content
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')
    const start = range ? Number(range[1]) : 0
    const end = range?.[2] ? Math.min(Number(range[2]), media.length - 1) : media.length - 1
    response.writeHead(range ? 206 : 200, {
      ...headers, 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${media.length}` } : {}),
    })
    if (disconnect && end >= disconnect.afterBytes && disconnect.matches(url)) {
      if (start < disconnect.afterBytes) response.write(media.subarray(start, disconnect.afterBytes))
      await disconnect.when
      response.destroy()
    } else if (chunkSize) {
      for (let pos = start; pos <= end && !response.destroyed; pos += chunkSize) {
        response.write(media.subarray(pos, Math.min(end + 1, pos + chunkSize)))
        await new Promise(resolve => setTimeout(resolve, 42))
      }
      response.end()
    } else response.end(media.subarray(start, end + 1))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Video fixture did not bind TCP')
  return { origin: `http://127.0.0.1:${address.port}`, close: () => { server.close(); server.closeAllConnections() } }
}

async function openInlinePlayer(page: Page, base = origin) {
  await page.goto(`${base}/#/detail/${work}`)
  await expect(page.locator('.player__video')).toBeAttached({ timeout: 15_000 })
}

async function revealInlineControls(page: Page) {
  // On a slow first paint the controls can hide before the first tap lands.
  // Wake them from a known state, as a viewer returning to the video would.
  const controls = page.locator('.player__bottom')
  await expect(controls).toHaveAttribute('inert', '')
  await page.locator('.player__video').tap({ position: { x: 66, y: 90 } })
  await expect(controls).toHaveCSS('opacity', '1')
  return controls
}

async function pauseInlineAfterStartup(page: Page) {
  const controls = await revealInlineControls(page)
  await controls.locator('.player__play').tap()
  await expect(page.locator('.player__video')).toHaveJSProperty('paused', true)
}

async function expectTimelineAt(page: Page, fraction: number) {
  await expect.poll(() => page.locator('.seek').evaluate((bar, fraction) => {
    const track = bar.querySelector('.seek__track')!.getBoundingClientRect()
    const fill = bar.querySelector('.seek__played')!.getBoundingClientRect()
    const thumb = bar.querySelector('.seek__thumb')!.getBoundingClientRect()
    const target = track.left + track.width * fraction
    return Math.max(Math.abs(fill.right - target), Math.abs(thumb.left + thumb.width / 2 - target))
  }, fraction)).toBeLessThan(2)
}

async function useLegacyBundle(page: Page, base: string) {
  const html = readFileSync(join(mobileBundle, 'index.html'), 'utf8')
    .replaceAll('type="module"', 'type="text/plain"').replaceAll('<script nomodule', '<script')
  await page.route(base + '/', route => route.fulfill({ contentType: 'text/html', body: html }))
  await page.addInitScript(() => {
    for (const key of ['PointerEvent', 'WeakRef', 'ResizeObserver', 'AbortController', 'AbortSignal']) Reflect.deleteProperty(window, key)
    if (typeof Request === 'function') Reflect.deleteProperty(Request.prototype, 'signal')
    Reflect.deleteProperty(Node.prototype, 'getRootNode')
  })
}

test('legacy Android WebView bundle opens the tablet player, seeks and switches lines', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android WebView runtime')
  const host = await videoHost(readFileSync(join('e2e', 'fixtures', 'alignment.mp4')))
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, 'android', host.origin)
  sources.splice(1, 1)
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  await page.setViewportSize({ width: 800, height: 1280 })
  // Load the packaged nomodule entry and exercise the missing APIs on WebView 52.
  await useLegacyBundle(page, host.origin)


  await openInlinePlayer(page, host.origin)

  const video = page.locator('.player__video')
  const position = () => video.evaluate((v: HTMLVideoElement) => v.currentTime)
  await expect.poll(position).toBeGreaterThan(0.5)
  await page.locator('.player__play').tap()
  await expect(video).toHaveJSProperty('paused', true)
  await page.locator('.seek').tap()
  await expect.poll(position).toBeCloseTo(15, 0)
  await expect(video).toHaveJSProperty('seeking', false)
  await expectTimelineAt(page, 0.5)

  const current = () => page.evaluate(async id => (await window.panda.data.sources(id, 1)).current, work)
  const target = await current() === 'a' ? 'c' : 'a'
  await page.getByRole('combobox', { name: extra.line, exact: true }).selectOption({ label: target })
  await expect.poll(current).toBe(target)
  await expect.poll(position).toBeCloseTo(15, 0)
  await expect(video).toHaveJSProperty('paused', true)
  await expectTimelineAt(page, 0.5)
  await page.locator('.player__bigplay').tap()
  await expect.poll(position).toBeGreaterThan(15.5)
})

test('a fast Android seek lets the first tap cancel the next episode', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android WebView touch input')
  await page.setViewportSize({ width: 320, height: 568 })
  const host = await videoHost()
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, 'android', host.origin)
  sources.splice(1)
  await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())
  await page.route(host.origin + '/__panda/fetch', route => {
    const upstream = new URL(route.request().postDataJSON().url)
    if (/\/(tv|movie)\/1001$/.test(upstream.pathname)) {
      return route.fulfill({ json: { id: '1001', title: '回归影片', type: 'tv', episodes_count: 2, year: '2023' } })
    }
    if (upstream.hostname !== 'a.fixture.example.org') return route.fallback()
    return route.fulfill({ json: { list: [{
      vod_id: '10', vod_name: '回归影片', type_name: '国产剧', vod_year: '2023', vod_play_from: 'fixture',
      vod_play_url: '第1集$https://media.fixture.example.org/1.mp4#第2集$https://media.fixture.example.org/2.mp4',
    }] } })
  })
  await openInlinePlayer(page, host.origin)
  await pauseInlineAfterStartup(page)
  const bar = (await page.locator('.seek').boundingBox())!
  const point = (fraction: number) => ({ x: bar.x + fraction * bar.width, y: bar.y + bar.height / 2 })
  await touchSwipe(page, point(.35), point(26 / 30), 'moving')
  const countdown = page.locator('.upnext')
  await expect(countdown).toHaveCSS('opacity', '1')
  await countdown.getByRole('button', { name: t.action.cancel }).tap()
  await expect(countdown).toBeHidden()
  await expect(page.locator('.player__ep')).toHaveText('第1集')
})

test('idle mobile playback stops updating the timeline and catches up on tap', async ({ page, browserName }) => {
  const host = await videoHost(readFileSync(join('e2e', 'fixtures', 'alignment.mp4')))
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, browserName === 'chromium' ? 'android' : 'ios', host.origin)
  sources.splice(1)
  await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())

  await openInlinePlayer(page, host.origin)

  const video = page.locator('.player__video')
  const position = () => video.evaluate((v: HTMLVideoElement) => v.currentTime)
  const bar = page.locator('.seek')
  await expect.poll(position, { timeout: 12_000 }).toBeGreaterThan(0.5)
  await expect(page.locator('.player')).toHaveAttribute('data-idle', '')
  // This fixture has no comments. Keep the user's preference on without running the engine.
  await expect(page.locator('.player__danmu')).toHaveAttribute('data-enabled', '')
  await expect(page.locator('.player__danmu-stage')).toHaveCount(0)
  const before = await position()
  const timeline = () => bar.evaluate(el => [el.getAttribute('aria-valuenow'), el.querySelector('.seek__played')!.getAttribute('style')])
  const hidden = await timeline()
  await expect.poll(position).toBeGreaterThan(before + 1.2)
  expect(await timeline()).toEqual(hidden)
  await video.tap()
  await expect.poll(async () => Math.abs(Number(await bar.getAttribute('aria-valuenow')) - await position())).toBeLessThan(1.5)
  await page.locator('.player__play').tap()
  await expect(video).toHaveJSProperty('paused', true)
  const box = (await bar.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2)
  await expectTimelineAt(page, 0.75)
  await page.mouse.up()
  await expect.poll(position).toBeCloseTo(22.5, 0)
  await expectTimelineAt(page, 0.75)
})

for (const pause of [false, true]) test(`mobile startup preserves a user seek before its first frame (${pause ? 'paused' : 'playing'})`, async ({ page, browserName }, info) => {
  const host = await videoHost(readFileSync(join('e2e', 'fixtures', 'alignment.mp4')))
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1)
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  const user = initialUserState()
  user.settings.skipIntro = false
  user.settings.muted = true
  user.history = [{ id: work, episode: 1, position: 5, duration: 30, at: Date.now() }]
  files.set(primary, JSON.stringify(user))
  // Send input through the player's real keyboard handler while its initial seek is pending.
  await page.addInitScript(({ pause }) => {
    const probe = window as typeof window & {
      pandaStartupSeek?: { before: number; target: number; paused?: boolean }
      pandaStartupEvents?: { type: string; time: number; seeking: boolean; paused: boolean; readyState: number }[]
    }
    probe.pandaStartupEvents = []
    for (const type of ['loadedmetadata', 'loadeddata', 'seeking', 'seeked', 'canplay', 'play', 'playing', 'pause', 'timeupdate']) {
      document.addEventListener(type, event => {
        const video = event.target as HTMLVideoElement
        if (video.classList?.contains('player__video')) probe.pandaStartupEvents!.push({
          type, time: video.currentTime, seeking: video.seeking, paused: video.paused, readyState: video.readyState,
        })
      }, true)
    }
    document.addEventListener('seeking', event => {
      const video = event.target as HTMLVideoElement
      if (!video.classList?.contains('player__video') || probe.pandaStartupSeek) return
      const before = video.currentTime
      probe.pandaStartupSeek = { before, target: Math.min(before + 10, video.duration) }
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      if (pause) {
        probe.pandaStartupSeek.paused = true
        if (!video.paused) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }))
      }
    }, true)
  }, { pause })
  await page.goto(`${host.origin}/#/detail/${work}`)
  const video = page.locator('.player__video')
  await expect(video).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => page.evaluate(async () => (await window.panda.sources.metrics()).events.some(event =>
    event.stage === 'startup' && event.outcome === 'ready')), { timeout: 12000 }).toBe(true).catch(async error => {
    await info.attach('startup-state', { contentType: 'application/json', body: JSON.stringify(await page.evaluate(() => ({
      seek: (window as typeof window & { pandaStartupSeek?: unknown }).pandaStartupSeek,
      events: (window as typeof window & { pandaStartupEvents?: unknown }).pandaStartupEvents,
    }))) })
    throw error
  })
  const target = await page.evaluate(() => (window as typeof window & { pandaStartupSeek?: { target: number } }).pandaStartupSeek?.target)
  expect(target).toBeGreaterThanOrEqual(10)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(target! - 0.5)
  await expect(video).toHaveJSProperty('paused', pause)
  if (pause) expect(await video.evaluate((v: HTMLVideoElement, target) => Math.abs(v.currentTime - target), target!)).toBeLessThan(0.5)
  await expect(page.locator('.player')).not.toHaveAttribute('data-error', '')
})

test('mobile playback keeps a valid catalogue record when another detail fails', async ({ page, browserName }) => {
  await mobileFixture(page, 'android')
  let detailFailures = 0
  await page.route(`${origin}/__panda/fetch`, async route => {
    const upstream = new URL((route.request().postDataJSON() as { url: string }).url)
    if (upstream.hostname !== 'partial.fixture.example.org') return route.fallback()
    if (upstream.searchParams.has('ids')) { detailFailures++; return route.fulfill({ status: 503 }) }
    return route.fulfill({ json: { list: [
      { vod_id: 'good', vod_name: '回归影片', vod_year: '2023', type_name: '电影',
        vod_play_from: 'main', vod_play_url: '正片$https://media.fixture.example.org/a.mp4' },
      { vod_id: 'needs-detail', vod_name: '回归影片', vod_year: '2023', type_name: '电影' },
    ] } })
  })
  await page.goto(`${origin}/#/settings`)
  await expect(page.locator('.app')).toBeVisible()
  const result = await page.evaluate(async id => {
    const { routes: [route] } = await window.panda.routes.add!('partial', JSON.stringify({ sites: [
      { key: 'partial', type: 4, api: 'https://partial.fixture.example.org/vod' },
    ] }))
    await window.panda.routes.setEnabled(route!.id, true)
    await window.panda.routes.setEnabled(null, false)
    const playback = await window.panda.data.playback(id, 1)
    return { playback, health: await window.panda.sources.health(id) }
  }, work)
  expect(result.playback.format).toBe('mp4')
  expect(detailFailures).toBe(1)
  expect(result.health.globals.find(row => row.sourceKey === result.playback.sourceKey))
    .toMatchObject({ cooled: false, success: 1, failure: { catalogue: 0 } })
})

test('mobile home defers playback and spider capabilities until a work is opened', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const manifest = JSON.parse(readFileSync(join(mobileBundle, 'bundle-manifest.json'), 'utf8')) as Record<string, { file: string }>
  const requests: string[] = []
  page.on('request', request => { requests.push(new URL(request.url()).pathname.substring(1)) })
  await page.goto(origin)
  await expect(page.locator('.app')).toBeVisible()
  const deferred = Object.entries(manifest).filter(([key]) => /(?:playback\.ts|js-spider|tvbox-page\.ts)/.test(key)).map(([, chunk]) => chunk.file)
  expect(deferred.length).toBeGreaterThanOrEqual(3)
  expect(requests.filter(path => deferred.includes(path))).toEqual([])
  await page.goto(`${origin}/#/detail/${work}`)
  await expect(page.locator('.player__video')).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => requests.some(path => path === Object.entries(manifest).find(([key]) => /(?:^|\/)playback\.ts$/.test(key))![1].file)).toBe(true)
})

test('mobile health and verified offsets survive reload and an explicit retry can bypass cooldown', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await openSettings(page)
  const first = await page.evaluate(async workId => {
    const input = { workId, episode: 1, position: 10, capability: 'frames' as const, elapsedMs: 20,
      from: { sourceKey: 'a', duration: 1200, durationSource: 'hls-extinf' as const },
      to: { sourceKey: 'b', duration: 1200, durationSource: 'hls-extinf' as const, fingerprint: 'same-cut' },
      samples: [{ offsetSeconds: 0, valid: true, similarity: 1 }] }
    const verdict = await window.panda.data.align(input)
    await window.panda.sources.observe('a', 30, 5)
    await window.panda.data.align({ ...input, to: { ...input.to, sourceKey: 'c', duration: 2400 } })
    dispatchEvent(new Event('pagehide'))
    return verdict.verified
  }, work)
  expect(first).toBe(true)
  await expect.poll(() => files.has('source-health-v1') && files.has('align-offsets-v1')).toBe(true)
  await page.reload()
  await expect(page.locator('.app')).toBeVisible()
  const restored = await page.evaluate(async workId => ({
    verdict: await window.panda.data.align({ workId, episode: 1, position: 10, capability: 'no-frames', elapsedMs: 0,
      from: { sourceKey: 'a', duration: 1200, durationSource: 'hls-extinf' },
      to: { sourceKey: 'b', duration: 1200, durationSource: 'hls-extinf', fingerprint: 'same-cut' } }),
    health: await window.panda.sources.health(workId),
    manual: (await window.panda.data.playbackFrom(workId, 1, 'c')).sourceKey,
  }), work)
  expect(restored.verdict).toMatchObject({ layer: 'offset-cache', offsetSeconds: 0, verified: true })
  expect(restored.health.globals.find(row => row.sourceKey === 'a')).toMatchObject({ playSeconds: 30, stallSeconds: 5 })
  expect(restored.health.globals.find(row => row.sourceKey === 'c')).toMatchObject({ cooled: true, lastFailureKind: 'alignment' })
  expect(restored.manual).toBe('c')
})

test('mobile counts only final alignment failures and still cools incompatible manual choices', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await openSettings(page)
  const health = await page.evaluate(async workId => {
    const input = {
      workId, episode: 1, position: 12, capability: 'frames' as const, elapsedMs: 30,
      from: { sourceKey: 'a', duration: 1200, durationSource: 'media-element' as const },
      samples: [{ offsetSeconds: 0, valid: true, similarity: 0 }],
    }
    await window.panda.data.align({ ...input, to: { sourceKey: 'b', durationSource: 'missing' } }, 'probe')
    const interim = await window.panda.sources.health(workId)
    await window.panda.data.align({ ...input, to: { sourceKey: 'b', duration: 1200, durationSource: 'media-element' } })
    await window.panda.data.align({ ...input, to: { sourceKey: 'c', duration: 2400, durationSource: 'media-element' } }, 'manual')
    return { interim, final: await window.panda.sources.health(workId) }
  }, work)
  expect(health.interim.globals.some(row => row.failure.alignment)).toBe(false)
  for (const key of ['b', 'c']) {
    expect(health.final.globals.find(row => row.sourceKey === key)).toMatchObject({ cooled: true, failure: { alignment: 1 } })
  }
})

test('mobile frame alignment allows bounded metadata preparation beyond the sampling budget', async ({ page, browserName }) => {
  let delayed = false, switching = false
  const host = await videoHost(readFileSync(join('e2e', 'fixtures', 'alignment.mp4')), async url => {
    const encoded = url.searchParams.get('u')
    const upstream = encoded ? Buffer.from(encoded, 'base64url').toString() : ''
    if (upstream.endsWith('/c.mp4')) {
      if (!switching) return false
      if (!delayed) { delayed = true; await new Promise(resolve => setTimeout(resolve, 1600)) }
    }
    return true
  })
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1, 1)
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  // Warm the production playback cache so this scenario isolates candidate frame preparation.
  await page.goto(`${host.origin}/#/settings`)
  await expect(page.locator('.app')).toBeVisible()
  // Only the two MP4 catalogues participate in this timing check.
  await page.evaluate(() => window.panda.drpy.setEnabled(false))
  await page.evaluate(id => window.panda.data.playback(id, 1), work)

  await openInlinePlayer(page, host.origin)

  const video = page.locator('.player__video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15000 }).toBeGreaterThanOrEqual(2)
  if (await video.evaluate((v: HTMLVideoElement) => v.paused)) await page.locator('.player__bigplay').tap()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime > 0.5 && !v.paused)).toBe(true)
  await revealInlineControls(page)
  switching = true
  await page.locator('.player__play').tap()
  await expect(video).toHaveJSProperty('paused', true)
  // Freeze the reference clock and wait for its decoded seek frame before comparing candidates.
  await video.evaluate(async (v: HTMLVideoElement) => {
    const seeked = new Promise<void>(resolve => v.addEventListener('seeked', () => resolve(), { once: true }))
    const decoded = typeof v.requestVideoFrameCallback === 'function'
      ? new Promise<void>(resolve => v.requestVideoFrameCallback(() => resolve())) : Promise.resolve()
    v.currentTime = 8
    await Promise.all([seeked, decoded])
  })
  await expect(video).toHaveJSProperty('seeking', false)
  await page.getByRole('button', { name: extra.line, exact: true }).tap()
  await page.getByRole('menuitemradio', { name: 'c', exact: true }).tap()
  await expect.poll(() => page.evaluate(async id => (await window.panda.data.sources(id, 1)).current, work), { timeout: 12000 }).toBe('c')
  await expect.poll(() => page.evaluate(async () => (await window.panda.sources.metrics()).events.some(event =>
    event.stage === 'switch' && event.outcome === 'ready' && event.sourceKey === 'c')), { timeout: 15000 }).toBe(true)
  await expect(video).toHaveJSProperty('paused', true)
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(7)
  expect(delayed).toBe(true)
  const events = await page.evaluate(async () => (await window.panda.sources.metrics()).events)
  expect(events.some(event => event.stage === 'alignment-prepare' && event.outcome === 'ready' && event.elapsedMs > 1200)).toBe(true)
  expect(events.some(event => event.stage === 'alignment' && event.outcome === 'ready' && event.elapsedMs <= 1200)).toBe(true)
  expect(events.filter(event => event.outcome === 'rejected')).toEqual([])
})

async function pausedMp4Switch(page: Page, browserName: string, replacement: string, position: number) {
  const original = readFileSync(join('e2e', 'fixtures', 'alignment.mp4'))
  const target = readFileSync(join('.tmp', 'quality-fixtures', 'media', '480', replacement))
  const isReplacement = (url: URL) => Buffer.from(url.searchParams.get('u')!, 'base64url').toString().endsWith('/c.mp4')
  let switching = false
  const host = await videoHost(url => isReplacement(url) ? target : original, async url => switching || !isReplacement(url))
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1, 1)
  await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())
  await openInlinePlayer(page, host.origin)
  const video = page.locator('.player__video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 12000 }).toBeGreaterThan(0.5)
  await pauseInlineAfterStartup(page)
  await video.evaluate((v: HTMLVideoElement, time) => { v.currentTime = time }, position)
  await expect(video).toHaveJSProperty('seeking', false)
  const switchLine = async () => {
    switching = true
    await page.getByRole('button', { name: extra.line, exact: true }).tap()
    await page.getByRole('menuitemradio', { name: 'c', exact: true }).tap()
  }
  return { video, switchLine }
}

test('mobile resamples a replacement MP4 when a cached zero offset fails the frame check', async ({ page, browserName }) => {
  const { video, switchLine } = await pausedMp4Switch(page, browserName, 'alignment-prefixed.mp4', 2)
  // The previous 34-second cut had extra material at the end. Its replacement starts with it.
  const previous = await page.evaluate(workId => window.panda.data.align({
    workId, episode: 1, position: 2, capability: 'frames', elapsedMs: 20,
    from: { sourceKey: 'a', duration: 30, durationSource: 'media-element' },
    to: { sourceKey: 'c', duration: 34, durationSource: 'media-element' },
    samples: [{ offsetSeconds: 0, valid: true, similarity: 1 }],
  }), work)
  expect(previous.verified).toBe(true)
  await switchLine()
  await expect.poll(() => page.evaluate(async () => (await window.panda.sources.metrics()).events
    .find(event => event.stage === 'alignment' && event.sourceKey === 'c' && event.offsetSeconds !== undefined)?.offsetSeconds)).toBe(4)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(6, 1)
  await expect(video).toHaveJSProperty('paused', true)
})

test('a matching introduction cannot switch a short episode to a full length MP4', async ({ page, browserName }) => {
  // Both clips start with the same test pattern. Their durations are only
  // known after decoding, since the MP4 probes inspect just the file header.
  const { video, switchLine } = await pausedMp4Switch(page, browserName, 'playback.mp4', 11.75)
  const before = await video.evaluate((v: HTMLVideoElement) => v.currentSrc)
  await switchLine()
  await expect.poll(() => page.evaluate(async () => (await window.panda.sources.metrics()).events
    .find(event => event.stage === 'alignment' && event.sourceKey === 'c' && event.reason === 'duration-suspect')?.outcome)).toBe('rejected')
  await expect(video).toHaveJSProperty('currentSrc', before)
  await expect(video).toHaveJSProperty('paused', true)
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(11.75, 1)
  expect(await page.evaluate(async id => (await window.panda.data.sources(id, 1)).current, work)).toBe('a')
  const health = await page.evaluate(id => window.panda.sources.health(id), work)
  expect(health.globals.find(row => row.sourceKey === 'c')?.failure.alignment).toBe(1)
})

test.afterEach(async ({ page, browserName }, info) => {
  if (info.status === 'skipped') return
  const metrics = await page.evaluate(async () => {
    if (!window.panda?.sources?.metrics) return undefined
    return { context: { platform: window.panda.app.platform, device: navigator.userAgent, network: 'offline-fixture', mode: 'fixture' },
      events: (await window.panda.sources.metrics()).events }
  }).catch(() => undefined)
  let success = false
  try {
    await recordPerformance(page, info)
    success = info.status === info.expectedStatus
  } finally {
    const body = metrics && JSON.stringify({ ...metrics, test: {
      title: info.title, project: info.project.name, repeat: info.repeatEachIndex, retry: info.retry, status: success ? 'passed' : 'failed',
    } }, null, 2)
    if (body) await info.attach('playback-metrics', { body, contentType: 'application/json' })
    if (!success || process.env.CI || process.env.PANDA_KEEP_TEST_ARTIFACTS === '1') {
      const name = info.title.replace(/[^a-z0-9]/gi, '-').slice(0, 100)
      const run = createTempRun('playback-samples', `${browserName}-${name}`)
      try {
        if (body) writeFileSync(join(run.path, 'playback-metrics.json'), body)
        if (!success) {
          await page.screenshot({ path: join(run.path, 'failure.png'), timeout: 3000 }).catch(() => {})
          await info.attach('fixture-evidence', { body: run.path, contentType: 'text/plain' })
        }
      } finally {
        run.finalize({ success })
      }
    }
  }
})

test('mobile details auto-start inline playback and can resume a paused clip near its end', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1)
  const user = initialUserState()
  user.settings.muted = true
  files.set(primary, JSON.stringify(user))
  let mediaRequests = 0
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => { mediaRequests++; return route.continue() })
  const nativeRequests: string[] = []
  await page.route(`${host.origin}/__panda/native/*`, route => {
    nativeRequests.push(new URL(route.request().url()).pathname)
    return route.fulfill({ status: 204 })
  })
  await page.goto(`${host.origin}/#/search?q=${encodeURIComponent('回归影片')}`)
  await page.locator('.feature__actions').getByRole('link', { name: '详情', exact: true }).tap()
  await expect(page.getByRole('heading', { name: '回归影片', level: 1 }).first()).toBeVisible()
  await expect(page.locator('.mobile-watch__preview')).toHaveCount(0)
  await expect(page.locator('.mobile-watch')).not.toHaveAttribute('data-fullscreen', '')
  const video = page.locator('.player__video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
  await expect(page.locator('.player__top').getByText('预缓冲', { exact: true })).toHaveCount(0)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) =>
    v.currentTime > 0.5 && !v.paused && v.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA,
  ), { timeout: 15_000 }).toBe(true)
  expect(mediaRequests).toBeGreaterThan(0)
  expect(nativeRequests).not.toContain('/__panda/native/fullscreen')

  await page.locator('.player__play').tap()
  await expect(video).toHaveJSProperty('paused', true)
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 24 })
  await expect(video).toHaveJSProperty('seeking', false)
  await expect(video).toHaveJSProperty('paused', true)
  await page.locator('.player__bigplay').tap()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 18000 }).toBeGreaterThan(24.5)

  // The search result should offer the progress just saved by the inline player.
  expect(await page.evaluate(() => window.__pandaHandleBack?.())).toBe('back')
  const resume = page.locator('.feature__actions').getByRole('link', { name: t.action.resume, exact: true })
  await expect(resume).toHaveText(extra.resumeShort)
  await resume.tap()
  await expect(page.locator('.mobile-watch')).toHaveAttribute('data-fullscreen', '')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime >= 24), { timeout: 15_000 }).toBe(true)
})

test('a film just past the completion threshold stays finished when returning to history', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1)
  const user = initialUserState()
  user.settings.muted = true
  user.history = [{ id: work, episode: 1, position: 1, duration: 30, at: Date.now() - 5000 }]
  files.set(primary, JSON.stringify(user))
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  await page.goto(host.origin + '/#/me/history')
  const card = page.locator(`.card[data-id="${work}"]`)
  await card.locator('.card__link').tap()
  const video = page.locator('.player__video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15_000 }).toBeGreaterThan(1.5)
  await pauseInlineAfterStartup(page)
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 28.7 })
  await expect(video).toHaveJSProperty('seeking', false)
  await page.goBack()
  await expect(card.locator('.card__sub')).toHaveText(t.status.finished)
  await page.reload()
  await expect(card.locator('.card__sub')).toHaveText(t.status.finished)
})

test('mobile continue-watching cards open inline and auto-play without fullscreen', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1)
  const user = initialUserState()
  user.settings.muted = true
  user.history = [{ id: work, episode: 1, position: 6, duration: 30, at: Date.now() }]
  files.set(primary, JSON.stringify(user))
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  const nativeRequests: string[] = []
  await page.route(`${host.origin}/__panda/native/*`, route => {
    nativeRequests.push(new URL(route.request().url()).pathname)
    return route.fulfill({ status: 204 })
  })

  await page.goto(`${host.origin}/#/me/history`)
  const card = page.locator(`[data-id="${work}"] .card__link`)
  await expect(card).toBeVisible()
  await expect(card).toHaveAttribute('href', `#/detail/${work}`)
  await card.tap()

  await expect(page.locator('.mobile-watch')).toBeVisible()
  await expect(page.locator('.mobile-watch')).not.toHaveAttribute('data-fullscreen', '')
  await expect(page.locator('.mobile-watch__preview')).toHaveCount(0)
  expect(await page.evaluate(() => location.hash)).toBe(`#/detail/${work}`)
  const video = page.locator('.player__video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15_000 }).toBeGreaterThan(5.5)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused)).toBe(true)
  expect(nativeRequests).not.toContain('/__panda/native/fullscreen')
})

test('mobile loading stays animated while the player waits for media', async ({ page, browserName }) => {
  const { sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  sources.splice(1)
  const held = gate()
  await page.route(`${origin}/__panda/seg/test-token?*`, async route => {
    await held.wait
    return route.fulfill({ body: castVideo, contentType: 'video/mp4' })
  })
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openInlinePlayer(page)
    const spinner = page.locator('.player:has(video) .player__center .spinner')
    await expect(spinner).toBeVisible()
    await expect(spinner).toHaveCSS('animation-iteration-count', 'infinite')
    const initial = await spinner.evaluate(el => getComputedStyle(el).transform)
    await expect.poll(() => spinner.evaluate(el => getComputedStyle(el).transform)).not.toBe(initial)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(spinner).toHaveCSS('transform', 'none')
    await expect(spinner).toHaveCSS('animation-iteration-count', 'infinite')
    await expect.poll(() => spinner.evaluate(el => Number(getComputedStyle(el).opacity))).toBeLessThan(0.95)
  } finally { held.open() }
})

test('tablet fullscreen episode drawer fades in with its scrim without moving the video or episode grid', async ({ page, browserName }) => {
  test.setTimeout(45_000)
  await page.setViewportSize({ width: 1024, height: 768 })
  const host = await videoHost(readFileSync(join('e2e', 'fixtures', 'alignment.mp4')))
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ipados' : 'android', host.origin)
  sources.splice(1)
  const user = initialUserState()
  user.settings.muted = true
  user.settings.fullscreenClock = 'always'
  user.history = [{ id: work, episode: 348, position: 2, duration: 30, at: Date.now() }]
  files.set(primary, JSON.stringify(user))
  const seasons = [350, 124].map((count, index) => ({
    vod_id: index + 1, vod_douban_id: '1001', vod_name: '回归剧集第' + (index + 1) + '季', type_name: '国产剧',
    vod_year: '2023', vod_remarks: '全' + count + '集', vod_play_from: 'fixture',
    vod_play_url: Array.from({ length: count }, (_, order) =>
      '第' + (order + 1) + '集$https://media.fixture.example.org/' + (index + 1) + '/' + (order + 1) + '.mp4').join('#'),
  }))
  const media: string[] = []
  await page.route(host.origin + '/__panda/seg/test-token?*', route => {
    const params = new URL(route.request().url()).searchParams
    media.push(Buffer.from(params.get('u')!, 'base64url').toString())
    return route.continue()
  })
  await page.route(host.origin + '/__panda/fetch', route => {
    const upstream = new URL(route.request().postDataJSON().url)
    if (upstream.pathname.endsWith('/1001')) return route.fulfill({ json: {
      id: '1001', title: '回归剧集', type: 'tv', year: '2023',
    } })
    if (upstream.hostname !== 'a.fixture.example.org') return route.fallback()
    return route.fulfill({ json: { pagecount: 2, list: [seasons[upstream.searchParams.get('pg') === '2' ? 0 : 1]] } })
  })
  await openInlinePlayer(page, host.origin)
  await expect(page.locator('.watch-eps__count')).toHaveText('共474集')
  const video = page.locator('.player__video')
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) =>
    !node.paused && !node.seeking && node.videoWidth > 0 && node.currentTime > 2.1)).toBe(true)
  const notice = page.locator('.player__source-notice-pill')
  const track = page.locator('.player__source-notice-track')
  await expect(notice).toHaveText(extra.compactSourceAdNotice)
  await expect(notice).toHaveCSS('font-size', '18px')
  // Inline playback shares the notice band with the controls until they fade.
  await expect(notice).toBeVisible({ timeout: 15_000 })
  await expect(track).toHaveCSS('animation-play-state', 'running')
  await expect(notice).toBeInViewport({ ratio: 0.5 })
  await pauseInlineAfterStartup(page)
  await page.locator('.player__fullscreen').tap()
  await expect(page.locator('.mobile-watch')).toHaveAttribute('data-fullscreen-view', '')
  await expect(notice).toHaveCSS('font-size', '20px')
  await expect(track).toHaveCSS('animation-play-state', 'paused')
  const drawer = page.locator('.player__panel')
  const button = page.locator('.player__episodes')
  for (const reduced of [false, true]) {
    if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' })
    const samples = await page.evaluateHandle(() => {
      const video = document.querySelector('video')!
      const player = document.querySelector('.player')!
      const rect = () => {
        const bounds = video.getBoundingClientRect()
        return [bounds.x, bounds.y, bounds.width, bounds.height].join(',')
      }
      const initial = rect()
      const frames: { delta: number; shift: number; selected: number; still: boolean }[] = []
      let frame = 0
      const record = () => {
        const panel = player.querySelector('.player__panel')
        const scrim = player.querySelector('.player__panel-scrim')
        const current = panel?.querySelector('[data-current]')
        if (panel && scrim && current) {
          const box = panel.getBoundingClientRect()
          frames.push({
            delta: Math.abs(Number(getComputedStyle(panel).opacity) - Number(getComputedStyle(scrim).opacity)),
            shift: box.right - player.getBoundingClientRect().right,
            selected: current.getBoundingClientRect().top - box.top,
            still: video.isConnected && video.paused && rect() === initial && player.scrollLeft === 0 && player.scrollWidth === player.clientWidth,
          })
        }
        frame = requestAnimationFrame(record)
      }
      record()
      return () => { cancelAnimationFrame(frame); return frames }
    })
    await button.tap()
    await expect(drawer.locator('[data-current]')).toHaveText('348')
    await expect(drawer).toHaveCSS('opacity', '1')
    const motion = await page.locator('.player__panel, .player__panel-scrim').evaluateAll(nodes => nodes.map(node => {
      const style = getComputedStyle(node)
      return style.animationName !== 'none' || style.transitionDuration.split(',').some(time => parseFloat(time) > 0.01)
    }))
    expect(motion).toEqual([!reduced, !reduced])
    await expect(drawer.locator('[data-current]')).toBeInViewport({ ratio: 0.99 })
    const frames = await samples.evaluate(finish => finish())
    await samples.dispose()
    expect(frames.length).toBeGreaterThan(0)
    expect(frames.every(frame => frame.still && frame.delta < 0.1)).toBe(true)
    expect(frames.every(frame => Math.abs(frame.selected - frames[0]!.selected) < 1)).toBe(true)
    expect(frames.every((frame, index) => frame.shift >= -1 && frame.shift <= (reduced ? 1 : 21) &&
      (!index || frame.shift <= frames[index - 1]!.shift + 1))).toBe(true)
    if (!reduced) {
      await page.locator('.player__panel-scrim').tap({ position: { x: 40, y: 140 } })
      await expect(drawer).toBeHidden()
      await expect(video).toHaveJSProperty('paused', true)
    }
  }
  await drawer.getByRole('tab', { name: '351-400' }).tap()
  await drawer.getByRole('link', { name: '第351集', exact: true }).tap()
  await expect(drawer).toBeHidden()
  await expect(page.locator('.player__ep')).toHaveText('第351集')
  await expect.poll(() => media).toContain('https://media.fixture.example.org/2/1.mp4')
})

for (const legacy of [false, true]) test(`long mobile series keep the current episode in view and support swiping, jumping and the fullscreen picker${legacy ? ' without WeakRef' : ''}`, async ({ page, browserName }) => {
  test.skip(legacy && browserName !== 'chromium', 'Android WebView')
  test.setTimeout(45_000)
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1)
  const state = initialUserState()
  state.history = [{ id: work, episode: 308, position: 2, duration: 30, at: Date.now() }]
  state.settings.muted = true
  files.set(primary, JSON.stringify(state))
  const entries = Array.from({ length: 873 }, (_, index) => index + 1)
    .filter(number => number !== 421)
    .map(number => `第${number}集$https://media.fixture.example.org/${number}.mp4`)
  if (legacy) await useLegacyBundle(page, host.origin)
  await page.route(`${host.origin}/__panda/fetch`, route => {
    const upstream = new URL(route.request().postDataJSON().url)
    if (/\/(tv|movie)\/1001$/.test(upstream.pathname)) {
      return route.fulfill({ json: { id: '1001', title: '回归影片', type: 'tv', episodes_count: 873, year: '2023' } })
    }
    if (upstream.hostname === 'a.fixture.example.org') return route.fulfill({ json: { list: [{
      vod_id: '10', vod_name: '回归影片', type_name: '国产剧', vod_year: '2023', vod_play_from: 'fixture', vod_play_url: entries.join('#'),
    }] } })
    return route.fallback()
  })
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  await page.goto(`${host.origin}/#/detail/${work}`)
  const strip = page.locator('.episode-strip')
  await expect(strip.locator('[data-current]')).toHaveText('308')
  await expect(strip.locator('[data-current]')).toBeInViewport({ ratio: 1 })
  await expect(strip.locator('.ep')).toHaveCount(50)
  if (browserName === 'chromium') {
    const box = (await strip.boundingBox())!
    const left = { x: 36, y: box.y + box.height / 2 }
    const right = { x: 354, y: left.y }
    const original = await strip.evaluate(el => el.scrollLeft)
    await touchSwipe(page, right, left)
    await expect.poll(() => strip.evaluate(el => el.scrollLeft)).toBeGreaterThan(original + 150)
    await touchSwipe(page, left, right)
    await expect(strip.locator('[data-current]')).toBeInViewport({ ratio: 1 })
  }
  const frames = () => page.evaluate(async id => (await window.panda.sources.metrics(id)).events
    .filter(event => event.stage === 'first-frame').map(event => [event.episode, event.outcome]), work)
  await expect.poll(frames, { timeout: 15_000 }).toEqual([[308, 'ready']])
  await strip.getByRole('link', { name: '第309集' }).tap()
  const video = page.locator('video')
  const heading = page.locator('.player__ep')
  await expect(heading).toHaveText('第309集')
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.readyState), { timeout: 15000 }).toBeGreaterThanOrEqual(2)
  // The short clip preloads 310 immediately. Verify the cached sources actually
  // start in both directions, including the player's own first-frame verdict.
  await expect.poll(() => page.evaluate(async id => (await window.panda.sources.metrics(id)).events.some(event =>
    event.episode === 310 && event.stage === 'resolve' && event.outcome === 'ready'), work)).toBe(true)
  const expected = [[308, 'ready'], [309, 'ready']]
  await expect.poll(frames).toEqual(expected)
  for (const number of [310, 309]) {
    await strip.getByRole('link', { name: `第${number}集`, exact: true }).tap()
    await expect(heading).toHaveText(`第${number}集`)
    await expect.poll(() => video.evaluate((node: HTMLVideoElement) => !node.paused && node.currentTime > 0.1)).toBe(true)
    await expect(page.locator('.player__error')).toBeHidden()
    expected.push([number, 'ready'])
    await expect.poll(frames).toEqual(expected)
  }
  const sheet = page.locator('.episode-sheet')
  await page.getByRole('button', { name: extra.allEpisodes }).tap()
  await expect(sheet.getByRole('tab', { selected: true })).toHaveText('301-350')
  await expect(sheet.locator('.ep')).toHaveCount(50)
  await expect(sheet.locator('[data-current]')).toBeInViewport({ ratio: 1 })
  const picture = (await video.boundingBox())!
  await expect.poll(async () => (await sheet.boundingBox())!.y).toBeCloseTo(picture.y + picture.height, 0)
  await sheet.getByRole('tab', { name: '401-450' }).tap()
  await expect(sheet.locator('.ep')).toHaveCount(49)
  await expect(heading).toHaveText('第309集')
  await sheet.getByRole('button', { name: '跳集' }).tap()
  const input = sheet.getByRole('textbox')
  const play = sheet.getByRole('button', { name: '播放' })
  await input.press('Escape')
  const jump = sheet.getByRole('button', { name: '跳集' })
  await expect(jump).toBeFocused()
  await jump.press('Enter')
  for (const invalid of ['0', '874', '3.5', '421']) {
    await input.fill(invalid)
    await expect(play).toBeDisabled()
    await expect(sheet.getByRole('status')).toBeVisible()
  }
  await input.fill('873')
  await play.tap()
  await expect(sheet).toBeHidden()
  await expect(heading).toHaveText('第873集')
  await expect(strip.locator('[data-current]')).toBeInViewport({ ratio: 0.99 })
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.readyState), { timeout: 15000 }).toBeGreaterThanOrEqual(2)
  await page.getByRole('button', { name: '全屏', exact: true }).tap()
  await page.setViewportSize({ width: 844, height: 390 })
  await page.locator('.player__episodes').tap()
  const drawer = page.locator('.player__panel')
  await expect(drawer.getByRole('tab', { selected: true })).toHaveText('851-873')
  await expect(drawer.locator('.ep')).toHaveCount(23)
  await expect(drawer.locator('[data-current]')).toBeInViewport({ ratio: 0.99 })
  if (browserName === 'chromium') {
    await drawer.locator('.ep').last().press('Tab')
    const first = drawer.getByRole('button', { name: '跳集' })
    await expect(first).toBeFocused()
    await first.press('Shift+Tab')
    await expect(drawer.locator('.ep').last()).toBeFocused()
  }
  await drawer.getByRole('tab', { name: '351-400' }).tap()
  await drawer.getByRole('link', { name: '第400集' }).tap()
  await expect(heading).toHaveText('第400集')
  await expect(drawer).toBeHidden()
  await expect(page.locator('.mobile-watch')).toHaveAttribute('data-fullscreen', '')
  // The episode replaces PlayerMedia. A locked player must keep advancing even
  // while its hidden seek bar is idle, and the next episode must stay locked.
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true)
  await page.locator('.player__lock').tap()
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = v.duration - 0.5 })
  await expect(heading).toHaveText('第401集', { timeout: 15_000 })
  await expect(page.locator('.player__lock-shield')).toBeVisible()
  await expect(page.locator('.player__bottom')).toBeHidden()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true)
  await page.locator('.player__lock-shield').tap()
  await page.locator('.player__unlock').tap()
  await expect(page.locator('.player__bottom')).toBeVisible()
  await expect.poll(() => page.locator('.seek').evaluate(el => Number(el.getAttribute('aria-valuemax')))).toBeGreaterThan(0)
})

for (const mode of ['跟随控件', '常驻显示', '关闭']) {
  test('fullscreen clock respects the saved setting and lock state · ' + mode, async ({ page, browserName }) => {
    const host = await videoHost(readFileSync(join('e2e', 'fixtures', 'alignment.mp4')))
    page.once('close', host.close)
    const { sources, files } = await mobileFixture(page, browserName === 'chromium' ? 'android' : 'ios', host.origin)
    sources.splice(1)
    await page.route(host.origin + '/__panda/seg/**', route => route.continue())
    await page.goto(host.origin + '/#/settings')
    const picker = page.getByRole('button', { name: '全屏时钟' })
    await expect(picker).toHaveText('跟随控件')
    if (mode !== '跟随控件') {
      await picker.tap()
      await page.getByRole('menuitemradio', { name: mode, exact: true }).tap()
      await expect.poll(() => JSON.parse(files.get(primary) || '{}').settings?.fullscreenClock)
        .toBe(mode === '常驻显示' ? 'always' : 'off')
    }
    await openInlinePlayer(page, host.origin)
    const clock = page.locator('.fullscreen-clock')
    await expect(clock).toHaveCount(0)
    await page.locator('.player__fullscreen').tap()
    await page.setViewportSize({ width: 844, height: 390 })
    await expect(page.locator('.player__lock')).toBeVisible()
    if (mode === '关闭') await expect(clock).toHaveCount(0)
    else await expect(clock).toHaveText(/^\d{2}:\d{2}$/)
    await page.locator('.player__lock').tap()
    await expect(page.locator('.player__lock-shield')).toBeVisible()
    await expect(clock).toHaveCount(mode === '常驻显示' ? 1 : 0)
  })
}

test('mobile video gestures only operate in fullscreen and restore the chosen rate on exit', async ({ page, browserName }) => {
  test.setTimeout(45_000)
  const host = await videoHost()
  page.once('close', host.close)
  const { sources, files } = await mobileFixture(page, browserName === 'chromium' ? 'android' : 'ios', host.origin)
  sources.splice(1)
  const user = initialUserState()
  user.settings.muted = true
  user.settings.speed = 1.25
  files.set(primary, JSON.stringify(user))
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())

  await openInlinePlayer(page, host.origin)

  const video = page.locator('video.player__video')
  const gesture = page.locator('.player__gesture')
  const currentTime = () => video.evaluate((v: HTMLVideoElement) => v.currentTime)
  await expect.poll(currentTime, { timeout: 12000 }).toBeGreaterThan(0.3)
  await expect(video).toHaveJSProperty('playbackRate', 1.25)
  const session = browserName === 'chromium' ? await page.context().newCDPSession(page) : undefined
  const press = async (x: number) => {
    if (session) return session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: 104 }] })
    await page.mouse.move(x, 104)
    await page.mouse.down()
  }
  const move = (x: number, y = 104) => session
    ? session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
    : page.mouse.move(x, y)
  const release = () => session ? session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) : page.mouse.up()
  const doubleTap = async () => {
    await page.touchscreen.tap(66, 104)
    await page.touchscreen.tap(66, 104)
  }
  const watch = page.locator('.mobile-watch')
  const controls = watch.locator('.player__bottom')
  const assertOverlay = async () => {
    const picture = (await video.boundingBox())!
    const timeline = (await controls.locator('.seek').boundingBox())!
    const buttons = (await controls.locator('.player__bar').boundingBox())!
    const body = (await watch.locator('.mobile-watch__body').boundingBox())!
    expect(picture.height).toBeCloseTo(picture.width * 9 / 16, 0)
    expect(timeline.y).toBeGreaterThan(picture.y)
    expect(timeline.y + timeline.height).toBeLessThanOrEqual(buttons.y + 1)
    expect(buttons.y + buttons.height).toBeLessThanOrEqual(picture.y + picture.height + 1)
    expect(body.y).toBeCloseTo(picture.y + picture.height, 0)
    expect(await controls.locator('.player__bar').evaluate(bar => bar.scrollWidth - bar.clientWidth)).toBe(0)
    const clocks = controls.locator('.player__time time')
    const elapsed = (await clocks.first().boundingBox())!
    expect(elapsed.x + elapsed.width).toBeLessThan(timeline.x)
    expect((await clocks.last().boundingBox())!.x).toBeGreaterThan(timeline.x + timeline.width)
  }
  const reveal = async () => {
    if (await controls.evaluate(el => el.hasAttribute('inert'))) await page.touchscreen.tap(66, 90)
    await expect(controls).toHaveCSS('opacity', '1')
  }
  await reveal()
  await assertOverlay()
  await press(250)
  await page.waitForTimeout(550)
  await expect(video).toHaveJSProperty('playbackRate', 1.25)
  await release()
  await doubleTap()
  await expect(video).toHaveJSProperty('paused', false)
  await reveal()
  await controls.locator('.player__play').tap()
  await expect(video).toHaveJSProperty('paused', true)
  const inlinePosition = await currentTime()
  if (session) await touchSwipe(page, { x: 64, y: 104 }, { x: 220, y: 104 })
  else {
    await press(64)
    await move(220)
    await expect(gesture).toHaveCount(0)
    await release()
  }
  expect(await currentTime()).toBeCloseTo(inlinePosition, 1)
  await reveal()
  await controls.locator('.player__play').tap()
  await expect(video).toHaveJSProperty('paused', false)
  await controls.getByRole('button', { name: '全屏', exact: true }).tap()
  await expect(watch).toHaveAttribute('data-fullscreen', '')
  await page.setViewportSize({ width: 780, height: 390 })
  await expect(video).toHaveJSProperty('clientWidth', 780)
  await expect(watch.locator('.player')).not.toHaveAttribute('data-mini', '')
  // During a swipe the movie continues playing, but the thumb and time must
  // stay on the preview until the user releases their finger.
  await reveal()
  await press(120)
  await move(276)
  await expect(gesture).toContainText('+6')
  const preview = () => controls.evaluate(el => [
    el.querySelector('.seek__played')!.getAttribute('style'),
    el.querySelector('.player__time time')!.textContent,
  ])
  const heldPreview = await preview()
  const playingAt = await currentTime()
  await expect.poll(currentTime).toBeGreaterThan(playingAt + 0.45)
  expect(await preview()).toEqual(heldPreview)
  await move(276, 420)
  await release()
  await expect(gesture).toBeHidden()
  await expect.poll(async () => Math.abs(Number(await controls.locator('.seek').getAttribute('aria-valuenow')) - await currentTime())).toBeLessThan(1.5)
  await press(250)
  await expect(gesture).toContainText('2×')
  const heldAt = await currentTime()
  // A WebView can resize for system bars or restore the base rate while the finger is still down.
  await video.evaluate((v: HTMLVideoElement) => {
    window.dispatchEvent(new Event('resize'))
    v.playbackRate = 1.25
  })
  await page.waitForTimeout(2300)
  expect(await currentTime() - heldAt).toBeGreaterThan(3.6)
  await expect(gesture).toContainText('2×')
  await expect(video).toHaveJSProperty('playbackRate', 2)
  await release()
  await expect(gesture).toBeHidden()
  await expect(video).toHaveJSProperty('playbackRate', 1.25)
  await press(100)
  await expect(gesture).toContainText('2×')
  await expect(video).toHaveJSProperty('playbackRate', 2)
  await move(100, 420)
  await expect(video).toHaveJSProperty('playbackRate', 1.25)
  await expect(gesture).toBeHidden()
  await release()
  await doubleTap()
  await expect(video).toHaveJSProperty('paused', true)
  const before = await currentTime()
  await press(64)
  await move(376)
  await expect(gesture).toContainText('+12')
  expect(await currentTime()).toBeCloseTo(before, 1)
  await release()
  await expect.poll(currentTime).toBeCloseTo(before + 12, 1)
  await expect(video).toHaveJSProperty('paused', true)
  await press(432)
  await move(224)
  await expect(gesture).toContainText('-8')
  await release()
  await expect.poll(currentTime).toBeCloseTo(before + 4, 1)
  await doubleTap()
  await expect(video).toHaveJSProperty('paused', false)
  await expect(video).toHaveJSProperty('playbackRate', 1.25)
  await press(250)
  await expect(video).toHaveJSProperty('playbackRate', 2)
  expect(await page.evaluate(() => window.__pandaHandleBack?.())).toBe('handled')
  await expect(watch).not.toHaveAttribute('data-fullscreen')
  await expect(video).toHaveJSProperty('playbackRate', 1.25)
  await expect(gesture).toHaveCount(0)
  await release()
  await page.setViewportSize({ width: 320, height: 600 })
  await expect(video).toHaveJSProperty('clientWidth', 320)
  const returnedAt = await currentTime()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement, start) => ({
    advancing: v.currentTime > start + 0.25,
    seeking: v.seeking,
    paused: v.paused,
    waiting: v.closest('.player')?.hasAttribute('data-waiting'),
  }), returnedAt)).toEqual({ advancing: true, seeking: false, paused: false, waiting: false })
  await expect(controls).not.toHaveAttribute('inert', '')
  await expect(controls).toHaveCSS('opacity', '1')
  await assertOverlay()
  await video.tap({ position: { x: 66, y: 90 } })
  await expect(controls).toHaveCSS('opacity', '0')
  await reveal()
  await doubleTap()
  await expect(video).toHaveJSProperty('paused', false)
  await session?.detach()
})

test('the DLNA player stays local on rejection and hands playback back at the TV position', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android WebView runtime')
  const host = await videoHost()
  const origin = host.origin
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, 'android', origin)
  sources.splice(1)
  await page.route(`${origin}/__panda/seg/test-token?*`, route => route.continue())
  const commands: string[] = []
  let starts = 0
  let held = gate()
  let paused = false
  let position = 5
  let rejectSeek = true
  await page.route(`${origin}/__panda/cast/*`, async route => {
    const request = route.request()
    const action = new URL(request.url()).pathname.split('/').pop()!
    commands.push(action)
    expect(request.headers()['x-panda-token']).toBe('test-token')
    const payload = request.postDataJSON()
    if (action === 'discover') return route.fulfill({ json: { devices: [{ id: 'tv', name: '客厅电视' }] } })
    if (action === 'start') {
      expect(payload).toMatchObject({ deviceId: 'tv', title: '回归影片', format: 'mp4' })
      expect(payload.url).toContain(`${origin}/__panda/seg/test-token?`)
      expect(payload.position).toBeGreaterThanOrEqual(5)
      starts++
      await held.wait
      if (starts === 1) return route.fulfill({ status: 502 })
    } else expect(payload.id).toBe('session')
    if (action === 'pause') paused = true
    if (action === 'play') paused = false
    if (action === 'seek') {
      if (rejectSeek) return route.fulfill({ status: 502 })
      position = payload.position
    }
    return route.fulfill({ json: { id: 'session', name: '客厅电视', position, paused, stopped: action === 'stop' } })
  })
  await openInlinePlayer(page, origin)
  const video = page.locator('.player__video')
  const cast = page.getByRole('button', { name: extra.cast, exact: true })
  const dialog = page.getByRole('dialog', { name: extra.cast })
  await expect(cast).toBeEnabled()
  await expect(cast.getByText(extra.cast, { exact: true })).toBeHidden()
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 5 })
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false)
  await cast.click()
  await dialog.getByRole('button', { name: '客厅电视' }).click()
  await expect(dialog.getByRole('status')).toHaveText(extra.castConnecting)
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false)
  held.open()
  await expect(dialog.getByRole('alert')).toHaveText(extra.castFailed)
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false)

  held = gate()
  await dialog.getByRole('button', { name: '客厅电视' }).click()
  held.open()
  await expect(page.locator('.player__cast-status')).toContainText('客厅电视')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)
  const remote = page.locator('.player__remote')
  await expect(page.locator('.player__bottom')).toBeHidden()
  await remote.getByRole('button', { name: '暂停', exact: true }).tap()
  await expect(remote.getByRole('button', { name: '播放', exact: true })).toBeEnabled()
  await remote.getByRole('button', { name: '快进 10 秒' }).tap()
  await expect(page.getByText(extra.castControlFailed)).toBeVisible()
  await expect(remote.locator('time').first()).toHaveText('00:05')
  rejectSeek = false
  const track = (await remote.locator('.slider__track').boundingBox())!
  const y = track.y + track.height / 2
  await touchSwipe(page, { x: track.x + track.width / 6, y }, { x: track.x + track.width / 2, y })
  await expect.poll(() => position).toBe(15)
  await expect(remote.locator('time').first()).toHaveText('00:15')
  await expect(video).toHaveJSProperty('paused', true)
  await remote.getByRole('button', { name: '播放', exact: true }).tap()
  await remote.getByRole('button', { name: extra.castStop }).tap()
  await expect(page.locator('.player__cast-status')).toHaveCount(0)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(15, 1)
  expect(commands.filter(action => action !== 'status')).toEqual(['discover', 'start', 'start', 'pause', 'seek', 'seek', 'play', 'stop'])
})

test('cancelling a pending Android cast releases the late session and permits a retry', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android WebView runtime')
  const host = await videoHost()
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, 'android', host.origin)
  sources.splice(1)
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  const held = gate()
  const starts: string[] = []
  const stops: string[] = []
  await page.route(`${host.origin}/__panda/cast/*`, async route => {
    const action = new URL(route.request().url()).pathname.split('/').pop()
    const { id } = route.request().postDataJSON()
    if (action === 'discover') return route.fulfill({ json: { devices: [{ id: 'tv', name: '客厅电视' }] } })
    if (action === 'start') {
      starts.push(id)
      if (starts.length === 1) await held.wait
    }
    if (action === 'stop') stops.push(id)
    return route.fulfill({ json: { id, name: '客厅电视', position: 7, paused: false, stopped: action === 'stop' || action === 'status' } })
  })

  await openInlinePlayer(page, host.origin)

  const cast = page.getByRole('button', { name: extra.cast, exact: true })
  const dialog = page.locator('.cast-dialog')
  await cast.tap()
  await dialog.getByText('客厅电视').tap()
  await expect.poll(() => starts.length).toBe(1)
  await dialog.getByRole('button', { name: '关闭' }).tap()
  await expect.poll(() => stops).toEqual([starts[0]])
  await expect(dialog).toBeHidden()
  await cast.tap()
  await dialog.getByText('客厅电视').tap()
  await expect(page.locator('.player__remote')).toBeVisible()
  expect(starts[0]).not.toBe(starts[1])
  held.open()
  await expect(page.locator('.player__remote')).toBeHidden({ timeout: 8000 })
  await expect(page.getByText(extra.castEnded)).toBeVisible()
  await expect.poll(() => page.locator('video.player__video').evaluate(v => (v as HTMLVideoElement).currentTime)).toBeCloseTo(7, 1)
  expect(stops).toEqual([starts[0]])
})

const fullscreenDevices = [
  { name: 'Android phone', platform: 'android', browser: 'chromium', portrait: { width: 390, height: 844 }, formFactor: 'phone' },
  { name: 'Android tablet', platform: 'android', browser: 'chromium', portrait: { width: 820, height: 1180 }, formFactor: 'tablet' },
  { name: 'iPhone', platform: 'ios', browser: 'webkit', portrait: { width: 390, height: 844 }, formFactor: 'phone' },
  { name: 'iPad', platform: 'ipados', browser: 'webkit', portrait: { width: 820, height: 1180 }, formFactor: 'tablet' },
] as const

type RotationSample = { x: number; y: number; width: number; height: number; detailsVisible: boolean }

async function firstRotationLayout(page: Page, viewport: { width: number; height: number }): Promise<RotationSample> {
  await page.evaluate(() => {
    const target = window as Window & { __pandaFirstRotation?: RotationSample }
    delete target.__pandaFirstRotation
    const root = document.documentElement
    const previousWidth = root.clientWidth
    const previousHeight = root.clientHeight
    const capture = () => {
      // WebKit can emit resize with the new innerWidth and the previous CSS viewport.
      // Sample the first changed layout, even if the player is still the wrong size.
      if (root.clientWidth === previousWidth && root.clientHeight === previousHeight) {
        requestAnimationFrame(capture)
        return
      }
      const { x, y, width, height } = document.querySelector('.mobile-watch__player')!.getBoundingClientRect()
      const details = document.querySelector('.mobile-watch__info')!
      target.__pandaFirstRotation = { x, y, width, height, detailsVisible: details.getBoundingClientRect().height > 0 }
    }
    window.addEventListener('resize', capture, { once: true, capture: true })
  })
  await page.setViewportSize(viewport)
  await expect.poll(() => page.evaluate(() => Boolean((window as Window & { __pandaFirstRotation?: RotationSample }).__pandaFirstRotation))).toBe(true)
  return page.evaluate(() => {
    const sample = (window as Window & { __pandaFirstRotation?: RotationSample }).__pandaFirstRotation
    if (!sample) throw new Error('The first rotation layout was not captured')
    return sample
  })
}

async function logicalBox(page: Page, selector: string) {
  return page.evaluate(selector => {
    const element = document.querySelector<HTMLElement>(selector)!
    const app = element.closest<HTMLElement>('.mobile-watch[data-rotate-player][data-fullscreen], .app')!
    const transform = getComputedStyle(app).transform
    const matrix = transform === 'none' ? new DOMMatrixReadOnly() : new DOMMatrixReadOnly(transform)
    const inverse = matrix.inverse()
    const box = element.getBoundingClientRect()
    const corners = [
      new DOMPoint(box.left, box.top).matrixTransform(inverse),
      new DOMPoint(box.right, box.top).matrixTransform(inverse),
      new DOMPoint(box.right, box.bottom).matrixTransform(inverse),
      new DOMPoint(box.left, box.bottom).matrixTransform(inverse),
    ]
    const xs = corners.map(point => point.x)
    const ys = corners.map(point => point.y)
    return {
      left: Math.min(...xs),
      right: Math.max(...xs),
      top: Math.min(...ys),
      bottom: Math.max(...ys),
      appWidth: app.clientWidth,
      appHeight: app.clientHeight,
    }
  }, selector)
}

async function selectFullscreenSpeed(page: Page) {
  await page.getByRole('button', { name: '倍速', exact: true }).tap()
  const speedMenu = page.getByRole('menu', { name: '倍速' })
  await expect(speedMenu).toBeVisible()
  const bounds = await logicalBox(page, '[role="menu"][aria-label="倍速"]')
  expect(bounds.left).toBeGreaterThan(bounds.appWidth / 2)
  expect(bounds.right).toBeCloseTo(bounds.appWidth, 0)
  await expect(speedMenu.getByRole('menuitemradio', { name: '1.0×' })).toHaveAttribute('aria-checked', 'true')
  await speedMenu.getByRole('menuitemradio', { name: '1.25×' }).tap()
  await expect(speedMenu).toBeHidden()
  await expect(page.locator('video.player__video')).toHaveJSProperty('playbackRate', 1.25)
}

async function lineSheetScroll(page: Page) {
  return page.evaluate(() => {
    const list = document.querySelector<HTMLElement>('.line-sheet__body')!
    const track = document.querySelector<HTMLElement>('.line-sheet__track')!
    const style = getComputedStyle(list)
    const paddingTop = parseFloat(style.paddingTop) || 0
    const paddingBottom = parseFloat(style.paddingBottom) || 0
    const viewport = Math.max(0, list.clientHeight - paddingTop - paddingBottom)
    const transform = getComputedStyle(track).transform
    const matrix = transform === 'none' ? new DOMMatrixReadOnly() : new DOMMatrixReadOnly(transform)
    return {
      offset: -matrix.m42,
      scrollTop: list.scrollTop,
      max: Math.max(0, track.offsetHeight - viewport),
      viewport,
      trackHeight: track.offsetHeight,
    }
  })
}

test('a rejected native fullscreen request rolls back state and allows the next request', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const requests: boolean[] = []
  await page.route(origin + '/__panda/native/fullscreen', route => {
    requests.push(route.request().postDataJSON().enabled)
    return route.fulfill({ status: requests.length === 1 ? 503 : 204 })
  })
  await page.goto(origin + '/#/settings')
  await expect(page.getByRole('button', { name: extra.routeManage, exact: true })).toBeVisible()
  const result = await page.evaluate(async () => {
    let rejected = false
    try { await window.panda.window.fullscreen(true) } catch { rejected = true }
    const restored = await window.panda.window.getState()
    await window.panda.window.fullscreen(true)
    const entered = await window.panda.window.getState()
    await window.panda.window.fullscreen(false)
    return { rejected, restored: restored.fullscreen, entered: entered.fullscreen, exited: (await window.panda.window.getState()).fullscreen }
  })
  expect(result).toEqual({ rejected: true, restored: false, entered: true, exited: false })
  expect(requests).toEqual([true, true, false])
})

for (const device of fullscreenDevices) {
  test(`${device.name} fullscreen lock blocks gestures and Back until explicitly unlocked`, async ({ page, browserName }) => {
    test.skip(browserName !== device.browser, `${device.name} WebView runtime`)
    await page.setViewportSize(device.portrait)
    const host = await videoHost()
    page.once('close', host.close)
    const { sources, files } = await mobileFixture(page, device.platform, host.origin)
    sources.splice(1)
    const user = initialUserState()
    user.settings.muted = true
    user.settings.speed = 1.25
    files.set(primary, JSON.stringify(user))
    await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
    const requests: unknown[] = []
    await page.route(host.origin + '/__panda/native/fullscreen', route => {
      requests.push(route.request().postDataJSON())
      return route.fulfill({ status: 204 })
    })

  await openInlinePlayer(page, host.origin)

    const watch = page.locator('.mobile-watch')
    const video = watch.locator('video.player__video')
    const position = () => video.evaluate((v: HTMLVideoElement) => v.currentTime)
    const lock = watch.getByRole('button', { name: '锁屏', exact: true })
    const unlock = watch.getByRole('button', { name: '解锁', exact: true })
    const back = () => page.evaluate(() => window.__pandaHandleBack?.())
    await expect.poll(position, { timeout: 15_000 }).toBeGreaterThan(0)
    await expect(lock).toHaveCount(0)
    await watch.getByRole('button', { name: '全屏', exact: true }).tap()
    await expect(watch).toHaveAttribute('data-fullscreen', '')
    const { height: width, width: height } = device.portrait
    await page.setViewportSize({ width, height })
    await expect(video).toHaveJSProperty('clientWidth', width)
    const lockBox = (await lock.boundingBox())!
    expect(lockBox.x + lockBox.width / 2).toBeLessThan(width / 5)
    expect(lockBox.y + lockBox.height / 2).toBeCloseTo(height / 2, 0)
    await expect(lock.locator('use')).toHaveAttribute('href', /#unlock$/)
    await lock.tap()
    await expect(watch.locator('.player__top')).toBeHidden()
    await expect(watch.locator('.player__bottom')).toBeHidden()
    await expect(unlock).toBeHidden()
    const original = await video.elementHandle()
    const frame = await video.getAttribute('style')
    const before = await position()
    const seek = watch.locator('.seek')
    const lockedTime = await seek.getAttribute('aria-valuenow')
    const x = Math.floor(width / 3)
    const y = Math.floor(height / 2)
    // The second tap can hit the newly revealed control at the same coordinates.
    await page.touchscreen.tap(50, y)
    await page.touchscreen.tap(50, y)
    await expect(watch.locator('.player__lock-shield')).toBeVisible()
    await page.touchscreen.tap(x, y)
    await page.touchscreen.tap(x, y)
    await expect(unlock).toBeVisible()
    await expect(unlock).toHaveText('')
    await expect(unlock.locator('use')).toHaveAttribute('href', /#lock$/)
    expect(await unlock.boundingBox()).toEqual(lockBox)
    await expect(watch.locator('.player__top')).toBeHidden()
    await expect(watch.locator('.player__bottom')).toBeHidden()
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.waitForTimeout(550)
    await expect(video).toHaveJSProperty('playbackRate', 1.25)
    await page.mouse.up()
    if (browserName === 'chromium') {
      await touchSwipe(page, { x, y }, { x: x * 2, y })
      const session = await page.context().newCDPSession(page)
      try {
        await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }, { x: x + 90, y }] })
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }, { x: x + 220, y }] })
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      } finally {
        await session.detach()
      }
    }
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Escape')
    await expect(watch.locator('.player__gesture')).toHaveCount(0)
    await expect(video).toHaveJSProperty('paused', false)
    expect(await video.getAttribute('style')).toBe(frame)
    expect(await position()).toBeGreaterThan(before)
    expect(await position() - before).toBeLessThan(6)
    await expect(unlock).toBeHidden()
    expect(await seek.getAttribute('aria-valuenow')).toBe(lockedTime)
    expect(await back()).toBe('handled')
    await expect(unlock).toBeVisible()
    expect(await back()).toBe('handled')
    await expect(watch).toHaveAttribute('data-fullscreen', '')
    await unlock.tap()
    await expect(lock).toBeVisible()
    await expect(watch.locator('.player__top')).toBeVisible()
    await expect(watch.locator('.player__bottom')).toBeVisible()
    await expect.poll(async () => Math.abs(Number(await seek.getAttribute('aria-valuenow')) - await position())).toBeLessThan(2)
    await page.touchscreen.tap(x, y)
    await page.touchscreen.tap(x, y)
    await expect(video).toHaveJSProperty('paused', true)
    expect(await back()).toBe('handled')
    await expect(watch).not.toHaveAttribute('data-fullscreen')
    await page.setViewportSize(device.portrait)
    await expect(lock).toHaveCount(0)
    expect(await video.evaluate((v, previous) => v === previous, original)).toBe(true)
    const changes = device.platform === 'android' ? [{ enabled: true, locked: true }, { enabled: true }] : []
    await expect.poll(() => requests).toEqual([{ enabled: true }, ...changes, { enabled: false }])
  })

  test(`${device.name} keeps playing through fullscreen rotation`, async ({ page, browserName }) => {
    test.skip(browserName !== device.browser, `${device.name} WebView runtime`)
    await page.setViewportSize(device.portrait)
    const host = await videoHost()
    page.once('close', host.close)
    const { sources } = await mobileFixture(page, device.platform, host.origin)
    sources.splice(1)
    await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
    const requests: { path: string; payload: unknown }[] = []
    const enterResponse = gate()
    await page.route(`${host.origin}/__panda/native/*`, async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      const payload = request.postDataJSON() as { enabled?: boolean }
      requests.push({ path, payload })
      if (payload.enabled) await enterResponse.wait
      return route.fulfill({ status: 204 })
    })

    try {

      await openInlinePlayer(page, host.origin)

      const app = page.locator('.app')
      const watch = page.locator('.mobile-watch')
      const video = watch.locator('.player__video')
      await expect(app).toHaveAttribute('data-form-factor', device.formFactor)
      // Resolve and decode have their own production budgets. Measure clock progress
      // only after the real video has decoded data, before testing the rotation.
      await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
      await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0)
      const original = await video.elementHandle()
      const startTime = await video.evaluate((element: HTMLVideoElement) => element.currentTime)
      const inlineScroll = await watch.locator('.mobile-watch__body').evaluate(element => {
        element.scrollTop = 100
        return element.scrollTop
      })
      const enter = watch.getByRole('button', { name: '全屏', exact: true })
      const back = watch.locator('.player__top').getByRole('button', { name: '退出全屏', exact: true })
      const details = watch.locator('.mobile-watch__info')
      const inlineBounds = await details.boundingBox()
      await enter.tap()
      await expect(watch).toHaveAttribute('data-fullscreen', '')
      // A stalled native rotation must leave the inline content in place but untappable.
      await expect(details).toBeVisible()
      await expect(details).toHaveAttribute('inert', '')
      await expect(details).toHaveCSS('pointer-events', 'none')
      expect(await details.boundingBox()).toEqual(inlineBounds)
      if (device.platform === 'android' && device.formFactor === 'phone') {
        // Do not rotate once in CSS and then a second time in the native window.
        await expect(app).toHaveCSS('transform', 'none')
        await expect(watch).not.toHaveAttribute('data-fullscreen-view')
      }
      const path = '/__panda/native/fullscreen'
      await expect.poll(() => requests).toEqual([{ path, payload: { enabled: true } }])

      const landscape = { width: device.portrait.height, height: device.portrait.width }
      if (device.formFactor === 'phone') {
        const first = await firstRotationLayout(page, landscape)
        expect(first.x).toBeCloseTo(0)
        expect(first.y).toBeCloseTo(0)
        expect(first.width).toBeCloseTo(landscape.width)
        expect(first.height).toBeCloseTo(landscape.height)
        expect(first.detailsVisible).toBe(false)
      } else await page.setViewportSize(landscape)
      await expect(app).toHaveAttribute('data-form-factor', device.formFactor)
      await expect(watch).toHaveAttribute('data-fullscreen-view', '')
      await expect(details).toBeHidden()
      expect(await video.evaluate((element, previous) => element === previous, original)).toBe(true)
      await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(startTime)

      const controls = watch.locator('.player__bar')
      const pause = await controls.getByRole('button', { name: '暂停', exact: true }).boundingBox()
      const speed = await controls.getByRole('button', { name: '倍速', exact: true }).boundingBox()
      const midpoint = await page.evaluate(() => innerWidth / 2)
      expect(pause!.x + pause!.width / 2).toBeLessThan(midpoint)
      expect(speed!.x + speed!.width / 2).toBeGreaterThan(midpoint)
      await selectFullscreenSpeed(page)
      const exit = controls.getByRole('button', { name: '退出全屏', exact: true })
      await expect(exit).toBeInViewport({ ratio: 1 })
      await expect(exit.locator('use')).toHaveAttribute('href', /#fullscreen-exit$/)
      const button = await logicalBox(page, '.player__fullscreen')
      expect(button.right).toBeCloseTo((await logicalBox(page, '.player__bar')).right, 0)
      await expect(back).toBeVisible()
      if (device.formFactor === 'tablet') await exit.tap()
      else if (device.platform === 'android') {
        expect(await page.evaluate(() => window.__pandaHandleBack?.())).toBe('handled')
      } else await back.tap()
      await expect(watch).not.toHaveAttribute('data-fullscreen', '')
      expect(requests).toEqual([{ path, payload: { enabled: true } }])
      enterResponse.open()
      await expect.poll(() => requests).toEqual([{ path, payload: { enabled: true } }, { path, payload: { enabled: false } }])
      if (device.formFactor === 'phone') {
        const first = await firstRotationLayout(page, device.portrait)
        expect(first.width).toBeCloseTo(device.portrait.width)
        expect(first.height).toBeCloseTo(device.portrait.width * 9 / 16)
        expect(first.detailsVisible).toBe(true)
      } else await page.setViewportSize(device.portrait)
      await expect(details).toBeVisible()
      await expect(details).not.toHaveAttribute('inert')
      await expect(watch.locator('.player')).toHaveAttribute('data-mini', '')
      await expect(enter).toBeInViewport()
      expect(await watch.locator('.mobile-watch__body').evaluate(element => element.scrollTop)).toBeCloseTo(inlineScroll)
      expect(await video.evaluate((element, previous) => element === previous, original)).toBe(true)
      await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(startTime)
    } finally {
      enterResponse.open()
    }
  })
}

test('mobile route picker opens from the right and scrolls through every line', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1)
  sources.push(...Array.from({ length: 18 }, (_, index) => {
    const number = String(index + 1).padStart(2, '0')
    return {
      key: `route-${number}`,
      name: `自定义片源 ${number}`,
      api: `https://route-${number}.fixture.example.org/vod`,
      enabled: true,
      priority: index + 10,
      adPaths: [],
      fingerprints: [],
    }
  }))
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())


  await openInlinePlayer(page, host.origin)

  const video = page.locator('video.player__video')
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2)

  await page.getByRole('button', { name: extra.line, exact: true }).tap()
  const sheet = page.locator('.line-sheet')
  await expect(sheet).toBeVisible()
  expect(await sheet.evaluate(element => Boolean(element.closest('.app')))).toBe(true)

  const geometry = await logicalBox(page, '.line-sheet')
  expect(geometry.right).toBeCloseTo(geometry.appWidth, 0)
  expect((geometry.left + geometry.right) / 2).toBeGreaterThan(geometry.appWidth / 2)
  expect(geometry.top).toBeCloseTo(0, 0)
  expect(geometry.bottom).toBeCloseTo(geometry.appHeight, 0)

  const list = sheet.locator('.line-sheet__body')
  expect(await list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
  await expect(list).toHaveCSS('overflow-y', 'auto')
  const last = sheet.getByRole('menuitemradio').last()
  await page.keyboard.press('End')
  await expect(last).toBeFocused()
  await expect(last).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Tab')
  await expect(sheet.locator('.line-sheet__close')).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(last).toBeFocused()
  await page.keyboard.press('Home')
  await expect(sheet.getByRole('menuitemradio').first()).toBeInViewport({ ratio: 1 })
  await list.evaluate(element => { element.scrollTop = 0 })
  if (browserName === 'chromium') {
    const box = (await list.boundingBox())!
    await touchSwipe(page,
      { x: box.x + box.width / 2, y: box.y + box.height * 0.8 },
      { x: box.x + box.width / 2, y: box.y + box.height * 0.2 },
    )
    await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(100)
  }
  await list.evaluate(element => { element.scrollTop = element.scrollHeight })
  await expect(last).toHaveAccessibleName('自定义片源 18')
  await expect(last).toBeInViewport({ ratio: 1 })
  await last.tap()
  await expect(sheet).toBeHidden()
  await expect.poll(() => page.evaluate(async id => {
    if ((await window.panda.data.sources(id, 1)).current === 'route-18') return true
    return (await window.panda.sources.metrics()).events.some(event => event.stage === 'switch' && event.sourceKey === 'route-18')
  }, work)).toBe(true)
})

for (const inPage of [false, true]) test('Android fullscreen route picker stays on the right and scrolls by touch after rotation' +
    (inPage ? ' on older Android phones' : ''), async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android phone rotation runtime')
  const portrait = { width: 390, height: 844 }
  await page.setViewportSize(portrait)
  const host = await videoHost()
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, 'android', host.origin)
  if (inPage) await page.route(host.origin + '/__panda/config.json', route => route.fulfill({ json: {
    token: 'test-token', platform: 'android', origin: host.origin, version: '1.2.5', rotatePlayerInPage: true,
  } }))
  sources.splice(1)
  sources.push(...Array.from({ length: 18 }, (_, index) => {
    const number = String(index + 1).padStart(2, '0')
    return {
      key: `route-${number}`,
      name: `自定义片源 ${number}`,
      api: `https://route-${number}.fixture.example.org/vod`,
      enabled: true,
      priority: index + 10,
      adPaths: [],
      fingerprints: [],
    }
  }))
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  await page.route(`${host.origin}/__panda/native/*`, route => route.fulfill({ status: 204 }))

  try {

  await openInlinePlayer(page, host.origin)

    const watch = page.locator('.mobile-watch')
    const video = watch.locator('.player__video')
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
    await watch.getByRole('button', { name: '全屏', exact: true }).tap()
    await expect(watch).toHaveAttribute('data-fullscreen', '')
    await expect(watch).toHaveAttribute('data-fullscreen-view', '')
    const rotated = inPage ? watch : page.locator('.app')
    await expect.poll(() => rotated.evaluate(element => getComputedStyle(element).transform))
      .not.toBe('none')

    await watch.getByRole('button', { name: extra.line, exact: true }).tap()
    const sheet = page.locator('.line-sheet')
    await expect(sheet).toBeVisible()
    await expect(rotated.locator('.line-sheet')).toBeVisible()
    const geometry = await logicalBox(page, '.line-sheet')
    expect(geometry.right).toBeCloseTo(geometry.appWidth, 0)
    expect(geometry.left).toBeGreaterThan(geometry.appWidth / 2)
    expect(geometry.top).toBeCloseTo(0, 0)
    expect(geometry.bottom).toBeCloseTo(geometry.appHeight, 0)

    const list = sheet.locator('.line-sheet__body')
    await expect(list).toHaveCSS('overflow-y', 'hidden')
    await expect(sheet.locator('.line-sheet__track')).toHaveCSS('will-change', 'transform')
    const initial = await lineSheetScroll(page)
    expect(initial.trackHeight).toBeGreaterThan(initial.viewport)
    const box = (await list.boundingBox())!
    // The host is rotated clockwise in the portrait window. Moving a finger
    // right in the window scrolls the drawer downwards in its upright frame.
    for (let step = 0; step < 12; step++) {
      await touchSwipe(page,
        { x: box.x + box.width * 0.85, y: box.y + box.height / 2 },
        { x: box.x + box.width * 0.15, y: box.y + box.height / 2 },
      )
      if ((await lineSheetScroll(page)).offset <= 1) break
    }
    const top = await lineSheetScroll(page)
    expect(top.offset).toBeLessThanOrEqual(1)
    expect(top.scrollTop).toBe(0)
    for (let step = 0; step < 20; step++) {
      await touchSwipe(page,
        { x: box.x + box.width * 0.15, y: box.y + box.height / 2 },
        { x: box.x + box.width * 0.85, y: box.y + box.height / 2 },
      )
      const state = await lineSheetScroll(page)
      if (state.offset >= state.max - 1) break
    }
    const bottom = await lineSheetScroll(page)
    expect(bottom.offset).toBeGreaterThan(top.max - 2)
    expect(bottom.scrollTop).toBe(0)
    await touchSwipe(page,
      { x: box.x + box.width * 0.85, y: box.y + box.height / 2 },
      { x: box.x + box.width * 0.15, y: box.y + box.height / 2 },
    )
    await expect.poll(async () => (await lineSheetScroll(page)).offset).toBeLessThan(bottom.offset)
    for (let step = 0; step < 20; step++) {
      await touchSwipe(page,
        { x: box.x + box.width * 0.15, y: box.y + box.height / 2 },
        { x: box.x + box.width * 0.85, y: box.y + box.height / 2 },
      )
      const state = await lineSheetScroll(page)
      if (state.offset >= state.max - 1) break
    }
    const last = page.getByRole('menuitemradio').last()
    await expect(last).toHaveAccessibleName('自定义片源 18')
    await expect(last).toBeInViewport({ ratio: 1 })
    await last.tap()
    await expect(sheet).toBeHidden()
    await expect.poll(() => page.evaluate(async id => {
      if ((await window.panda.data.sources(id, 1)).current === 'route-18') return true
      return (await window.panda.sources.metrics()).events.some(event => event.stage === 'switch' && event.sourceKey === 'route-18')
    }, work)).toBe(true)
  } finally {
    await page.setViewportSize(portrait)
  }
})

for (const inPage of [false, true]) test('Android fullscreen danmu spans the upright player bounds after rotation' +
    (inPage ? ' on older Android phones' : ''), async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android phone rotation runtime')
  const portrait = { width: 390, height: 844 }
  await page.setViewportSize(portrait)
  const host = await videoHost()
  page.once('close', host.close)
  await mobileFixture(page, 'android', host.origin)
  if (inPage) await page.route(host.origin + '/__panda/config.json', route => route.fulfill({ json: {
    token: 'test-token', platform: 'android', origin: host.origin, version: '1.2.5', rotatePlayerInPage: true,
  } }))
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  await page.route(`${host.origin}/__panda/native/*`, route => route.fulfill({ status: 204 }))

  try {
    await page.goto(host.origin + '/#/settings')
    await expect(page.locator('.app')).toBeVisible()
    await page.evaluate(() => {
      const comments: Array<[number, 1, number, string]> = Array.from({ length: 8 }, (_, index) => [
        0.1 + index * 0.15, 1, index % 2 ? 0x79d4a1 : 0xffffff, `全屏弹幕 ${index + 1}`,
      ])
      window.panda.danmu!.fetch = async () => ({ comments, candidates: [], totalRaw: comments.length })
    })
    await page.evaluate(id => { location.hash = '#/detail/' + id }, work)
    const watch = page.locator('.mobile-watch')
    const video = watch.locator('.player__video')
    const layer = watch.locator('.player__danmu[data-engine="danmujs"]')
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.4)
    await expect(layer).toHaveAttribute('data-enabled', '')

    await watch.getByRole('button', { name: '全屏', exact: true }).tap()
    await expect(watch).toHaveAttribute('data-fullscreen', '')
    if (inPage) {
      await expect(page.locator('.app')).toHaveCSS('transform', 'none')
      await expect.poll(() => watch.evaluate(element => getComputedStyle(element).transform)).not.toBe('none')
    } else {
      await expect.poll(() => page.locator('.app').evaluate(element => getComputedStyle(element).transform)).not.toBe('none')
    }
    const expected = await page.evaluate(() => {
      const watch = document.querySelector<HTMLElement>('.mobile-watch')!
      const video = document.querySelector<HTMLVideoElement>('.player__video')!
      const rect = video.getBoundingClientRect()
      const rotated = Boolean(watch.matches('[data-rotate-player][data-fullscreen]')) ||
        getComputedStyle(document.querySelector<HTMLElement>('.app')!).transform !== 'none'
      const width = rotated ? rect.height : rect.width
      const height = rotated ? rect.width : rect.height
      const scale = Math.min(width / video.videoWidth, height / video.videoHeight)
      return { width: Math.round(width), height: Math.round(height), pictureWidth: Math.floor(video.videoWidth * scale) }
    })
    await expect.poll(() => layer.evaluate(element => ({
      width: Math.round(parseFloat(element.style.width)),
      height: Math.round(parseFloat(element.style.height)),
    }))).toEqual({ width: expected.width, height: expected.height })
    expect(expected.width).toBeGreaterThan(expected.height)
    // Pillarboxed pictures keep the full player width so comments are not clipped at the picture edge.
    expect(expected.pictureWidth).toBeLessThan(expected.width)
    const bullets = layer.locator('.player__danmu-stage > div')
    const scrolling = bullets.filter({ hasText: '全屏弹幕' }).first()
    await expect(scrolling).toBeVisible({ timeout: 5_000 })
    // In the rotated Android window the physical right edge is the top.
    const topLane = () => bullets.evaluateAll(elements => Math.min(...elements
      .filter(element => getComputedStyle(element).opacity !== '0')
      .map(element => innerWidth - Element.prototype.getBoundingClientRect.call(element).right)))
    await expect.poll(topLane).toBeLessThanOrEqual(3)
    expect(await topLane()).toBeGreaterThanOrEqual(0)
    const mask = inPage ? layer.locator('.player__danmu-stage') : layer
    await expect(mask).toHaveCSS('mask-image', /linear-gradient.*linear-gradient/)
    if (inPage) {
      await expect(layer).toHaveCSS('mask-image', 'none')
      expect(await mask.evaluate(el => el.clientHeight < el.parentElement!.clientHeight)).toBe(true)
    }
    const handle = await scrolling.elementHandle()
    const before = (await handle!.boundingBox())!
    await watch.locator('.player').evaluate(element => { element.setAttribute('data-idle', '') })
    await expect(mask).toHaveCSS('mask-image', 'none')
    await page.waitForTimeout(350)
    const after = (await handle!.boundingBox())!
    expect(before.width).toBeGreaterThan(0)
    expect(before.height).toBeGreaterThan(0)
    expect(after.x).toBeCloseTo(before.x, 0)
    expect(after.y).toBeLessThan(before.y - 3)
    await watch.locator('.player').evaluate(element => { element.removeAttribute('data-idle') })
    await expect(mask).toHaveCSS('mask-image', /linear-gradient.*linear-gradient/)
    expect((await handle!.boundingBox())!.x).toBeCloseTo(before.x, 0)
    if (inPage) {
      await watch.locator('.player__fullscreen').tap()
      await expect(watch).not.toHaveAttribute('data-fullscreen-view')
      await expect.poll(() => layer.evaluate(el => [el.clientWidth, el.clientHeight])).toEqual([390, 219])
      await expect(mask).toHaveCSS('mask-image', 'none')
    }
  } finally {
    await page.setViewportSize(portrait)
  }
})

test('mobile danmu scrolls from the first row above fixed comments in rotated fullscreen', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android phone rotation runtime')
  const portrait = { width: 390, height: 844 }
  await page.setViewportSize(portrait)
  const host = await videoHost()
  page.once('close', host.close)
  await mobileFixture(page, 'android', host.origin)
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  await page.route(`${host.origin}/__panda/native/*`, route => route.fulfill({ status: 204 }))

  try {
    await page.goto(host.origin + '/#/settings')
    await expect(page.locator('.app')).toBeVisible()
    await page.evaluate(() => {
      const comments: Array<[number, 1 | 4 | 5, number, string]> = []
      for (let index = 0; index < 250; index++) {
        comments.push([2.5 + index * 0.1, 1, index % 2 ? 0x79d4a1 : 0xffffff, `滚动弹幕 ${index + 1}`])
      }
      for (let index = 0; index < 48; index++) {
        comments.push([3 + index * 0.5, 5, 0xffd302, `固定顶部 ${index + 1}`])
      }
      comments.sort((left, right) => left[0] - right[0])
      window.panda.danmu!.fetch = async () => ({ comments, candidates: [], totalRaw: comments.length })
    })
    await page.evaluate(id => { location.hash = '#/detail/' + id }, work)
    const watch = page.locator('.mobile-watch')
    const video = watch.locator('.player__video')
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0.4)
    await watch.getByRole('button', { name: '全屏', exact: true }).tap()
    await expect(watch).toHaveAttribute('data-fullscreen', '')
    await expect.poll(() => page.locator('.app').evaluate(element => getComputedStyle(element).transform)).not.toBe('none')
    // The built-in source notice reserves the upper band for 13s; remove it so the
    // rotated fullscreen player keeps its normal multi-lane danmu area.
    await page.evaluate(() => {
      document.querySelector('.player__source-notice')?.remove()
      window.dispatchEvent(new Event('resize'))
    })
    await page.waitForTimeout(300)

    const report = await page.evaluate(async () => {
      const violations: Array<{ fixed: string; scroll: string; overlapX: number; overlapY: number }> = []
      let scrollSeen = 0, fixedSeen = 0, samples = 0, together = 0
      let firstRowUsed = false
      const stage = document.querySelector<HTMLElement>('.player__danmu-stage')!
      const until = performance.now() + 6_000
      while (performance.now() < until) {
        const bounds = stage.getBoundingClientRect()
        const items = Array.from(stage.querySelectorAll<HTMLElement>('[data-line-index]'))
          .filter(element => element.style.top && element.style.opacity !== '0' && getComputedStyle(element).visibility === 'visible')
          .map(element => ({ text: element.textContent ?? '', rect: element.getBoundingClientRect() }))
          .filter(({ rect }) => rect.right > bounds.left && rect.left < bounds.right && rect.top < bounds.bottom)
        const fixed = items.filter(item => item.text.startsWith('固定'))
        const scroll = items.filter(item => item.text.startsWith('滚动'))
        scrollSeen += scroll.length
        fixedSeen += fixed.length
        if (fixed.length && scroll.length) together++
        if (scroll.some(item => Math.abs(item.rect.top - bounds.top) < 1)) firstRowUsed = true
        samples++
        for (const left of fixed) {
          for (const right of scroll) {
            const overlapX = Math.min(left.rect.right, right.rect.right) - Math.max(left.rect.left, right.rect.left)
            const overlapY = Math.min(left.rect.bottom, right.rect.bottom) - Math.max(left.rect.top, right.rect.top)
            if (right.rect.bottom > left.rect.top + 1) violations.push({ fixed: left.text, scroll: right.text, overlapX, overlapY })
          }
        }
        await new Promise(resolve => setTimeout(resolve, 120))
      }
      return { scrollSeen, fixedSeen, samples, together, firstRowUsed, violations: violations.slice(0, 8) }
    })
    expect(report.samples).toBeGreaterThan(10)
    expect(report.scrollSeen).toBeGreaterThan(0)
    expect(report.fixedSeen).toBeGreaterThan(0)
    expect(report.together).toBeGreaterThan(0)
    expect(report.firstRowUsed).toBe(true)
    expect(report.violations).toEqual([])
  } finally {
    await page.setViewportSize(portrait)
  }
})

test('a narrow phone keeps the reduced-motion source warning on one line and out of the controls', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 685 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const host = await videoHost()
  page.once('close', host.close)
  const { sources, files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1)
  const user = initialUserState()
  user.settings.muted = true
  files.set(primary, JSON.stringify(user))
  await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())

  await openInlinePlayer(page, host.origin)

  const notice = page.locator('.player__source-notice-pill')
  await expect(notice).toBeVisible({ timeout: 15_000 })
  await expect(notice).toHaveText(extra.compactSourceAdNotice)
  await expect(notice).toHaveCSS('font-size', '14px')
  const bounds = (await notice.boundingBox())!
  expect(bounds.x).toBeGreaterThanOrEqual(0)
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(320)
  expect(bounds.height).toBeLessThanOrEqual(24)
  await page.locator('.player__video').tap()
  await expect(page.locator('.player__play')).toBeVisible()
  await expect(notice).toHaveCSS('visibility', 'hidden')
  await expect(page.locator('.player__source-notice-track')).toHaveCSS('animation-play-state', 'paused')
})

test('mobile danmu runs through danmu.js and follows playback, pause, and seek', async ({ page }) => {
  const portrait = { width: 320, height: 685 }
  await page.setViewportSize(portrait)
  const host = await videoHost()
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, 'ios', host.origin)
  sources.splice(1)
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  await page.route(`${host.origin}/__panda/native/*`, route => route.fulfill({ status: 204 }))

  try {
    await page.goto(host.origin + '/#/settings')
    await expect(page.locator('.app')).toBeVisible()
    await page.evaluate(() => {
      const comments: Array<[number, 1 | 4 | 5, number, string]> = Array.from({ length: 140 }, (_, index) => [
        0.1 + index * 0.2,
        index === 20 ? 5 : index === 40 ? 4 : 1,
        index % 2 ? 0x79d4a1 : 0xffffff,
        index === 20 || index === 40 ? `固定弹幕 ${index + 1}` : `移动端弹幕 ${index + 1}`,
      ])
      window.panda.danmu!.fetch = async () => ({ comments, candidates: [], totalRaw: comments.length })
    })
    await page.evaluate(id => { location.hash = '#/detail/' + id }, work)
    await expect(page.locator('.mobile-watch .player__video')).toBeAttached({ timeout: 15_000 })
    const watch = page.locator('.mobile-watch')
    const video = watch.locator('.player__video')
    const layer = watch.locator('.player__danmu[data-engine="danmujs"]')
    const bullets = layer.locator('.player__danmu-stage > div')
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 15_000 }).toBeGreaterThan(0.25)
    await expect(layer).toHaveAttribute('data-enabled', '')
    await expect(watch.locator('canvas.player__danmu')).toHaveCount(0)
    await expect.poll(() => bullets.count(), { timeout: 8_000 }).toBeGreaterThan(0)
    await expect.poll(async () => (await bullets.allTextContents()).some(text => /^移动端弹幕 \d+$/.test(text)), { timeout: 8_000 }).toBe(true)

    const moving = bullets.filter({ hasText: '移动端弹幕' }).first()
    await expect(moving).toBeVisible()
    const before = (await moving.boundingBox())!
    const header = (await watch.locator('.player__top').boundingBox())!
    const title = (await watch.locator('.player__heading').boundingBox())!
    expect(before.y).toBeGreaterThanOrEqual(title.y + title.height)
    expect(before.y).toBeLessThan(header.y + header.height)
    const play = (await watch.locator('.player__bigplay').boundingBox())!
    expect(before.y + before.height).toBeLessThanOrEqual(play.y)
    await page.waitForTimeout(350)
    const after = (await moving.boundingBox())!
    expect(after.x).toBeLessThan(before.x - 4)

    // The first bullet can arrive on either side of the controls' idle timer.
    // Start from hidden controls and wake them with a real tap outside Play.
    const controls = watch.locator('.player__bottom')
    const tapPicture = () => video.tap({ position: { x: 66, y: 90 } })
    await expect(controls).toHaveAttribute('inert', '')
    await tapPicture()
    await expect(controls).toHaveCSS('opacity', '1')
    await watch.locator('.player__danmu-cfg').tap()
    const panel = page.locator('.danmu-pop')
    await expect(panel).toBeVisible()
    const font = panel.getByRole('button', { name: '26', exact: true })
    const target = (await font.boundingBox())!
    expect(Math.min(target.width, target.height)).toBeGreaterThanOrEqual(40)
    await font.tap()
    await expect.poll(() => moving.evaluate(element => element.style.fontSize)).toBe('17px')
    await panel.locator('.danmu-pop__close').tap()
    const layerBeforeIdle = await layer.boundingBox()
    const laneBeforeIdle = (await moving.boundingBox())!.y
    await tapPicture()
    await expect(controls).toHaveAttribute('inert', '')
    const notice = (await watch.locator('.player__source-notice-pill').boundingBox())!
    await expect(watch.locator('.player__source-notice-pill')).toHaveCSS('font-size', '15px')
    expect(notice.height).toBeLessThanOrEqual(24)
    expect(notice.y + notice.height).toBeLessThanOrEqual(laneBeforeIdle)
    expect(await layer.evaluate(element => getComputedStyle(element).transform)).toBe('none')
    const layerWhileIdle = await layer.boundingBox()
    expect(Math.abs(layerWhileIdle!.y - layerBeforeIdle!.y)).toBeLessThan(1)
    expect((await moving.boundingBox())!.y).toBeCloseTo(laneBeforeIdle, 0)
    await tapPicture()
    await expect(controls).toHaveCSS('opacity', '1')

    await watch.locator('.player__play').tap()
    await expect(video).toHaveJSProperty('paused', true)
    const pausedAt = await moving.boundingBox()
    await page.waitForTimeout(350)
    const stillPaused = await moving.boundingBox()
    expect(pausedAt).not.toBeNull()
    expect(stillPaused).not.toBeNull()
    expect(Math.abs(stillPaused!.x - pausedAt!.x)).toBeLessThan(2)

    await video.evaluate((element: HTMLVideoElement) => { element.currentTime = 12 })
    await expect(video).toHaveJSProperty('seeking', false)
    await expect.poll(() => bullets.count()).toBe(0)
    await watch.locator('.player__play').tap()
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(12)
    await expect.poll(() => bullets.count(), { timeout: 8_000 }).toBeGreaterThan(0)
    await expect.poll(async () => (await bullets.allTextContents()).some(text => {
      const match = text.match(/^移动端弹幕 (\d+)$/)
      return Boolean(match && Number(match[1]) >= 55)
    }), { timeout: 8_000 }).toBe(true)
  } finally {
    await page.setViewportSize(portrait)
  }
})

for (const animatePlayerRotation of [false, true]) {
  test(`Android in-page rotation (${animatePlayerRotation ? 'animated' : 'instant'}) keeps the video and episode list on Back`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Android WebView runtime')
    const portrait = { width: 390, height: 844 }
    await page.setViewportSize(portrait)
    const host = await videoHost()
    page.once('close', host.close)
    const { sources } = await mobileFixture(page, 'android', host.origin)
    sources.splice(1)
    await page.route(host.origin + '/__panda/config.json', route => route.fulfill({ json: {
      token: 'test-token', platform: 'android', origin: host.origin, version: '1.2.5', rotatePlayerInPage: true, animatePlayerRotation,
    } }))
    await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())

  await openInlinePlayer(page, host.origin)

    const watch = page.locator('.mobile-watch')
    const player = watch.locator('.mobile-watch__player')
    const video = watch.locator('.player__video')
    const body = watch.locator('.mobile-watch__body')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0)
    const original = await video.elementHandle()
    const scroll = await body.evaluate(el => {
      el.scrollTop = 100
      return el.scrollTop
    })
    const inlineSize = await body.evaluate(el => [el.clientWidth, el.clientHeight])
    const turns = await player.evaluateHandle(el => {
      const names: string[] = []
      el.addEventListener('animationstart', event => {
        if (event.target === el) names.push((event as AnimationEvent).animationName)
      })
      return names
    })
    for (const reducedMotion of ['no-preference', 'reduce'] as const) {
      await page.emulateMedia({ reducedMotion })
      await turns.evaluate(names => { names.length = 0 })
      await watch.locator('.player__fullscreen').tap()
      await expect(watch).toHaveAttribute('data-fullscreen-view', '', { timeout: 1000 })
      await expect(player).toHaveCSS('transform', 'none')
      expect(await player.boundingBox()).toEqual({ x: 0, y: 0, ...portrait })
      expect(await player.evaluate(el => el.clientWidth)).toBe(portrait.height)
      await expect(watch.locator('.mobile-watch__info')).toBeHidden()
      expect(await body.evaluate(el => [el.clientWidth, el.clientHeight])).toEqual(inlineSize)
      expect(await page.evaluate(() => window.__pandaHandleBack?.())).toBe('handled')
      await expect(watch).not.toHaveAttribute('data-fullscreen-view')
      await expect(player).toHaveCSS('transform', 'none')
      await expect(body).toBeVisible()
      expect(await body.evaluate(el => el.scrollTop)).toBeCloseTo(scroll)
      expect(await video.evaluate((el, previous) => el === previous && !(el as HTMLVideoElement).paused, original)).toBe(true)
      const animated = animatePlayerRotation && reducedMotion === 'no-preference'
      expect(await turns.jsonValue()).toEqual(animated ? ['player-expand', 'player-collapse'] : [])
      await expect(watch.locator('.mobile-watch__stage')).not.toHaveAttribute('data-turn')
    }
  })
}

test('Android fullscreen switches gestures to native landscape and restores portrait without reloading the video', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android WebView runtime')
  const portrait = { width: 390, height: 844 }
  await page.setViewportSize(portrait)
  const host = await videoHost()
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, 'android', host.origin)
  sources.splice(1)
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  const requests: string[] = []
  await page.route(`${host.origin}/__panda/native/*`, route => {
    requests.push(new URL(route.request().url()).pathname)
    return route.fulfill({ status: 204 })
  })
  try {

  await openInlinePlayer(page, host.origin)

    const watch = page.locator('.mobile-watch')
    const video = watch.locator('.player__video')
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(0)
    const original = await video.elementHandle()
    const scrolled = await watch.locator('.mobile-watch__body').evaluate(element => {
      element.scrollTop = 100
      return element.scrollTop
    })
    await watch.getByRole('button', { name: '全屏', exact: true }).tap()
    await expect(watch).toHaveAttribute('data-fullscreen', '')
    await expect(watch).toHaveAttribute('data-fullscreen-view', '')
    await expect(watch.locator('.mobile-watch__info')).toBeHidden()
    expect(requests).toEqual(['/__panda/native/fullscreen'])
    const enteredAt = await video.evaluate((element: HTMLVideoElement) => element.currentTime)
    const geometry = await page.evaluate(() => {
      const app = document.querySelector<HTMLElement>('.app')!
      const matrix = new DOMMatrixReadOnly(getComputedStyle(app).transform)
      const rect = (selector: string) => {
        const box = document.querySelector(selector)!.getBoundingClientRect()
        return [box.x, box.y, box.width, box.height]
      }
      return {
        viewport: [innerWidth, innerHeight],
        matrix: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f],
        app: rect('.app'),
        player: rect('.mobile-watch__player'),
      }
    })
    expect(geometry.viewport).toEqual([portrait.width, portrait.height])
    expect(geometry.matrix).toEqual([0, 1, -1, 0, portrait.width, 0])
    expect(geometry.app).toEqual([0, 0, portrait.width, portrait.height])
    expect(geometry.player[0]).toBeCloseTo(0)
    expect(geometry.player[1]).toBeCloseTo(0)
    expect(geometry.player[2]).toBeCloseTo(portrait.width)
    expect(geometry.player[3]).toBeCloseTo(portrait.height)
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(enteredAt)
    expect(await video.evaluate((element, previous) => element === previous, original)).toBe(true)

    await watch.getByRole('button', { name: '暂停', exact: true }).tap()
    await expect(video).toHaveJSProperty('paused', true)
    const beforeSwipe = await video.evaluate((element: HTMLVideoElement) => element.currentTime)
    const picture = (await video.boundingBox())!
    const swipeX = picture.x + picture.width / 2
    await touchSwipe(page,
      { x: swipeX, y: picture.y + picture.height * 0.25 },
      { x: swipeX, y: picture.y + picture.height * 0.45 },
    )
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeCloseTo(beforeSwipe + 6, 1)
    // Older Android shells can deliver the cutout and a temporary keyboard
    // offset before WebView changes size. Only the latest inset should paint.
    const insets = await page.evaluateHandle(() => {
      const applied: number[] = []
      for (const ime of [35, 0]) {
        window.__pandaApplyInsets!(true, () => {
          applied.push(ime)
          document.documentElement.style.setProperty('--android-sal', '30px')
          document.documentElement.style.setProperty('--android-ime', ime + 'px')
        })
      }
      return applied
    })
    expect(await insets.jsonValue()).toEqual([])
    await page.setViewportSize({ width: portrait.height, height: portrait.width })
    await expect.poll(() => insets.jsonValue()).toEqual([0])
    await expect(page.locator('.app')).toHaveCSS('transform', 'none')
    await expect(video).toHaveJSProperty('clientWidth', portrait.height)
    const landscape = (await video.boundingBox())!
    await touchSwipe(page,
      { x: landscape.width * 0.45, y: landscape.height / 2 },
      { x: landscape.width * 0.25, y: landscape.height / 2 },
    )
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeCloseTo(beforeSwipe, 1)
    const timeline = watch.getByRole('slider', { name: '播放进度', exact: true })
    const track = (await timeline.boundingBox())!
    await timeline.tap({ position: { x: track.width * 0.75, y: track.height / 2 } })
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeCloseTo(22.5, 1)
    await watch.locator('.player__play').tap()
    await expect(video).toHaveJSProperty('paused', false)

    await selectFullscreenSpeed(page)
    await watch.locator('.player__danmu-cfg').tap()
    const danmuPanel = page.locator('.danmu-pop')
    await expect(danmuPanel).toBeVisible()
    expect(await danmuPanel.evaluate(element => Boolean(element.closest('.app')))).toBe(true)
    await danmuPanel.locator('input[type="text"]').first().focus()
    expect(requests).toEqual(['/__panda/native/fullscreen'])
    await danmuPanel.locator('.danmu-pop__close').tap()
    await expect(danmuPanel).toBeHidden()

    const exitAt = await video.evaluate((element: HTMLVideoElement) => element.currentTime)
    await watch.locator('.player__bar').getByRole('button', { name: '退出全屏', exact: true }).tap()
    await expect(watch).not.toHaveAttribute('data-fullscreen', '')
    await expect(watch).toHaveAttribute('data-fullscreen-view', '')
    await page.evaluate(() => window.__pandaApplyInsets!(false, () => {
      document.documentElement.style.setProperty('--android-sal', '0px')
    }))
    await page.setViewportSize(portrait)
    await expect(watch).not.toHaveAttribute('data-fullscreen-view', '')
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--android-sal'))).toBe('0px')
    expect(await insets.jsonValue()).toEqual([0])
    await insets.dispose()
    await expect(watch.locator('.mobile-watch__info')).toBeVisible()
    await expect(watch.locator('.player')).toHaveAttribute('data-mini', '')
    expect(await page.locator('.app').evaluate(element => getComputedStyle(element).transform)).toBe('none')
    expect(requests).toEqual(['/__panda/native/fullscreen', '/__panda/native/fullscreen'])
    expect(await video.evaluate((element, previous) => element === previous, original)).toBe(true)
    expect(await watch.locator('.mobile-watch__body').evaluate(element => element.scrollTop)).toBeCloseTo(scrolled)
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeGreaterThan(exitAt)
  } finally {
    await page.setViewportSize(portrait)
  }
})

test('Android tablet keeps the DLNA picker and session across rotation', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android WebView runtime')
  const portrait = { width: 820, height: 1180 }
  const landscape = { width: 1180, height: 820 }
  await page.setViewportSize(portrait)
  const host = await videoHost()
  const origin = host.origin
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, 'android', origin)
  sources.splice(1)
  await page.route(`${origin}/__panda/seg/test-token?*`, route => route.continue())
  const commands: string[] = []
  await page.route(`${origin}/__panda/cast/*`, async route => {
    const request = route.request()
    const action = new URL(request.url()).pathname.split('/').pop()!
    commands.push(action)
    if (action === 'discover') return route.fulfill({ json: { devices: [{ id: 'tv', name: '客厅电视' }] } })
    if (action === 'start') expect(request.postDataJSON()).toMatchObject({ deviceId: 'tv', format: 'mp4' })
    else expect(request.postDataJSON()).toEqual({ id: 'session' })
    return route.fulfill({ json: { id: 'session', name: '客厅电视', position: 14, paused: false, stopped: action === 'stop' } })
  })

  await openInlinePlayer(page, origin)
  const app = page.locator('.app')
  const video = page.locator('.player__video')
  const cast = page.getByRole('button', { name: extra.cast, exact: true })
  const label = cast.getByText(extra.cast, { exact: true })
  const dialog = page.getByRole('dialog', { name: extra.cast })
  const device = dialog.getByRole('button', { name: '客厅电视' })
  await expect(app).toHaveAttribute('data-form-factor', 'tablet')
  await expect(label).toBeVisible()
  await cast.tap()
  await expect(device).toBeVisible()
  await page.setViewportSize(landscape)
  await expect(app).toHaveAttribute('data-form-factor', 'tablet')
  await device.tap()
  await expect(cast).toHaveAttribute('data-active', '')
  await expect(label).toBeVisible()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)

  await page.setViewportSize(portrait)
  await expect(cast).toHaveAttribute('data-active', '')
  await cast.tap()
  await expect(dialog.getByText(/正在投屏至 客厅电视/)).toBeVisible()
  await dialog.getByRole('button', { name: extra.castStop }).tap()
  await expect(dialog).toBeHidden()
  await expect(cast).not.toHaveAttribute('data-active', '')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBe(14)
  expect(commands.filter(action => action !== 'status')).toEqual(['discover', 'start', 'stop'])
})

test('iPhone keeps local playback when AirPlay is dismissed or the relay fails', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', 'iPhone WebKit runtime')
  const host = await videoHost()
  const receiver = await videoHost(castVideo, async () => false)
  page.once('close', () => { host.close(); receiver.close() })
  await page.addInitScript(() => {
    Object.defineProperty(HTMLMediaElement.prototype, 'webkitShowPlaybackTargetPicker', { configurable: true, value() {} })
  })
  const { sources } = await mobileFixture(page, 'ios', host.origin)
  sources.splice(1)
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  await page.route(`${receiver.origin}/play/*`, route => route.continue())
  const released: string[] = []
  let preparations = 0
  await page.route(`${host.origin}/__panda/cast/*`, route => {
    if (route.request().url().endsWith('/prepare')) {
      const id = String(++preparations)
      return route.fulfill({ json: { id, url: `${receiver.origin}/play/${id}.mp4` } })
    }
    released.push(route.request().postDataJSON().id)
    return route.fulfill({ json: {} })
  })
  await openInlinePlayer(page, host.origin)
  const video = page.locator('.player__video')
  const cast = page.getByRole('button', { name: extra.cast, exact: true })
  const dialog = page.locator('.cast-dialog')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 12_000 }).toBeGreaterThan(0)
  await pauseInlineAfterStartup(page)
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 12 })
  await expect(video).toHaveJSProperty('seeking', false)
  const local = await video.getAttribute('src')
  await cast.tap()
  await expect(dialog.getByRole('button', { name: extra.castAirPlay })).toBeEnabled()
  await dialog.getByRole('button', { name: '关闭', exact: true }).tap()
  await expect.poll(() => released).toEqual(['1'])
  await expect(video).toHaveAttribute('src', local!)
  await expect(video).toHaveJSProperty('paused', true)
  await cast.tap()
  await dialog.getByRole('button', { name: extra.castAirPlay }).tap()
  await expect(dialog.getByRole('button', { name: '重试' })).toBeVisible({ timeout: 17_000 })
  await expect.poll(() => released).toEqual(['1', '2'])
  await expect(video).toHaveAttribute('src', local!)
  await expect(page.locator('.player__remote')).toHaveCount(0)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(12, 1)
  await expect(video).toHaveJSProperty('paused', true)
})

test('iPad keeps AirPlay across rotation and returns to the local route on disconnect', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', 'iPad WebKit runtime')
  const host = await videoHost()
  const receiver = await videoHost()
  const origin = host.origin
  page.once('close', () => { host.close(); receiver.close() })
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.addInitScript(() => {
    Object.defineProperty(HTMLMediaElement.prototype, 'webkitShowPlaybackTargetPicker', { configurable: true, value: function (this: HTMLVideoElement) {
      Object.defineProperty(this, 'webkitCurrentPlaybackTargetIsWireless', { configurable: true, writable: true, value: true })
      this.dispatchEvent(new Event('webkitcurrentplaybacktargetiswirelesschanged'))
    } })
  })
  const { sources } = await mobileFixture(page, 'ipados', origin)
  sources.splice(1)
  const relay = receiver.origin + '/play/test/video.mp4'
  await page.route(`${origin}/__panda/seg/test-token?*`, route => route.continue())
  await page.route(relay, route => route.continue())
  const actions: string[] = []
  await page.route(`${origin}/__panda/cast/*`, async route => {
    const action = new URL(route.request().url()).pathname.split('/').pop()!
    actions.push(action)
    if (action === 'prepare') {
      expect(route.request().postDataJSON().url).toContain(`${origin}/__panda/seg/test-token?`)
      return route.fulfill({ json: { id: 'airplay', url: relay } })
    }
    expect(route.request().postDataJSON()).toEqual({ id: 'airplay' })
    return route.fulfill({ json: {} })
  })
  await openInlinePlayer(page, origin)
  const app = page.locator('.app')
  const video = page.locator('.player__video')
  const cast = page.getByRole('button', { name: extra.cast, exact: true })
  const label = cast.getByText(extra.cast, { exact: true })
  await expect(app).toHaveAttribute('data-form-factor', 'tablet')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15000 }).toBeGreaterThanOrEqual(2)
  await revealInlineControls(page)
  await expect(cast).toBeEnabled()
  await expect(label).toBeVisible()
  const local = await video.getAttribute('src')
  const playingAt = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
  await cast.tap()
  const picker = page.getByRole('button', { name: extra.castAirPlay })
  await expect(picker).toBeEnabled()
  expect(await video.getAttribute('src')).toBe(local)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(playingAt + 0.3)
  await expect(page.locator('.player__remote')).toHaveCount(0)
  await page.setViewportSize({ width: 768, height: 1024 })
  await expect(app).toHaveAttribute('data-form-factor', 'tablet')
  await picker.click()
  await expect(cast).toHaveAttribute('data-active', '')
  await expect(label).toBeVisible()
  await page.setViewportSize({ width: 1024, height: 768 })
  await expect(cast).toHaveAttribute('data-active', '')
  await expect(video).toHaveAttribute('src', relay)
  await expect(page.locator('.cast-dialog')).toBeHidden()
  const remote = page.locator('.player__remote')
  await expect(remote).toBeVisible()
  await expect(page.locator('.player__bottom')).toBeHidden()
  await remote.getByRole('button', { name: '暂停', exact: true }).tap()
  await expect(video).toHaveJSProperty('paused', true)
  await remote.locator('.slider__track').tap()
  await expect(remote.locator('time').first()).toHaveText('00:15')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(15, 1)
  await remote.getByRole('button', { name: '快退 10 秒' }).tap()
  await expect(remote.locator('time').first()).toHaveText('00:05')
  await expect(video).toHaveJSProperty('seeking', false)
  await video.evaluate((v: HTMLVideoElement) => {
    Reflect.set(v, 'webkitCurrentPlaybackTargetIsWireless', false)
    v.dispatchEvent(new Event('webkitcurrentplaybacktargetiswirelesschanged'))
  })
  await expect(video).toHaveAttribute('src', /\/__panda\/seg\/test-token\?/)
  await expect(remote).toHaveCount(0)
  await expect(page.locator('.player__bottom')).toBeVisible()
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(5, 1)
  await expect(video).toHaveJSProperty('paused', true)
  await expect.poll(() => actions.join(',')).toBe('prepare,stop')
})

const expectSettingsReady = (page: Page) => expect(page.locator('.app[data-form-factor="phone"] .page__title')).toHaveText('设置')

const openSettings = async (page: Page) => {
  await page.goto(origin + '/#/settings')
  await expectSettingsReady(page)
}

test('mobile settings defer reading route lists until the manager opens', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const reads: string[] = []
  page.on('request', request => {
    const key = new URL(request.url()).pathname.match(/^\/__panda\/storage\/(custom-routes|drpy-routes)$/)?.[1]
    if (key && request.method() === 'GET') reads.push(key)
  })
  await openSettings(page)
  await page.getByRole('button', { name: t.settings.speed, exact: true }).tap()
  await expect(page.getByRole('menu')).toBeVisible()
  await page.evaluate(() => window.__pandaHandleBack?.())
  await expect(page.getByRole('menu')).toBeHidden()
  expect(reads).toEqual([])
  const dialog = page.getByRole('dialog', { name: extra.routeManageTitle })
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: extra.routeManage, exact: true }).tap()
    await expect(dialog.getByText(extra.customRouteBuiltIn, { exact: true })).toBeVisible()
    await expect(dialog.getByText(extra.drpyLine, { exact: true })).toBeVisible()
    expect([...reads].sort()).toEqual(['custom-routes', 'drpy-routes'])
    await page.evaluate(() => window.__pandaHandleBack?.())
    await expect(dialog).toBeHidden()
  }
})

test('focused settings controls and nested Back work on WebViews without WeakRef', async ({ page }) => {
  await mobileFixture(page, 'android')
  await page.setViewportSize({ width: 320, height: 685 })
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'WeakRef') })
  await openSettings(page)
  const manage = page.getByRole('button', { name: extra.routeManage, exact: true })
  const dialog = page.getByRole('dialog', { name: extra.routeManageTitle })
  const back = async () => expect(await page.evaluate(() => window.__pandaHandleBack?.())).toBe('handled')
  for (let i = 0; i < 2; i++) {
    // The focus manager records an active trigger, but skips the document body.
    await manage.focus()
    await manage.press('Enter')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: extra.customRouteAdd, exact: true }).tap()
    await expect(page.locator('.route-settings__add')).toBeVisible()
    await back()
    await expect(dialog).toBeVisible()
    await back()
    await expect(page.locator('.route-settings__dialog')).toHaveCount(0)
  }
  const speed = page.getByRole('button', { name: t.settings.speed, exact: true })
  await speed.tap()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  await expect(menu.getByRole('menuitemradio', { checked: true })).toBeFocused()
  await page.setViewportSize({ width: 685, height: 320 })
  await expect(menu).toBeInViewport({ ratio: 0.99 })
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(speed).toHaveText('2.0×')
  await page.setViewportSize({ width: 320, height: 685 })
  await speed.tap()
  await expect(menu.getByRole('menuitemradio', { name: '2.0×', exact: true })).toHaveAttribute('aria-checked', 'true')
  await back()
  await expect(menu).toBeHidden()
  await expect(speed).toBeFocused()
  const clear = page.getByRole('button', { name: '清空观看历史' })
  await expect(clear).toBeDisabled()
  await page.evaluate(() => window.panda.user.dispatch({
    type: 'history:record', entry: { id: 'db-1001', episode: 1, position: 12, duration: 90, at: Date.now() },
  }))
  await expect(clear).toBeEnabled()
  await clear.focus()
  await clear.press('Enter')
  await expect(page.locator('.dialog')).toBeVisible()
  await back()
  await expect(page.locator('.dialog')).toHaveCount(0)
  await expectSettingsReady(page)
})

test('a new install reads both bundled source manifests during a CDN outage', async ({ page, browserName }) => {
  const { failures, files, requests } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  failures.sourceManifest = true
  const bundled = JSON.parse(readFileSync(join('dist-mobile', 'resources', 'play-sources.json'), 'utf8')) as {
    sources: { enabled: boolean; name: string }[]
  }
  await openSettings(page)
  const [names, drpy] = await page.evaluate(() => Promise.all([window.panda.routes.builtInSources(), window.panda.drpy.get()]))
  expect(requests.filter(host => host === 'cdn.jsdelivr.net')).toHaveLength(2)
  expect(names).toEqual(bundled.sources.filter(source => source.enabled).map(source => source.name))
  expect(drpy.groups).toContainEqual(expect.objectContaining({ kind: 'builtin', name: '爱看', enabled: true }))
  expect(drpy.groups).toContainEqual(expect.objectContaining({ kind: 'builtin', name: '厂长资源', enabled: true }))
  expect(files.has('default-sources-v1')).toBe(false)
  expect(files.has('default-drpy-v1')).toBe(false)
})

test('both cached route lists survive a restart when the CDN returns an HTML error', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const invalid: string[] = []
  let outage = false
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.hostname !== 'cdn.jsdelivr.net') return route.fallback()
    if (outage) {
      invalid.push(url.pathname.split('/').pop()!)
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<html>temporarily unavailable</html>' })
    }
    if (!url.pathname.endsWith('/official-routes.json')) return route.fallback()
    return route.fulfill({ json: { ...drpyRules, version: drpyRules.version + 1,
      sites: drpyRules.sites.map(site => ({ ...site, groupName: '已更新的' + site.groupName })) } })
  })
  const read = () => page.evaluate(async () => {
    const [sources, drpy] = await Promise.all([window.panda.routes.builtInSources(), window.panda.drpy.get()])
    return { sources, groups: drpy.groups.map(group => group.name) }
  })
  const cache = () => ['default-sources-v1', 'default-drpy-v1'].map(key => files.get(key))
  await openSettings(page)
  const online = await read()
  expect(online).toEqual({ sources: ['a', 'b', 'c'], groups: ['已更新的爱看', '已更新的厂长资源'] })
  const saved = cache()
  expect(saved.every(Boolean)).toBe(true)
  outage = true
  await page.reload()
  await expectSettingsReady(page)
  expect(await read()).toEqual(online)
  expect(invalid.sort()).toEqual(['official-routes.json', 'play-sources.json'])
  expect(cache()).toEqual(saved)
})

test('mobile can play a custom source on first launch with the default manifest unavailable', async ({ page, browserName }) => {
  const { failures, files, requests, customCatalogue } = await mobileFixture(page, 'android')
  failures.sourceManifest = true
  failures.bundledManifest = true
  await openSettings(page)
  const names = () => page.evaluate(() => window.panda.routes.builtInSources())
  await expect(names()).rejects.toThrow(extra.defaultSourcesUnavailable)
  expect(files.has('default-sources-v1')).toBe(false)

  await page.evaluate(async () => {
    const routes = window.panda.routes
    const snapshot = await routes.add!('自定义测试线路', 'https://custom.catalog.example.org/repo.json')
    await routes.setEnabled(snapshot.routes[0]!.id, true)
  })
  const playback = () => page.evaluate(id => window.panda.data.playback(id, 1), work)
  customCatalogue.empty = true
  await expect(playback()).rejects.toThrow(extra.defaultSourcesUnavailable)

  customCatalogue.empty = false
  await page.evaluate(() => window.panda.routes.setEnabled(null, false))
  const defaultRequests = requests.filter(host => host === 'cdn.jsdelivr.net').length
  expect(await playback()).toMatchObject({ format: 'hls', builtIn: false })
  expect(requests.filter(host => host === 'cdn.jsdelivr.net')).toHaveLength(defaultRequests)

  failures.sourceManifest = false
  await page.reload()
  await expectSettingsReady(page)
  expect(await names()).toEqual(['a', 'b', 'c'])
  expect(files.has('default-sources-v1')).toBe(true)
  failures.sourceManifest = true
  await page.reload()
  await expectSettingsReady(page)
  expect(await names()).toEqual(['a', 'b', 'c'])
})

test('mobile plays an imported episode during the download and can retry an incomplete catalogue', async ({ page, browserName }) => {
  const host = await videoHost()
  const origin = host.origin
  page.once('close', host.close)
  const { sources, failures } = await mobileFixture(page, 'android', origin)
  failures.bundledManifest = true
  await page.route(`${origin}/__panda/seg/test-token?*`, route => route.continue())
  const customApi = 'https://series.catalog.example.org/vod'
  const download = gate()
  let outage = true
  let downloads = 0
  await page.route(origin + '/__panda/fetch', async route => {
    const upstream = new URL(route.request().postDataJSON().url)
    if (upstream.hostname === 'cdn.jsdelivr.net' && upstream.pathname.endsWith('/play-sources.json')) {
      if (++downloads === 1) await download.wait
      return outage ? route.fulfill({ status: 503 }) : route.fallback()
    }
    if (upstream.hostname.endsWith('douban.com') && upstream.pathname.endsWith('/1001')) {
      return route.fulfill({ json: { id: '1001', type: 'tv', title: '回归剧集', year: '2023' } })
    }
    const api = upstream.origin + upstream.pathname
    const builtIn = sources.some(source => source.api === api)
    if (builtIn || customApi === api) {
      const episodes = ['第1集$https://media.example.org/1.mp4']
      if (builtIn) episodes.push('第2集$https://media.example.org/2.mp4')
      return route.fulfill({ json: { list: [{ vod_id: 1, vod_name: '回归剧集', vod_year: '2023',
        type_name: '电视剧', vod_play_from: 'mp4', vod_play_url: episodes.join('#') }] } })
    }
    return route.fallback()
  })
  await page.goto(origin + '/#/settings')
  await expectSettingsReady(page)
  await page.evaluate(async api => {
    const { routes } = await window.panda.routes.add!('Series', JSON.stringify({ sites: [{ name: 'Series', type: 1, api }] }))
    await window.panda.routes.setEnabled(routes[0]!.id, true)
  }, customApi)

  let early: boolean | undefined
  const first = page.evaluate(id => window.panda.data.playback(id, 1), work).then(result => { early = result.builtIn })
  try {
    await Promise.all([expect.poll(() => early, { timeout: 4_000 }).toBe(false), first])
    expect(downloads).toBe(1)
  } finally { download.open() }

  const availability = () => page.evaluate(id => window.panda.data.availability(id, 2), work)
  await expect(availability()).rejects.toThrow(extra.defaultSourcesUnavailable)
  await expect(page.evaluate(id => window.panda.data.sources(id, 2), work)).rejects.toThrow(extra.defaultSourcesUnavailable)
  await page.evaluate(id => { location.hash = '#/play/' + id + '/2' }, work)
  const error = page.locator('.player__error')
  await expect(error.getByText(extra.defaultSourcesUnavailable, { exact: true })).toBeVisible()

  outage = false
  await expect.poll(() => availability().catch(() => null), { timeout: 12_000, intervals: [500] }).toMatchObject({ episodes: 2 })
  await error.getByRole('button', { name: '重试' }).click()
  const video = page.locator('video')
  await expect(video).toHaveAttribute('src', new RegExp(Buffer.from('https://media.example.org/2.mp4').toString('base64url')), { timeout: 12_000 })
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), { timeout: 12_000 }).toBeGreaterThan(0)
  expect(downloads).toBe(2)
})

test('mobile keeps imported HLS filtering independent of the default manifest', async ({ page, browserName }) => {
  const { sources, playlist } = await mobileFixture(page, 'android')
  const customApi = 'https://custom-hls.catalog.example.org/vod'
  const media = 'https://media.example.org/episode.m3u8'
  playlist.manifests.set(media, ['#EXTM3U', '#EXT-X-TARGETDURATION:10',
    ...Array.from({ length: 10 }, (_, i) => `#EXTINF:10,\ncore/${i}.ts`),
    '#EXT-X-DISCONTINUITY', '#EXTINF:10,', 'other/end.ts', '#EXT-X-ENDLIST'].join('\n'))
  await page.route(origin + '/__panda/fetch', route => {
    const upstream = new URL(route.request().postDataJSON().url)
    if (upstream.hostname === 'cdn.jsdelivr.net' && upstream.pathname.endsWith('/play-sources.json')) {
      return route.fulfill({ json: { version: bundledRules.version + 2, verifiedAt: '2026-12-09', maxDropRatio: 0.15, foreignBlockMaxSeconds: 0, sources: sources.slice(0, 1) } })
    }
    if ([customApi, sources[0]!.api].includes(upstream.origin + upstream.pathname)) {
      return route.fulfill({ json: { list: [{ vod_id: 1, vod_name: '回归影片', vod_year: '2023',
        type_name: '电影', vod_play_from: 'fixture', vod_play_url: '正片$' + media }] } })
    }
    return route.fallback()
  })
  await openSettings(page)
  const importedKey = await page.evaluate(async ({ id, api }) => {
    const { routes } = await window.panda.routes.add!('HLS', JSON.stringify({ sites: [{ name: 'HLS', type: 1, api }] }))
    await window.panda.routes.setEnabled(routes[0]!.id, true)
    return (await window.panda.data.sources(id, 1)).list.find(source => source.name === 'HLS')!.key
  }, { id: work, api: customApi })
  const manifest = (from: string) => page.evaluate(async ({ id, from }) => {
    const playback = await window.panda.data.playbackFrom(id, 1, from)
    return { seconds: playback.duration, text: await (await fetch(playback.url)).text() }
  }, { id: work, from })
  const mixed = await manifest(importedKey)
  expect(mixed.seconds).toBe(100)
  expect(mixed.text.match(/^#EXTINF:/gm)).toHaveLength(10)
  expect((await manifest('a')).seconds).toBe(110)
  await page.evaluate(() => window.panda.routes.setEnabled(null, false))
  expect(await manifest(importedKey)).toEqual(mixed)
})

test('mobile DRPY switches from a local JS file to a remote JS address without pasting rules', async ({ page }) => {
  const { files } = await mobileFixture(page, 'android')
  await openSettings(page)
  await page.getByRole('button', { name: extra.routeManage, exact: true }).click()
  const settings = page.getByRole('dialog', { name: extra.routeManageTitle })
  await settings.getByRole('button', { name: extra.customRouteAdd, exact: true }).click()
  const form = page.getByRole('dialog', { name: extra.customRouteAddTitle })
  const tab = form.getByRole('tab', { name: extra.customRouteAddDrpy, exact: true })
  await tab.click()
  await expect(tab).toHaveCSS('color', await form.locator('.dialog__title').evaluate(title => getComputedStyle(title).color))
  await expect(form.locator('.drpy-upload__primary, textarea')).toHaveCount(0)
  const address = form.getByRole('textbox', { name: extra.drpyRemoteInput, exact: true })
  await expect(address).toHaveAttribute('placeholder', '或输入远程 JS 地址')
  const submit = form.getByRole('button', { name: extra.customRouteAdd, exact: true })
  await expect(address).toHaveAttribute('type', 'url')
  await expect(submit).toBeDisabled()
  await address.fill('{"sites":[]}')
  await expect(submit).toBeDisabled()
  await address.fill('https://custom.catalog.example.org/old.json')
  const picker = form.locator('input[type=file]')
  await expect(picker).toHaveAttribute('accept', /^\.js,/)
  await picker.setInputFiles({ name: 'old.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(drpyRules)) })
  await expect(form.getByRole('alert')).toHaveText(extra.drpyFileType)
  await expect(submit).toBeDisabled()
  await picker.setInputFiles({ name: 'renamed.js', mimeType: 'text/javascript', buffer: Buffer.from(JSON.stringify(drpyRules)) })
  await expect(form.getByRole('alert')).toHaveText(extra.drpyScriptFormat)
  await expect(submit).toBeDisabled()
  const fileName = 'local-'.repeat(16) + 'example.JS'
  await picker.setInputFiles({
    name: fileName, mimeType: 'application/javascript', buffer: Buffer.from(drpyRules.sites[0].ext.script),
  })
  await expect(form.getByText(fileName, { exact: true })).toBeVisible()
  await expect(address).toHaveValue('')
  expect(await form.locator('.route-settings__body').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  const url = 'https://custom.catalog.example.org/drpy.js'
  await address.fill(url)
  await expect(form.getByText(fileName, { exact: true })).toHaveCount(0)
  await expect(address).toHaveCSS('outline-color', await address.evaluate(el => getComputedStyle(el).color))
  await submit.click()
  await expect(settings.getByText('远程测试线路', { exact: true })).toBeVisible()
  expect(JSON.parse(files.get('drpy-routes')!).groups).toMatchObject([{ name: '远程测试线路', kind: 'remote', url }])
})

test('tablets import the 厂长资源 DRPY script from the file picker', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 820, height: 1180 })
  const android = browserName === 'chromium'
  await mobileFixture(page, android ? 'android' : 'ipados')
  await page.goto(origin + '/#/settings')
  await expect(page.locator('.app')).toHaveAttribute('data-form-factor', 'tablet')
  await page.getByRole('button', { name: extra.routeManage, exact: true }).click()
  const settings = page.getByRole('dialog', { name: extra.routeManageTitle })
  await settings.getByRole('button', { name: extra.customRouteAdd, exact: true }).click()
  const form = page.getByRole('dialog', { name: android ? extra.customRouteAddTitle : extra.drpyUploadSubmit })
  if (android) await form.getByRole('tab', { name: extra.customRouteAddDrpy, exact: true }).click()
  await form.locator('input[type=file]').setInputFiles('resources/drpy/changzhang.js')
  await expect(form.getByText('changzhang.js', { exact: true })).toBeVisible()
  await form.getByRole('button', { name: extra.customRouteAdd, exact: true }).click()
  await settings.getByRole('button', { name: fmt(extra.customRouteViewNamed, { name: 'changzhang' }), exact: true }).click()
  await expect(page.locator('.drpy-site')).toContainText('厂长资源')
})

test('mobile TVBox child menu wraps long names and stays above the route dialog', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const { files } = await mobileFixture(page, 'android')
  const url = 'https://custom.catalog.example.org/repo.json'
  const name = '海外备用线路合集（支持高清与超高清）ABCDEFGHIJKLMNOP'
  const other = Array.from({ length: 12 }, (_, i) => ({ name: '子仓 ' + i, url: url + '?' + i }))
  const input = JSON.stringify({ urls: [{ name: '主仓', url }, { name, url: url + '?second' }, ...other] })
  await openSettings(page)
  const bars = (right: number, bottom: number) => page.evaluate(({ right, bottom }) => {
    const style = document.documentElement.style
    style.setProperty('--android-sat', '24px')
    style.setProperty('--android-sar', right + 'px')
    style.setProperty('--android-sab', bottom + 'px')
  }, { right, bottom })
  const menu = page.getByRole('menu')
  await bars(0, 48)
  await page.evaluate(config => window.panda.routes.add!('合集', config), input)
  await page.getByRole('button', { name: extra.routeManage, exact: true }).tap()
  await page.getByRole('button', { name: '查看「合集」' }).tap()
  const trigger = page.getByRole('button', { name: extra.customRouteChildLabel, exact: true })
  await expect(trigger).toHaveText(extra.customRouteChild)
  await trigger.tap()
  const option = page.getByRole('menuitemradio', { name, exact: true })
  await expect(option).toBeInViewport({ ratio: 1 })
  await expect(menu).toHaveCSS('opacity', '1')
  await expect.poll(() => menu.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return rect.top >= 24 && rect.bottom <= innerHeight - 48
  })).toBe(true)
  expect(await option.evaluate(item => item.scrollWidth <= item.clientWidth + 1 && item.clientHeight >= 44)).toBe(true)
  expect(await option.locator('.menu__text').evaluate(text => text.scrollWidth <= text.clientWidth + 1)).toBe(true)
  await option.tap()
  await expect(trigger).toHaveText(name)
  await expect(trigger).toBeInViewport({ ratio: 1 })
  expect(JSON.parse(files.get('custom-routes')!).routes[0].childUrl).toBe(url + '?second')
  await page.setViewportSize({ width: 568, height: 320 })
  await bars(48, 0)
  await trigger.tap()
  await expect(option).toBeChecked()
  await expect(option.locator('.menu__check')).toBeInViewport()
  await menu.getByRole('menuitemradio').last().scrollIntoViewIfNeeded()
  await expect.poll(() => menu.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return rect.top >= 24 && rect.right <= innerWidth - 48
  })).toBe(true)
  await page.keyboard.press('Escape')
  await expect(option).toBeHidden()
  await expect(trigger).toBeFocused()
  await expect(page.getByRole('dialog', { name: extra.customRouteDetail })).toBeVisible()
})

test('mobile imports a TVBox repository together with a CMS portal and opens the XML source', async ({ page, browserName }) => {
  const { files, playlist } = await mobileFixture(page, 'android')
  const input = 'https://custom.catalog.example.org/repo.json\nportal.example.org'
  await openSettings(page)
  await page.getByRole('button', { name: extra.routeManage, exact: true }).click()
  const settings = page.getByRole('dialog', { name: extra.routeManageTitle })
  await settings.getByRole('button', { name: extra.customRouteAdd, exact: true }).click()
  const form = page.getByRole('dialog', { name: extra.customRouteAddTitle })
  await expect(form.getByRole('tab')).toHaveText(['常规线路', 'DRPY 线路'])
  await form.getByRole('tab', { name: 'DRPY 线路', exact: true }).click()
  await expect(form.getByRole('button', { name: extra.drpyUploadFile, exact: true })).toBeVisible()
  await expect(form.getByRole('button', { name: extra.customRouteAdd, exact: true })).toBeDisabled()
  await form.getByRole('tab', { name: '常规线路', exact: true }).click()
  await form.getByLabel(extra.customRouteName).fill('混合线路')
  await form.getByLabel(extra.customRouteConfig).fill(input)
  await form.getByRole('button', { name: extra.customRouteAdd, exact: true }).click()
  await settings.getByRole('button', { name: '启用「混合线路」' }).click()
  await expect(settings.getByRole('button', { name: '禁用「混合线路」' })).toBeVisible()
  await settings.getByRole('button', { name: '禁用「内置第三方片源」' }).click()
  await expect(settings.getByRole('button', { name: '启用「内置第三方片源」' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: extra.routeManage, exact: true })).toBeVisible()
  const { list } = await page.evaluate(id => window.panda.data.sources(id, 1), work)
  expect(list.map(row => row.name).sort()).toEqual(['xml.example.org', '仓库 HTTP 片源'])
  const source = list.find(row => row.name === 'xml.example.org')!
  const playback = await page.evaluate(({ id, key }) => window.panda.data.playbackFrom(id, 1, key), { id: work, key: source.key })
  expect(playback).toMatchObject({ sourceKey: source.key, format: 'hls' })
  const segment = new URL(playlist.contents.split('\n').find(line => line.startsWith(origin))!)
  expect(Buffer.from(segment.searchParams.get('u')!, 'base64url').toString('utf8')).toBe('https://xml.example.org/video.ts')
  expect(segment.searchParams.get('public')).toBe('1')
  expect(JSON.parse(files.get('custom-routes')!)).toMatchObject({ routes: [{ configText: input, enabled: true }] })
})

test('mobile startup skips sources that return a catalogue and playlist but cannot deliver media', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const probed: string[] = []
  await page.route(origin + '/__panda/seg/test-token?*', route => {
    const url = new URL(route.request().url())
    const media = new URL(Buffer.from(url.searchParams.get('u')!, 'base64url').toString())
    probed.push(media.pathname)
    return media.pathname === '/c.mp4'
      ? route.fulfill({ body: castVideo, contentType: 'video/mp4' })
      : route.fulfill({ status: 503, body: 'Unavailable' })
  })
  await openSettings(page)
  const chosen = await page.evaluate(id => window.panda.data.playback(id, 1), work)
  expect(chosen.sourceKey).toBe('c')
  expect(probed).toEqual(expect.arrayContaining(['/a.mp4', '/c.mp4']))
})

test('mobile startup keeps trying after six failed lines and reuses the successful probe', async ({ page, browserName }) => {
  const { sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  sources.splice(0, sources.length, ...Array.from({ length: 7 }, (_, i) => {
    const key = 's' + (i + 1)
    return { key, name: key, api: 'https://' + key + '.fixture.example.org/vod', enabled: true,
      priority: i + 1, adPaths: [], fingerprints: [] }
  }))
  const probes: string[] = []
  await page.route('**/__panda/seg/**', route => {
    const url = new URL(route.request().url())
    const upstream = new URL(Buffer.from(url.searchParams.get('u')!, 'base64url').toString())
    probes.push(upstream.pathname)
    return upstream.pathname === '/s7.mp4'
      ? route.fulfill({ body: castVideo, contentType: 'video/mp4' })
      : route.fulfill({ status: 503 })
  })
  await openSettings(page)
  const result = await page.evaluate(async id => {
    const { list } = await window.panda.data.sources(id, 1)
    const results = await Promise.all([window.panda.data.playback(id, 1), window.panda.data.playback(id, 1)])
    const reused = await window.panda.data.playback(id, 1)
    return { count: list.length, keys: [...results, reused].map(playback => playback.sourceKey) }
  }, work)
  expect(result).toEqual({ count: 7, keys: ['s7', 's7', 's7'] })
  expect(probes).toHaveLength(7)
})

test('a slow default catalogue cannot block playback or change the requested episode', async ({ page, browserName }) => {
  const { sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  sources.pop()
  const slow = gate()
  const entered = gate()
  await page.route(origin + '/__panda/fetch', async route => {
    const url = new URL((route.request().postDataJSON() as { url: string }).url)
    if (url.pathname.endsWith('/1001')) {
      return route.fulfill({ json: { id: '1001', title: '回归影片', type: 'tv', year: '2023', episodes_count: 3 } })
    }
    if (url.hostname.endsWith('.fixture.example.org') && url.pathname === '/vod') {
      const key = url.hostname[0]
      const numbers = key === 'b' ? ['第3集上', '第2集', '第1集'] : ['第1集', '第2集', '第3集']
      if (key === 'a') { entered.open(); await slow.wait }
      const entries = numbers.map(name => name + '$https://media.fixture.example.org/' + key + name[1] + '.mp4')
      return route.fulfill({ json: { list: [{ vod_id: '1', vod_name: '回归影片', vod_year: '2023',
        type_name: '电视剧', vod_play_from: 'fixture', vod_play_url: entries.join('#') }] } })
    }
    return route.fallback()
  })
  await openSettings(page)
  let url: string | undefined
  const pending = page.evaluate(id => window.panda.data.playback(id, 1), work)
    .then(result => {
      url = Buffer.from(new URL(result.url).searchParams.get('u')!, 'base64url').toString()
    })
  try {
    await entered.wait
    await expect.poll(() => url, { timeout: 5_000 }).toBe('https://media.fixture.example.org/b1.mp4')
  } finally { slow.open(); await pending }
})

test('mobile shows verified episodes while built-in DRPY loads, starts it and switches back while paused', async ({ page, browserName }) => {
  await checkBuiltinDrpySwitch(page, browserName === 'webkit' ? 'ios' : 'android')
})

test('iPad switches to an extensionless DRPY MP4 and preserves the paused position', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', 'iPadOS WebKit')
  await page.setViewportSize({ width: 1024, height: 768 })
  await checkBuiltinDrpySwitch(page, 'ipados')
})

test('iPadOS 15.3 opens and reselects the official MP4 with legacy browser APIs', async ({ page, browserName }) => {
  test.skip(browserName !== 'webkit', 'iPadOS WebKit')
  await page.setViewportSize({ width: 810, height: 1080 })
  await useIPadOS15Capabilities(page)
  await page.addInitScript(() => { Reflect.deleteProperty(window, 'WebAssembly') })
  await checkBuiltinDrpySwitch(page, 'ipados')
  expect(await page.evaluate(() => typeof WebAssembly)).toBe('undefined')
})

async function checkBuiltinDrpySwitch(page: Page, platform: 'android' | 'ios' | 'ipados') {
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, platform, host.origin)
  sources.splice(1)
  const user = initialUserState()
  user.settings.muted = true
  files.set(primary, JSON.stringify(user))
  const title = gate()
  const media: string[] = []
  const formats = new Set<string | null>()
  let linesRequested = false
  await page.route(host.origin + '/__panda/seg/test-token?*', route => {
    const params = new URL(route.request().url()).searchParams
    media.push(Buffer.from(params.get('u')!, 'base64url').toString())
    formats.add(params.get('format'))
    return route.continue()
  })
  await page.route(host.origin + '/__panda/fetch', async route => {
    const upstream = new URL(route.request().postDataJSON().url)
    if (upstream.pathname.endsWith('/1001')) return route.fulfill({ json: {
      id: '1001', type: 'tv', title: '回归剧集', year: '2023', episodes_count: 4,
    } })
    if (upstream.hostname === 'a.fixture.example.org') return route.fulfill({ json: { list: [{
      vod_id: '1', vod_name: '回归剧集', vod_year: '2023', type_name: '电视剧', vod_play_from: 'fixture',
      vod_play_url: '第1集$https://media.fixture.example.org/1.mp4#第2集$https://media.fixture.example.org/2.mp4',
    }] } })
    if (upstream.hostname !== 'www.ikanpp.com') return route.fallback()
    if (upstream.pathname === '/search') return route.fulfill({ body: '<a href="/title/ik1001"><img alt="回归剧集"></a>' })
    if (upstream.pathname === '/title/ik1001') {
      await title.wait
      return route.fulfill({ body: '<h1>回归剧集</h1><title>回归剧集 (2023)</title>' })
    }
    if (upstream.pathname === '/api/lines') {
      linesRequested = true
      return route.fulfill({ json: { lines: [{ sourceId: 'official:s', sourceName: '4K极速',
        episodes: [1, 2, 3].map(number => ({ name: '第' + number + '集', url: '/api/play?line=official%3As&exact=1&ep=' + number })),
      }] } })
    }
    if (upstream.pathname === '/__fortress/play-session') return route.fulfill({
      headers: { 'x-upstream-headers': JSON.stringify({ 'set-cookie': 'play_session=fixture; Path=/' }) }, json: { ok: true },
    })
    if (upstream.pathname === '/api/play') return route.fulfill({ json: {
      url: 'https://media.fixture.example.org/official-' + upstream.searchParams.get('ep'), kind: 'mp4', line: 'official:s',
    } })
    return route.fallback()
  })
  const strip = page.getByRole('link', { name: /^第\d+集$/ })
  try {
    await page.goto(host.origin + '/#/detail/' + work)
    await expect(strip).toHaveCount(2)
    await expect.poll(() => linesRequested).toBe(true)
    expect(media).toEqual([])
  } finally { title.open() }
  await expect(strip).toHaveCount(3)
  const video = page.locator('.player__video')
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThanOrEqual(2)
  // This short fixture can already be inside the next-episode preload window on WebKit.
  expect(media[0]).toBe('https://media.fixture.example.org/official-1')
  const startup = media.filter(url => url !== 'https://media.fixture.example.org/official-2')
  expect([...new Set(startup)]).toEqual(['https://media.fixture.example.org/official-1'])
  expect([...formats]).toEqual(['mp4'])
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.5)
  await pauseInlineAfterStartup(page)
  const position = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
  const lines = await page.evaluate(id => window.panda.data.sources(id, 1), work)
  const official = lines.list.find(line => line.name.includes('爱看'))!
  expect(lines.current).toBe(official.key)
  const probes = () => page.evaluate(async () => (await window.panda.sources.metrics()).events
    .filter(event => event.stage === 'alignment-prepare').length)
  for (const target of [lines.list.find(line => line.key === 'a')!, official]) {
    const before = await probes()
    await page.getByRole('button', { name: extra.line, exact: true }).tap()
    await page.getByRole('menuitemradio', { name: target.name, exact: true }).tap()
    await expect.poll(() => page.evaluate(async key => (await window.panda.sources.metrics()).events.some(event =>
      event.stage === 'switch' && event.outcome === 'ready' && event.sourceKey === key), target.key), { timeout: 15000 }).toBe(true)
    expect(await page.evaluate(async id => (await window.panda.data.sources(id, 1)).current, work)).toBe(target.key)
    await expect(video).toHaveJSProperty('paused', true)
    expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(position, 1)
    // Both URLs serve the same MP4. Learning its duration adds no new offsets.
    expect(await probes() - before).toBeLessThanOrEqual(1)
    const health = await page.evaluate(id => window.panda.sources.health(id), work)
    expect(health.globals.filter(entry => entry.failure.alignment)).toEqual([])
  }
  await page.getByRole('button', { name: extra.line, exact: true }).tap()
  await page.getByRole('menuitemradio', { name: 'a', exact: true }).tap()
  await expect.poll(() => page.evaluate(async id => (await window.panda.data.sources(id, 1)).current, work)).toBe('a')
  await strip.nth(1).tap()
  await expect.poll(() => page.evaluate(async id => (await window.panda.data.sources(id, 2)).current, work)).toBe('a')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.3)
  await strip.nth(2).tap()
  await expect(page.locator('.player__error')).toContainText(extra.manualLineFailed)
  expect(media.some(url => url.endsWith('official-3'))).toBe(false)
  await page.getByRole('button', { name: extra.chooseLine, exact: true }).tap()
  await page.getByRole('menuitemradio', { name: extra.automaticLine, exact: true }).tap()
  await expect.poll(() => page.evaluate(async id => (await window.panda.data.sources(id, 3)).current, work)).toBe(official.key)
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.3)
}

test('mobile late catalogue responses extend the line menu and preserve the inline player', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const base = host.origin
  await mobileFixture(page, 'android', base)
  await page.route(`${base}/__panda/seg/*`, route => route.continue())
  const late = gate()
  const slow = gate()
  await page.route(base + '/__panda/fetch', async route => {
    const url = new URL((route.request().postDataJSON() as { url: string }).url)
    if (url.pathname.endsWith('/1001')) return route.fulfill({ json: {
      id: '1001', title: '回归影片', type: 'tv', year: '2023', episodes_count: 3,
    } })
    if (!url.hostname.endsWith('.catalogue.example.org')) return route.fallback()
    const name = url.hostname.split('.')[0]
    if (name === 'late') await late.wait
    if (name === 'slow') { await slow.wait; return route.fulfill({ json: { list: [] } }) }
    return route.fulfill({ json: { list: [{
      vod_id: name, vod_name: '回归影片', vod_year: '2023', type_name: name === 'late' ? '电视剧' : '古装',
      vod_play_from: 'main', vod_play_url: Array.from({ length: 3 }, (_, i) =>
        `${name === 'early' ? '[1.7GB]Show.S01E0' + (i + 1) + '.mp4【4K】' : '第' + (i + 1) + '集'}$https://media.fixture.example.org/${name}${i + 1}.mp4`).join('#'),
    }] } })
  })
  await page.goto(base + '/#/settings')
  await expect(page.locator('.settings__body')).toBeVisible()
  await page.evaluate(async () => {
    const config = JSON.stringify({ sites: ['early', 'late', 'slow'].map(name => ({
      key: name, name, type: 1, api: `https://${name}.catalogue.example.org/api.php/provide/vod/`,
    })) })
    const { routes: [route] } = await window.panda.routes.add!('目录合并', config)
    await window.panda.routes.setEnabled(route.id, true)
    await window.panda.routes.setEnabled(null, false)
  })
  try {
    await openInlinePlayer(page, base)
    const video = page.locator('video')
    await video.evaluate(v => Reflect.set(v, 'catalogueNode', true))
    const before = await page.evaluate(id => window.panda.data.sources(id, 1), work)
    expect(before.list.map(source => source.name)).toEqual(['early'])
    // Release the network response before its production catalogue deadline.
    // WebKit's media preparation can outlast that deadline on a busy runner.
    late.open()
    await expect.poll(() => page.evaluate(async id => (await window.panda.data.sources(id, 1)).list.map(source => source.name).sort(), work),
      { timeout: 3_000 }).toEqual(['early', 'late'])
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2)
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.5)
    await video.evaluate((v: HTMLVideoElement) => v.pause())
    const position = await video.evaluate((v: HTMLVideoElement) => v.currentTime)
    await page.getByRole('button', { name: extra.line, exact: true }).click()
    await expect(page.getByRole('menuitemradio', { name: 'late', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    expect(await page.evaluate(async id => (await window.panda.data.sources(id, 1)).current, work)).toBe(before.current)
    expect(await video.evaluate(v => Reflect.get(v, 'catalogueNode'))).toBe(true)
    await expect(video).toHaveJSProperty('paused', true)
    expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(position, 1)
  } finally { late.open(); slow.open() }
})

test('Android plugin settings show a plain cloud management button and isolate provider login states', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android native login protocol')
  const { files } = await mobileFixture(page, 'android')
  const accounts = new Set<string>()
  const actions: string[] = []
  let approved = false
  let shareCloud = false
  const providerName = (id: string) => id === 'quark' ? '夸克网盘' : id === 'baidu' ? '百度网盘' : id
  await page.route(origin + '/__panda/spider/*', async route => {
    const operation = new URL(route.request().url()).pathname.split('/').at(-1)!
    const payload = route.request().postDataJSON() as { scope: string; scopes: string[]; provider: string; spec: unknown; shareCloud: boolean }
    if (operation === 'review') return route.fulfill({ json: { scope: payload.scope, spec: payload.spec, sha256: 'a'.repeat(64), approved, shareCloud } })
    if (operation === 'approve') {
      shareCloud = payload.shareCloud
      approved = true
      return route.fulfill({ json: {} })
    }
    if (operation === 'configure') return route.fulfill({ json: {} })
    if (operation === 'cloud-state') return route.fulfill({ json: { states: Object.fromEntries(payload.scopes.map(scope => [scope,
      CLOUD_DRIVE_PROVIDERS.map(provider => ({ provider, name: providerName(provider), loggedIn: accounts.has(provider), supported: provider !== 'alipan', browserLogin: true, credentialKind: 'Cookie' })),
    ])) } })
    if (operation.startsWith('cloud-')) {
      expect(approved).toBe(true)
      actions.push(operation + ':' + payload.provider)
      if (operation === 'cloud-save') accounts.add(payload.provider)
      if (operation === 'cloud-logout') accounts.delete(payload.provider)
      return route.fulfill({ json: {} })
    }
    return route.fulfill({ status: 400, json: { error: 'Unexpected native operation' } })
  })
  await openSettings(page)
  await page.evaluate(async () => {
    await window.panda.routes.add!('网盘仓库', JSON.stringify({ spider: 'https://box.example.org/plugin.jar', sites: [
      { key: 'cloud', name: '木偶网盘', type: 3, api: 'csp_AiNewMuOuGuard' },
      { key: 'config', name: '配置中心', type: 3, api: 'csp_PanConfigGuard', searchable: 0 },
    ] }))
  })
  await page.reload()
  await page.getByRole('button', { name: extra.routeManage, exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '查看「网盘仓库」', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: extra.tvBoxPlugins, exact: true }).click()
  const plugins = page.getByRole('dialog', { name: extra.tvBoxPlugins })
  await expect(plugins.getByText(extra.tvBoxPluginStatus + extra.tvBoxPending, { exact: true })).toBeVisible()
  await expect(plugins.getByLabel(extra.tvBoxPluginSource)).toHaveValue('https://box.example.org/plugin.jar')
  await expect(plugins.getByLabel(extra.tvBoxFingerprint)).toHaveValue('a'.repeat(64))
  await plugins.getByRole('button', { name: extra.tvBoxApprove, exact: true }).click()
  await expect(plugins.getByText(extra.tvBoxPluginStatus + extra.tvBoxApproved, { exact: true })).toBeVisible()
  expect(shareCloud).toBe(false)
  await plugins.getByRole('button', { name: extra.tvBoxAllowCloud, exact: true }).click()
  await expect(plugins.getByRole('button', { name: extra.tvBoxRevokeCloud })).toBeVisible()
  expect(shareCloud).toBe(true)
  const management = plugins.locator('.setrow').filter({ has: page.getByText(extra.cloudDriveLogin, { exact: true }) })
  expect((await management.textContent())?.replace(/\s/g, '')).toBe(extra.cloudDriveLogin + extra.cloudDriveManage)
  await management.getByRole('button', { name: extra.cloudDriveManage, exact: true }).click()
  const manager = page.getByRole('dialog', { name: extra.cloudDriveLogin })
  const quark = manager.locator('.cloud-drives__row').filter({ hasText: '夸克网盘' })
  const baidu = manager.locator('.cloud-drives__row').filter({ hasText: '百度网盘' })
  const alipan = manager.locator('.cloud-drives__row').filter({ hasText: 'alipan' })
  await expect(alipan.locator('.cloud-drives__status')).toHaveText(extra.cloudDriveUnsupported)
  await expect(alipan.getByRole('button', { name: 'alipan' + extra.cloudDriveLogIn, exact: true })).toBeDisabled()
  await expect(quark.locator('.cloud-drives__status')).toHaveText(extra.cloudDriveLoggedOut)
  await quark.getByRole('button', { name: '夸克网盘' + extra.cloudDriveLogIn, exact: true }).click()
  expect(actions).toContain('cloud-login:quark')
  await expect(quark.locator('.cloud-drives__status')).toHaveText(extra.cloudDriveLoggedOut)
  await quark.getByRole('button', { name: '夸克网盘' + extra.cloudDriveCredential, exact: true }).click()
  const credentials = page.getByRole('dialog', { name: '夸克网盘' + extra.cloudDriveCredential, exact: true })
  await expect(credentials.locator('textarea')).toBeVisible()
  await expect(credentials.locator('textarea')).toBeFocused()
  await credentials.locator('textarea').fill('__pus=cancelled-account')
  await credentials.getByRole('button', { name: '取消', exact: true }).click()
  await expect(credentials).toHaveCount(0)
  await expect(manager).toBeVisible()
  await expect(quark.getByRole('button', { name: '夸克网盘' + extra.cloudDriveCredential, exact: true })).toBeFocused()
  expect(actions).not.toContain('cloud-save:quark')
  await quark.getByRole('button', { name: '夸克网盘' + extra.cloudDriveCredential, exact: true }).click()
  await expect(credentials.locator('textarea')).toHaveValue('')
  expect(await page.evaluate(() => window.__pandaHandleBack!())).toBe('handled')
  await expect(credentials).toHaveCount(0)
  await expect(manager).toBeVisible()
  await quark.getByRole('button', { name: '夸克网盘' + extra.cloudDriveCredential, exact: true }).click()
  await credentials.locator('textarea').fill('__pus=fixture-account')
  await credentials.getByRole('button', { name: extra.cloudDriveSave, exact: true }).click()
  await expect(credentials).toHaveCount(0)
  await expect(quark.locator('.cloud-drives__status')).toHaveText(extra.cloudDriveLoggedIn)
  await expect(baidu.locator('.cloud-drives__status')).toHaveText(extra.cloudDriveLoggedOut)
  expect(files.get('custom-routes')).not.toContain('fixture-account')
  await quark.getByRole('button', { name: extra.cloudDriveLogOut, exact: true }).click()
  await expect(quark.locator('.cloud-drives__status')).toHaveText(extra.cloudDriveLoggedOut)
  await manager.getByRole('button', { name: '返回', exact: true }).click()
  await expect(plugins.getByText(extra.tvBoxPluginStatus + extra.tvBoxApproved, { exact: true })).toBeVisible()
  await plugins.getByRole('button', { name: extra.tvBoxRevokeCloud }).click()
  await expect(plugins.getByRole('button', { name: extra.tvBoxAllowCloud })).toBeVisible()
  expect(shareCloud).toBe(false)
})

test('iOS shows readonly built-in DRPY, uploads self-authored JS from Add and plays while built-ins are disabled', async ({ page }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const base = host.origin
  const { files } = await mobileFixture(page, 'ios', base)
  const user = initialUserState()
  user.settings.muted = true
  files.set(primary, JSON.stringify(user))
  await page.route(base + '/__panda/seg/test-token?*', route => route.continue())
  const script = [
    'var rule = {',
    "  title: '苹果测试站', host: 'https://drpy.fixture.example.org',",
    "  class_name: '电影', class_url: 'movie', searchUrl: '/search?q=**',",
    "  搜索: async function(input, ctx) { return { page: 1, pagecount: 1, list: [{ vod_id: '1', vod_name: '回归影片' }] }; },",
    "  二级: async function(input, ctx) { return { vod_id: '1', vod_name: '回归影片', vod_year: '2023', type_name: '电影', vod_play_from: 'DRPY 官方', vod_play_url: '正片$entry' }; },",
    "  lazy: async function(input, ctx) { return { parse: 0, url: 'https://media.fixture.example.org/a.mp4' }; },",
    '};',
  ].join('\n')
  const builtInLine = '内置 DRPY 线路'
  await page.goto(base + '/#/settings')
  await expect(page.locator('.settings__body')).toBeVisible()
  expect(await page.evaluate(() => ({
    add: typeof window.panda.routes.add,
    plugins: typeof window.panda.routes.plugins,
    cloud: typeof window.panda.routes.cloudDrives,
    drpy: typeof window.panda.drpy.upload,
  }))).toEqual({ add: 'undefined', plugins: 'undefined', cloud: 'undefined', drpy: 'function' })
  await page.getByRole('button', { name: extra.routeManage, exact: true }).click()
  const settings = page.getByRole('dialog', { name: extra.routeManageTitle })
  await expect(settings.getByRole('button', { name: '查看「内置第三方片源」', exact: true })).toBeVisible()
  expect(extra.drpyLine).toBe(builtInLine)
  await expect(settings.getByRole('button', { name: extra.customRouteAdd, exact: true })).toBeVisible()
  const listRows = settings.locator('.route-settings__body > .setrow')
  await expect(listRows.first()).toContainText(builtInLine)
  const drpyRow = listRows.filter({ hasText: builtInLine })
  await expect(drpyRow.locator('button')).toHaveText([extra.customRouteView, extra.customRouteDisable])
  await drpyRow.getByRole('button', { name: fmt(extra.customRouteViewNamed, { name: builtInLine }), exact: true }).click()
  const drpyView = page.getByRole('dialog', { name: extra.drpyViewTitle })
  await expect(drpyView.locator('.setrow').first()).toContainText(builtInLine)
  await expect(drpyView.locator('.setrow').first()).toContainText(extra.drpyBuiltInEnabled)
  await expect(drpyView.getByText('内置 DRPY 线路仅供查看', { exact: false })).toHaveCount(0)
  await expect(drpyView.locator('.drpy-list button, .drpy-list textarea')).toHaveCount(0)
  await expect(drpyView.locator('.drpy-group')).toHaveCount(2)
  await expect(drpyView.locator('.drpy-site')).toHaveText(['爱看', '厂长资源'])
  const ikanGroup = drpyView.locator('.drpy-group').filter({ hasText: '爱看' })
  await expect(ikanGroup.locator('.drpy-site')).toBeVisible()
  await expect(ikanGroup.locator('.drpy-site')).toHaveText('爱看')
  expect(JSON.parse(files.get('default-drpy-v1')!).version).toBe(drpyRules.version + 1)
  await drpyView.getByRole('button', { name: '返回', exact: true }).click()
  await expect(settings).toBeVisible()

  const openAdd = () => settings.getByRole('button', { name: extra.customRouteAdd, exact: true }).click()
  await openAdd()
  const addDialog = page.getByRole('dialog', { name: extra.drpyUploadSubmit })
  await expect(addDialog.getByRole('tab')).toHaveCount(0)
  await expect(addDialog.locator('textarea')).toHaveCount(0)
  await expect(addDialog.getByRole('textbox')).toHaveCount(1)
  await expect(addDialog.getByText(extra.drpyUploadIntro, { exact: true })).toHaveCount(0)
  await expect(addDialog.getByText(extra.drpyFileHint, { exact: true })).toHaveCount(0)
  const address = addDialog.getByRole('textbox', { name: extra.drpyRemoteInput, exact: true })
  await expect(address).toHaveAttribute('placeholder', extra.drpyRemoteHint)
  const uploadButton = addDialog.getByRole('button', { name: extra.drpyUploadFile, exact: true })
  await expect(uploadButton).toBeVisible()
  await expect(uploadButton).toBeEnabled()
  const uploadBox = await uploadButton.boundingBox()
  const addressBox = await address.boundingBox()
  expect(uploadBox!.y + uploadBox!.height).toBeLessThanOrEqual(addressBox!.y)
  const dialogBox = await addDialog.boundingBox()
  expect(dialogBox!.x).toBeGreaterThanOrEqual(0)
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(391)
  expect(await addDialog.locator('.route-settings__body').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => window.__pandaHandleBack?.())).toBe('handled')
  await expect(settings).toBeVisible()
  await openAdd()
  await addDialog.locator('input[type=file]').setInputFiles({
    name: 'ios-drpy.js', mimeType: 'text/javascript', buffer: Buffer.from(script),
  })
  await expect(addDialog.getByText('ios-drpy.js', { exact: true })).toBeVisible()
  await expect(address).toHaveValue('')
  await addDialog.getByRole('button', { name: extra.customRouteAdd, exact: true }).click()
  await expect(settings).toBeVisible()

  const userRow = settings.locator('.route-settings__body > .setrow').filter({ hasText: 'ios-drpy' })
  await expect(userRow).toBeVisible()
  await expect(userRow.locator('button')).toHaveText([extra.customRouteView, extra.customRouteDisable])
  const groupState = () => page.evaluate(async () => {
    const snapshot = await window.panda.drpy.get()
    return { enabled: snapshot.enabled, group: snapshot.groups.find(group => group.name === 'ios-drpy')?.enabled }
  })
  const disableGroup = fmt(extra.customRouteDisableNamed, { name: 'ios-drpy' })
  const enableGroup = fmt(extra.customRouteEnableNamed, { name: 'ios-drpy' })
  await userRow.getByRole('button', { name: disableGroup, exact: true }).click()
  await expect(userRow.getByRole('button', { name: enableGroup, exact: true })).toBeVisible()
  await expect.poll(groupState).toEqual({ enabled: true, group: false })
  await userRow.getByRole('button', { name: enableGroup, exact: true }).click()
  await expect(userRow.getByRole('button', { name: disableGroup, exact: true })).toBeVisible()
  await expect.poll(groupState).toEqual({ enabled: true, group: true })
  await userRow.getByRole('button', { name: fmt(extra.customRouteViewNamed, { name: 'ios-drpy' }), exact: true }).click()
  const detail = page.getByRole('dialog', { name: extra.drpyDetailTitle })
  await expect(detail.getByRole('heading', { name: 'ios-drpy', exact: true })).toBeVisible()
  await expect(detail.getByText(extra.drpyGroupEnabled, { exact: true })).toBeVisible()
  await expect(detail.locator('.drpy-site').filter({ hasText: '苹果测试站' })).toBeVisible()
  await expect(detail.getByLabel(extra.drpyConfigText)).toHaveValue(script)
  const disableSite = fmt(extra.drpyDisableSiteNamed, { name: '苹果测试站' })
  const enableSite = fmt(extra.drpyEnableSiteNamed, { name: '苹果测试站' })
  await detail.getByRole('button', { name: disableSite, exact: true }).click()
  await expect(detail.getByRole('button', { name: enableSite, exact: true })).toBeVisible()
  await detail.getByRole('button', { name: enableSite, exact: true }).click()
  await expect(detail.getByRole('button', { name: disableSite, exact: true })).toBeVisible()
  await detail.getByRole('button', { name: '返回', exact: true }).click()
  await expect(settings).toBeVisible()
  expect(files.get('drpy-routes')).toContain('苹果测试站')
  expect(files.get('custom-routes')).toBeUndefined()

  await settings.getByRole('button', { name: fmt(extra.customRouteDisableNamed, { name: builtInLine }), exact: true }).click()
  await expect(settings.getByRole('button', { name: fmt(extra.customRouteEnableNamed, { name: builtInLine }), exact: true })).toBeVisible()
  await expect.poll(groupState).toEqual({ enabled: false, group: true })
  await expect(userRow.locator('button')).toHaveText([extra.customRouteView, extra.customRouteDisable])

  await page.evaluate(() => window.panda.routes.setEnabled(null, false))
  const choices = await page.evaluate(id => window.panda.data.sources(id, 1), work)
  const names = choices.list.map(choice => choice.name)
  expect(names).toContain('苹果测试站')
  expect(names).not.toContain('爱看（官方）')
  await openInlinePlayer(page, base)
  const video = page.locator('video')
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 15_000 }).toBeGreaterThan(0.5)
  await expect(page.locator('.player__error')).toBeHidden()
})

test('mobile detail keeps verified episode counts while late file directories arrive and shows completion metadata', async ({ page, browserName }) => {
  await mobileFixture(page, 'android')
  const late = gate()
  let normalCount = 1
  await page.route(origin + '/__panda/fetch', async route => {
    const url = new URL((route.request().postDataJSON() as { url: string }).url)
    if (url.pathname.endsWith('/1001')) return route.fulfill({ json: { id: '1001', title: '回归影片', type: 'tv', year: '2023', episodes_count: 50 } })
    if (!url.hostname.endsWith('.episodes.example.org')) return route.fallback()
    const key = url.hostname.split('.')[0]
    if (key === 'late') await late.wait
    return route.fulfill({ json: { list: [{ vod_id: key, vod_name: '回归影片', vod_year: '2023', type_name: '电视剧', vod_play_from: '普通',
      vod_play_url: Array.from({ length: key === 'late' ? 26 : normalCount }, (_, i) => `${key === 'late' ? 'Show.S01E' + (i + 1) + '.2160p.mp4【4K】' : '第' + (i + 1) + '集'}$https://media.example.org/${i + 1}.mp4`).join('#'),
    }] } })
  })
  await openSettings(page)
  await page.evaluate(async () => {
    const { routes: [route] } = await window.panda.routes.add!('集数核对', JSON.stringify({ sites: ['normal', 'late'].map(key => ({
      key, name: key, type: 1, api: `https://${key}.episodes.example.org/vod`,
    })) }))
    await window.panda.routes.setEnabled(route.id, true)
    await window.panda.routes.setEnabled(null, false)
  })
  try {
    await page.goto(origin + '/#/detail/' + work)
    await expect(page.getByText('1/50集', { exact: true })).toBeVisible()
    await expect(page.locator('.watch-head__meta')).toContainText('连载中')
    normalCount = 24
    await page.reload()
    await expect(page.getByText('24/50集', { exact: true })).toBeVisible()
    await expect(page.locator('.watch-head__meta')).toContainText('连载中')
    late.open()
    await expect.poll(() => page.evaluate(async id => (await window.panda.data.sources(id, 1)).list.length, work)).toBe(2)
    await expect(page.getByText('24/50集', { exact: true })).toBeVisible()
    const availability = await page.evaluate(id => window.panda.data.availability(id), work)
    expect(availability.episodes).toBe(24)
    await page.reload()
    await expect(page.getByText('24/50集', { exact: true })).toBeVisible()
    await expect(page.locator('.watch-head__meta')).toContainText('连载中')
    normalCount = 50
    await page.reload()
    await expect(page.getByText('50/50集', { exact: true })).toBeVisible()
    await expect(page.locator('.watch-head__meta')).toContainText('已完结')
  } finally { late.open() }
})

test('mobile renews an expired MP4 after a mid-stream disconnect and resumes the same episode', async ({ page, browserName }) => {
  test.setTimeout(60_000)
  const disconnect = gate()
  let expired = false
  const upstream = (url: URL) => Buffer.from(url.searchParams.get('u') ?? '', 'base64url').toString()
  const old = (url: URL) => upstream(url).endsWith('/a.mp4')
  const host = await videoHost(readFileSync(join('e2e', 'fixtures', 'alignment.mp4')), async url => !expired || !old(url),
    { afterBytes: 180_000, when: disconnect.wait, matches: old })
  page.once('close', () => { disconnect.open(); host.close() })
  const { sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1)
  await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())
  let refreshes = 0
  await page.route(host.origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (!expired || url.hostname !== 'a.fixture.example.org' || url.searchParams.get('ids') !== '1') return route.fallback()
    refreshes++
    return route.fulfill({ json: { list: [{
      vod_id: '1', vod_name: '回归影片', vod_year: '2023', type_name: '电影', vod_play_from: 'fixture',
      vod_play_url: '正片$https://media.fixture.example.org/new.mp4',
    }] } })
  })
  await openInlinePlayer(page, host.origin)
  const video = page.locator('.player__video')
  const position = () => video.evaluate((v: HTMLVideoElement) => v.currentTime)
  await expect.poll(position, { timeout: 12_000 }).toBeGreaterThan(3)
  const before = await position()
  expired = true
  disconnect.open()
  await expect.poll(() => refreshes, { timeout: 34_000 }).toBe(1)
  await expect.poll(async () => upstream(new URL(await video.evaluate((v: HTMLVideoElement) => v.src)))).toMatch(/\/new\.mp4$/)
  const resumedAt = await video.evaluate((v: HTMLVideoElement) => new Promise<number>(resolve => {
    const check = () => {
      if (!v.seeking && !v.paused && v.readyState >= 2 && v.currentTime > 0.1) resolve(v.currentTime)
      else requestAnimationFrame(check)
    }
    check()
  }))
  expect(resumedAt).toBeGreaterThanOrEqual(before - 0.2)
  await expect.poll(position).toBeGreaterThan(resumedAt + 0.5)
  await expect(video).toHaveJSProperty('paused', false)
  await expect(page.locator('.player__error')).toBeHidden()
})

test('mobile plays a matching 厂长资源 series when 爱看 denies access and other catalogues are empty', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { sources, files } = await mobileFixture(page, browserName === 'webkit' ? 'ipados' : 'android', host.origin)
  sources.splice(1)
  const user = initialUserState()
  user.settings.muted = true
  files.set(primary, JSON.stringify(user))
  let refused = false
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())
  await page.route(host.origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.pathname.endsWith('/1001')) return route.fulfill({ json: {
      id: '1001', type: 'tv', title: '回归剧集', year: '2023', countries: ['中国大陆'], episodes_count: 2,
    } })
    if (url.hostname === 'a.fixture.example.org') return route.fulfill({ json: { list: [] } })
    if (url.hostname === 'www.ikanpp.com') {
      refused = true
      return route.fulfill({ headers: { 'X-Upstream-Status': '403' }, body: 'Forbidden' })
    }
    if (url.hostname !== 'www.4kcz.com') return route.fallback()
    if (url.pathname === '/nimasile') return route.fulfill({ body: '<li><h3 class="dytit"><a href="/movie/28.html">回归剧集剧版</a></h3></li>' })
    if (url.pathname === '/movie/28.html') return route.fulfill({ body:
      '<div class="moviedteail_tt"><h1>回归剧集剧版</h1></div><ul class="moviedteail_list"><li>年份：2022</li><li>地区：中国大陆</li></ul>' +
      '<div class="paly_list_btn"><a href="/1.mp4">第1集</a><a href="/2.mp4">第2集</a></div>' })
    return route.fallback()
  })
  await openInlinePlayer(page, host.origin)
  await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 15000 }).toBeGreaterThan(0)
  const selected = await page.evaluate(async id => {
    const current = await window.panda.data.sources(id, 1)
    return current.list.find(line => line.key === current.current)?.name
  }, work)
  expect(refused).toBe(true)
  expect(selected).toBe('厂长资源')
  await expect(page.locator('.watch-eps__count')).toContainText('2/2集')
  await expect(page.locator('.player__error')).toBeHidden()
})

test('mobile reports an official HTTP 403 and plays a recovered fallback on retry', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1)
  let recovered = false
  let denied = 0
  await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())
  await page.route(host.origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.hostname === 'www.ikanpp.com' && url.pathname === '/search') {
      denied++
      return route.fulfill({ headers: { 'X-Upstream-Status': '403' }, body: '<html>Forbidden</html>' })
    }
    if (!recovered && url.hostname === 'a.fixture.example.org') return route.fulfill({ json: { list: [] } })
    return route.fallback()
  })
  await openInlinePlayer(page, host.origin)
  const error = page.locator('.player__error')
  await expect(error.getByText(extra.drpyAccessDenied, { exact: true })).toBeVisible()
  expect(denied).toBe(1)
  recovered = true
  await error.getByRole('button', { name: '重试', exact: true }).tap()
  const video = page.locator('.player__video')
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.readyState)).toBeGreaterThanOrEqual(2)
  if (await video.evaluate((node: HTMLVideoElement) => node.paused)) await page.locator('.player__bigplay').tap()
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.currentTime)).toBeGreaterThan(0)
  await expect(error).toBeHidden()
  expect(await page.evaluate(async id => (await window.panda.data.sources(id, 1)).current, work)).toBe('a')
})

test('mobile explicit retry reloads a catalogue after its upstream recovers', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const origin = host.origin
  const { sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', origin)
  await page.setViewportSize({ width: 320, height: 600 })
  await page.route(`${origin}/__panda/seg/test-token?*`, route => route.continue())
  sources.splice(1)
  let unavailable = true
  let catalogueReads = 0
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL((route.request().postDataJSON() as { url: string }).url)
    if (url.hostname === 'a.fixture.example.org') {
      catalogueReads++
      if (unavailable) return route.fulfill({ status: 503 })
    }
    return route.fallback()
  })
  await openInlinePlayer(page, origin)
  const error = page.locator('.player__error')
  await expect(error.getByText(extra.sourceUnavailable, { exact: true })).toBeVisible()
  await expect(page.locator('.player__bottom')).toBeHidden()
  const retry = error.getByRole('button', { name: '重试', exact: true })
  await expect(retry).toBeInViewport({ ratio: 1 })
  const before = catalogueReads
  unavailable = false
  await retry.tap()
  await expect(page.locator('.player__bottom')).toBeVisible()
  const video = page.locator('video')
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), { timeout: 12_000 }).toBeGreaterThanOrEqual(2)
  if (await video.evaluate((element: HTMLVideoElement) => element.paused)) await page.locator('.player__bigplay').tap()
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), { timeout: 12_000 }).toBeGreaterThan(0)
  expect(catalogueReads).toBeGreaterThan(before)
})

test('Android recovers an imported JAR line when its first native media probe fails', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android native JAR transport')
  await page.addInitScript(() => { Reflect.deleteProperty(AbortSignal, 'timeout') })
  const host = await videoHost()
  page.once('close', host.close)
  const origin = host.origin
  await mobileFixture(page, 'android', origin)
  let players = 0
  let probes = 0
  const fingerprint = 'a'.repeat(64)
  await page.route(origin + '/__panda/spider/*', route => {
    if (route.request().url().endsWith('/review')) return route.fulfill({ json: { sha256: fingerprint, approved: false } })
    if (route.request().url().endsWith('/approve')) return route.fulfill({ json: {} })
    const { call } = route.request().postDataJSON() as { call?: { action: string } }
    if (!call) return route.fulfill({ json: {} })
    const player = call.action === 'player'
    if (player) players++
    const row = { vod_id: 'native-film', vod_name: '回归影片', vod_year: '2023', type_name: '电影',
      ...(call.action === 'detail' ? { vod_play_from: 'native', vod_play_url: '正片$opaque-native-id' } : {}) }
    return route.fulfill({ json: { nativeMedia: player, text: JSON.stringify(player
      ? { url: '/__panda/spider/media/12345678-1234-1234-1234-123456789abc', type: 'mp4', parse: 0 }
      : { list: [row] }) } })
  })
  await page.route(origin + '/__panda/seg/test-token?*', route => {
    if (++probes === 1) return route.fulfill({ status: 502 })
    return route.continue()
  })
  await page.goto(origin + '/#/settings')
  await expectSettingsReady(page)
  const reviewed = await page.evaluate(async () => {
    const result = await window.panda.routes.add!('Native', JSON.stringify({ spider: 'https://box.fixture.example.org/plugin.jar',
      sites: [{ key: 'native', name: 'Native', type: 3, api: 'csp_Native' }] }))
    const id = result.routes[0]!.id
    const [plugin] = await window.panda.routes.plugins!(id)
    await window.panda.routes.approvePlugin!(id, plugin!)
    await window.panda.routes.setEnabled(id, true)
    await window.panda.routes.setEnabled(null, false)
    location.hash = '#/detail/db-1001'
    return plugin?.sha256
  })
  expect(reviewed).toBe(fingerprint)
  await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime), { timeout: 12_000 }).toBeGreaterThan(0)
  expect(players).toBeGreaterThan(1)
  expect(probes).toBeGreaterThan(1)
  await expect(page.locator('.player__error')).toBeHidden()
})

test('mobile startup gives a playable higher quality source time to match the requested quality', async ({ page, browserName }) => {
  const { playlist } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const media = 'https://media.fixture.example.org'
  playlist.manifests.set(media + '/b.m3u8', [
    '#EXTM3U', '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1920x1080', 'b-hd.m3u8',
  ].join('\n'))
  playlist.manifests.set(media + '/b-hd.m3u8', '#EXTM3U\n#EXT-X-TARGETDURATION:30\n#EXTINF:30,\nb-hd.mp4\n#EXT-X-ENDLIST\n')
  await page.route(origin + '/__panda/seg/test-token?*', async route => {
    const url = new URL(route.request().url())
    const upstream = new URL(Buffer.from(url.searchParams.get('u')!, 'base64url').toString())
    if (upstream.pathname === '/b-hd.mp4') await new Promise(resolve => setTimeout(resolve, 120))
    await route.fulfill({ body: castVideo, contentType: 'video/mp4' })
  })
  await openSettings(page)
  const chosen = await page.evaluate(id => window.panda.data.playback(id, 1), work)
  expect(chosen).toMatchObject({ sourceKey: 'b', quality: '1080P' })
})

for (const missing of ['unreachable', 'undeclared', 'empty']) {
  test('mobile startup falls back when HLS audio is ' + missing, async ({ page, browserName }) => {
    const { playlist } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
    const media = 'https://media.fixture.example.org'
    const audioRequests: string[] = []
    playlist.manifests.set(media + '/b.m3u8', [
      '#EXTM3U',
      missing === 'undeclared' ? '' : '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Stereo",DEFAULT=YES,AUTOSELECT=YES,URI="missing-audio.m3u8"',
      '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080,AUDIO="a"',
      'video/list.m3u8',
    ].join('\n'))
    playlist.manifests.set(media + '/video/list.m3u8', '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nfast.ts\n#EXT-X-ENDLIST\n')
    if (missing === 'empty') playlist.manifests.set(media + '/missing-audio.m3u8', '#EXTM3U\n#EXT-X-ENDLIST\n')
    page.on('request', request => {
      if (request.url() !== origin + '/__panda/fetch') return
      const { url } = request.postDataJSON() as { url: string }
      if (url === media + '/missing-audio.m3u8') audioRequests.push(url)
    })
    await page.route('**/__panda/seg/**', async route => {
      const url = new URL(route.request().url())
      const upstream = new URL(Buffer.from(url.searchParams.get('u')!, 'base64url').toString())
      if (upstream.pathname === '/a.mp4') return route.fulfill({ status: 404 })
      if (upstream.pathname === '/fast.ts') return route.fulfill({ body: Buffer.alloc(1880, 0x47), contentType: 'video/mp2t' })
      if (upstream.pathname === '/c.mp4') await new Promise(resolve => setTimeout(resolve, 800))
      return route.fulfill({ body: castVideo, contentType: 'video/mp4' })
    })
    await openSettings(page)
    const chosen = await page.evaluate(id => window.panda.data.playback(id, 1), work)
    expect(chosen).toMatchObject({ sourceKey: 'c', format: 'mp4' })
    expect(audioRequests).toHaveLength(missing === 'undeclared' ? 0 : 1)
    expect(playlist.contents).toBe('')
  })
}

test('relative CMS media uses the redirected response that supplied its playback fields', async ({ page, browserName }) => {
  await mobileFixture(page, 'android')
  const originApi = 'https://redirect.example.org'
  const cases = [
    { path: '/search-only', expected: 'https://search.example.org/catalog/search.mp4' },
    { path: '/metadata-detail', expected: 'https://search.example.org/catalog/search.mp4' },
    { path: '/playback-detail', expected: 'https://detail.example.org/videos/detail.mp4' },
  ]
  const details: string[] = []
  await page.route(origin + '/__panda/fetch', route => {
    const upstream = new URL((route.request().postDataJSON() as { url: string }).url)
    if (upstream.origin !== originApi) return route.fallback()
    const isDetail = upstream.searchParams.has('ids')
    if (isDetail) details.push(upstream.pathname)
    const row = { vod_id: '1', vod_name: '回归影片' }
    const playback = isDetail && upstream.pathname === '/playback-detail'
      ? { vod_play_from: 'detail', vod_play_url: '正片$detail.mp4' }
      : isDetail ? { vod_play_from: 'unused', vod_play_url: '' }
      : { vod_play_from: 'search', vod_play_url: '正片$search.mp4' }
    const metadata = isDetail || upstream.pathname === '/search-only' ? { vod_year: '2023' } : {}
    return route.fulfill({
      headers: { 'X-Upstream-Url': isDetail ? 'https://detail.example.org/videos/cms.php' : 'https://search.example.org/catalog/cms.php' },
      json: { list: [{ ...row, ...metadata, ...playback }] },
    })
  })
  await openSettings(page)
  const actual = await page.evaluate(async ({ id, api, paths }) => {
    const config = JSON.stringify({ sites: paths.map(path => ({ name: path, type: 1, api: api + path })) })
    const { routes: [route] } = await window.panda.routes.add!('重定向回归', config)
    await window.panda.routes.setEnabled(route!.id, true)
    await window.panda.routes.setEnabled(null, false)
    const { list } = await window.panda.data.sources(id, 1)
    const urls: string[] = []
    for (const path of paths) {
      const source = list.find(value => value.name === path)!
      const chosen = await window.panda.data.playbackFrom(id, 1, source.key)
      urls.push(new URL(chosen.url).searchParams.get('u')!)
    }
    return urls
  }, { id: work, api: originApi, paths: cases.map(value => value.path) })
  expect(actual.map(value => Buffer.from(value, 'base64url').toString())).toEqual(cases.map(value => value.expected))
  expect([...new Set(details)].sort()).toEqual(['/metadata-detail', '/playback-detail'])
})

test('built-in HLS preserves the chosen variant with its separate audio playlist', async ({ page, browserName }) => {
  const { playlist } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const source = 'https://media.fixture.example.org'
  playlist.manifests.set(source + '/b.m3u8', [
    '#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Stereo",DEFAULT=YES,AUTOSELECT=YES,URI="audio/list.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720,AUDIO="a"',
    'video/list.m3u8',
  ].join('\n'))
  const mediaPlaylist = (segment: string) => ['#EXTM3U', '#EXT-X-TARGETDURATION:10', '#EXTINF:10,', segment, '#EXT-X-ENDLIST'].join('\n')
  playlist.manifests.set(source + '/audio/list.m3u8', mediaPlaylist('segment.aac'))
  playlist.manifests.set(source + '/video/list.m3u8', mediaPlaylist('segment.ts'))

  await openSettings(page)
  const resolved = await page.evaluate(async id => {
    const playback = await window.panda.data.playbackFrom(id, 1, 'b')
    const master = await (await fetch(playback.url)).text()
    const children = [...master.matchAll(/(?:URI="|^)(http[^\s"]+)/gm)]
      .map(match => match[1]!).filter(url => url.includes('/__panda/playlist/'))
    return { master, children: await Promise.all(children.map(async url => (await fetch(url)).text())) }
  }, work)
  expect(resolved.master).toContain('AUDIO="a"')
  const upstream = resolved.children.map(body => {
    const mediaUrl = new URL(body.split('\n').find(line => line.startsWith(origin))!)
    expect(mediaUrl.searchParams.get('public')).toBe('1')
    expect(Buffer.from(mediaUrl.searchParams.get('r')!, 'base64url').toString()).toBe('https://b.fixture.example.org/')
    return Buffer.from(mediaUrl.searchParams.get('u')!, 'base64url').toString()
  })
  expect(upstream).toEqual([source + '/audio/segment.aac', source + '/video/segment.ts'])
})

test('custom HLS preserves the chosen variant with its audio and subtitle playlists', async ({ page, browserName }) => {
  await mobileFixture(page, 'android')
  await openSettings(page)
  const playlists = await page.evaluate(async id => {
    const config = JSON.stringify({ sites: [{ name: '独立音轨', type: 4, api: 'https://custom.catalog.example.org/split-vod' }] })
    const { routes } = await window.panda.routes.add!('独立音轨线路', config)
    await window.panda.routes.setEnabled(routes[0]!.id, true)
    const { list } = await window.panda.data.sources(id, 1)
    const source = list.find(source => source.name === '独立音轨')!
    const playback = await window.panda.data.playbackFrom(id, 1, source.key)
    const master = await (await fetch(playback.url)).text()
    const resources = [...master.matchAll(/(?:URI="|^)(http[^\s"]+)/gm)].map(match => match[1]!)
    return { master, children: await Promise.all(resources.map(async url => (await fetch(url)).text())) }
  }, work)
  expect(playlists.master).toContain('AUDIO="a",SUBTITLES="s"')
  expect(playlists.master).toContain('NAME="普通话, 立体声"')
  expect(playlists.master).not.toContain('GROUP-ID="other"')
  const upstream = playlists.children.map(body => {
    const mediaUrl = new URL(body.split('\n').find(line => line.startsWith(origin))!)
    expect(mediaUrl.searchParams.get('public')).toBe('1')
    expect(Buffer.from(mediaUrl.searchParams.get('r')!, 'base64url').toString()).toBe('https://player.example.org/')
    return Buffer.from(mediaUrl.searchParams.get('u')!, 'base64url').toString()
  })
  expect(upstream).toEqual([
    'https://custom.catalog.example.org/stream/audio/audio.aac',
    'https://custom.catalog.example.org/stream/captions.vtt',
    'https://custom.catalog.example.org/stream/video/video.m4s',
  ])
})

test('mobile custom routes coexist with built-in sources and keep independent settings across reload', async ({ page, browserName }) => {
  const { playlist, requests, files } = await mobileFixture(page, 'android')
  const manage = page.getByRole('button', { name: extra.routeManage, exact: true })
  await page.goto(origin + '/#/')
  await expect(manage).toHaveCount(0)
  await openSettings(page)
  await expect(page.getByText(extra.customRouteBuiltIn, { exact: true })).toHaveCount(0)
  await manage.click()
  const settings = page.getByRole('dialog', { name: extra.routeManageTitle })
  const dialog = page.getByRole('dialog', { name: extra.customRouteAddTitle })
  const detail = page.getByRole('dialog', { name: extra.customRouteDetail })
  const editor = page.getByRole('dialog', { name: extra.customRouteEditTitle })
  const inspect = (name: string) => settings.getByRole('button', { name: '查看「' + name + '」' }).click()
  const openForm = () => settings.getByRole('button', { name: extra.customRouteAdd, exact: true }).click()
  const submit = () => dialog.getByRole('button', { name: extra.customRouteAdd, exact: true }).click()
  const input = dialog.getByLabel(extra.customRouteConfig)
  const siteConfig = (site: string, path: string) => JSON.stringify({
    sites: [{ name: site, type: 4, api: 'https://custom.catalog.example.org/' + path }],
  })
  const addSite = async (name: string, site: string, path: string) => {
    await dialog.getByLabel(extra.customRouteName).fill(name)
    await input.fill(siteConfig(site, path))
    await submit()
    await expect(settings).toBeVisible()
    await settings.getByRole('button', { name: '启用「' + name + '」' }).click()
    await expect(settings.getByRole('button', { name: '禁用「' + name + '」' })).toBeVisible()
  }
  const sources = () => page.evaluate(id => window.panda.data.sources(id, 1), work)
  await openForm()
  await input.fill('invalid')
  await submit()
  await expect(dialog.getByRole('alert')).toHaveText(extra.customRouteFormat)
  await addSite('手机自定义', 'HTTP 回归站点', 'vod')
  await openForm()
  await addSite('备用线路', '备用站点', 'secondary-vod')
  await inspect('备用线路')
  await expect(detail.getByLabel(extra.customRouteConfig)).toHaveValue(siteConfig('备用站点', 'secondary-vod'))
  await detail.getByRole('button', { name: extra.customRouteEdit }).click()
  const replacement = siteConfig('编辑后站点', 'replacement-vod')
  await editor.getByLabel(extra.customRouteConfig).fill(replacement)
  await editor.getByRole('button', { name: extra.customRouteSave }).click()
  await expect(detail.getByLabel(extra.customRouteConfig)).toHaveValue(replacement)
  await page.reload()
  await manage.click()
  await expect(settings.getByRole('button', { name: '禁用「手机自定义」' })).toBeVisible()
  await expect(settings.getByRole('button', { name: '禁用「备用线路」' })).toBeVisible()
  await expect(settings.getByRole('button', { name: '禁用「内置第三方片源」' })).toBeVisible()
  const mixed = await sources()
  expect(mixed.list.map(entry => entry.name).sort()).toEqual(['a', 'b', 'c', 'HTTP 回归站点', '编辑后站点'].sort())
  const customKey = mixed.list.find(entry => entry.name === 'HTTP 回归站点')!.key
  expect(await page.evaluate(async ({ id, source }) => {
    const playback = await window.panda.data.playbackFrom(id, 1, source)
    return { format: playback.format, sourceKey: playback.sourceKey, body: await (await fetch(playback.url)).text() }
  }, { id: work, source: customKey })).toEqual({ format: 'hls', sourceKey: customKey, body: playlist.contents })
  expect(playlist.contents.match(/\/seg\/test-token\?.*?&public=1/g)).toHaveLength(2)
  for (const match of playlist.contents.matchAll(/http[^\s"]+/g)) {
    const media = new URL(match[0])
    const decode = (key: string) => Buffer.from(media.searchParams.get(key)!, 'base64url').toString('utf8')
    expect(decode('r')).toBe('https://player.example.org/')
    expect(decode('a')).toBe('PandaFixture/2.0')
    expect(decode('accept')).toBe('video/*')
  }

  const proposal = await page.evaluate(({ id, from }) => window.panda.data.prepareSwitch(id, 1, { quality: '1080P', from }), { id: work, from: customKey })
  await settings.getByRole('button', { name: '禁用「内置第三方片源」' }).click()
  await expect(settings.getByRole('button', { name: '启用「内置第三方片源」' })).toBeVisible()
  expect(await page.evaluate(({ id, selectionId }) => window.panda.data.acceptSwitch(id, 1, selectionId!), { id: work, selectionId: proposal.selectionId })).toBe(false)
  const callsBeforeCustomOnly = requests.length
  expect((await sources()).list.map(entry => entry.name).sort()).toEqual(['HTTP 回归站点', '编辑后站点'].sort())
  expect(requests.slice(callsBeforeCustomOnly).filter(host => host.endsWith('.fixture.example.org'))).toEqual([])
  await settings.getByRole('button', { name: '禁用「手机自定义」' }).click()
  await expect(settings.getByRole('button', { name: '启用「手机自定义」' })).toBeVisible()
  expect((await sources()).list.map(entry => entry.name)).toEqual(['编辑后站点'])
  await expect(page.evaluate(({ id, source }) => window.panda.data.playbackFrom(id, 1, source), { id: work, source: customKey })).rejects.toThrow(extra.noEpisode)
  await settings.getByRole('button', { name: '禁用「备用线路」' }).click()
  await expect(settings.getByRole('button', { name: '启用「备用线路」' })).toBeVisible()
  await page.evaluate(() => window.panda.drpy.setEnabled(false))
  await expect(page.evaluate(id => window.panda.data.playback(id, 1), work)).rejects.toThrow(extra.customRouteNoneEnabled)
  await page.evaluate(() => window.panda.drpy.setEnabled(true))
  await settings.getByRole('button', { name: '启用「内置第三方片源」' }).click()
  await expect(settings.getByRole('button', { name: '禁用「内置第三方片源」' })).toBeVisible()
  expect((await sources()).list.map(entry => entry.key).sort()).toEqual(['a', 'b', 'c'])

  await inspect('手机自定义')
  const remove = () => detail.getByRole('button', { name: extra.customRouteRemoveShort }).click()
  const deletion = page.getByRole('dialog', { name: extra.customRouteRemove })
  await remove()
  await deletion.getByRole('button', { name: '取消' }).click()
  await expect(detail.getByRole('heading', { name: '手机自定义' })).toBeVisible()
  await remove()
  await deletion.getByRole('button', { name: extra.customRouteRemoveShort }).click()
  await expect(settings).toBeVisible()
  await expect(settings.getByText('手机自定义')).toHaveCount(0)
  expect(JSON.parse(files.get('custom-routes')!)).toMatchObject({ builtInEnabled: true, routes: [{ name: '备用线路', enabled: false }] })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.setViewportSize({ width: 1024, height: 768 })
  await expect(page.locator('.app')).toHaveAttribute('data-form-factor', 'tablet')
  await openForm()
  await expect(input).toBeVisible()
  await expect(input).toHaveValue('')
  await page.keyboard.press('Escape')
  await expect(settings).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(settings).toBeHidden()
  await expect(manage).toBeFocused()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024)
})

function useIPadOS15Capabilities(page: Page) {
  return page.addInitScript(() => {
    Reflect.deleteProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback')
    Reflect.deleteProperty(window, 'VideoFrame')
    Reflect.deleteProperty(window, 'OffscreenCanvas')
    Reflect.deleteProperty(Object, 'hasOwn')
    Reflect.deleteProperty(window, 'structuredClone')
    Reflect.deleteProperty(Array.prototype, 'at')
    Reflect.deleteProperty(String.prototype, 'at')
    Reflect.deleteProperty(Array.prototype, 'findLast')
    Reflect.deleteProperty(Array.prototype, 'findLastIndex')
    Reflect.deleteProperty(Crypto.prototype, 'randomUUID')
    Reflect.deleteProperty(AbortSignal.prototype, 'throwIfAborted')
    const nativeRegExp = RegExp
    const check = (args: unknown[]) => {
      if (/\(\?<([=!])/.test(String(args[0]))) throw new SyntaxError('RegExp lookbehind is unavailable in iPadOS 15.3')
    }
    window.RegExp = new Proxy(nativeRegExp, {
      // WebKit checks the receiver of RegExp.$1 and other static getters.
      get(target, key) { return Reflect.get(target, key, target) },
      construct(target, args, newTarget) { check(args); return Reflect.construct(target, args, newTarget) },
      apply(target, thisArg, args) { check(args); return Reflect.apply(target, thisArg, args) },
    })
  })
}

test('iPadOS 15.3 starts the production app without newer browser APIs', async ({ page }, info) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await mobileFixture(page, 'ipados')
  await useIPadOS15Capabilities(page)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(origin)
  await expect(page.locator('.app')).toBeVisible().catch(async error => {
    await info.attach('startup-errors', { contentType: 'application/json', body: JSON.stringify(errors) })
    throw error
  })
  await expect(page.locator('.app')).toHaveAttribute('data-form-factor', 'tablet')
  await page.goto(origin + '/#/settings')
  await expect(page.locator('.page__title')).toHaveText('设置')
  expect(errors).toEqual([])
})

test('the production mobile build opens and lays out settings without newer browser APIs', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'structuredClone')
    Reflect.deleteProperty(Array.prototype, 'at')
    Reflect.deleteProperty(Array.prototype, 'findLast')
    Reflect.deleteProperty(Crypto.prototype, 'randomUUID')
    Reflect.deleteProperty(AbortSignal.prototype, 'throwIfAborted')
  })
  await openSettings(page)
  await expect(page.locator('.page__title')).toHaveCSS('font-size', '20px')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  const verified = await page.evaluate(async id => {
    const input = { workId: id, episode: 1, position: 10, capability: 'frames' as const, elapsedMs: 20,
      from: { sourceKey: 'a', duration: 1200, durationSource: 'hls-extinf' as const },
      to: { sourceKey: 'b', duration: 1200, durationSource: 'hls-extinf' as const, fingerprint: 'legacy-cut' },
      samples: [{ offsetSeconds: 0, valid: true, similarity: 1 }] }
    return (await window.panda.data.align(input)).verified && (await window.panda.data.align(input)).verified
  }, work)
  expect(verified).toBe(true)
  expect(errors).toEqual([])
})

test('Android WebView can start and search with Request.signal but no AbortController', async ({ page }) => {
  await mobileFixture(page, 'android')
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'AbortController')
    Reflect.deleteProperty(window, 'AbortSignal')
  })
  await page.goto(origin)
  await expect(page.locator('.app')).toBeVisible()
  await expect.poll(() => page.evaluate(async () => {
    const results = await window.panda.data.search('测试')
    return results.length
  })).toBeGreaterThan(0)
})

test('Android 7 Chrome 64-65 tablet WebView starts and runs without native AbortController or getAnimations', async ({ page }, info) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  const { files } = await mobileFixture(page, 'android')
  files.set(backup, JSON.stringify(initialUserState()))
  files.set(primary, '{')
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'AbortController')
    Reflect.deleteProperty(window, 'AbortSignal')
    if (typeof Request === 'function') Reflect.deleteProperty(Request.prototype, 'signal')
    if (typeof Element === 'function') Reflect.deleteProperty(Element.prototype, 'getAnimations')
    Reflect.deleteProperty(Object, 'hasOwn')
    Reflect.deleteProperty(window, 'structuredClone')
    Reflect.deleteProperty(Array.prototype, 'at')
    Reflect.deleteProperty(Array.prototype, 'findLast')
    if (typeof Crypto === 'function') Reflect.deleteProperty(Crypto.prototype, 'randomUUID')
  })
  await page.goto(origin)
  await expect(page.locator('.app')).toBeVisible().catch(async error => {
    await info.attach('startup-errors', { contentType: 'application/json', body: JSON.stringify(errors) })
    throw error
  })
  await expect(page.locator('.app')).toHaveAttribute('data-form-factor', 'tablet')
  const abortCheck = await page.evaluate(async () => {
    const preAborted = new AbortController()
    preAborted.abort()
    let preResult = 'resolved'
    try {
      await fetch('/__panda/config.json', { signal: preAborted.signal })
    } catch (error) {
      preResult = (error as { name?: string })?.name ?? 'rejected'
    }
    const inFlight = new AbortController()
    const init: RequestInit = { signal: inFlight.signal }
    const pending = fetch('/__panda/config.json', init)
    inFlight.abort()
    let flightResult = 'resolved'
    try {
      await pending
    } catch (error) {
      flightResult = (error as { name?: string })?.name ?? 'rejected'
    }
    return { preResult, flightResult, initKeptSignal: init.signal === inFlight.signal }
  })
  expect(abortCheck).toEqual({ preResult: 'AbortError', flightResult: 'AbortError', initKeptSignal: true })
  await page.goto(origin + '/#/settings')
  await page.getByRole('button', { name: extra.restoreBackup }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: extra.restoreBackup }).click()
  await expect(page.getByRole('alertdialog')).toBeHidden()
  await expect(page.getByText(extra.stateCorrupt)).toBeHidden()
  await expect(page.locator('.page__title')).toHaveText('设置')
  expect(errors).toEqual([])
})

test('a missing primary file protects the last mobile backup until the viewer restores it', async ({ page, browserName }) => {
  const { files, writes } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const saved = { ...initialUserState(), favorites: [work], searches: ['旧记录'] }
  files.set(backup, JSON.stringify(saved))
  await page.goto(origin + '/#/settings')
  await expect(page.getByRole('button', { name: extra.restoreBackup })).toBeVisible()
  const rejected = await page.evaluate(() => window.panda.user.dispatch({ type: 'search:clear' }).then(() => false, () => true))
  expect(rejected).toBe(true)
  expect(writes).not.toContain(backup)
  expect(files.has(primary)).toBe(false)
  await page.getByRole('button', { name: extra.restoreBackup }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: extra.restoreBackup }).click()
  await expect(page.locator('.page__title')).toHaveText('设置')
  expect(JSON.parse(files.get(primary)!)).toEqual(saved)
  expect(writes.filter(key => key.startsWith('user-state'))).toEqual([primary])
  await page.reload()
  await expect(page.locator('.page__title')).toHaveText('设置')
  expect(await page.evaluate(() => window.panda.user.get())).toEqual(saved)
})

test('a stalled user read is shared, times out and offers a working retry', async ({ page, browserName }) => {
  const { files, writes } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  files.set(primary, JSON.stringify({ ...initialUserState(), favorites: [work] }))
  let reads = 0
  let stalled = true
  await page.route('**/__panda/storage/user-state', route => {
    reads++
    if (!stalled) return route.fallback()
  })
  await page.goto(origin + '/#/settings', { waitUntil: 'domcontentloaded' })
  const retry = page.getByRole('button', { name: '重试', exact: true })
  await expect(retry).toBeVisible({ timeout: 13000 })
  expect(reads).toBe(1)
  expect(writes).not.toContain(primary)
  stalled = false
  await retry.click()
  await expect(page.locator('.page__title')).toHaveText('设置')
  expect((await page.evaluate(() => window.panda.user.get())).favorites).toEqual([work])
  expect(reads).toBe(2)
})

test('a lost acknowledgement preserves the committed favorite through the next queued action', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await openSettings(page)
  let interrupted = false
  await page.route('**/__panda/storage/user-state', route => {
    if (interrupted || route.request().method() !== 'PUT') return route.fallback()
    interrupted = true
    files.set(primary, route.request().postData()!)
    return route.abort('failed')
  })
  const snapshots = await page.evaluate(async id => {
    const user = window.panda.user
    return Promise.all([
      user.get(),
      user.dispatch({ type: 'favorite', id }),
      user.get(),
      user.dispatch({ type: 'search:add', query: '电影' }),
      user.get(),
    ])
  }, work)
  expect(interrupted).toBe(true)
  expect(snapshots.map(s => s.favorites)).toEqual([[], [work], [work], [work], [work]])
  expect(snapshots.map(s => s.searches)).toEqual([[], [], [], ['电影'], ['电影']])
  expect(JSON.parse(files.get(backup)!)).toEqual(snapshots[1])
  await page.reload()
  await expect(page.locator('.page__title')).toHaveText('设置')
  expect(await page.evaluate(() => window.panda.user.get())).toEqual(snapshots[4])
})

test('Android retries a broken native configuration without opening a second local library', async ({ page }) => {
  const { files } = await mobileFixture(page, 'android')
  files.set(primary, JSON.stringify({ ...initialUserState(), favorites: [work] }))
  let failure = true
  await page.route('**/__panda/config.json', route => failure ? route.fulfill({ status: 404 }) : route.fallback())
  await page.goto(origin + '/index.html?native=android#/settings')
  await expect(page.getByRole('alert')).toHaveText('应用启动失败')
  expect(await page.evaluate(() => Boolean(window.panda))).toBe(false)
  failure = false
  await page.getByRole('button', { name: '重试' }).click()
  await expect(page.locator('.page__title')).toHaveText('设置')
  expect((await page.evaluate(() => window.panda.user.get())).favorites).toEqual([work])
})

test('a first mobile save can be recovered after damage to the primary file', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await openSettings(page)
  await page.evaluate(id => window.panda.user.dispatch({ type: 'favorite', id }), work)
  expect(JSON.parse(files.get(backup)!)).toEqual(JSON.parse(files.get(primary)!))
  files.set(primary, '{')
  await page.reload()
  await page.getByRole('button', { name: extra.restoreBackup }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: extra.restoreBackup }).click()
  await expect(page.locator('.page__title')).toHaveText('设置')
  expect(JSON.parse(files.get(primary)!).favorites).toEqual([work])
})

test('mobile snapshot isolation covers subscribers, saved titles and nested settings', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const user = initialUserState()
  const catalogue = { title: '离线收藏', year: 2023, catalogueFallback: true as const }
  user.favorites = [work]
  user.favoriteListings[work] = catalogue
  user.history = [{ id: work, episode: 1, position: 25, duration: 120, at: Date.now(), catalogue }]
  user.settings.danmuBlockWords = ['剧透']
  files.set(primary, JSON.stringify(user))
  await openSettings(page)
  const result = await page.evaluate(async id => {
    const store = window.panda.user
    const unsubscribe = store.subscribe(value => {
      value.favoriteListings[id].title = '修改'
      value.history[0].catalogue!.title = '修改'
      value.settings.danmuBlockWords!.push('修改')
      value.searches.length = 0
    })
    try {
      const saved = await store.dispatch({ type: 'search:add', query: '查询' })
      saved.favorites.length = 0
      const copy = await store.get()
      copy.history[0].position = 42
      copy.settings.danmuBlockWords!.length = 0
      return store.get()
    } finally { unsubscribe() }
  }, work)
  expect(result).toEqual({ ...user, searches: ['查询'] })
})

test('playback switches reflect consecutive taps during a pending write and roll back on failure', async ({ page, browserName }) => {
  const { files, failures } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  files.set(primary, JSON.stringify(initialUserState()))
  await openSettings(page)
  const toggle = page.getByRole('switch', { name: t.settings.autoNext })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let writes = 0
  await page.route(origin + '/__panda/storage/' + primary, async route => {
    if (route.request().method() !== 'GET' && ++writes === 1) await gate
    await route.fallback()
  })
  try {
    await toggle.tap()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await toggle.tap()
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
  } finally { release() }
  await expect.poll(() => writes).toBe(2)
  await expect.poll(() => page.evaluate(async () => (await window.panda.user.get()).settings.autoNext)).toBe(true)
  expect(JSON.parse(files.get(primary)!).settings.autoNext).toBe(true)
  failures.write = true
  await toggle.tap()
  await expect(page.getByText(extra.saveError)).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
})

test('a failed storage write preserves prior state and concurrent successful writes survive reload', async ({ page, browserName }) => {
  const { files, failures } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  files.set(primary, JSON.stringify(initialUserState()))
  await openSettings(page)
  failures.write = true
  const failure = await page.evaluate(async () => {
    try {
      await window.panda.user.dispatch({ type: 'settings', patch: { volume: 0.42 } })
      return null
    } catch (error) { return (error as Error).message }
  })
  expect(failure).toBe(extra.saveError)
  expect(await page.evaluate(async () => (await window.panda.user.get()).settings.volume)).toBe(initialUserState().settings.volume)
  expect(JSON.parse(files.get(primary)!).settings.volume).toBe(initialUserState().settings.volume)

  failures.write = false
  await page.evaluate(async (id) => {
    const unsubscribe = window.panda.user.subscribe(() => { throw new Error('Failing subscriber') })
    try {
      await Promise.all([
        window.panda.user.dispatch({ type: 'favorite', id }),
        window.panda.user.dispatch({ type: 'settings', patch: { volume: 0.42 } }),
      ])
    } finally { unsubscribe() }
  }, work)
  await page.reload()
  await expect(page.locator('.page__title')).toHaveText('设置')
  const restored = await page.evaluate(() => window.panda.user.get())
  expect(restored.favorites).toEqual([work])
  expect(restored.settings.volume).toBe(0.42)
  expect(JSON.parse(files.get(backup)!).favorites).toEqual([work])
})

test('a storage read error offers retry and leaves valid persisted data untouched', async ({ page, browserName }) => {
  const { files, failures, writes } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  files.set(primary, JSON.stringify({ ...initialUserState(), favorites: [work] }))
  failures.read = true
  await page.goto(origin + '/#/settings')
  await expect(page.getByText(extra.stateCorrupt, { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: extra.restoreBackup })).toHaveCount(0)
  expect(writes).toEqual([])
  failures.read = false
  await page.getByRole('button', { name: /重试/ }).click()
  await expect(page.locator('.page__title')).toHaveText('设置')
  expect(await page.evaluate(async () => (await window.panda.user.get()).favorites)).toEqual([work])
})

test('corrupt mobile state is archived when the viewer restores a backup', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const corrupted = '{"favorites":'
  files.set(primary, corrupted)
  files.set(backup, JSON.stringify({ ...initialUserState(), favorites: [work] }))
  await page.goto(origin + '/#/settings')
  await page.getByRole('button', { name: extra.restoreBackup }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: extra.restoreBackup }).click()
  await expect(page.locator('.page__title')).toHaveText('设置')
  expect(JSON.parse(files.get(primary)!).favorites).toEqual([work])
  expect([...files.entries()].filter(([key]) => key.startsWith('user-state-corrupt-')).map(([, contents]) => contents)).toEqual([corrupted])
})

test('mobile switch alignment rejects a candidate with a suspect duration', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await openSettings(page)
  const verdict = await page.evaluate(workId => window.panda.data.align({
    workId, episode: 1, position: 610, capability: 'frames', elapsedMs: 0,
    from: { sourceKey: 'a', duration: 2400, durationSource: 'hls-extinf' },
    to: { sourceKey: 'b', duration: 4800, durationSource: 'hls-extinf' },
  }), work)
  expect(verdict.durationJudge.verdict).toBe('suspect')
  expect(verdict.reason).toBe('duration-suspect')
  expect(verdict.verified).toBe(false)
  expect(verdict.offsetSeconds).toBeUndefined()
})

test('mobile danmu cancellation stops a request waiting for subject metadata', async ({ page, browserName }) => {
  const { subject, contentRequests } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const metadata = gate()
  const requested = gate()
  subject.beforeRead = () => {
    requested.open()
    return metadata.wait
  }
  await openSettings(page)
  const danmu = page.evaluate(async id => {
    try {
      await window.panda.danmu!.fetch({ id, episode: 1, requestKey: 'mobile-cancel' })
      return null
    } catch (error) { return (error as Error).name }
  }, work)
  await requested.wait
  try { await page.evaluate(() => window.panda.danmu!.cancel('mobile-cancel')) }
  finally { metadata.open() }
  expect(await danmu).toBe('AbortError')
  expect(contentRequests).toEqual(['m.douban.com'])
})

test('an older mobile playback response or switch proposal cannot overwrite an accepted source', async ({ page, browserName }) => {
  const { playlist } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await openSettings(page)
  const olderResponse = gate()
  const requested = gate()
  playlist.beforeRead = () => {
    requested.open()
    return olderResponse.wait
  }
  expect(await page.evaluate(async id => (await window.panda.data.playbackFrom(id, 1, 'a')).sourceKey, work)).toBe('a')
  const older = page.evaluate(async id => (await window.panda.data.playbackFrom(id, 1, 'b')).sourceKey, work)
  await requested.wait
  try {
    const result = await page.evaluate(async id => {
      const api = window.panda.data
      const first = await api.prepareSwitch(id, 1, { from: 'c', quality: '1080P' })
      const beforeAccept = (await api.sources(id, 1)).current
      const latest = await api.prepareSwitch(id, 1, { from: 'c', quality: '1080P' })
      return {
        beforeAccept,
        rejected: await api.acceptSwitch(id, 1, first.selectionId!),
        accepted: await api.acceptSwitch(id, 1, latest.selectionId!),
      }
    }, work)
    expect(result).toEqual({ beforeAccept: 'a', rejected: false, accepted: true })
  } finally { olderResponse.open() }
  expect(await older).toBe('b')
  expect(await page.evaluate(async id => (await window.panda.data.sources(id, 1)).current, work)).toBe('c')
})

test('movie is visible while a same-name series is checked and filtered cards stay blocked', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  const user = initialUserState()
  user.settings.muted = true
  files.set(primary, JSON.stringify(user))
  const title = '逆爱'
  const id = '37369607'
  const listings = gate()
  const listingHosts = new Set<string>()
  await page.route(host.origin + '/resources/play-sources.json', route => route.fulfill({ json: { ...bundledRules, sources } }))
  await page.route(host.origin + '/__panda/seg/*', route => route.continue())
  await page.route(host.origin + '/__panda/fetch', async route => {
    const url = new URL(route.request().postDataJSON().url)
    const denied = () => route.fulfill({ headers: { 'X-Upstream-Status': '403' }, json: {} })
    if (url.pathname.endsWith('/resources/play-sources.json')) return route.fulfill({ status: 503 })
    if (url.pathname.endsWith('/search/movie')) return route.fulfill({ json: { items: [
      { id: '26274397', title, type: 'movie', year: '2016' },
      { target: { id: '45', title, type: 'tv', year: '2024', genres: ['情色'] } },
    ] } })
    if (url.pathname === '/j/subject_suggest') return route.fulfill({ json: [] })
    if (url.pathname.endsWith('/tv/' + id) || url.pathname.endsWith('/tv/45') ||
        url.pathname.endsWith('/recommendations')) return denied()
    if (url.pathname === '/vod') {
      listingHosts.add(url.hostname)
      await listings.wait
      const row = { vod_id: '1', vod_name: title, vod_douban_id: id, vod_year: '2025', type_name: '台湾剧',
        vod_class: '剧情,同性', vod_actor: '甲甲,乙乙', vod_play_from: 'fixture',
        vod_play_url: '第1集$https://media.fixture.example.org/a.mp4' }
      return route.fulfill({ json: { list: [row, { ...row, vod_id: '2', vod_douban_id: '45', vod_year: '2024' }] } })
    }
    return route.fallback()
  })
  await page.goto(host.origin + '/#/search?q=' + encodeURIComponent(title))
  const hit = page.locator('main .feature__title a')
  try {
    await expect(hit).toHaveAttribute('href', '#/detail/db-26274397')
    await expect.poll(() => listingHosts.size).toBe(2)
    await expect(hit).toBeVisible()
  } finally { listings.open() }
  await expect(hit).toHaveAttribute('href', '#/detail/db-' + id)
  expect(listingHosts.size).toBe(2)
  await expect(page.locator('main [data-id="db-26274397"]')).toHaveCount(1)
  await expect(page.locator('main [data-id="db-45"]')).toHaveCount(0)
  await hit.click()
  await expect(page.locator('.watch-head__title')).toHaveText(title)
  await expect.poll(() => page.locator('.player__video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0)
})

test('filtered recommendations keep pagination, anime filters, search, playback and personal lists', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  const user = initialUserState()
  user.settings.muted = true
  files.set(primary, JSON.stringify(user))
  const show = { id: '42', title: '在途', type: 'tv', year: 2026, genres: ['剧情', '同性'] }
  const normal = { ...show, id: '43', title: '对照', genres: ['剧情'] }
  const starts: string[] = []
  await page.route(host.origin + '/resources/play-sources.json', route => route.fulfill({ json: { ...bundledRules, sources } }))
  await page.route(host.origin + '/__panda/seg/*', route => route.continue())
  await page.route(host.origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    const tags = url.searchParams.get('tags') ?? ''
    const path = url.pathname
    if (path.endsWith('/resources/play-sources.json')) return route.fulfill({ status: 503 })
    if (path.endsWith('/search/movie')) return route.fulfill({ json: { items: [show] } })
    if (path.endsWith('/tv/42')) return route.fulfill({ json: { ...show, genres: [] } })
    if (path.endsWith('/recommendations')) return route.fulfill({ json: [] })
    if (path.includes('/subject_collection/')) return route.fulfill({ json: { subject_collection_items: [show, normal] } })
    if (path.endsWith('/recommend')) {
      if (tags === '电视剧') {
        const start = url.searchParams.get('start')!
        starts.push(start)
        const items = start === '0' ? Array.from({ length: 30 }, (_, i) => ({ ...show, id: String(100 + i) })) : [show, normal]
        return route.fulfill({ json: { items, count: 30, total: 32 } })
      }
      const items = tags.startsWith('动画') ? [{ ...show, id: '44', title: '动画作品', genres: tags.split(','), tags: ['同性'] }] : []
      return route.fulfill({ json: { items } })
    }
    if (path === '/vod') return route.fulfill({ json: { list: [{
      vod_id: '1', vod_name: show.title, vod_year: '2026', vod_douban_id: 42, type_name: '国产剧',
      vod_play_from: 'fixture', vod_play_url: '第1集$https://media.fixture.example.org/a.mp4',
    }] } })
    return route.fallback()
  })
  const main = page.locator('main')
  await page.goto(host.origin + '/#/channel/tv')
  await expect(main.locator('.card__title')).toHaveText(normal.title)
  expect(starts).toEqual(['0', '30'])
  await page.evaluate(() => { location.hash = '#/channel/anime' })
  for (const genre of ['百合', '耽美']) {
    const chip = page.getByRole('button', { name: genre, exact: true })
    await chip.click()
    await expect(chip).toHaveAttribute('aria-pressed', 'true')
    await expect(main.locator('.card__title')).toHaveText('动画作品')
  }
  await page.evaluate(q => { location.hash = '#/search?q=' + encodeURIComponent(q) }, show.title)
  await main.locator('.feature__title a').click()
  await expect(main.locator('.watch-head__title')).toHaveText(show.title)
  await expect.poll(() => page.locator('.player__video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(1)
  await main.locator('.watch-fav').tap()
  await expect(main.locator('.watch-fav')).toHaveAttribute('aria-pressed', 'true')
  await page.evaluate(() => { location.hash = '#/' })
  await expect(main.getByText(normal.title, { exact: true }).first()).toBeVisible()
  await expect(main).not.toContainText(show.title)
  for (const hash of ['#/me', '#/me/history']) {
    await page.evaluate(hash => { location.hash = hash }, hash)
    await expect(main.locator('.card__title')).toHaveText(show.title)
  }
})

test('home restores a missing continue card when LAN supplies metadata without changing IDs', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const title = '请记住我的名字'
  const id = 'vod-' + sha256Hex(title + '\n2026').slice(0, 24)
  const user = initialUserState()
  user.settings.lanHistory = true
  const entry = { id, at: 300, episode: 1, position: 7, duration: 30 }
  user.history = [entry, { ...entry, id: work, at: 200 }]
  files.set(primary, JSON.stringify(user))
  const incoming = { ...entry, at: 100, position: 2, catalogue: { title, year: 2026 } }
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (!url.pathname.endsWith('/tv/recommend')) return route.fallback()
    return route.fulfill({ json: { items: [{ id: '1201', type: 'tv', title: '推荐剧集' }], count: 1, total: 1 } })
  })
  await page.route(origin + '/__panda/history-sync', route => route.fulfill({
    json: route.request().postDataJSON().action === 'read' ? { data: JSON.stringify([incoming]) } : {},
  }))
  await page.goto(origin + '/#/')
  await expect(page.locator(`.card[data-id="${work}"] .card__progress`)).toBeVisible()
  const restored = page.locator(`.card[data-id="${id}"]`)
  await expect(restored).toHaveCount(0)
  await page.evaluate(() => window.__pandaHistory!('cf2e011a-b8f5-4a78-838b-a58be414606d'))
  expect(JSON.parse(files.get(primary)!).history[0]).toEqual({ ...entry, catalogue: incoming.catalogue })
  await expect(restored.locator('.card__title')).toHaveText(title)
  await expect(restored.locator('.card__progress i')).toHaveCSS('--p', '23%')
})

test('synced catalogue repairs an ID-only entry and plays without a local search', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  const title = '请记住我的名字'
  const id = 'vod-' + sha256Hex(title + '\n2026').slice(0, 24)
  const user = initialUserState()
  user.settings.lanHistory = true
  user.settings.muted = true
  user.favorites = [id]
  user.history = [{ id, at: 300, episode: 1, position: 7, duration: 30 }]
  files.set(primary, JSON.stringify(user))
  const incoming = { ...user.history[0], at: 100, position: 2, catalogue: { title, year: 2026 } }
  await page.route(host.origin + '/__panda/history-sync', route => route.fulfill({
    json: route.request().postDataJSON().action === 'read' ? { data: JSON.stringify([incoming]) } : {},
  }))
  await page.route(host.origin + '/resources/play-sources.json', route => route.fulfill({ json: { ...bundledRules, sources } }))
  await page.route(host.origin + '/__panda/seg/*', route => route.continue())
  await page.route(host.origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.pathname.endsWith('/resources/play-sources.json')) return route.fulfill({ status: 503 })
    if (url.pathname === '/vod') return route.fulfill({ json: { list: [{
      vod_id: '1', vod_name: title, vod_year: '2026', vod_douban_id: 0, type_name: '泰国剧',
      vod_class: '剧情,同性', vod_actor: '甲甲,乙乙', vod_play_from: 'fixture',
      vod_play_url: '第1集$https://media.fixture.example.org/a.mp4',
    }] } })
    return route.fallback()
  })
  await page.goto(host.origin + '/#/me/history')
  await expect(page.locator('.library-failures')).toBeVisible()
  await page.evaluate(() => window.__pandaHistory!('cf2e011a-b8f5-4a78-838b-a58be414606d'))
  await expect(page.locator('.card__title')).toHaveText(title)
  await expect(page.locator('.library-failures')).toHaveCount(0)
  expect(JSON.parse(files.get(primary)!).history).toEqual([{ ...user.history[0], catalogue: incoming.catalogue }])
  expect(JSON.parse(files.get(primary)!).favoriteListings).toEqual({ [id]: incoming.catalogue })
  await page.locator('.card__link').click()
  await expect(page.locator('.watch-head__title')).toHaveText(title)
  await expect.poll(() => page.locator('.player__video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(7)
})

test('confirmed series without a Douban ID plays from the saved catalogue listing', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  const user = initialUserState()
  user.settings.muted = true
  files.set(primary, JSON.stringify(user))
  const title = '请记住我的名字'
  await page.route(host.origin + '/resources/play-sources.json', route => route.fulfill({ json: { ...bundledRules, sources } }))
  await page.route(host.origin + '/__panda/seg/*', route => route.continue())
  await page.route(host.origin + '/__panda/fetch', async route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.pathname.endsWith('/resources/play-sources.json')) return route.fulfill({ status: 503 })
    if (url.pathname.endsWith('/search/movie')) return route.fulfill({ json: { items: [] } })
    if (url.pathname === '/j/subject_suggest') return route.fulfill({ json: [] })
    if (url.pathname === '/vod') return route.fulfill({ json: { list: [{
      vod_id: '1', vod_name: title, vod_year: '2026', vod_douban_id: 0, type_name: '泰国剧',
      vod_class: '剧情,同性', vod_actor: '甲甲,乙乙', vod_play_from: 'fixture',
      vod_play_url: '第1集$https://media.fixture.example.org/a.mp4',
    }] } })
    return route.fallback()
  })
  await page.goto(host.origin + '/#/search?q=' + encodeURIComponent(title))
  const hit = page.locator('main .feature__title a')
  await expect(hit).toHaveAttribute('href', /^#\/detail\/vod-[a-f0-9]{24}$/)
  await hit.click()
  await expect(page.locator('.watch-head__title')).toHaveText(title)
  await expect.poll(() => page.locator('.player__video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0)
  const favorite = page.locator('.watch-fav')
  await favorite.tap()
  await expect(favorite).toHaveAttribute('aria-pressed', 'true')
  await page.evaluate(() => { location.hash = '#/me' })
  await expect(page.locator('main .card__title')).toHaveText(title)
  await page.evaluate(() => window.panda.user.dispatch({ type: 'history:clear' }))
  await page.goto('about:blank')
  files.delete('meta-store')
  await page.goto(host.origin + '/#/me')
  await expect(page.locator('main .card__title')).toHaveText(title)
  expect(JSON.parse(files.get(primary)!).history).toEqual([])
})

test('title and actor searches recover a listed series when its detail endpoint is unavailable', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1)
  const user = initialUserState()
  user.settings.muted = true
  files.set(primary, JSON.stringify(user))
  const title = '你却爱着一个他'
  const actor = '亚提·唐威邦帕尼特'
  const id = '38530785'
  const show = { id, title, type: 'tv', year: '2026', genres: ['剧情'], actors: [{ name: actor }] }
  const another = { ...show, id: '54321', title: '另一部剧' }
  const refresh = gate()
  await page.route(host.origin + '/resources/play-sources.json', route => route.fulfill({ json: { ...bundledRules, sources } }))
  await page.route(host.origin + '/__panda/seg/*', route => route.continue())
  await page.route(host.origin + '/__panda/fetch', async route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.pathname.endsWith('/resources/play-sources.json')) {
      await refresh.wait
      return route.fulfill({ status: 503 })
    }
    if (url.pathname.endsWith('/search/movie')) return route.fulfill({ json: { items: [], total: 0 } })
    if (url.pathname === '/j/subject_suggest') return route.fulfill({ json: url.searchParams.get('q') === actor ? [
      { id: '1387823', title: actor, type: 'celebrity', url: 'https://movie.douban.com/celebrity/1387823/' },
    ] : [] })
    if (url.pathname.endsWith('/celebrity/1387823')) return route.fulfill({ json: { title: actor } })
    if (url.pathname.endsWith('/celebrity/1387823/works')) return route.fulfill({ json: { total: 3, works: [
      { roles: ['演员 (饰 Ing)'], work: show }, { roles: ['演员'], work: another },
      { roles: ['导演'], work: { ...show, id: '456', title: '仅导演的作品', actors: [] } },
    ] } })
    if (url.pathname.endsWith('/tv/' + id) || url.pathname.endsWith('/tv/54321') || url.pathname.endsWith('/recommendations')) {
      return route.fulfill({ headers: { 'X-Upstream-Status': '403' }, json: { msg: 'need_permission', code: 1000 } })
    }
    if (url.pathname === '/vod') return route.fulfill({ json: { list: [{
      vod_id: '1', vod_douban_id: Number(id), vod_name: title + '泰语', vod_year: '2026', type_name: '泰国剧',
      vod_actor: actor + ' / 配角', vod_play_from: 'fixture', vod_play_url: '第2集$https://media.fixture.example.org/a.mp4',
    }] } })
    return route.fallback()
  })
  const search = (term: string) => page.goto(host.origin + '/#/search?q=' + encodeURIComponent(term))
  const main = page.locator('main')
  await page.goto(host.origin + '/#/search')
  const input = page.locator('.field__input')
  await input.click()
  await input.fill(title)
  await page.getByRole('option', { name: '搜索“' + title + '”' }).tap()
  try {
    await expect(main.locator('.feature__title')).toHaveText(title)
  } finally { refresh.open() }
  await main.locator('.feature__title a').click()
  await expect(page.locator('.watch-head__title')).toHaveText(title)
  await expect.poll(() => page.locator('.player__video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0)
  await expect(main.getByRole('alert')).toHaveCount(0)
  await search(actor)
  await expect(main.getByRole('link', { name: actor, exact: true })).toBeVisible()
  await expect(main.locator('.card__title')).toHaveText([title, another.title])
  await main.getByRole('link', { name: actor, exact: true }).click()
  await main.locator('[data-id="db-54321"] .card__link').click()
  await expect(page.locator('.watch-head__title')).toHaveText(another.title)
  await search(another.title)
  await expect(main.locator('.feature__title')).toHaveText(another.title)
})

test('mobile actor search and direct person pages recover a false-empty celebrity listing', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const profile = { id: '27260298', title: '成龙', subtype: 'person' }
  const credit = { roles: ['演员'], subject: { id: '4212172', title: '十二生肖', subtype: 'movie' } }
  const card = (id: string, title: string, line: string) => ({ target_type: 'movie', target: { id, title, card_subtitle: line } })
  await page.route(origin + '/__panda/fetch', route => {
    const { pathname } = new URL(route.request().postDataJSON().url)
    if (pathname.endsWith('/search/movie')) return route.fulfill({ json: { items: [
      card('4212172', '十二生肖', '中国香港 / 动作 / 成龙 / 成龙 权相佑'),
      card('1400868', '警察故事', '中国香港 / 动作 / 成龙 / 成龙 林青霞'),
      card('1298603', '望夫成龙', '中国香港 / 喜剧 / 梁家树 / 周星驰 吴君如'),
    ] } })
    if (pathname === '/j/subject_suggest') return route.fulfill({ json: [
      { id: '1054531', type: 'celebrity', title: '成龙', url: 'https://movie.douban.com/celebrity/1054531/' },
    ] })
    if (pathname.endsWith('/celebrity/1054531/works')) return route.fulfill({ json: { total: 0, works: [] } })
    if (pathname.endsWith('/celebrity/1054531')) return route.fulfill({ json: profile })
    if (pathname.endsWith('/elessar/subject/27260298/')) return route.fulfill({ json: { ...profile, modules: [
      { type: 'work_collections', payload: { collections: [{ title: '影视', total: 327, works: [credit] }] } },
    ] } })
    return route.fallback()
  })
  await page.goto(origin + '/#/search?q=' + encodeURIComponent('成龙'))
  const main = page.locator('main')
  await expect(main.locator('.actor-results .card__title')).toHaveText(['十二生肖', '警察故事'])
  await expect(main.locator('.feature__title')).toHaveText('望夫成龙')
  await expect(main.locator('[data-id="db-4212172"]')).toHaveCount(1)
  await main.getByRole('link', { name: '全部作品' }).tap()
  await expect(main.locator('.page__title')).toHaveText('成龙')
  await expect(main.locator('.card__title')).toHaveText(['十二生肖', '警察故事'])
  await page.reload()
  await expect(main.locator('.card__title')).toHaveText(['十二生肖', '警察故事'])
})

test('person details can retry independently while the works list stays available', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  let offline = true
  let worksReads = 0
  await page.route(origin + '/__panda/fetch', route => {
    const { pathname } = new URL(route.request().postDataJSON().url)
    if (pathname.endsWith('/celebrity/91')) {
      if (offline) return route.fulfill({ headers: { 'X-Upstream-Status': '403' }, json: {} })
      return route.fulfill({ json: { title: '测试演员' } })
    }
    if (pathname.endsWith('/celebrity/91/works')) {
      worksReads++
      return route.fulfill({ json: { total: 1, works: [{ work: { id: '1001', title: '回归影片', type: 'movie' } }] } })
    }
    return route.fallback()
  })
  await page.goto(origin + '/#/person/91')
  const main = page.locator('main')
  const retry = main.getByRole('button', { name: '重试', exact: true })
  await expect(retry).toBeVisible()
  await expect(main.locator('.card__title')).toHaveText('回归影片')
  offline = false
  await retry.click()
  await expect(main.locator('.page__title')).toHaveText('测试演员')
  await expect(main.locator('.card__title')).toHaveText('回归影片')
  expect(worksReads).toBe(1)
})

test('mobile actor search can retry an unavailable credits page and an empty catalogue', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const base = host.origin
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', base)
  await page.route(`${host.origin}/__panda/seg/test-token?*`, route => route.continue())
  let offline = true
  let emptyCatalogue = true
  await page.route(base + '/__panda/fetch', route => {
    const { pathname } = new URL(route.request().postDataJSON().url)
    if (pathname === '/vod' && emptyCatalogue) return route.fulfill({ json: { list: [] } })
    if (pathname.endsWith('/search/movie')) return route.fulfill({ json: { items: [] } })
    if (pathname === '/j/subject_suggest') return route.fulfill({ json: [
      { id: '91', title: '测试演员', type: 'celebrity', url: 'https://movie.douban.com/celebrity/91/' },
    ] })
    if (pathname.endsWith('/celebrity/91/works')) {
      if (offline) return route.fulfill({ headers: { 'X-Upstream-Status': '403' }, json: {} })
      return route.fulfill({ json: { works: [{ roles: ['演员'], work: { id: '1001', title: '回归影片', type: 'movie' } }] } })
    }
    return route.fallback()
  })
  await page.goto(base + '/#/search?q=' + encodeURIComponent('测试演员'))
  const main = page.locator('main')
  await expect(main.getByRole('alert')).toContainText(extra.searchIncomplete)
  offline = false
  await main.getByRole('button', { name: '重试', exact: true }).click()
  await expect(main.locator('.actor-results .card__title')).toHaveText('回归影片')
  await expect(main.getByRole('alert')).toHaveCount(0)
  await main.locator('.actor-results .card__link').first().click()
  const retry = page.locator('.player__center').getByRole('button', { name: '重试' })
  await expect(retry).toBeEnabled()
  emptyCatalogue = false
  await retry.click()
  await expect.poll(() => page.locator('.player__video').evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 10000 }).toBeGreaterThan(0)
})

test('mobile retains verified actor credits when title search and a suggested title fail', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  let outage = true
  let lookups = 0
  await page.route(origin + '/__panda/fetch', route => {
    const { pathname } = new URL(route.request().postDataJSON().url)
    if (pathname === '/j/subject_suggest') {
      lookups++
      return route.fulfill({ json: [
        { id: '91', title: '测试演员', type: 'celebrity', url: 'https://movie.douban.com/celebrity/91/' },
        { id: '99', type: 'movie', url: 'https://movie.douban.com/subject/99/' },
      ] })
    }
    if (pathname.endsWith('/celebrity/91/works')) return route.fulfill({ json: {
      works: [{ roles: ['演员'], work: { id: '1001', title: '回归影片', type: 'movie' } }],
    } })
    if (pathname.endsWith('/search/movie') && !outage) return route.fulfill({ json: { items: [] } })
    if (pathname.endsWith('/search/movie') || pathname.endsWith('/movie/99')) {
      return route.fulfill({ headers: { 'X-Upstream-Status': '403' }, json: {} })
    }
    return route.fallback()
  })
  await page.goto(origin + '/#/search?q=' + encodeURIComponent('测试演员'))
  const main = page.locator('main')
  await expect(main.locator('.actor-results .card__title')).toHaveText('回归影片')
  await expect(main.locator('.search-warning')).toContainText(extra.partialSearch)
  expect(lookups).toBe(1)
  outage = false
  await main.locator('.search-warning').getByRole('button', { name: '重试' }).click()
  await expect(main.locator('.search-warning')).toHaveCount(0)
  await expect(main.locator('.actor-results .card__title')).toHaveText('回归影片')
})

test('animated films with an unnumbered feature keep single-film playback', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.pathname.endsWith('/movie/1001')) return route.fulfill({ json: {
      id: '1001', title: '回归影片', type: 'movie', year: '2023', genres: ['动画'],
    } })
    if (url.pathname === '/vod') return route.fulfill({ json: { list: [{
      vod_id: '1', vod_name: '回归影片', vod_year: '2023', vod_play_from: 'fixture',
      vod_play_url: '正片$https://media.fixture.example.org/a.mp4',
    }] } })
    return route.fallback()
  })
  await openSettings(page)
  expect(await page.evaluate(id => window.panda.data.availability(id), work)).toEqual({})
  expect(await page.evaluate(id => window.panda.data.playback(id, 1), work)).toMatchObject({ format: 'mp4' })
})

test('mobile search distinguishes an outage, incomplete results and a successful empty search', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  let phase: 'offline' | 'fallback' | 'inconclusive' | 'empty' = 'offline'
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL((route.request().postDataJSON() as { url: string }).url)
    if (url.pathname.endsWith('/search/movie')) {
      return phase === 'empty' ? route.fulfill({ json: { items: [] } }) : route.fulfill({ status: 503 })
    }
    if (url.pathname === '/j/subject_suggest') {
      return phase === 'fallback' ? route.fulfill({ json: [{
        id: '1001', title: '回归影片', type: 'movie', url: 'https://movie.douban.com/subject/1001/',
      }] })
        : phase === 'inconclusive' ? route.fulfill({ json: [] }) : route.fulfill({ status: 503 })
    }
    return route.fallback()
  })
  await page.goto(origin + '/#/search?q=' + encodeURIComponent('回归影片'))
  const main = page.locator('main')
  await expect(main.getByRole('alert')).toContainText(extra.searchIncomplete)
  phase = 'fallback'
  await main.getByRole('button', { name: '重试', exact: true }).click()
  await expect(main.getByRole('status')).toContainText(extra.partialSearch)
  await expect(main.getByRole('heading', { name: '回归影片', level: 2 })).toBeVisible()
  phase = 'offline'
  const retry = main.getByRole('button', { name: '重试', exact: true })
  await retry.click()
  await expect(retry).toBeDisabled()
  await expect(main.locator('.feature__title')).toHaveText('回归影片')
  await expect(retry).toBeEnabled()
  await expect(main.locator('.feature__title')).toHaveText('回归影片')
  phase = 'inconclusive'
  await page.goto(origin + '/#/search?q=' + encodeURIComponent('未匹配的片名'))
  await expect(main.getByRole('alert')).toContainText(extra.searchIncomplete)
  await expect(main.getByText(extra.partialSearch)).toHaveCount(0)
  await expect(main.getByText('没有找到相关内容')).toHaveCount(0)
  phase = 'empty'
  await main.getByRole('button', { name: '重试', exact: true }).click()
  await expect(main.getByText('没有找到相关内容')).toBeVisible()
  await expect(main.getByRole('button', { name: '重试', exact: true })).toHaveCount(0)
  await main.getByRole('button', { name: extra.editSearch }).tap()
  const search = page.getByRole('combobox')
  await expect(search).toBeFocused()
  expect(await search.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!))).toBe('未匹配的片名')
})

test('mobile search recovers a missing page and clears an unavailable category after retry', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  let recovering = false
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.pathname.endsWith('/search/movie')) {
      if (!recovering) return route.fulfill({ status: 404 })
      const first = url.searchParams.get('start') === '0'
      return route.fulfill({ json: { total: Number(url.searchParams.get('count')) + 1, items: [
        { id: first ? '1001' : '1003', title: first ? '回归影片' : '续集', type: 'movie' },
      ] } })
    }
    if (url.pathname === '/j/subject_suggest') return route.fulfill({ json: ['1001', '1002'].map(id => ({
      type: 'movie', id, url: `https://movie.douban.com/subject/${id}/`,
    })) })
    if (url.pathname.endsWith('/movie/1002')) return route.fulfill({ json: { id: '1002', type: 'tv', title: '剧集版' } })
    return route.fallback()
  })
  await page.goto(`${origin}/#/search?q=${encodeURIComponent('回归')}`)
  await page.getByRole('tab', { name: '剧集' }).click()
  await expect(page.locator('.card__title')).toHaveText('剧集版')
  recovering = true
  await page.locator('main').getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.locator('.feature__title')).toHaveText('回归影片')
  await expect(page.locator('.card__title')).toHaveText('续集')
})

test('mobile initials search puts full titles ahead of partial matches', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL((route.request().postDataJSON() as { url: string }).url)
    if (!url.pathname.endsWith('/search/movie')) return route.fallback()
    const query = url.searchParams.get('q')
    const items = query === 'ST' ? [{ id: '1003', title: 'St. Luke’s', type: 'movie' }]
      : query === '三体' ? [{ id: '26647087', title: '三体', type: 'tv' }, { id: '9999', title: '无关结果', type: 'movie' }] : []
    return route.fulfill({ json: { items } })
  })
  await page.goto(origin + '/#/search?q=ST')
  await expect(page.locator('main .card__title')).toHaveText(['三体', 'St. Luke’s'])
})

test('cancelling the mobile library leaves a shared subject request available to the detail page', async ({ page, browserName }) => {
  const { subject } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const entered = gate()
  const release = gate()
  subject.beforeRead = async () => { entered.open(); await release.wait }
  await openSettings(page)
  const library = page.evaluate(id => window.panda.data.libraryPage([id], undefined, 'library', false), work)
  await entered.wait
  const detail = page.evaluate(async id => {
    const result = window.panda.data.subject(id)
    // The subject reader must subscribe to the outstanding request before the library leaves.
    await new Promise(resolve => setTimeout(resolve, 0))
    await window.panda.data.cancelLibrary('library')
    return result
  }, work)
  try {
    await expect(library).resolves.toMatchObject({ items: [], failures: [] })
  } finally { release.open() }
  await expect(detail).resolves.toMatchObject({ id: work })
})

test('mobile library reads all pages in order, validates stored cards and keeps full channel types', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const ids = Array.from({ length: 33 }, (_, i) => `db-${1001 + i}`)
  files.set('meta-store', JSON.stringify(ids.map((id, i) => ({
    updatedAt: Date.now(), kind: 'movie', item: { id, title: `片名${i}`, type: 'anime', score: i ? 8 : 'bad', genres: ['动画'] },
  }))))
  await openSettings(page)
  const items = await page.evaluate(ids => window.panda.data.byIds(ids), ids)
  expect(items.map(item => item.id)).toEqual(ids)
  expect(items[0]?.score).toBeUndefined()
  const fresh = await page.evaluate(id => window.panda.data.subject(id), work)
  expect(fresh.type).toBe('anime')
  expect(fresh.title).toBe('回归影片')
  await expect(page.evaluate(ids => window.panda.data.libraryPage(ids, '1'), ids)).rejects.toThrow(/cursor/)
})

test('a bulk history merge only loads visible pages and keeps the prior records reachable', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await page.route(origin + '/__panda/history-sync', route => route.fulfill({ json: {} }))
  const now = Date.now()
  const entries = Array.from({ length: 95 }, (_, i) => ({
    id: 'db-' + (2000 + i), episode: 1, position: 12, duration: 60, at: now - i,
  }))
  const user = initialUserState()
  user.settings.lanHistory = true
  user.history = entries.slice(-5)
  files.set(primary, JSON.stringify(user))
  files.set('meta-store', JSON.stringify(entries.map(({ id }) => ({
    updatedAt: now, kind: 'tv', item: { id, title: id, type: 'tv', genres: [] },
  }))))
  await page.goto(origin + '/#/me/history')
  const cards = page.locator('main .card')
  await expect(cards).toHaveCount(5)
  await page.evaluate(entries => window.panda.user.dispatch({ type: 'history:merge', entries }), entries)
  await expect(cards.first()).toHaveAttribute('data-id', 'db-2000')
  await expect(page.locator('.library-more')).toHaveCount(1)
  await expect(cards).toHaveCount(30)
  for (const count of [60, 90, 95]) {
    await page.locator('.scroll__viewport').evaluate(el => { el.scrollTop = el.scrollHeight })
    await expect(cards).toHaveCount(count)
  }
  expect(await cards.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-id')))).toEqual(entries.map(row => row.id))
})

test('poster fallback recovers in place when the connection returns', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  let offline = true
  await page.route(origin + '/__panda/img/**', route => offline ? route.abort() : route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="45"></svg>',
  }))
  await page.goto(origin + '/#/search?q=' + encodeURIComponent('回归影片'))
  const poster = page.locator('.feature__poster')
  await expect(poster.locator('.card__fallback')).toBeVisible()
  offline = false
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(poster.locator('img[data-loaded]')).toBeVisible()
})

test('poster fallback catches a reconnect during the same render', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const failed = new Set<string>()
  await page.route(origin + '/__panda/img/**', route => {
    const url = route.request().url()
    if (!failed.has(url)) { failed.add(url); return route.abort() }
    return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="45"></svg>' })
  })
  // Reconnect as soon as the fallback reaches the DOM, before the next paint.
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      const fallback = document.querySelector('.feature__poster .card__fallback')
      if (!fallback) return
      observer.disconnect()
      document.documentElement.dataset.posterFallback = fallback.textContent ?? ''
      window.dispatchEvent(new Event('online'))
    })
    observer.observe(document, { childList: true, subtree: true })
  })
  await page.goto(origin + '/#/search?q=' + encodeURIComponent('回归影片'))
  const poster = page.locator('.feature__poster')
  await expect(page.locator('html')).toHaveAttribute('data-poster-fallback', '回归影片')
  await expect(poster.locator('img[data-loaded]')).toBeVisible()
})

test('phone history finishes rendering a page when animation frames are throttled', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const now = Date.now()
  const history = Array.from({ length: 31 }, (_, i) => ({
    id: `db-${2000 + i}`, episode: 1, position: 12, duration: 60, at: now - i,
  }))
  files.set(primary, JSON.stringify({ ...initialUserState(), history }))
  files.set('meta-store', JSON.stringify(history.map(({ id }) => ({
    updatedAt: now, kind: 'tv', item: { id, title: id, type: 'tv', genres: [] },
  }))))
  await page.addInitScript(() => {
    // Some WebViews still deliver timers while suspending animation frames for seconds.
    window.requestAnimationFrame = callback => window.setTimeout(() => callback(performance.now()), 8000)
    window.cancelAnimationFrame = id => window.clearTimeout(id)
  })
  await page.goto(origin + '/#/me/history')
  await expect(page.locator('main .card')).toHaveCount(30)
  await expect(page.locator('.library-more')).toHaveCount(1)
})

test('rewatching the first unloaded history entry shows it immediately on return', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const history = Array.from({ length: 65 }, (_, i) => ({
    id: `db-${2000 + i}`, episode: 3, position: 12, duration: 60, at: Date.now() - i * 1000,
  }))
  files.set(primary, JSON.stringify({ ...initialUserState(), history }))
  files.set('meta-store', JSON.stringify(history.map(({ id }) => ({
    updatedAt: Date.now(), kind: 'tv', item: { id, title: id, type: 'tv', genres: [] },
  }))))
  await page.goto(origin + '/#/me/history')
  const cards = page.locator('main .card')
  await expect(cards).toHaveCount(30)
  await page.evaluate(() => { location.hash = '/settings' })
  await expect(cards).toHaveCount(0)
  await page.evaluate(async entry => {
    await window.panda.user.dispatch({ type: 'history:record', entry: { ...entry, at: Date.now() } })
    window.history.back()
  }, history[30]!)
  await expect(cards.first()).toHaveAttribute('data-id', 'db-2030')
  await expect(cards).toHaveCount(31)
  await page.locator('.scroll__viewport').evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(cards).toHaveCount(61)
})

test('history edits on page two retain earlier cards, scroll position and the next page', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const history = Array.from({ length: 65 }, (_, i) => ({
    id: `db-${2000 + i}`, episode: 3, position: 12, duration: 60, at: Date.now() - i * 1000,
  }))
  files.set(primary, JSON.stringify({ ...initialUserState(), history }))
  files.set('meta-store', JSON.stringify(history.map(({ id }) => ({
    updatedAt: Date.now(), kind: 'tv', item: { id, title: id, type: 'tv', genres: [] },
  }))))
  await page.goto(origin + '/#/me/history')
  const cards = page.locator('main .card')
  await expect(cards).toHaveCount(30)
  const viewport = page.locator('.scroll__viewport')
  await viewport.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(cards).toHaveCount(60)
  const remove = page.locator('[data-id="db-2040"] .card__remove')
  await remove.scrollIntoViewIfNeeded()
  const top = await viewport.evaluate(el => el.scrollTop)
  await remove.click()
  await expect(remove).toHaveCount(0)
  await expect(cards).toHaveCount(59)
  await expect(page.locator('[data-id="db-2059"]')).toHaveCount(1)
  expect(await viewport.evaluate(el => el.scrollTop)).toBeGreaterThanOrEqual(top - 160)
  await page.getByRole('button', { name: '撤销' }).click()
  await expect(remove).toHaveCount(1)
  await expect(cards).toHaveCount(60)
  // Trigger removal without scrolling the next-page sentinel into view.
  const last = page.locator('[data-id="db-2059"] .card__remove')
  await last.evaluate(button => (button as HTMLButtonElement).click())
  await expect(cards).toHaveCount(59)
  await page.getByRole('button', { name: '撤销' }).click()
  await expect(last).toHaveCount(1)
  await expect(cards).toHaveCount(60)
  await viewport.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(cards).toHaveCount(65)
  expect(await cards.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-id')))).toEqual(history.map(entry => entry.id))
})

test('a missing history entry can be removed and undone on a narrow phone', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const missing = { id: 'db-9999', episode: 4, position: 46, duration: 110, at: Date.now() }
  const available = { ...missing, id: work, at: missing.at - 1000 }
  files.set(primary, JSON.stringify({ ...initialUserState(), history: [missing, available] }))
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto(origin + '/#/me/history')
  const remove = page.getByRole('button', { name: /移除第 1 个条目/ })
  await expect(remove).toBeVisible()
  expect(await page.locator('.scroll__viewport').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await remove.click()
  await expect(page.locator('.card__title')).toHaveText('回归影片')
  await page.getByRole('button', { name: '撤销' }).click()
  await expect(remove).toBeVisible()
  expect(JSON.parse(files.get(primary)!).history).toEqual([missing, available])
})

test('keyboard removal keeps a non-destructive focus target in favorites and history', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const favorites = ['db-2201', 'db-2202', 'db-2203']
  const history = favorites.map((id, index) => ({ id, episode: 1, duration: 100, position: 44, at: Date.now() - index * 1000 }))
  files.set(primary, JSON.stringify({ ...initialUserState(), favorites, history }))
  files.set('meta-store', JSON.stringify(favorites.map(id => ({
    updatedAt: Date.now(), kind: 'movie', item: { id, title: id, type: 'movie', genres: [] },
  }))))
  await page.goto(origin + '/#/me')
  const manage = page.getByRole('button', { name: '管理收藏' })
  await manage.press('Enter')
  const remove = page.locator('main .card__remove')
  await remove.first().press('Escape')
  await expect(manage).toBeFocused()
  await manage.press('Enter')
  for (const label of ['收藏', '历史']) {
    const tab = page.getByRole('tab', { name: label, exact: true })
    if (label === '历史') await tab.click()
    await expect(remove).toHaveCount(3)
    await remove.nth(1).focus()
    await page.keyboard.down('Enter')
    await expect(page.locator('[data-id="db-2203"] .card__link')).toBeFocused()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await expect(remove).toHaveCount(2)
    await remove.last().press('Space')
    await expect(page.locator('[data-id="db-2201"] .card__link')).toBeFocused()
    await remove.first().press('Enter')
    await expect(remove).toHaveCount(0)
    await expect(tab).toBeFocused()
  }
})

test('undo after queued favorite removals restores the last item before its surviving neighbor', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const favorites = ['db-2201', 'db-2202', 'db-2203', 'db-2204']
  files.set(primary, JSON.stringify({ ...initialUserState(), favorites }))
  files.set('meta-store', JSON.stringify(favorites.map(id => ({
    updatedAt: Date.now(), kind: 'movie', item: { id, title: id, type: 'movie', genres: [] },
  }))))
  const held = gate()
  await page.route(origin + '/__panda/storage/' + primary, async route => {
    if (route.request().method() === 'PUT' && route.request().postDataJSON().favorites.length === 3) await held.wait
    await route.fallback()
  })
  await page.goto(origin + '/#/me')
  await page.getByRole('button', { name: extra.manageFavorites }).click()
  try {
    await page.locator('[data-remove-id="db-2201"]').click()
    await page.locator('[data-remove-id="db-2202"]').click()
  } finally { held.open() }
  const cards = page.locator('main .card__title')
  await expect(cards).toHaveText(favorites.slice(2))
  await page.getByRole('button', { name: t.action.undo }).last().click()
  await expect(cards).toHaveText(favorites.slice(1))
  expect(JSON.parse(files.get(primary)!).favorites).toEqual(favorites.slice(1))
})

test('keyboard removal of failed rows keeps focus near the retry controls', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const cached = Array.from({ length: 24 }, (_, index) => 'db-' + (46000 + index))
  const ids = [...cached, 'db-9999', 'db-9998', 'db-9997']
  const history = ids.map((id, i) => ({ id, episode: 1, position: 10, duration: 100, at: Date.now() - i * 3_600_000 }))
  files.set(primary, JSON.stringify({ ...initialUserState(), favorites: ids, history }))
  files.set('meta-store', JSON.stringify(cached.map(id => ({
    updatedAt: Date.now(), kind: 'movie', item: { id, title: id, type: 'movie', genres: [] },
  }))))
  for (const path of ['/me', '/me/history']) {
    await page.goto(origin + '/#' + path)
    const rows = page.locator('.library-failures .setrow')
    const retry = rows.last().getByRole('button', { name: /重试/ })
    await expect(rows).toHaveCount(3)
    await expect(retry).toBeEnabled()
    await rows.nth(1).locator('[data-remove-id]').press('Enter')
    await expect(rows).toHaveCount(2)
    await expect(retry).toBeFocused()
    await rows.last().locator('[data-remove-id]').press('Space')
    await expect(rows).toHaveCount(1)
    await expect(retry).toBeFocused()
    await expect(retry).toBeInViewport()
    await rows.last().locator('[data-remove-id]').press('Enter')
    await expect(page.locator('main .card__link').last()).toBeFocused()
    await expect(page.locator('main .card__link').last()).toBeInViewport()
    expect(await page.locator('.scroll__viewport').evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  }
})

test('favorite management undoes in place and retries only the remaining failed rows', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const favorites = ['db-2201', 'db-2202', 'db-2203', ...Array.from({ length: 6 }, (_, i) => 'db-' + (2210 + i))]
  files.set(primary, JSON.stringify({ ...initialUserState(), favorites }))
  files.set('meta-store', JSON.stringify(favorites.slice(3).map(id => ({
    kind: 'tv', updatedAt: Date.now(), item: { id, title: '已收藏 ' + id, type: 'tv', genres: [], episodes: 8 },
  }))))
  const recovered: string[] = []
  let offline = true
  await page.route(origin + '/__panda/fetch', route => {
    const path = new URL(route.request().postDataJSON().url).pathname
    const id = /\/(?:movie|tv)\/(22\d+)$/.exec(path)?.[1]
    if (!id) return route.fallback()
    if (offline) return route.fulfill({ status: 404 })
    recovered.push(id)
    return route.fulfill({ json: { id, title: '恢复 ' + id, type: 'tv', episodes_count: 8, genres: [] } })
  })
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto(origin + '/#/me')
  const all = page.getByRole('button', { name: '全部重试' })
  await expect(all).toBeEnabled()
  await page.getByRole('button', { name: '管理收藏' }).click()
  await page.getByRole('button', { name: '取消收藏 已收藏 db-2211' }).click()
  await expect(page.locator('.card[data-id="db-2211"]')).toHaveCount(0)
  await page.getByRole('button', { name: '撤销' }).click()
  await expect(page.locator('.card[data-id="db-2211"]')).toBeVisible()
  await expect(page.locator('.toast__action')).toBeHidden({ timeout: 1500 })
  expect(JSON.parse(files.get(primary)!).favorites).toEqual(favorites)
  await page.getByRole('button', { name: '完成', exact: true }).click()
  const failed = page.locator('.library-failures .setrow')
  await failed.last().getByRole('button', { name: '取消收藏' }).click()
  await expect(failed).toHaveCount(2)
  offline = false
  await all.click()
  await expect(failed).toHaveCount(0)
  const first = page.locator('.card[data-id="db-2201"] .card__link')
  await expect(first).toBeFocused()
  await expect(first).toBeInViewport({ ratio: 0.9 })
  expect([...new Set(recovered)].sort()).toEqual(['2201', '2202'])
  expect(await page.locator('.scroll__viewport').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('a missing favorite can be removed by ID and stays removed after reload', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  files.set(primary, JSON.stringify({ ...initialUserState(), favorites: ['db-9999'] }))
  await page.goto(origin + '/#/me')
  const main = page.locator('main')
  await main.getByRole('button', { name: '取消收藏', exact: true }).click()
  await expect(main.getByText('还没有收藏')).toBeVisible()
  await expect.poll(async () => (await readPerformanceReport(page))?.frames.samples).toBeGreaterThan(0)
  const before = (await readPerformanceReport(page))!
  expect(before.inputToFrame.samples).toBeGreaterThan(0)
  const inputs = before.events.filter(event => event.inputToFrameMs !== undefined)
  expect(inputs).toHaveLength(before.inputToFrame.samples)
  expect(inputs[0].type).toBe('pointerdown')
  for (let reload = 0; reload < 2; reload++) {
    await page.reload()
    await expect(main.getByText('还没有收藏')).toBeVisible()
    const after = (await readPerformanceReport(page))!
    expect(after.inputToFrame).toEqual(before.inputToFrame)
    expect(after.events.filter(event => event.inputToFrameMs !== undefined)).toEqual(inputs)
    expect(after.events.filter(event => event.type === 'pagehide')).toHaveLength(reload + 1)
    expect(after.beforeInput.frames).toEqual(before.beforeInput.frames)
    expect(after.frames.samples).toBeGreaterThanOrEqual(before.frames.samples)
    expect(after.frames.maxMs).toBeGreaterThanOrEqual(before.frames.maxMs)
  }
  expect(JSON.parse(files.get(primary)!).favorites).toEqual([])
})

test('phone channel paints the first rows early and restores page two without fetching it twice', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const offsets: number[] = []
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (!url.pathname.endsWith('/movie/recommend')) return route.fallback()
    const start = Number(url.searchParams.get('start'))
    offsets.push(start)
    const items = Array.from({ length: 30 }, (_, i) => ({
      id: String(5000 + start + i), title: '影片 ' + (start + i), type: 'movie', year: 2023,
    }))
    return route.fulfill({ json: { items, total: 60, count: items.length } })
  })
  await page.goto(origin + '/#/me')
  await expect(page.locator('.bottom-nav')).toBeVisible()
  const firstRows = await page.evaluateHandle(async () => {
    // Measure staged paints once WebKit is delivering frames. The throttled
    // history test covers starting the page with no animation frames at all.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const counts: number[] = []
    const sample = () => {
      const count = document.querySelectorAll('.grid .card[data-id]').length
      if (count) counts.push(count)
      if (count < 30) requestAnimationFrame(sample)
    }
    requestAnimationFrame(sample)
    location.hash = '/channel/movie'
    return counts
  })
  const cards = page.locator('.grid .card[data-id]')
  await expect(cards).toHaveCount(30)
  expect((await firstRows.jsonValue()).some(count => count > 0 && count < 30)).toBe(true)
  expect(offsets).toEqual([0])
  const viewport = page.locator('.scroll__viewport')
  await viewport.evaluate(el => { el.scrollTop = el.scrollHeight })
  await expect(cards).toHaveCount(60)
  await cards.nth(48).scrollIntoViewIfNeeded()
  const top = await viewport.evaluate(el => el.scrollTop)
  await page.locator('.bottom-nav a[href="#/settings"]').click()
  await expect(cards).toHaveCount(0)
  await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBe(0)
  await page.goBack()
  await expect(cards).toHaveCount(60)
  await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBeCloseTo(top, 0)
  await expect(cards.nth(48)).toBeInViewport()
  expect(offsets).toEqual([0, 30])
})

test('a false-empty channel page is retried without skipping the advertised results', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const offsets: number[] = []
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (!url.pathname.endsWith('/movie/recommend')) return route.fallback()
    const start = Number(url.searchParams.get('start'))
    offsets.push(start)
    const items = offsets.length === 1 ? [] : [{ id: '5000', title: '重试影片', type: 'movie', year: 2023 }]
    return route.fulfill({ json: { items, total: 1, count: 30 } })
  })
  await page.goto(origin + '/#/channel/movie?genre=' + encodeURIComponent('剧情'))
  await expect(page.locator('.grid .card[data-id="db-5000"]')).toBeVisible()
  expect(offsets).toEqual([0, 0])
})

test('changing channel sort loads the new query without URLSearchParams.size', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await page.addInitScript(() => { Reflect.deleteProperty(URLSearchParams.prototype, 'size') })
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL((route.request().postDataJSON() as { url: string }).url)
    if (!url.pathname.endsWith('/movie/recommend')) return route.fallback()
    const latest = url.searchParams.get('sort') === 'R'
    return route.fulfill({ json: { count: 30, total: 1, items: [{
      id: latest ? '5011' : '5010', title: latest ? '最新测试片' : '最热测试片', type: 'movie', genres: ['剧情'], year: 2023,
    }] } })
  })
  await page.goto(origin + '/#/channel/movie')
  await expect(page.getByText('最热测试片', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: '最新', exact: true }).click()
  await expect(page.getByText('最新测试片', { exact: true }).first()).toBeVisible()
})

test('mobile carousel respects reduced motion and channel changes keep the selected tab in view', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await page.route(`${origin}/__panda/fetch`, route => {
    const url = new URL(route.request().postDataJSON().url)
    if (!url.pathname.endsWith('/tv/recommend')) return route.fallback()
    const items = [1, 2, 3].map(index => ({
      id: String(1200 + index), type: 'tv', title: `推荐剧集${index}`,
      pic: { normal: `https://img1.doubanio.com/view/photo/p${index}.jpg` },
    }))
    return route.fulfill({ json: { items, count: items.length, total: items.length } })
  })
  await page.goto(`${origin}/#/`)
  const timer = page.locator('.m-hero__dot[data-active] .hero__timer')
  await expect(timer).toHaveCSS('animation-name', 'none')
  await page.locator('.m-hero__dot').nth(1).tap()
  await expect(page.locator('.m-hero__title')).toHaveText('推荐剧集2')
  if (browserName === 'chromium') {
    await touchSwipe(page, { x: 242, y: 198 }, { x: 75, y: 183 })
    await expect(page.locator('.m-hero__title')).toHaveText('推荐剧集3')
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(timer).toHaveCSS('animation-name', 'mobile-hero-timer')
  await page.goto(`${origin}/#/channel/doc`)
  const selected = page.locator('.topbar__tab[aria-current]')
  await expect(selected).toHaveText('纪录片')
  await expect.poll(() => selected.evaluate(tab => {
    const bounds = tab.getBoundingClientRect()
    const line = document.querySelector('.nav__indicator')!.getBoundingClientRect()
    return bounds.right <= innerWidth && Math.abs(line.x + line.width / 2 - bounds.x - bounds.width / 2) < 1
  })).toBe(true)
})

test('mobile channel fallback honors the sort and keeps filtered result sets separate', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await openSettings(page)
  const titles = [
    { id: '1', title: '甲', year: 2020, rate: 7 },
    { id: '2', title: '乙', year: 2021, rate: 9 },
    { id: '3', title: '丙', year: 2025, rate: 8 },
  ]
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.pathname.endsWith('/movie/recommend')) return route.fulfill({ status: 404 })
    if (url.pathname.includes('/subject_collection/')) return route.fulfill({ json: { subject_collection_items: titles } })
    return route.fallback()
  })
  const sorted = (sort: 'new' | 'score' | 'hot') => page.evaluate(async value => {
    const result = await window.panda.data.channel('movie', { sort: value })
    return result.items.map(item => item.title)
  }, sort)
  expect(await sorted('score')).toEqual(['乙', '丙', '甲'])
  expect(await sorted('new')).toEqual(['丙', '乙', '甲'])
  expect(await sorted('hot')).toEqual(['甲', '乙', '丙'])
  await expect(page.evaluate(() => window.panda.data.channel('movie', { sort: 'hot', genre: '动作' }))).rejects.toThrow()
})

test('phone restores distant channel selections and clears them without changing sort', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await page.goto(origin + '/#/channel/movie?sort=score&region=' + encodeURIComponent('南非') + '&year=2010')
  const selected = page.locator('.filters__row:not(.filters__row--sort) [aria-pressed=true]')
  await expect(selected).toHaveText(['全部', '南非', '2010'])
  // Check the initial deep link before a viewport change can repair the scroll position.
  await expect.poll(() => selected.evaluateAll(buttons => buttons.slice(1).every(button => {
    const row = button.parentElement!.getBoundingClientRect()
    const chip = button.getBoundingClientRect()
    return chip.left >= row.left - 1 && chip.right <= row.right - 19
  }))).toBe(true)
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 680 })
    for (const button of await selected.all()) await expect(button).toBeInViewport({ ratio: .99 })
  }
  await page.getByRole('button', { name: '清除筛选' }).tap()
  await expect(selected).toHaveText(['全部', '全部', '全部'])
  await expect(page.getByRole('button', { name: '高分' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.card[data-id]').first()).toBeVisible()
})

test('search keeps the chosen category on return and offers a full search for exact suggestions', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (!url.pathname.endsWith('/search/movie')) return route.fallback()
    return route.fulfill({ json: { items: [
      { id: '2001', title: '回归影片', type: 'tv', year: '1998' },
      { id: '1001', title: '回归影片', type: 'movie', year: '2023' },
    ] } })
  })
  await page.goto(origin + '/#/search')
  const input = page.getByRole('combobox')
  await input.fill('回归影片')
  await expect(page.locator('.suggest__type').first()).toBeVisible()
  await page.getByRole('option', { name: '搜索“回归影片”' }).tap()
  const movie = page.getByRole('tab', { name: '电影', exact: true })
  const length = await page.evaluate(() => history.length)
  await movie.tap()
  await page.locator('.feature__title a[href="#/detail/db-1001"]').tap()
  await expect(page.locator('.mobile-watch')).toBeVisible()
  await page.goBack()
  await expect(movie).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.feature__meta')).toContainText('2023')
  expect(await page.evaluate(() => history.length)).toBe(length + 1)
  await input.fill('新的关键词')
  await input.press('Enter')
  await expect(page.getByRole('tab', { name: '全部' })).toHaveAttribute('aria-selected', 'true')
})

test('clearing recent searches can be cancelled before changing storage', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  files.set(primary, JSON.stringify({ ...initialUserState(), searches: ['西游记'] }))
  await page.goto(origin + '/#/search')
  const clear = page.locator('main .search__head button')
  await clear.tap()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '取消' }).tap()
  await expect(page.locator('main .search__chips a')).toHaveText('西游记')
  await clear.tap()
  await dialog.getByRole('button', { name: '清空' }).tap()
  await expect(page.locator('main .search__chips')).toHaveCount(0)
  expect(JSON.parse(files.get(primary)!).searches).toEqual([])
})

test('tablet search shortcuts respect confirmation and returning to results keeps cleared terms deleted', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ipados' : 'android')
  await page.goto(origin + '/#/')
  const input = page.getByRole('combobox')
  await input.fill('回归影片')
  await input.press('Enter')
  const result = page.locator('.feature__title')
  await expect(result).toHaveText('回归影片')
  await page.locator('.tablet-rail').getByRole('link', { name: t.nav.settings }).tap()
  await page.getByRole('button', { name: t.settings.clearSearches }).tap()
  const dialog = page.getByRole('alertdialog')
  const cancel = dialog.getByRole('button', { name: t.action.cancel })
  const clear = dialog.getByRole('button', { name: t.action.clear, exact: true })
  await expect(cancel).toBeFocused()
  for (const key of ['Control+k', 'Meta+k', '/']) {
    await page.keyboard.press(key)
    await expect(cancel).toBeFocused()
  }
  await page.evaluate(() => window.panda.user.dispatch({ type: 'search:add', query: '新记录' }))
  await clear.tap()
  await expect(dialog).toContainText(fmt(extra.clearRecords, { n: 2 }))
  await expect(cancel).toBeFocused()
  expect(JSON.parse(files.get(primary)!).searches).toEqual(['新记录', '回归影片'])
  await clear.tap()
  await expect(dialog).toBeHidden()
  await expect.poll(() => JSON.parse(files.get(primary)!).searches).toEqual([])
  await page.goBack()
  await expect(result).toHaveText('回归影片')
  const searches = () => page.evaluate(async () => (await window.panda.user.get()).searches)
  expect(await searches()).toEqual([])
  await page.reload()
  await expect(result).toHaveText('回归影片')
  expect(await searches()).toEqual([])
  await input.press('Enter')
  await expect.poll(searches).toEqual(['回归影片'])
})

test('phone channel filters stay within the viewport and scroll horizontally', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await page.goto(`${origin}/#/channel/movie`)
  const rows = page.locator('.filters__row:not(.filters__row--sort)')
  await expect(rows).toHaveCount(3)
  const metrics = await rows.evaluateAll(elements => elements.map(row => {
    const chips = row.querySelector<HTMLElement>('.filters__chips')!
    return {
      rowWidth: row.getBoundingClientRect().width,
      clientWidth: chips.clientWidth,
      scrollWidth: chips.scrollWidth,
    }
  }))
  for (const metric of metrics) {
    expect(metric.rowWidth).toBeLessThanOrEqual(390)
    expect(metric.scrollWidth).toBeGreaterThan(metric.clientWidth)
  }
})

test('Android filter rows respond to swipes, select revealed chips, and retain vertical page scrolling', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Android touch input uses Chromium CDP')
  await page.setViewportSize({ width: 360, height: 640 })
  await mobileFixture(page, 'android')
  await page.goto(`${origin}/#/channel/movie`)
  await page.getByRole('group', { name: '类型', exact: true }).getByRole('button', { name: '剧情', exact: true }).tap()
  await expect(page.getByRole('group', { name: '类型', exact: true }).getByRole('button', { name: '剧情', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('group', { name: '类型', exact: true }).getByRole('button', { name: '全部', exact: true }).tap()
  for (const name of ['类型', '地区', '年份']) {
    const row = page.getByRole('group', { name, exact: true })
    const chips = row.locator('.filters__chips')
    const box = (await chips.boundingBox())!
    const left = { x: box.x + 24, y: box.y + box.height / 2 }
    const right = { x: box.x + box.width - 28, y: left.y }
    await touchSwipe(page, right, left)
    await expect.poll(() => chips.evaluate(el => el.scrollLeft)).toBeGreaterThan(40)
    await chips.evaluate(el => new Promise<void>(resolve => {
      let previous = el.scrollLeft
      let still = 0
      const frame = () => {
        still = Math.abs(el.scrollLeft - previous) < 0.1 ? still + 1 : 0
        previous = el.scrollLeft
        if (still >= 4) resolve()
        else requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }))
    const revealed = await chips.evaluate(el => {
      const bounds = el.getBoundingClientRect()
      const button = [...el.querySelectorAll('button')].find(button => {
        const rect = button.getBoundingClientRect()
        return rect.left > bounds.left + 4 && rect.right < bounds.right - 24 && button.textContent !== '全部'
      })!
      const rect = button.getBoundingClientRect()
      return { name: button.textContent!, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    })
    expect(await page.evaluate(point => document.elementFromPoint(point.x, point.y)?.textContent, revealed)).toBe(revealed.name)
    await page.touchscreen.tap(revealed.x, revealed.y)
    await expect(row.getByRole('button', { name: revealed.name, exact: true })).toHaveAttribute('aria-pressed', 'true')
    for (let pass = 0; pass < 4 && await chips.evaluate(el => el.scrollLeft) > 1; pass++) {
      await touchSwipe(page, left, right)
      await chips.evaluate(el => new Promise<void>(resolve => {
        let previous = el.scrollLeft
        let still = 0
        const frame = () => {
          still = Math.abs(el.scrollLeft - previous) < 0.1 ? still + 1 : 0
          previous = el.scrollLeft
          if (still >= 4) resolve()
          else requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      }))
    }
    await expect.poll(() => chips.evaluate(el => el.scrollLeft)).toBeLessThan(2)
    await row.getByRole('button', { name: '全部', exact: true }).tap()
  }
  await expect(page.getByRole('link', { name: /^频道影片 1(?:\s|$)/ })).toBeVisible()
  const viewport = page.locator('.scroll--page > .scroll__viewport')
  await touchSwipe(page, { x: 180, y: 430 }, { x: 180, y: 235 })
  await expect.poll(() => viewport.evaluate(el => el.scrollTop)).toBeGreaterThan(40)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
})

test.describe('high-density narrow phone', () => {
  test.use({ viewport: { width: 320, height: 685 }, deviceScaleFactor: 3.375 })

  test('Android compacts the layout while preserving system bar clearance', async ({ page, browserName }) => {
    const android = browserName === 'chromium'
    await mobileFixture(page, android ? 'android' : 'ios')
    await page.goto(origin + '/#/settings')
    await expectSettingsReady(page)
    const layout = await page.evaluate(() => {
      document.documentElement.style.setProperty('--android-sab', '35px')
      const viewport = window.visualViewport!
      const dock = document.querySelector('.bottom-nav')!.getBoundingClientRect()
      return {
        width: innerWidth,
        right: document.documentElement.scrollWidth,
        clearance: (viewport.height - dock.bottom) * viewport.scale,
      }
    })
    expect(layout.width).toBe(android ? 340 : 320)
    expect(layout.right).toBe(layout.width)
    expect(Math.abs(layout.clearance - 35)).toBeLessThan(1)
    await page.getByRole('button', { name: extra.routeManage, exact: true }).tap()
    await expect(page.getByRole('dialog', { name: extra.routeManageTitle })).toBeVisible()
  })
})

test('removing a distant continue card keeps the next title in focus while the shelf refills', async ({ page, browserName }) => {
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  const at = Date.now()
  const ids = Array.from({ length: 15 }, (_, i) => 'db-' + (2201 + i))
  const history = ids.map((id, i) => ({ id, episode: 1, position: 45, duration: 120, at: at - i * 100 }))
  files.set(primary, JSON.stringify({ ...initialUserState(), history }))
  files.set('meta-store', JSON.stringify(ids.map(id => ({
    updatedAt: at, kind: 'movie', item: { id, title: id, type: 'movie', genres: [] },
  }))))
  files.set('home-v1', JSON.stringify({ version: 1, at, lists: {
    tv: [], movies: ids.slice(0, 5), variety: [], anime: [], doc: [], tvRank: [], movieRank: [], animeRank: [],
  } }))
  await page.goto(origin + '/#/')
  const shelf = page.locator('.shelf--wide').first()
  await expect(shelf.locator('.card__remove')).toHaveCount(14)
  await shelf.locator('[data-id="db-2210"] .card__remove').press('Enter')
  await expect(shelf.locator('[data-id="db-2215"]')).toHaveCount(1)
  const next = shelf.locator('[data-id="db-2211"] .card__link')
  await expect(next).toBeFocused()
  await expect(next).toBeInViewport({ ratio: 0.9 })
  await page.getByRole('button', { name: '撤销' }).click()
  await expect(shelf.locator('[data-id="db-2210"]')).toHaveCount(1)
  await expect(shelf.locator('[data-id="db-2215"]')).toHaveCount(0)
})

test('phone continue target, portraits and player Back survive a missing credits response', async ({ page, browserName }) => {
  const host = await videoHost()
  page.once('close', host.close)
  const { files, sources } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android', host.origin)
  sources.splice(1)
  await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())
  const title = '回归影片'
  const user = initialUserState()
  user.settings.muted = true
  user.history = [{ id: work, episode: 1, position: 6, duration: 30, at: Date.now() }]
  files.set(primary, JSON.stringify(user))
  files.set('meta-store', JSON.stringify([{ updatedAt: Date.now(), kind: 'movie', item: { id: work, title, type: 'movie', genres: [] } }]))
  files.set('home-v1', JSON.stringify({ version: 1, at: Date.now(), lists: {
    tv: [], movies: [work], variety: [], anime: [], doc: [], tvRank: [], movieRank: [], animeRank: [],
  } }))
  await page.route('**/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.pathname.endsWith('/celebrity/5001')) return route.fulfill({ json: { title: '王明' } })
    if (url.pathname.endsWith('/celebrity/5001/works')) return route.fulfill({ json: { works: [], total: 0 } })
    if (!url.pathname.endsWith('/movie/1001')) return route.fallback()
    return route.fulfill({ json: { id: '1001', title, type: 'movie', year: 2023, actors: [
      { id: '5001', name: '王明', avatar: { normal: 'https://img1.doubanio.com/view/celebrity/public/p1.jpg' } },
      { name: '林晓' },
    ] } })
  })
  await page.route('**/__panda/img/**', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="320"><rect width="200" height="320" fill="navy"/></svg>',
  }))
  await page.setViewportSize({ width: 320, height: 685 })
  await page.goto(host.origin + '/#/')
  const card = page.locator('.shelf .card--wide[data-id]').first()
  await expect(card).toBeVisible()
  const media = (await card.locator('.card__media').boundingBox())!
  const play = (await card.locator('.card__play--center').boundingBox())!
  expect(play.x + play.width / 2).toBeCloseTo(media.x + media.width / 2, 0)
  expect(play.y + play.height / 2).toBeCloseTo(media.y + media.height / 2, 0)
  await page.touchscreen.tap(play.x + play.width / 2, play.y + play.height / 2)
  const portrait = page.locator('.cast__avatar img')
  await expect(portrait).toHaveAttribute('data-loaded', '')
  await expect(portrait).toHaveCSS('opacity', '1')
  expect(await portrait.boundingBox()).toMatchObject({ width: 54, height: 54 })
  await expect(page.locator('.cast__avatar').last()).toHaveText('林')
  await page.locator('a.cast__item').tap()
  await expect(page.locator('.page__head--person .page__title')).toHaveText('王明')
  await expect(page.locator('.bottom-nav')).toHaveCount(0)
  await expect(page.locator('html')).toHaveCSS('--bottom-nav-h', '0px')
  await page.locator('.topbar__back').tap()
  await expect(portrait).toHaveAttribute('data-loaded', '')
  const backButton = page.locator('.player__top .icon-btn').first()
  await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  await page.locator('.player__danmu-cfg').tap()
  await expect(page.locator('.danmu-pop')).toBeVisible()
  await backButton.tap()
  await expect(page.locator('.danmu-pop')).toHaveCount(0)
  await expect(page.locator('.mobile-watch')).toBeVisible()
  await backButton.tap()
  await expect(page).toHaveURL(host.origin + '/#/')
  await expect(card).toBeVisible()
  await expect(page.locator('.bottom-nav')).toBeVisible()
})

test('phone search suggestions stay above the channel tabs', async ({ page }) => {
  await mobileFixture(page, 'android')
  await page.goto(`${origin}/#/`)
  await page.locator('.field__input').click()
  await page.locator('.field__input').fill('回归')
  const first = page.locator('.suggest__item').first()
  await expect(first).toBeVisible()
  await expect(first.locator('.suggest__type')).toHaveText('电影 · 2023')
  const overlap = await page.evaluate(() => {
    const item = document.querySelector('.suggest__item')!.getBoundingClientRect()
    const tabs = document.querySelector('.topbar__tabs')!.getBoundingClientRect()
    return { itemTop: item.top, tabsBottom: tabs.bottom }
  })
  expect(overlap.itemTop).toBeLessThan(overlap.tabsBottom)
  await first.click()
  await expect(page).toHaveURL(/#\/detail\/db-1001$/)
  await expect(page.locator('.mobile-watch')).toBeVisible()
})

for (const tablet of [false, true]) {
  test('viewer keeps filters and history across tabs and saves without starting playback on ' + (tablet ? 'tablet' : 'phone'), async ({ page, browserName }) => {
    await page.setViewportSize(tablet ? { width: 1024, height: 768 } : { width: 320, height: 568 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { files } = await mobileFixture(page, browserName === 'webkit' ? tablet ? 'ipados' : 'ios' : 'android')
    await page.goto(origin + '/#/')
    const nav = page.locator(tablet ? '.tablet-rail' : '.bottom-nav')
    const jump = (name: string) => nav.getByRole('link', { name, exact: true }).tap()
    const categories = page.locator(tablet ? '.tablet-categories' : '.topbar__tabs')
    const movie = categories.getByText(t.nav.movie, { exact: true })
    await movie.tap()
    const filter = page.getByRole('group', { name: t.channel.genre }).getByRole('button', { name: '剧情', exact: true })
    await filter.tap()
    await expect(filter).toHaveAttribute('aria-pressed', 'true')
    const filtered = page.url()
    const entries = await page.evaluate(() => history.length)
    await jump(extra.navChannels)
    await movie.tap()
    await expect(page).toHaveURL(filtered)
    expect(await page.evaluate(() => history.length)).toBe(entries)
    await categories.getByText(t.nav.tv, { exact: true }).tap()
    await expect(page).toHaveURL(origin + '/#/channel/tv')
    await movie.tap()
    await expect(page).toHaveURL(filtered)
    await expect(filter).toHaveAttribute('aria-pressed', 'true')
    await jump(t.nav.me)
    await page.getByRole('tab', { name: t.me.history }).tap()
    await jump(t.nav.settings)
    await page.getByText(t.settings.autoNext, { exact: true }).tap()
    await expect(page.getByRole('switch', { name: t.settings.autoNext })).toHaveAttribute('aria-checked', 'false')
    await jump(extra.navChannels)
    await expect(page).toHaveURL(filtered)
    await expect(filter).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: t.action.clearFilters }).tap()
    await expect(filter).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.grid .card').first()).toBeVisible()
    await jump(t.nav.me)
    await expect(page.getByRole('tab', { name: t.me.history })).toHaveAttribute('aria-selected', 'true')
    await page.getByRole('link', { name: extra.findTitle }).tap()
    const input = page.getByRole('combobox')
    await input.tap()
    await input.fill('回归影片')
    await input.press('Enter')
    const actions = page.locator('.feature__actions')
    const save = actions.getByRole('button')
    await expect(save).toHaveAccessibleName(t.action.favorite)
    expect(await actions.evaluate(el => [...el.children].every(child => {
      const box = child.getBoundingClientRect()
      return box.width >= 44 && box.height >= 44 && box.right <= innerWidth && child.scrollWidth <= child.clientWidth + 1
    }))).toBe(true)
    await save.tap()
    await expect(save).toHaveAccessibleName(t.action.favorited)
    await expect(save.locator('.favorite-label')).toBeVisible()
    expect(await save.evaluate(button => button.scrollWidth - button.clientWidth)).toBeLessThanOrEqual(1)
    await expect(page.locator('video')).toHaveCount(0)
    await save.tap()
    await page.getByRole('button', { name: t.action.undo }).tap()
    await expect(save).toHaveAttribute('aria-pressed', 'true')
    expect(JSON.parse(files.get(primary)!)).toMatchObject({ favorites: ['db-1001'], history: [], settings: { autoNext: false } })
    await page.reload()
    await expect(save).toHaveAttribute('aria-pressed', 'true')
    await page.goto(origin + '/#/')
    await jump(extra.navChannels)
    await expect(page).toHaveURL(origin + '/#/channel/tv')
    await movie.tap()
    await expect(filter).toHaveAttribute('aria-pressed', 'false')
  })
}

test('repeated phone tab taps keep one back step and report each real route change once', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await page.goto(origin + '/#/')
  const me = page.locator('.bottom-nav a[href="#/me"]')
  const routeEvents = async () => (await readPerformanceReport(page))!.events.filter(event => event.type === 'panda:routechange')
  await me.tap()
  await expect(page).toHaveURL(origin + '/#/me')
  const entries = await page.evaluate(() => history.length)
  await me.tap()
  expect(await page.evaluate(() => history.length)).toBe(entries)
  expect(await routeEvents()).toHaveLength(1)
  await page.getByRole('tab', { name: /历史/ }).tap()
  await expect(page).toHaveURL(origin + '/#/me/history')
  expect(await routeEvents()).toHaveLength(2)
  expect(await page.evaluate(() => window.__pandaHandleBack?.())).toBe('back')
  await expect(page).toHaveURL(origin + '/#/')
  expect(await routeEvents()).toHaveLength(3)
})

test('phone search keeps recent terms and returns to the search home after consecutive submissions', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await page.goto(origin + '/#/')
  const navigation = page.locator('.bottom-nav')
  const input = page.getByRole('combobox', { name: '搜索' })
  const panel = page.locator('.search__panel')
  const back = page.locator('.topbar__back')
  await expect(navigation).toBeVisible()
  await input.tap()
  await expect(panel).toHaveAttribute('data-open', '')
  await expect(navigation).toHaveAttribute('data-search-hidden', '')
  await expect(navigation).toHaveAttribute('inert', '')
  await expect(panel).toHaveCSS('bottom', '0px')
  await expect(input).toHaveCSS('font-size', '16px')
  await expect(input).toHaveAttribute('type', 'text')
  await expect(input).toHaveAttribute('enterkeyhint', 'search')
  await back.tap()
  await expect(page).toHaveURL(origin + '/#/')
  await expect(navigation).toBeVisible()
  await input.tap()
  await input.fill('回归影片')
  await expect(panel.getByRole('option').first()).toBeVisible()
  await expect(navigation).toHaveAttribute('data-search-hidden', '')
  await expect(navigation).toHaveAttribute('inert', '')
  await page.getByRole('button', { name: '清除', exact: true }).tap()
  await expect(input).toHaveValue('')
  await input.fill('回归影片')
  await input.press('Enter')
  await expect(page.locator('.feature__title')).toHaveText('回归影片')
  expect(await panel.isVisible()).toBe(false)
  const actions = page.locator('.feature__actions .btn')
  const [play, detail] = await actions.evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().toJSON()))
  expect(detail.x - play.x - play.width).toBeGreaterThanOrEqual(7)
  expect(detail.width).toBeCloseTo(play.width, 0)
  expect(detail.y).toBeCloseTo(play.y, 0)
  expect(detail.height).toBeCloseTo(44, 2)
  await expect(navigation).toHaveCount(0)
  await input.tap()
  await input.fill('新的关键词')
  await expect(panel).toHaveAttribute('data-open', '')
  expect(await page.evaluate(() => window.__pandaHandleBack?.())).toBe('handled')
  await expect(panel).not.toHaveAttribute('data-open')
  await expect(input).toHaveValue('回归影片')
  await expect(page.locator('.feature__title')).toHaveText('回归影片')
  await input.tap()
  await expect(panel).toHaveAttribute('data-open', '')
  await input.press('Enter')
  await expect(panel).not.toHaveAttribute('data-open')
  await expect(input).not.toBeFocused()
  await expect(page.locator('.feature__title')).toHaveText('回归影片')
  const entries = await page.evaluate(() => history.length)
  for (const term of ['第二部', '回归']) {
    await input.tap()
    await input.fill(term)
    await input.press('Enter')
    await expect(page).toHaveURL(`${origin}/#/search?q=${encodeURIComponent(term)}`)
  }
  expect(await page.evaluate(() => history.length)).toBe(entries)
  expect(await page.evaluate(() => window.__pandaHandleBack?.())).toBe('back')
  const home = page.locator('main.search-home')
  await expect(page).toHaveURL(`${origin}/#/search`)
  await expect(input).toHaveValue('')
  await expect(input).not.toBeFocused()
  await expect(navigation).toHaveCount(0)
  await expect(home.locator('.search__chips a')).toHaveText(['回归', '第二部', '回归影片'])
  await home.getByRole('link', { name: '回归影片', exact: true }).tap()
  await expect(page.locator('.feature__title')).toHaveText('回归影片')
  await back.tap()
  await expect(page).toHaveURL(`${origin}/#/search`)
  await expect(home.getByText('最近搜索')).toBeVisible()
  await back.tap()
  await expect(page).toHaveURL(/#\/$/)
  await expect(navigation).toBeVisible()
})

test('compact tablet playback keeps the details usable and the fullscreen button reachable', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 900, height: 600 })
  const host = await videoHost()
  page.once('close', host.close)
  const { sources } = await mobileFixture(page, browserName === 'webkit' ? 'ipados' : 'android', host.origin)
  sources.splice(1)
  await page.route(host.origin + '/__panda/seg/test-token?*', route => route.continue())

  await openInlinePlayer(page, host.origin)

  const picture = page.locator('.player__video')
  const original = await picture.elementHandle()
  const info = page.locator('.mobile-watch__body')
  for (const [width, height] of [[900, 600], [800, 600], [760, 600], [686, 1143], [1143, 686]]) {
    await page.setViewportSize({ width, height })
    await expect(page.locator('.app')).toHaveAttribute('data-form-factor', 'tablet')
    await expect.poll(() => info.evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(180)
    await expect(info.locator('.watch-head__title')).toBeInViewport({ ratio: 1 })
    await expect(page.locator('.player__fullscreen')).toBeInViewport({ ratio: 1 })
    const video = (await picture.boundingBox())!
    const details = (await info.boundingBox())!
    if (width >= 800) expect(video.x + video.width).toBeLessThanOrEqual(details.x)
    else expect(video.y + video.height).toBeLessThanOrEqual(details.y + 1)
  }
  expect(await picture.evaluate((element, first) => element === first, original)).toBe(true)
})

test('tablet search back returns to the originating page once', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1143, height: 686 })
  await mobileFixture(page, browserName === 'webkit' ? 'ipados' : 'android')
  await page.goto(origin + '/#/')
  await page.locator('a.tablet-rail__item[href="#/channel/tv"]').tap()
  await expect(page).toHaveURL(origin + '/#/channel/tv')
  const input = page.getByRole('combobox', { name: '搜索' })
  await input.tap()
  await input.fill('回归')
  await input.press('Enter')
  await expect(page).toHaveURL(origin + '/#/search?q=' + encodeURIComponent('回归'))
  await expect(page.locator('.feature__title')).toHaveText('回归影片')
  expect(await page.evaluate(() => window.__pandaHandleBack?.())).toBe('back')
  await expect(page).toHaveURL(origin + '/#/channel/tv')
  await expect(page.locator('main.search-home')).toHaveCount(0)
  await expect(input).toHaveValue('')
  await input.tap()
  await input.fill('回归')
  await input.press('Enter')
  await expect(page).toHaveURL(origin + '/#/search?q=' + encodeURIComponent('回归'))
  await expect(page.locator('.feature__title')).toHaveText('回归影片')
  await page.locator('.tablet-topbar__row').getByRole('button', { name: '返回', exact: true }).tap()
  await expect(page).toHaveURL(origin + '/#/channel/tv')
  await expect(page.locator('main.search-home')).toHaveCount(0)
  await expect(input).toHaveValue('')
  await expect(page.locator('.tablet-categories')).toBeVisible()
})

function seedHomeRankings(files: Map<string, string>) {
  const at = Date.now()
  const poster = 'https://img1.doubanio.com/view/photo/s_ratio_poster/public/p1001.jpg'
  const items = [
    { id: work, title: '首页推荐', type: 'movie', poster },
    { id: 'db-1002', title: '暂未评分', type: 'anime', poster },
    { id: 'db-1003', title: '超长动画片名'.repeat(10), type: 'anime', poster, score: 8.1 },
    { id: 'db-1004', title: '推荐剧集', type: 'tv', poster },
  ]
  files.set('meta-store', JSON.stringify(items.map(item => ({ updatedAt: at, kind: 'movie', item: { ...item, genres: [] } }))))
  files.set('home-v1', JSON.stringify({ version: 1, at, lists: {
    tv: ['db-1004'], movies: [work], variety: [], anime: [], doc: [], tvRank: ['db-1004'], movieRank: [work], animeRank: ['db-1002', 'db-1003'],
  } }))
}

test('tablet restores the continued title after replacing a shelf of placeholders', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ipados' : 'android')
  seedHomeRankings(files)
  const user = initialUserState()
  const at = Date.now()
  user.history = ['db-1004', 'db-1003', 'db-1002', work].map((id, i) =>
    ({ id, episode: 1, at: at - i, position: 7, duration: 30 }))
  files.set(primary, JSON.stringify(user))
  await page.goto(origin + '/#/')
  const track = page.locator('.shelf__track')
  const card = track.locator('.card[data-id="db-1001"] a')
  await card.scrollIntoViewIfNeeded()
  await expect(card).toBeInViewport({ ratio: .99 })
  const left = await track.evaluate(element => element.scrollLeft)
  expect(left).toBeGreaterThan(0)
  await card.tap()
  await expect(page.locator('.mobile-watch')).toBeVisible()
  await page.goBack()
  await expect(card).toBeFocused()
  await expect(card).toBeInViewport({ ratio: .99 })
  expect(await track.evaluate(element => element.scrollLeft)).toBeCloseTo(left, 0)
})

test('phone restores the tapped ranking and hero even when the link never received focus', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  seedHomeRankings(files)
  await page.goto(origin + '/#/')
  const hero = page.locator('.m-hero__card')
  await page.locator('.m-hero__dot').last().tap()
  await expect(hero).toHaveAttribute('href', '#/detail/' + work)
  await hero.tap()
  await expect(page).toHaveURL(origin + '/#/detail/' + work)
  await page.goBack()
  await expect(hero).toHaveAttribute('href', '#/detail/' + work)
  const anime = page.getByRole('tab', { name: '动漫榜' })
  await anime.tap()
  const more = page.locator('.m-rank__more')
  await expect(more).toHaveAttribute('href', '#/channel/anime')
  await more.tap()
  await expect(page).toHaveURL(origin + '/#/channel/anime')
  await page.goBack()
  await expect(anime).toHaveAttribute('aria-selected', 'true')
  await expect(more).toBeInViewport()
})

test('phone keeps the tapped ranking visible when Continue Watching appears above it', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  seedHomeRankings(files)
  await page.goto(origin + '/#/')
  await page.getByRole('tab', { name: '电影榜' }).tap()
  const ranked = page.locator('.m-rank .rank__item').first()
  await expect(ranked).toHaveAttribute('href', '#/detail/' + work)
  await ranked.tap()
  await expect(page.locator('.mobile-watch')).toBeVisible()
  await page.evaluate(id => window.panda.user.dispatch({
    type: 'history:record', entry: { id, episode: 1, position: 12, duration: 90, at: Date.now() },
  }), work)
  await page.goBack()
  await expect(page.locator('.shelf__track .card')).toHaveCount(1)
  await expect(ranked).toBeFocused()
  await expect(ranked).toBeInViewport({ ratio: .95 })
  expect(await ranked.evaluate(row => row.getBoundingClientRect().bottom -
    document.querySelector('.bottom-nav')!.getBoundingClientRect().top)).toBeLessThanOrEqual(1)
})

test('tablet home keeps the anime ranking and its scores available across rotation', async ({ page, browserName }) => {
  const landscape = { width: 1143, height: 686 }
  await page.setViewportSize(landscape)
  const { files } = await mobileFixture(page, browserName === 'webkit' ? 'ipados' : 'android')
  seedHomeRankings(files)
  await page.goto(origin + '/#/')
  for (const size of [landscape, { width: 686, height: 1143 }, landscape]) {
    await page.setViewportSize(size)
    const wide = size.width > size.height
    const score = page.locator(wide ? '.m-hero-side__score' : '.rank__score')
    await expect(score).toHaveText('8.1')
    await expect(score).toBeInViewport({ ratio: 1 })
    await expect(page.getByText('动漫榜', { exact: true })).toHaveCount(1)
    if (wide) await expect(page.locator('.m-hero-side__head a')).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => Math.abs(document.documentElement.scrollWidth - visualViewport!.width))).toBeLessThan(1)
  }
})

test('tablet channels keep filters aligned and the selection visible across rotation', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1180, height: 820 })
  await mobileFixture(page, browserName === 'webkit' ? 'ipados' : 'android')
  await page.goto(`${origin}/#/channel/movie`)
  const rows = page.locator('.filters__row')
  const region = page.getByRole('group', { name: '地区' })
  const selected = region.getByRole('button', { name: '南非', exact: true })
  await expect(rows).toHaveCount(3)
  await region.locator('.filters__expand').tap()
  await selected.tap()
  await expect(selected).toHaveAttribute('aria-pressed', 'true')
  await expect(region.locator('.filters__expand')).toHaveAttribute('aria-expanded', 'false')
  await expect(selected).toBeInViewport({ ratio: 0.99 })
  await page.getByRole('button', { name: extra.hideFilters }).tap()
  await expect(rows.first()).toBeHidden()
  await page.setViewportSize({ width: 686, height: 1143 })
  await page.getByRole('button', { name: extra.showFilters }).tap()
  await expect(selected).toHaveAttribute('aria-pressed', 'true')
  await expect(selected).toBeInViewport({ ratio: 0.99 })
  for (const [width, height] of [[1180, 820], [820, 1180], [600, 960], [1024, 768]]) {
    await page.setViewportSize({ width, height })
    await expect(selected).toBeInViewport({ ratio: 0.99 })
    await expect.poll(() => rows.evaluateAll(elements => {
      const metrics = elements.map(row => {
        const chips = row.querySelector('.filters__chips')!.getBoundingClientRect()
        const expand = row.querySelector('.filters__expand')!.getBoundingClientRect()
        return [chips.left, chips.right, expand.left, expand.right]
      })
      return metrics.every(row => row.every((edge, index) => edge === metrics[0][index] && edge <= innerWidth))
    })).toBe(true)
    expect(await page.locator('main').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  }
  const score = page.getByRole('tab', { name: '高分' })
  await score.tap()
  await page.locator('.filters__toolbar').getByRole('button', { name: '清除筛选' }).tap()
  await expect(score).toHaveAttribute('aria-selected', 'true')
  await expect(region.locator('[aria-pressed=true]')).toHaveText('全部')
  const first = page.locator('.grid .card__link').first()
  await expect(first).toBeVisible()
  const gridTop = (await first.boundingBox())!.y
  // Record actual layout changes, including intermediate heights during a transition.
  const monitor = await first.evaluateHandle(card => {
    const positions = new Set([Math.round(card.getBoundingClientRect().top)])
    const observer = new ResizeObserver(() => positions.add(Math.round(card.getBoundingClientRect().top)))
    observer.observe(document.querySelector('.filters__panel')!)
    return { observer, positions }
  })
  await page.getByRole('button', { name: extra.hideFilters }).tap()
  await expect(rows.first()).toBeHidden()
  await expect.poll(async () => (await first.boundingBox())!.y).toBeLessThan(gridTop - 100)
  const collapsedTop = (await first.boundingBox())!.y
  await expect.poll(() => monitor.evaluate(({ positions }) => positions.size)).toBeGreaterThan(1)
  await page.getByRole('button', { name: extra.showFilters }).tap()
  await expect.poll(async () => (await first.boundingBox())!.y).toBeCloseTo(gridTop, 0)
  const positions = await monitor.evaluate(({ observer, positions }) => {
    observer.disconnect()
    return [...positions].sort((a, b) => a - b)
  })
  await monitor.dispose()
  expect(positions).toEqual([Math.round(collapsedTop), Math.round(gridTop)])
})

test('Android tablet keyboard leaves search and the focused route address above the IME', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium')
  await page.setViewportSize({ width: 1143, height: 686 })
  await mobileFixture(page, 'android')
  await page.goto(origin + '/#/settings')
  await expect(page.locator('.tablet-topbar__title')).toHaveText('设置')
  const keyboard = (height: number) => page.evaluate(inset => window.__pandaApplyInsets!(true, () => {
    const style = document.documentElement.style
    style.setProperty('--android-sat', '24px')
    style.setProperty('--android-sab', '33px')
    style.setProperty('--android-ime', inset + 'px')
  }), height)
  await keyboard(0)
  const search = page.locator('.field__input')
  await search.tap()
  await expect(page.locator('.hotlist__item').last()).toBeVisible()
  await keyboard(373)
  const panel = page.locator('.search__panel')
  await expect.poll(() => panel.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThan(313)
  await keyboard(0)
  await search.press('Escape')
  await page.getByRole('button', { name: extra.routeManage, exact: true }).tap()
  await page.getByRole('button', { name: extra.customRouteAdd, exact: true }).tap()
  const address = page.locator('.route-settings__add textarea')
  await address.tap()
  await keyboard(373)
  await expect(address).toBeFocused()
  await expect(address).toBeInViewport({ ratio: 1 })
  await expect.poll(() => address.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThan(313)
  await expect(page.locator('.route-settings__add button[type=submit]')).toBeInViewport({ ratio: 1 })
  await keyboard(0)
  await expect(page.locator('.route-settings__add input')).toBeInViewport({ ratio: 1 })
})

test('tablet search shares the category row and suggestions stay tappable', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  await mobileFixture(page, 'ipados')
  await page.goto(`${origin}/#/`)
  await page.locator('.field__input').click()
  await page.locator('.field__input').fill('回归')
  const first = page.locator('.suggest__item').first()
  await expect(first).toBeVisible()
  const layout = await page.evaluate(() => {
    const tabs = document.querySelector('.tablet-categories')!.getBoundingClientRect()
    const field = document.querySelector('.field__input')!.getBoundingClientRect()
    return { gap: field.left - tabs.right, offset: Math.abs(tabs.top + tabs.height / 2 - field.top - field.height / 2) }
  })
  expect(layout.gap).toBeGreaterThan(0)
  expect(layout.offset).toBeLessThan(2)
  await expect(first).toBeInViewport({ ratio: 1 })
  await first.tap()
  await expect(page).toHaveURL(/#\/detail\/db-1001$/)
})

test('recent search chips truncate inside the phone search panel', async ({ page }) => {
  const long = '这是一个特别特别长的最近搜索词用来检查搜索面板中的标签是否会把布局撑破或者被直接裁剪掉'.repeat(2)
  const { files } = await mobileFixture(page, 'android')
  files.set('user-state', JSON.stringify({ favorites: [], history: [], searches: [long], settings: {} }))
  await page.goto(`${origin}/#/`)
  await page.locator('.field__input').click()
  const chip = page.locator('.search__chips .chip').first()
  await expect(chip).toBeVisible()
  const fits = await page.evaluate(() => {
    const chipRect = document.querySelector('.search__chips .chip')!.getBoundingClientRect()
    const panelRect = document.querySelector('.search__panel')!.getBoundingClientRect()
    return chipRect.width <= panelRect.width && chipRect.right <= panelRect.right
  })
  expect(fits).toBe(true)
})

test('phone landscape detail keeps the summary beside the player', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 667, height: 375 })
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await page.goto(`${origin}/#/detail/${work}`)
  await expect(page.locator('.mobile-watch')).toBeVisible()
  const metrics = await page.evaluate(() => {
    const stage = document.querySelector('.mobile-watch__stage')!.getBoundingClientRect()
    const body = document.querySelector('.mobile-watch__body')!.getBoundingClientRect()
    return { stageRight: stage.right, bodyLeft: body.left, bodyHeight: body.height, docWidth: document.documentElement.scrollWidth }
  })
  expect(metrics.bodyLeft).toBeGreaterThan(metrics.stageRight - 1)
  expect(metrics.bodyHeight).toBeGreaterThan(150)
  expect(metrics.docWidth).toBe(667)
})

test('tablet home survives rotation without modern media query listeners', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Legacy Android WebView')
  await page.setViewportSize({ width: 1024, height: 768 })
  const { files } = await mobileFixture(page, 'android')
  const at = Date.now()
  const poster = 'https://img1.doubanio.com/view/photo/s_ratio_poster/public/p1001.jpg'
  files.set('meta-store', JSON.stringify([{ updatedAt: at, kind: 'movie', item: { id: work, title: '影片', type: 'movie', poster, genres: [] } }]))
  files.set('home-v1', JSON.stringify({ version: 1, at, lists: {
    tv: [], movies: [work], variety: [], anime: [], doc: [], tvRank: [], movieRank: [work], animeRank: [],
  } }))
  await page.addInitScript(() => {
    Object.defineProperties(MediaQueryList.prototype, {
      addEventListener: { value: undefined },
      removeEventListener: { value: undefined },
    })
  })
  await page.goto(origin + '/#/')
  const sidebar = page.locator('.m-hero-side')
  await expect(sidebar).toBeVisible()
  await page.setViewportSize({ width: 768, height: 1024 })
  await expect(sidebar).toHaveCount(0)
  await page.setViewportSize({ width: 1024, height: 768 })
  await expect(sidebar).toBeVisible()
})

test('full search stays tappable while suggestions are pending and late results cannot reopen it', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  let waiting = false
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await page.route(origin + '/__panda/fetch', async route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.pathname.endsWith('/search/movie') && url.searchParams.get('count') === '8') {
      waiting = true
      await gate
    }
    await route.fallback()
  })
  await page.goto(origin + '/#/search')
  const input = page.getByRole('combobox')
  await input.fill('回归影片')
  const submit = page.getByRole('option', { name: '搜索“回归影片”' })
  try {
    await expect.poll(() => waiting).toBe(true)
    await expect(submit).toBeInViewport({ ratio: 1 })
    await submit.tap()
    await expect(page.locator('.feature__title')).toHaveText('回归影片')
    await expect(page.locator('.feature__kind')).toHaveText('电影')
  } finally { release() }
  await expect(input).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.search__panel')).toBeHidden()
})

test('phone can submit a full search by touch when suggestions fail', async ({ page, browserName }) => {
  await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await page.route(origin + '/__panda/fetch', route => {
    const url = new URL(route.request().postDataJSON().url)
    if (url.pathname.endsWith('/search/movie') && url.searchParams.get('count') === '8') {
      return route.fulfill({ json: { banned: 'unavailable', items: [] } })
    }
    return route.fallback()
  })
  await page.goto(origin + '/#/search')
  const input = page.getByRole('combobox', { name: '搜索' })
  await input.tap()
  await input.fill('回归影片')
  const panel = page.locator('.search__panel')
  await expect(panel.getByRole('button', { name: '重试' })).toBeVisible()
  const submit = panel.getByRole('option', { name: '搜索“回归影片”' })
  await expect(submit).toBeInViewport()
  await submit.tap()
  await expect(page.locator('.feature__title')).toHaveText('回归影片')
})

test('repeated search preserves the previous mobile backup without writing storage again', async ({ page, browserName }) => {
  const { files, writes } = await mobileFixture(page, browserName === 'webkit' ? 'ios' : 'android')
  await openSettings(page)
  await page.evaluate(id => window.panda.user.dispatch({ type: 'favorite', id }), work)
  await page.evaluate(() => window.panda.user.dispatch({ type: 'search:add', query: '回归影片' }))
  const stateWrites = () => writes.filter(key => key === primary || key === backup).length
  const saved = stateWrites()
  await page.evaluate(() => window.panda.user.dispatch({ type: 'search:add', query: ' 回归影片 ' }))
  expect(stateWrites()).toBe(saved)
  expect(JSON.parse(files.get(backup)!)).toMatchObject({ favorites: [work], searches: [] })
  expect(JSON.parse(files.get(primary)!)).toMatchObject({ favorites: [work], searches: ['回归影片'] })
})
