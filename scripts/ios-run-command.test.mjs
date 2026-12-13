import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const runner = resolve('scripts/ios-run-command.mjs')
function execute(seconds, code, args = [], onTimeout = () => {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [runner, String(seconds), process.execPath, '-e', code, ...args], { windowsHide: true })
    let output = '', errors = ''
    const watchdog = setTimeout(() => {
      onTimeout()
      child.kill('SIGKILL')
      reject(new Error('Command runner left its output pipe open'))
    }, 6000)
    child.stdout.on('data', bytes => { output += bytes })
    child.stderr.on('data', bytes => { errors += bytes })
    child.once('error', error => { clearTimeout(watchdog); reject(error) })
    child.once('close', code => { clearTimeout(watchdog); resolveRun({ code, output, errors }) })
  })
}

test('command runner preserves output and the command exit status', async () => {
  const result = await execute(3, 'console.log("command-output"); process.exitCode = 7')
  assert.equal(result.code, 7)
  assert.match(result.output, /command-output/)
})

test('timeout terminates grandchildren that inherit the output pipe', { timeout: 8000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'panda-ios-command-'))
  const pidFile = join(directory, 'pids.json')
  function cleanup() {
    if (!existsSync(pidFile)) return
    const pids = JSON.parse(readFileSync(pidFile, 'utf8'))
    for (const pid of pids) {
      if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
      try { process.kill(pid, 'SIGKILL') } catch {}
    }
  }
  try {
    const fixture = `const { spawn } = require('node:child_process'); const { writeFileSync } = require('node:fs');
      const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => console.log("still-open"), 100)'], { stdio: 'inherit', windowsHide: true });
      writeFileSync(process.argv[1], JSON.stringify([process.pid, grandchild.pid])); setInterval(() => {}, 100);`
    const result = await execute(.6, fixture, [pidFile], cleanup)
    assert.equal(result.code, 1)
    assert.match(result.errors, /timed out after 0.6s/)
    assert.equal(JSON.parse(readFileSync(pidFile, 'utf8')).length, 2)
  } finally {
    cleanup()
    if (existsSync(pidFile)) unlinkSync(pidFile)
    rmdirSync(directory)
  }
})

test('command runner fails promptly when the executable cannot be started', () => {
  assert.throws(() => execFileSync(process.execPath, [runner, '3', 'panda-missing-test-command'], { stdio: 'pipe', windowsHide: true }), error =>
    error.status === 1 && /ENOENT/.test(String(error.stderr)))
})
