import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { UserStore } from '../src/main/state'

it('preserves previously committed history in both snapshots when the clock moves backwards', () => {
  const dir = mkdtempSync(join(tmpdir(), 'panda-history-'))
  const path = join(dir, 'user.json')
  const now = Date.now(), future = now + 2 * 3600_000
  const clock = vi.spyOn(Date, 'now').mockReturnValue(future)
  const entry = { id: 'db-42', episode: 2, episodeKey: 'a'.repeat(64), position: 45, duration: 180, at: future }
  try {
    new UserStore(path).dispatch({ type: 'history:record', entry })
    clock.mockReturnValue(now)
    const reopened = new UserStore(path)
    expect(reopened.get().history).toEqual([entry])
    expect(() => reopened.dispatch({ type: 'history:record', entry })).toThrow('INVALID_INPUT')
    reopened.dispatch({ type: 'favorite', id: 'db-1' })
    expect(new UserStore(path).get().history).toEqual([entry])
    expect(JSON.parse(readFileSync(path + '.bak', 'utf8')).history).toEqual([entry])
    reopened.dispatch({ type: 'history:remove', id: entry.id })
    expect(reopened.dispatch({ type: 'history:restore', entry }).history).toEqual([entry])
  } finally { clock.mockRestore(); rmSync(dir, { recursive: true, force: true }) }
})
