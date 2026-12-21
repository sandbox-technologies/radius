import assert from 'node:assert/strict'
import test from 'node:test'

import { initializeContentBlockingDefaults } from '../../src/main/features/content-blocking/content-blocking-startup'

test('startup initializes protection without rewriting category choices', () => {
  let prefs = { enabled: false, enabledIsDefault: true, blockAds: false, blockTrackers: true }
  const patches: unknown[] = []
  const browserSession = {
    getContentBlockingPrefs: () => prefs,
    setContentBlockingPrefs: (patch: { enabled: boolean }) => {
      patches.push(patch)
      prefs = { ...prefs, ...patch, enabledIsDefault: false }
      return true
    },
  }
  assert.equal(initializeContentBlockingDefaults(browserSession), true)
  assert.equal(initializeContentBlockingDefaults(browserSession), false)
  assert.deepEqual(patches, [{ enabled: true }])
  assert.equal(prefs.blockAds, false)
})

for (const [name, prefs] of [
  ['explicit opt-out or managed preference', { enabled: false, enabledIsDefault: false }],
  ['already enabled', { enabled: true, enabledIsDefault: true }],
  ['older Electron without preference provenance', { enabled: false }],
] as const) {
  test(`startup preserves ${name}`, () => {
    assert.equal(initializeContentBlockingDefaults({
      getContentBlockingPrefs: () => prefs,
      setContentBlockingPrefs: () => { assert.fail('must not write') },
    }), false)
  })
}

test('startup tolerates a runtime without the native blocker API', () => {
  assert.equal(initializeContentBlockingDefaults({}), false)
})
