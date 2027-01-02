import { expect, type Locator, type Page } from '@playwright/test'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { t } from '../src/contract/copy'
import { extra } from '../src/copy.extra'
import { mobileFixture } from './mobile-fixture'

export async function checkUpdateLayout(page: Page, base: string, profile: string, capture?: (file: string) => Promise<void>) {
  const apple = profile === 'iphone' || profile === 'ipad'
  const platform = apple ? profile === 'ipad' ? 'ipados' : 'ios' : 'android'
  const native = !!capture
  await mobileFixture(page, platform, base, native)
  const preview = process.env.PANDA_UPDATE_PREVIEW
  const snap = async (suffix = '') => {
    if (!preview) return
    const path = join(preview, profile + suffix + '.png')
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(320)
    if (capture) await capture(path)
    else await page.screenshot({ path })
  }
  const name = apple ? 'Panda-iOS-1.3.0-unsigned.ipa' : 'Panda-Android-1.3.0.apk'
  const total = (apple ? 6 : 8) * 1048576
  const sha = createHash('sha256').update(Buffer.alloc(total)).digest('hex')
  let transferred = 0
  let active = false
  let selected = -1
  let shared = false
  const summary = ['支持暂停和断点续传', '切换线路后可以继续下载，已完成的部分会保留，直到更新包下载完成', '优化更新提示']
  let includeSummary = false
  const offsets: number[] = []
  if (apple) {
    await page.route(base + '/__panda/config.json', route => route.fulfill({
      json: { platform, origin: base, version: '1.2.21', token: 'test-token', ipaTransfer: true, arch: 'arm64' },
    }))
    await page.route(base + '/__panda/seg/test-token?*', route => {
      const range = route.request().headers().range
      if (range?.match(/^bytes=[1-9]\d*-$/)) offsets.push(Number(range.slice(6, -1)))
      return route.continue()
    })
  }
  await page.route(base + '/__panda/fetch', route => {
    const { url } = route.request().postDataJSON()
    if (!url.startsWith('https://api.github.com/repos/7788dev/PandaTv/releases?')) return route.fallback()
    return route.fulfill({ json: [{
      tag_name: 'v1.3.0', draft: false, prerelease: false, body: '完整发布说明',
      summaries: { [apple ? 'ios' : 'android']: includeSummary ? summary.join('\n') : '', tv: '电视专用说明' },
      assets: [{ name, state: 'uploaded', size: total, digest: 'sha256:' + sha,
        browser_download_url: 'https://github.com/7788dev/PandaTv/releases/download/v1.3.0/' + name }],
    }] })
  })
  await page.route(base + '/__panda/update/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname.endsWith('/ipa')) {
      const op = url.searchParams.get('op')
      if (op === 'size') return route.fulfill({ body: String(transferred) })
      if (op === 'reset') transferred = 0
      if (op === 'share') shared = true
      if (op === 'append') {
        expect(Number(url.searchParams.get('offset'))).toBe(transferred)
        transferred += request.postDataBuffer()?.length ?? 0
      }
      return route.fulfill({ status: 200, body: '' })
    }
    if (url.pathname.endsWith('/download')) {
      offsets.push(transferred)
      selected = request.postDataJSON().route
      active = true
    } else if (url.pathname.endsWith('/pause')) active = false
    else if (url.pathname.endsWith('/cancel')) { active = false; transferred = 0 }
    else if (active) transferred = Math.min(total, transferred + 262144)
    return route.fulfill({ json: { name, total, transferred, phase: 'downloading', route: selected < 0 ? 1 : selected, bytesPerSecond: 1650000,
      status: transferred === total ? 'ready' : active ? 'downloading' : 'idle' } })
  })
  await page.goto(base + '/index.html?qa=1#/settings')
  const bars = profile === 'web-phone' ? { top: 24, bottom: 48 } : undefined
  if (bars) await page.evaluate(({ top, bottom }) => {
    const style = document.documentElement.style
    style.setProperty('--android-sat', top + 'px')
    style.setProperty('--android-sab', bottom + 'px')
  }, bars)
  await page.getByRole('button', { name: t.settings.checkUpdate }).click()
  const popup = page.getByRole('dialog')
  await expect(popup).toBeVisible()
  await expect(popup.locator('.update-notes')).toHaveCount(0)
  await popup.getByRole('button', { name: '稍后' }).click()
  await expect(popup).toBeHidden()
  includeSummary = true
  await page.getByRole('button', { name: t.settings.checkUpdate }).click()
  const notes = popup.locator('.update-notes')
  await expect(notes.locator('div')).toHaveText(summary)
  expect(await notes.evaluate(element => element.scrollHeight === element.clientHeight &&
    Array.from(element.children).every(row => getComputedStyle(row).textOverflow === 'ellipsis' &&
      getComputedStyle(row).whiteSpace === 'nowrap'))).toBe(true)
  await expect(popup).toContainText('断点续传')
  await expect(popup).toBeInViewport({ ratio: 0.99 })
  await snap('-available')
  const route = popup.getByLabel('下载线路', { exact: true })
  const nativePicker = await route.evaluate(node => node.tagName === 'SELECT')
  const menu = page.getByRole('menu')
  const selectedRoute = nativePicker ? route.locator('option:checked') : menu.getByRole('menuitemradio', { checked: true })
  const press = (target: Locator) => native ? target.click() : target.tap()
  const openRoutes = async (current: string) => {
    if (!nativePicker) {
      await press(route)
      await expect(menu).toBeInViewport({ ratio: .99 })
      if (bars) await expect.poll(() => menu.evaluate((node, { top, bottom }) => {
        const rect = node.getBoundingClientRect()
        return rect.top >= top && rect.bottom <= innerHeight - bottom
      }, bars)).toBe(true)
    }
    await expect(selectedRoute).toHaveText(current)
  }
  const chooseRoute = async (label: string) => {
    if (nativePicker) {
      await route.selectOption({ label })
      await expect(selectedRoute).toHaveText(label)
    } else {
      await press(menu.getByRole('menuitemradio', { name: label, exact: true }))
      await expect(menu).toBeHidden()
      await expect(route).toHaveText(label)
    }
  }
  await openRoutes('自动选线')
  if (!nativePicker) {
    expect(await selectedRoute.evaluate(item => parseFloat(getComputedStyle(item).height))).toBeGreaterThanOrEqual(44)
    await snap('-routes')
  }
  await chooseRoute('GitHub 直连')
  const phone = !native && (profile === 'web-phone' || profile === 'iphone')
  const original = page.viewportSize()
  const checkSmallScreen = async (width: number, height: number) => {
    await page.setViewportSize({ width, height })
    await expect.poll(() => popup.evaluate(node =>
      node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true)
    await expect(popup).toBeInViewport({ ratio: .99 })
    await expect(popup.locator('.update-actions')).toBeInViewport({ ratio: .99 })
    await expect(notes).toBeInViewport({ ratio: .99 })
    expect(await notes.evaluate(node => node.scrollHeight === node.clientHeight)).toBe(true)
  }
  if (phone && original) {
    await checkSmallScreen(568, 320)
    await openRoutes('GitHub 直连')
    if (!nativePicker) {
      await selectedRoute.scrollIntoViewIfNeeded()
      await expect(selectedRoute).toBeInViewport({ ratio: .99 })
    }
    await chooseRoute('GitHub 直连')
    await checkSmallScreen(320, 568)
  }
  await openRoutes('GitHub 直连')
  await chooseRoute('自动选线')
  if (phone && original) await page.setViewportSize(original)
  await popup.getByRole('button', { name: apple ? extra.updateDownloadIpa : extra.updateDownload }).click()
  const percent = async () => Number(await popup.getByRole('progressbar').getAttribute('aria-valuenow'))
  // IPA transfers may resume after the first route's idle timeout.
  await expect.poll(percent, { timeout: apple ? 15000 : 10000 }).toBeGreaterThan(36)
  await snap()
  if (phone) await checkSmallScreen(568, 320)
  await popup.getByRole('button', { name: '暂停下载' }).click()
  await expect(popup.getByRole('status')).toHaveText('已暂停')
  if (phone && original) {
    await checkSmallScreen(568, 320)
    await snap('-landscape')
    await checkSmallScreen(320, 568)
    await page.setViewportSize(original)
  }
  await snap('-paused')
  await popup.getByRole('button', { name: '继续下载' }).click()
  if (apple) {
    await popup.getByRole('button', { name: '保存 IPA' }).click({ timeout: 15000 })
    expect(shared).toBe(true)
  } else {
    await expect(popup.getByRole('status')).toContainText('正在下载')
    await openRoutes('自动选线')
    await chooseRoute('线路 4')
    await expect(popup.getByRole('status')).toContainText('线路 4')
    expect(offsets.at(-1)).toBeGreaterThanOrEqual(offsets[1]!)
    await popup.getByRole('button', { name: '取消下载' }).click()
    await expect(popup.getByRole('button', { name: extra.updateDownload })).toBeVisible()
    expect(transferred).toBe(0)
  }
  expect(offsets.some(n => n > 0)).toBe(true)
}
