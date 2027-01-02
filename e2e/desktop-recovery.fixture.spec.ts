import { expect, test, type TestInfo } from '@playwright/test'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '../src/contract/copy'
import { extra } from '../src/copy.extra'
import { initialUserState } from '../src/shared/user-state'
import { fixtureDesktop, screenshot } from './quality-desktop'
import { recordPerformance } from './quality-performance'

const corrupt = Buffer.from([123, 34, 255])
const defaults = initialUserState()
const saved = {
  ...defaults, favorites: ['db-2001'], searches: ['上次检索'],
  history: [{ id: 'db-2001', episode: 3, position: 47, duration: 120, at: Date.now() }],
  settings: { ...defaults.settings, autoNext: false },
}

let desktop: Awaited<ReturnType<typeof fixtureDesktop>>
async function openRecovery(info: TestInfo, backup?: string) {
  desktop = await fixtureDesktop(info, dir => {
    writeFileSync(join(dir, 'user-v1.json'), corrupt)
    if (backup !== undefined) writeFileSync(join(dir, 'user-v1.json.bak'), backup)
  })
  const { page, dir } = desktop
  await expect(page.getByRole('heading', { name: extra.stateCorrupt })).toBeVisible()
  const profile = join(dir, 'user-data')
  return { ...desktop, profile, primary: join(profile, 'user-v1.json') }
}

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

async function exportRecovery(filePath: string) {
  await desktop.app.evaluate(({ dialog }, target) => {
    dialog.showSaveDialog = async () => ({ canceled: !target, filePath: target })
  }, filePath)
  const button = desktop.page.getByRole('button', { name: extra.exportRecovery })
  await button.click()
  await expect(button).toBeEnabled()
}

function archived(profile: string, prefix: string) {
  const files = readdirSync(profile).filter(name => name.startsWith(prefix))
  expect(files).toHaveLength(1)
  return readFileSync(join(profile, files[0]))
}

test('desktop exports both snapshots and restores the backup only after confirmation', async ({}, info) => {
  const backup = JSON.stringify(saved)
  const { page, dir, profile, primary } = await openRecovery(info, backup)
  const target = join(dir, 'Panda-recovery.json')
  await exportRecovery('')
  await expect(page.getByText(extra.recoveryExported)).toBeHidden()
  expect(existsSync(target)).toBe(false)
  await exportRecovery(target)
  await expect(page.locator('.toast')).toContainText(extra.recoveryExported)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toMatchObject({
    format: 'panda-state-recovery-v1', original: corrupt.toString('base64'), backup: Buffer.from(backup).toString('base64'),
  })
  const restore = page.getByRole('button', { name: extra.restoreBackup })
  const dialog = page.getByRole('alertdialog')
  await restore.click()
  await expect(dialog).toContainText(extra.restoreConfirm)
  await dialog.getByRole('button', { name: t.action.cancel }).click()
  await expect(dialog).toBeHidden()
  expect(readFileSync(primary)).toEqual(corrupt)
  await restore.click()
  await dialog.getByRole('button', { name: extra.restoreBackup }).click()
  await expect(page.locator('.hero__title')).toBeVisible()
  expect(archived(profile, 'user-v1.json.corrupt-')).toEqual(corrupt)
  expect(archived(profile, 'user-v1.json.bak.recovery-')).toEqual(Buffer.from(backup))
  expect(JSON.parse(readFileSync(primary, 'utf8'))).toEqual(saved)
  await page.getByRole('combobox').click()
  await expect(page.locator('.search__chips')).toHaveText(saved.searches[0])
  await page.keyboard.press('Escape')
  await page.getByRole('link', { name: t.nav.me, exact: true }).click()
  await expect(page.locator('.card[data-id="db-2001"]')).toBeVisible()
  await page.getByRole('link', { name: t.nav.settings }).click()
  await expect(page.getByRole('switch', { name: t.settings.autoNext })).toHaveAttribute('aria-checked', 'false')
  await expect(page.getByRole('button', { name: t.settings.clearHistory })).toBeEnabled()
})

test('desktop blocks overwriting a damaged backup and preserves both files on reset', async ({}, info) => {
  const { page, profile, primary } = await openRecovery(info, '{')
  await expect(page.getByRole('button', { name: extra.restoreBackup })).toHaveCount(0)
  await exportRecovery(primary + '.bak')
  await expect(page.locator('.toast')).toContainText(extra.invalidInput)
  const reset = page.getByRole('button', { name: extra.resetData })
  const dialog = page.getByRole('alertdialog')
  await reset.click()
  await expect(dialog).toContainText(extra.resetConfirm)
  await expect(dialog.getByRole('button', { name: t.action.cancel })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  expect(readFileSync(primary)).toEqual(corrupt)
  expect(readFileSync(primary + '.bak', 'utf8')).toBe('{')
  await reset.click()
  await dialog.getByRole('button', { name: extra.resetData }).click()
  await expect(page.locator('.hero__title')).toBeVisible()
  expect(archived(profile, 'user-v1.json.corrupt-')).toEqual(corrupt)
  expect(archived(profile, 'user-v1.json.bak.recovery-').toString()).toBe('{')
  expect(JSON.parse(readFileSync(primary, 'utf8'))).toEqual(defaults)
  await page.reload()
  await expect(page.locator('.hero__title')).toBeVisible()
  expect(await page.evaluate(() => window.panda.user.get())).toEqual(defaults)
})

test('desktop retry reads a repaired profile without resetting it', async ({}, info) => {
  const { page, primary } = await openRecovery(info)
  await expect(page.getByRole('button', { name: extra.restoreBackup })).toHaveCount(0)
  writeFileSync(primary, JSON.stringify(saved))
  await page.getByRole('button', { name: t.action.retry }).click()
  await expect(page.locator('.hero__title')).toBeVisible()
  expect(await page.evaluate(() => window.panda.user.get())).toEqual(saved)
})
