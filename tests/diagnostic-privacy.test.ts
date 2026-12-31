import { expect, it, vi } from 'vitest'
import { rpc } from '../src/main/ipc'
import { diagnosticCode } from '../src/main/diagnostic'

it('omits private upstream messages from both IPC replies and main-process logs', async () => {
  const log = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    const secret = 'private-sentinel'
    const error = Object.assign(new Error('https://example.org/?token=' + secret), { code: secret })
    const response = await rpc(() => { throw error }, true)
    expect(response).toMatchObject({ ok: false, error: { code: 'PLAYBACK' } })
    expect(JSON.stringify([response, log.mock.calls])).not.toContain(secret)
    expect(diagnosticCode(Object.assign(error, { code: 'ENOSPC' }))).toBe('ENOSPC')
  } finally { log.mockRestore() }
})
