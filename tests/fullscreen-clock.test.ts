import { expect, it } from 'vitest'
import { initialUserState, parseUserState, reduceUser } from '../src/shared/user-state'
import { clockTime } from '../src/renderer/FullscreenClock'

it('uses local 24-hour time with two-digit hours and minutes', () => {
  expect(clockTime(new Date(2026, 0, 1, 0, 5).getTime() / 1000)).toBe('00:05')
  expect(clockTime(new Date(2026, 0, 1, 23, 59).getTime() / 1000)).toBe('23:59')
})

it('defaults old and invalid settings to controls and preserves intentional clock choices', () => {
  const state = initialUserState()
  for (const fullscreenClock of [undefined, 'sometimes', true]) {
    const saved = JSON.stringify({ ...state, settings: { fullscreenClock, skipIntro: false } })
    expect(parseUserState(saved).settings).toMatchObject({ fullscreenClock: 'controls', skipIntro: false })
  }
  for (const fullscreenClock of ['controls', 'always', 'off'] as const) {
    const next = reduceUser(state, { type: 'settings', patch: { fullscreenClock } })
    expect(parseUserState(JSON.stringify(next)).settings.fullscreenClock).toBe(fullscreenClock)
  }
  expect(() => reduceUser(state, { type: 'settings', patch: { fullscreenClock: 'sometimes' as never } })).toThrow('INVALID_INPUT')
})
