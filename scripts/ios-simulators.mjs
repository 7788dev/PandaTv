import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function selectIOSSimulators(report) {
  const latestByMajor = new Map()
  for (const [runtime, devices] of Object.entries(report.devices ?? {})) {
    const version = /\.iOS-(\d+)(?:-(\d+))?(?:-(\d+))?$/.exec(runtime)
    if (!version || Number(version[1]) < 15) continue
    const available = devices.filter(device => device.isAvailable !== false && device.udid)
    const parsed = version.slice(1).map(value => Number(value ?? 0))
    const pair = []
    for (const [kind, prefix] of [['phone', 'iPhone'], ['tablet', 'iPad']]) {
      const device = available.find(device => device.name.startsWith(prefix))
      if (!device) throw new Error(`Missing an available ${prefix} for ${runtime}`)
      pair.push({ runtime: 'iOS-' + version.slice(1).filter(Boolean).join('-'), kind,
        udid: device.udid, name: device.name, version: parsed })
    }
    const major = parsed[0]
    const existing = latestByMajor.get(major)
    const newer = !existing || parsed[1] > existing.version[1] ||
      (parsed[1] === existing.version[1] && parsed[2] > existing.version[2])
    if (newer) latestByMajor.set(major, { version: parsed, pair })
  }
  const selected = [...latestByMajor.values()].flatMap(entry => entry.pair)
  if (!selected.length) throw new Error('No iOS 15+ simulators are available')
  return selected.sort((a, b) => a.version[0] - b.version[0] || a.version[1] - b.version[1] ||
    a.version[2] - b.version[2] || a.kind.localeCompare(b.kind))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const selected = selectIOSSimulators(JSON.parse(readFileSync(0, 'utf8')))
  console.log(process.argv.includes('--json') ? JSON.stringify(selected, null, 2)
    : selected.map(({ runtime, kind, udid }) => [runtime, kind, udid].join('\t')).join('\n'))
}
