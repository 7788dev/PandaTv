import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectIOSSimulators } from './ios-simulators.mjs'

const devices = major => [{ name: 'iPhone test', udid: `phone-${major}`, isAvailable: true },
  { name: 'iPad test', udid: `tablet-${major}`, isAvailable: true }]

test('runs phone and iPad checks on every available iOS 15+ runtime', () => {
  const selected = selectIOSSimulators({ devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-27-2': devices(27),
    'com.apple.CoreSimulator.SimRuntime.iOS-27-0': devices('27-0'),
    'com.apple.CoreSimulator.SimRuntime.iOS-15-3': devices(15),
    'com.apple.CoreSimulator.SimRuntime.iOS-18-5': devices(18),
    'com.apple.CoreSimulator.SimRuntime.iOS-14-4': devices(14),
    'com.apple.CoreSimulator.SimRuntime.tvOS-27-2': devices(27),
  } })
  assert.deepEqual(selected.map(({ udid }) => udid), ['phone-15', 'tablet-15', 'phone-18', 'tablet-18', 'phone-27', 'tablet-27'])
})

test('skips unavailable models and requires both device families', () => {
  assert.throws(() => selectIOSSimulators({ devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-27-2': [devices(27)[0], { ...devices(27)[1], isAvailable: false }],
  } }), /Missing an available iPad/)
})

test('fails when the runner cannot verify an iOS runtime', () => {
  assert.throws(() => selectIOSSimulators({ devices: {} }), /No iOS 15\+ simulators/)
})
