import { expect, type Page } from '@playwright/test'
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
      tag_name: 'v1.3.0', draft: false, prerelease: false,
      body: '完整更新记录'.repeat(80) + '\n<!-- panda-updates-v1 {"common":"优化播放流畅度，支持自动选择下载线路和断点续传。","ipad":"优化平板播放体验，支持更新断点续传。"} -->',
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
  await page.getByRole('button', { name: t.settings.checkUpdate }).click()
  const popup = page.getByRole('dialog')
  await expect(popup).toContainText('断点续传')
  const summary = popup.locator('.update-notes')
  await expect(summary).toHaveText(platform === 'ipados' ? '优化平板播放体验，支持更新断点续传。' : '优化播放流畅度，支持自动选择下载线路和断点续传。')
  expect(await summary.evaluate(node => node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth)).toBe(true)
  await expect(popup).toBeInViewport({ ratio: 0.99 })
  await snap('-available')
  await popup.getByRole('button', { name: apple ? extra.updateDownloadIpa : extra.updateDownload }).click()
  const percent = async () => Number(await popup.getByRole('progressbar').getAttribute('aria-valuenow'))
  await expect.poll(percent, { timeout: 10000 }).toBeGreaterThan(36)
  await snap()
  await popup.getByRole('button', { name: '暂停下载' }).click()
  await expect(popup.getByRole('status')).toHaveText('已暂停')
  await snap('-paused')
  if (!native && (profile === 'web-phone' || profile === 'iphone')) {
    await page.setViewportSize({ width: 320, height: 568 })
    await expect(popup).toBeInViewport({ ratio: .99 })
    await expect.poll(() => popup.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await expect(popup.getByRole('button', { name: '继续下载' })).toBeInViewport({ ratio: .99 })
  }
  await popup.getByRole('button', { name: '继续下载' }).click()
  if (apple) {
    await popup.getByRole('button', { name: '保存 IPA' }).click({ timeout: 15000 })
    expect(shared).toBe(true)
  } else {
    await expect(popup.getByRole('status')).toContainText('正在下载')
    await popup.getByRole('combobox', { name: '下载线路' }).selectOption('3')
    await expect(popup.getByRole('status')).toContainText('线路 4')
    expect(offsets.at(-1)).toBeGreaterThanOrEqual(offsets[1]!)
    await popup.getByRole('button', { name: '取消下载' }).click()
    await expect(popup.getByRole('button', { name: extra.updateDownload })).toBeVisible()
    expect(transferred).toBe(0)
  }
  expect(offsets.some(n => n > 0)).toBe(true)
}
