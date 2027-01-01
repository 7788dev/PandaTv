import { describe, expect, it, vi } from 'vitest'
import { beginPlaybackMetric, playbackMetrics, recordPlaybackMetric } from '../src/shared/playback-metrics'
import { rpc } from '../src/main/ipc'

describe('playback diagnostics', () => {
  it('reports IPC failure categories without writing upstream details to the console', async () => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const message = 'https://media.example.org/private/film?auth=canary Cookie: canary'
      const error = Object.assign(new Error(message), { code: 'canary', status: 503 })
      const result = await rpc(() => { throw error }, true)
      expect(result).toMatchObject({ ok: false, error: { code: 'PLAYBACK' } })
      await rpc(() => { throw message })
      await rpc(() => { throw Object.assign(new Error('canary'), { code: 'ENOSPC' }) })
      expect(JSON.stringify([result, log.mock.calls])).not.toMatch(/canary|example|private|Cookie/i)
      expect(log).toHaveBeenCalledWith('[failure]', 'PLAYBACK', 'HTTP_503')
      expect(log).toHaveBeenCalledWith('[failure]', 'INTERNAL', 'ENOSPC')
    } finally { log.mockRestore() }
  })

  it('keeps bounded snapshots and excludes addresses, credentials and arbitrary error messages', () => {
    for (let i = 0; i < 300; i++) recordPlaybackMetric({ stage: 'probe', outcome: 'failed', at: i, elapsedMs: 1,
      workId: 'https://example.org/token', sourceKey: 'Cookie: secret',
      reason: i % 2 ? 'private-session-secret' : 'failed https://example.org/token' })
    const snapshot = playbackMetrics()
    expect(snapshot.events).toHaveLength(256)
    expect(JSON.stringify(snapshot)).not.toMatch(/example|secret|Cookie/)
    snapshot.events.pop()
    expect(playbackMetrics().events).toHaveLength(256)
  })
  it('finishes each attempt once and filters by work without losing rejection reason', () => {
    const finish = beginPlaybackMetric('switch', { workId: 'db-1', episode: 1, sourceKey: 'a' })
    finish('rejected', { reason: 'duration-suspect', fromDuration: 1200, toDuration: 2400 })
    finish('ready')
    expect(playbackMetrics('db-1').events).toEqual([expect.objectContaining({ outcome: 'rejected', reason: 'duration-suspect' })])
  })
  it('keeps playback running when the browser lacks User Timing metadata', () => {
    vi.stubGlobal('window', {})
    const measure = vi.spyOn(performance, 'measure').mockImplementation(() => { throw new Error('unsupported options') })
    try {
      expect(() => recordPlaybackMetric({ stage: 'startup', outcome: 'ready', at: 1, elapsedMs: 10, workId: 'db-legacy' })).not.toThrow()
      expect(playbackMetrics('db-legacy').events).toHaveLength(1)
    } finally { measure.mockRestore(); vi.unstubAllGlobals() }
  })
})
