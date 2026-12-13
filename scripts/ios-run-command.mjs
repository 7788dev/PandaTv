import { execFileSync, spawn } from 'node:child_process'

const [limit, command, ...args] = process.argv.slice(2)
const milliseconds = Number(limit) * 1000
if (!command || !Number.isFinite(milliseconds) || milliseconds <= 0) {
  console.error('Usage: node scripts/ios-run-command.mjs SECONDS COMMAND [ARGUMENTS]')
  process.exit(1)
}

// Give xcodebuild and its helpers a private process group. A surviving helper
// can otherwise keep the output pipe open and prevent tee from exiting.
const group = process.platform !== 'win32'
const child = spawn(command, args, { stdio: 'inherit', detached: group, windowsHide: true })
let forcedExitCode

function stopTree() {
  if (!child.pid) return
  try {
    if (group) {
      process.kill(-child.pid, 'SIGKILL')
    } else {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 3000 })
    }
  } catch {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
}

const timer = setTimeout(() => {
  forcedExitCode = 1
  console.error(`${command}: timed out after ${limit}s`)
  stopTree()
}, milliseconds)
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.once(signal, () => {
    clearTimeout(timer)
    forcedExitCode = code
    stopTree()
  })
}
child.once('error', error => {
  clearTimeout(timer)
  console.error(`${command}: ${error.message}`)
  process.exitCode = 1
})
child.once('exit', code => {
  clearTimeout(timer)
  if (group && forcedExitCode === undefined) stopTree()
  process.exitCode = forcedExitCode ?? code ?? 1
})
