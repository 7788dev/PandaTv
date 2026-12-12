import { test } from 'node:test'
import assert from 'node:assert/strict'
import { summarizePlayback } from './playback-metrics.mjs'

test('separates fixture and live samples, excludes cancellations, and reports percentiles and rejection reasons', () => {
  const context = { platform: 'android', device: 'fixture', network: 'offline', mode: 'fixture', expectedOffsetSeconds: 2 }
  const events = [
    { stage: 'startup', outcome: 'ready', elapsedMs: 100 },
    { stage: 'startup', outcome: 'ready', elapsedMs: 300 },
    { stage: 'startup', outcome: 'ready', elapsedMs: 200 },
    { stage: 'probe', outcome: 'ready', elapsedMs: 10 },
    { stage: 'probe', outcome: 'failed', elapsedMs: 20 },
    { stage: 'probe', outcome: 'cancelled', elapsedMs: 30 },
    { stage: 'probe', outcome: 'ready', elapsedMs: 40 },
    { stage: 'first-segment', outcome: 'ready', elapsedMs: 10 },
    { stage: 'first-segment', outcome: 'cancelled', elapsedMs: 20 },
    { stage: 'switch', outcome: 'ready', elapsedMs: 10 },
    { stage: 'switch', outcome: 'rejected', elapsedMs: 20, reason: 'duration-suspect' },
    { stage: 'alignment', outcome: 'ready', elapsedMs: 30, offsetSeconds: 2.1 },
  ]
  const report = summarizePlayback([{ context, events, healthBefore: { globals: [{ sourceKey: 'a', playSeconds: 10, stallSeconds: 1 }] },
    health: { globals: [{ sourceKey: 'a', playSeconds: 110, stallSeconds: 11 }] } },
  { context: { ...context, mode: 'live', network: 'live' }, events: [] }])
  assert.equal(report.groups.length, 2)
  const fixture = report.groups[0]
  assert.equal(fixture.phases.startup.p50Ms, 200)
  assert.equal(fixture.phases.startup.p95Ms, 300)
  assert.equal(fixture.candidatePlayableRate, 0.5)
  assert.equal(fixture.candidateAttempts, 2)
  assert.equal(fixture.switchAttempts, 2)
  assert.equal(fixture.switchSuccessRate, 0.5)
  assert.equal(fixture.stallRatio, 0.1)
  assert.deepEqual(fixture.phases.switch.reasons, { 'duration-suspect': 1 })
  assert.ok(Math.abs(fixture.alignmentOffsetErrorP95Sec - 0.1) < 1e-10)
  assert.equal(report.groups[1].switchSuccessRate, null)
})
