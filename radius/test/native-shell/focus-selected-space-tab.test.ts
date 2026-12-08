import assert from 'node:assert/strict'
import test from 'node:test'
import { focusSelectedSpaceTab } from '../../src/main/features/profiles/window-manager/focus-selected-space-tab'

test('an older Electron cannot substitute visible-tab inference for the native focus identity', () => {
  assert.throws(() => focusSelectedSpaceTab({
    getBrowserTab: () => { assert.fail('no guessed selection'); return null },
    focusBrowserTabViewport: () => { assert.fail('no guessed focus'); return false },
  }), /requires the native active tab identity API/)
})

test('Space focus uses singular native identity and holder, not the first visible split pane', () => {
  const reads: number[] = [], focused: unknown[] = []
  focusSelectedSpaceTab({
    getActiveBrowserTabId: () => 42,
    getBrowserTab: id => { reads.push(id); return { focused: true, webContentsHandleId: 900 } },
    focusBrowserTabViewport: (...args) => { focused.push(args); return true },
  })
  assert.deepEqual(reads, [42])
  assert.deepEqual(focused, [[900, { preserveWindowActivation: true }]])
})
for (const tab of [null, { focused: false, webContentsHandleId: 900 }, { focused: true }]) {
  test(`missing/stale Space selection cannot fall back to another pane: ${JSON.stringify(tab)}`, () => {
    focusSelectedSpaceTab({
      getActiveBrowserTabId: () => 42, getBrowserTab: () => tab,
      focusBrowserTabViewport: () => { assert.fail('must not focus'); return false },
    })
  })
}
test('empty Space has no focus target', () => {
  focusSelectedSpaceTab({
    getActiveBrowserTabId: () => null,
    getBrowserTab: () => { assert.fail('no tab read'); return null },
    focusBrowserTabViewport: () => { assert.fail('must not focus'); return false },
  })
})

for (const id of [-1, 0, NaN, 1.5, Infinity]) {
  test(`invalid native active identity is rejected: ${id}`, () => {
    assert.throws(() => focusSelectedSpaceTab({
      getActiveBrowserTabId: () => id,
      getBrowserTab: () => { assert.fail('no invalid target read'); return null },
      focusBrowserTabViewport: () => { assert.fail('must not focus'); return false },
    }), /Invalid native active tab identity/)
  })
}
