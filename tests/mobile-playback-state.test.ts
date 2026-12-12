import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MobilePlaybackState, type PlaybackStorage } from '../src/mobile/playback-state'
import { SourceHealthStore } from '../src/main/health/store'
import { resolveAlignmentConfig, resolveBudgetConfig, resolveBufferConfig, resolveHealthConfig } from '../src/shared/rules/config'

const raw = JSON.parse(readFileSync('resources/rule-calibration.json', 'utf8'))
const calibration = { health: resolveHealthConfig(raw.health), budget: resolveBudgetConfig(raw.budget),
  buffer: resolveBufferConfig(raw.buffer), alignment: resolveAlignmentConfig(raw.alignment) }
const at = 1_760_000_000_000
const healthKey = 'source-health-v1'
const offsetKey = 'align-offsets-v1'
const offset = { workId: 'db-1', episode: 1, fromSource: 'a', toSource: 'b', fingerprint: 'fp', deviation: 0,
  offsetSeconds: 2.04, confirmedBy: 'frame-check' as const, fromDuration: 1200, toDuration: 1200 }
const states: MobilePlaybackState[] = []
const directories: string[] = []

function storage(): PlaybackStorage & { files: Map<string, string> } {
  const files = new Map<string, string>()
  return { files, read: async key => files.get(key) ?? null, write: async (key, value) => { files.set(key, value) } }
}
async function load(files: PlaybackStorage, now = () => at) {
  const state = await MobilePlaybackState.load(calibration, files, now)
  states.push(state)
  return state
}
function feed(state: { health: MobilePlaybackState['health'] }) {
  state.health.recordSuccess('a', 'db-1', 1, at, 2, '1080P')
  state.health.recordFailure('b', 'stall', 'db-1', 1, at)
  state.health.updateLive('a', { playSeconds: 60, stallSeconds: 5 })
  state.health.observeDuration('db-1', 1, 'b', 1200)
  state.health.observeDuration('db-1', 2, 'a', 1200)
  state.health.observeDuration('db-1', 2, 'b', 1202)
}

afterEach(async () => {
  await Promise.all(states.splice(0).map(state => state.close()))
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('mobile playback state through native storage', () => {
  it('matches desktop health rules and retains work, duration, cooldown and confirmed offsets after restart', async () => {
    const files = storage(), first = await load(files)
    const directory = mkdtempSync(join(tmpdir(), 'panda-state-'))
    directories.push(directory)
    const desktop = new SourceHealthStore(join(directory, 'health.json'), calibration.health, calibration.budget, () => at)
    feed(first)
    feed({ health: desktop })
    first.offsets.record(offset)
    expect(first.health.snapshot('db-1')).toEqual(desktop.snapshot('db-1'))
    await first.flush()
    await desktop.close()
    const second = await load(files)
    expect(second.health.snapshot('db-1')).toEqual(first.health.snapshot('db-1'))
    expect(second.health.rankFor('b', 'db-1').cooled).toBe(true)
    expect(second.health.durationHistory('db-1', 1, 'a', 'b')).toEqual({ sourceSamples: [1200], workRatios: [2 / 1200] })
    expect(second.offsets.lookup(offset)?.offsetSeconds).toBe(2)
    expect(second.offsets.lookup({ ...offset, fingerprint: 'new' })).toBeUndefined()
  })

  it('expires offsets and cooldowns, and rejects changed duration deviation after reloading', async () => {
    const files = storage()
    let now = at
    const first = await load(files, () => now)
    feed(first)
    first.offsets.record(offset)
    await first.flush()
    now += 8 * 86_400_000
    const second = await load(files, () => now)
    expect(second.health.rankFor('b', 'db-1').cooled).toBe(false)
    expect(second.offsets.lookup(offset)).toBeUndefined()
    second.offsets.record(offset)
    expect(second.offsets.lookup({ ...offset, deviation: 0.5 })).toBeUndefined()
    expect(second.offsets.lookup(offset)).toBeUndefined()
  })

  it('keeps observations arriving during a write and does not count them twice', async () => {
    const files = storage()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const state = await load(files)
    const write = files.write
    let held = false
    files.write = async (key, value) => {
      if (key === healthKey && !held) { held = true; await gate }
      await write(key, value)
    }
    state.health.updateLive('a', { playSeconds: 10 })
    const pending = state.flush()
    state.health.updateLive('a', { playSeconds: 20, stallSeconds: 3 })
    release()
    await pending
    await state.flush()
    const restarted = await load(files)
    expect(restarted.health.snapshot().globals[0]).toMatchObject({ playSeconds: 30, stallSeconds: 3 })
    expect(files.files.has(offsetKey)).toBe(false)
  })

  it('retains dirty observations when storage fails and retries successfully', async () => {
    const files = storage(), state = await load(files)
    const write = files.write
    files.write = async () => { throw new Error('full storage') }
    vi.spyOn(console, 'info').mockImplementation(() => {})
    state.health.updateLive('a', { playSeconds: 10 })
    state.offsets.record(offset)
    await state.flush()
    expect(state.health.snapshot().globals[0].playSeconds).toBe(10)
    state.health.updateLive('a', { playSeconds: 20 })
    files.write = write
    await state.flush()
    const restarted = await load(files)
    expect(restarted.health.snapshot().globals[0].playSeconds).toBe(30)
    expect(restarted.offsets.lookup(offset)?.offsetSeconds).toBe(2)
  })

  it('restores valid backup files when both primary files are corrupt', async () => {
    const files = storage(), state = await load(files)
    feed(state)
    state.offsets.record(offset)
    await state.flush()
    state.health.updateLive('a', { playSeconds: 1 })
    state.offsets.lookup(offset)
    await state.flush()
    files.files.set(healthKey, '{broken')
    files.files.set(offsetKey, '{broken')
    const restored = await load(files)
    expect(restored.health.snapshot().globals[0].playSeconds).toBe(60)
    expect(restored.offsets.lookup(offset)?.offsetSeconds).toBe(2)
  })

  it('bounds long sessions and excludes invalid live measurements', async () => {
    const files = storage(), state = await load(files)
    for (let i = 0; i < 2500; i++) {
      state.health.recordSuccess('s' + i, 'db-' + i, 1, at)
      state.health.updateLive('s' + i, { playSeconds: 1 })
      state.health.observeDuration('db-' + i, 1, 's' + i, 1200)
      state.offsets.record({ ...offset, workId: 'db-' + i })
    }
    state.health.updateLive('s2499', { playSeconds: Infinity, stallSeconds: NaN })
    await state.flush()
    const saved = JSON.parse(files.files.get(healthKey)!)
    expect(saved.globals).toHaveLength(128)
    expect(saved.works).toHaveLength(2400)
    expect(saved.durations).toHaveLength(2400)
    expect(JSON.parse(files.files.get(offsetKey)!).entries).toHaveLength(2000)
    expect(saved.globals.at(-1).playSeconds).toBe(1)
  })
})
