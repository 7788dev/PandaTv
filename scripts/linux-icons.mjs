import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const { name, build } = JSON.parse(readFileSync('package.json', 'utf8'))
const [action, root] = process.argv.slice(2)

if (action === 'prepare') {
  // A direct PNG is packaged at its original size only. A directory with
  // icon.png lets electron-builder generate the standard hicolor sizes.
  const dir = build.linux.icon
  mkdirSync(dir, { recursive: true })
  copyFileSync('resources/app-icon.png', join(dir, 'icon.png'))
} else if (action === 'verify' && root) {
  const share = join(root, 'usr/share')
  const entry = readFileSync(join(share, 'applications', name + '.desktop'), 'utf8')
  const icon = entry.match(/^Icon=(.+)$/m)?.[1]
  assert.equal(icon, name, 'Unexpected launcher icon name')
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
    const path = join(share, 'icons/hicolor', size + 'x' + size, 'apps', icon + '.png')
    const png = readFileSync(path)
    assert.equal(png.toString('hex', 0, 16), '89504e470d0a1a0a0000000d49484452', path)
    assert.equal(png.readUInt32BE(16), size, path)
    assert.equal(png.readUInt32BE(20), size, path)
  }
  assert.equal(entry.match(/^StartupWMClass=(.+)$/m)?.[1], name, 'Launcher does not match the Electron window class')
  console.log('Verified window class, launcher icon and all eight hicolor sizes for ' + icon)
} else {
  throw new Error('Usage: node scripts/linux-icons.mjs prepare | verify <extracted-deb>')
}
