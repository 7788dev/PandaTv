import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const percentile = (values, fraction) => {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]
}
export function summarizePlayback(samples) {
  const groups = new Map()
  for (const sample of samples) {
    const context = sample.context ?? {}
    const key = JSON.stringify([context.platform, context.device, context.network, context.mode])
    const group = groups.get(key) ?? { context, runs: 0, events: [], playSeconds: 0, stallSeconds: 0, offsetErrors: [] }
    group.runs++
    const events = [...new Map((sample.events ?? []).map(event => [JSON.stringify(event), event])).values()]
    group.events.push(...events)
    const before = new Map((sample.healthBefore?.globals ?? []).map(row => [row.sourceKey, row]))
    for (const row of sample.health?.globals ?? []) {
      group.playSeconds += Math.max(0, row.playSeconds - (before.get(row.sourceKey)?.playSeconds ?? 0))
      group.stallSeconds += Math.max(0, row.stallSeconds - (before.get(row.sourceKey)?.stallSeconds ?? 0))
    }
    if (Number.isFinite(context.expectedOffsetSeconds)) for (const event of events) {
      if (event.stage === 'alignment' && event.outcome === 'ready' && Number.isFinite(event.offsetSeconds)) {
        group.offsetErrors.push(Math.abs(event.offsetSeconds - context.expectedOffsetSeconds))
      }
    }
    groups.set(key, group)
  }
  return { version: 1, generatedAt: new Date().toISOString(), groups: [...groups.values()].map(group => {
    const phases = {}
    for (const event of group.events) {
      const phase = phases[event.stage] ??= { ready: 0, failed: 0, rejected: 0, cancelled: 0, times: [], formats: {}, reasons: {} }
      if (!['ready', 'failed', 'rejected', 'cancelled'].includes(event.outcome) || !Number.isFinite(event.elapsedMs)) continue
      phase[event.outcome]++
      if (event.outcome === 'ready') phase.times.push(event.elapsedMs)
      if (event.format) phase.formats[event.format] = (phase.formats[event.format] ?? 0) + 1
      if (event.reason) phase.reasons[event.reason] = (phase.reasons[event.reason] ?? 0) + 1
    }
    const probes = phases.probe, segments = phases['first-segment'], switches = phases.switch
    const candidateAttempts = (probes?.failed ?? 0) + (segments?.ready ?? 0) + (segments?.failed ?? 0)
    const switchAttempts = switches ? switches.ready + switches.failed + switches.rejected : 0
    for (const phase of Object.values(phases)) {
      phase.p50Ms = percentile(phase.times, 0.5)
      phase.p95Ms = percentile(phase.times, 0.95)
      phase.samples = phase.times.length
      delete phase.times
    }
    return { context: group.context, runs: group.runs, phases, candidateAttempts, switchAttempts,
      candidatePlayableRate: candidateAttempts ? (segments?.ready ?? 0) / candidateAttempts : null,
      switchSuccessRate: switchAttempts ? switches.ready / switchAttempts : null,
      playSeconds: group.playSeconds, stallSeconds: group.stallSeconds,
      stallRatio: group.playSeconds ? group.stallSeconds / group.playSeconds : null,
      alignmentOffsetErrorP95Sec: percentile(group.offsetErrors, 0.95) }
  }) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [output, ...inputs] = process.argv.slice(2)
  if (!output || !inputs.length) throw new Error('Usage: playback-metrics.mjs OUTPUT.json SAMPLE.json ...')
  const samples = inputs.flatMap(path => {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    return Array.isArray(value) ? value : [value]
  })
  mkdirSync(dirname(resolve(output)), { recursive: true })
  writeFileSync(output, JSON.stringify(summarizePlayback(samples), null, 2) + '\n')
  console.log('Wrote calibration summary for ' + samples.length + ' runs')
}
