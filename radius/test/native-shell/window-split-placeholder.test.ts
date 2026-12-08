import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowCommand, BrowserWindowModel } from '@inspector/browser-runtime'
import { captureWindowSplitPlaceholder } from '../../src/main/browser-runtime/window-split-placeholder'

function fixture() {
  let allowed = true
  let model: BrowserWindowModel = { revision: 3, layoutRevision: 2, ids: [1, 2, 3], activeTabId: 2,
    states: [{ id: 1 }, { id: 2, url: 'about:blank', groupId: 7, pinned: false }, { id: 3 }], groups: [],
    layout: { activeSlotId: 'pair', focusedCellId: 'two', slots: [{ id: 'pair', root: {
      kind: 'split', id: 'split', axis: 'horizontal', children: [
        { kind: 'leaf', id: 'one', tabId: 1 }, { kind: 'leaf', id: 'two', tabId: 2 },
      ],
    } }] } }
  const commands: BrowserWindowCommand[] = [], focus: number[] = []
  const cancel = captureWindowSplitPlaceholder({ read: () => model, authorized: () => allowed,
    execute: async command => {
      commands.push(command)
      if (model.activeTabId === 2) model = { ...model, activeTabId: 1 }
      return { closedTabIds: [2], activeTabId: model.activeTabId }
    }, focus: id => { focus.push(id) },
  }, 2, 1)
  return { cancel, commands, focus, model: () => model,
    change: (patch: Partial<BrowserWindowModel>) => { model = { ...model, ...patch } },
    revoke: () => { allowed = false } }
}

test('dismiss closes the captured blank pane once and restores focus only to the native successor', async () => {
  const f = fixture()
  await f.cancel(); await f.cancel()
  assert.deepEqual(f.commands, [{ type: 'close-tabs', tabIds: [2], expectedRevision: 3 }])
  assert.deepEqual(f.focus, [1])
})

test('cancellation after selecting another tab cannot steal focus', async () => {
  const f = fixture(); f.change({ activeTabId: 3, revision: 4 })
  await f.cancel()
  assert.deepEqual(f.commands, [{ type: 'close-tabs', tabIds: [2], expectedRevision: 4 }])
  assert.deepEqual(f.focus, [])
})

for (const patch of [{ url: 'https://example.test' }, { canGoBack: true }, { canGoForward: true },
  { groupId: 8 }, { pinned: true }]) test(`cancellation preserves a reused pane: ${JSON.stringify(patch)}`, async () => {
  const f = fixture()
  f.change({ states: f.model().states.map(tab => tab.id === 2 ? { ...tab, ...patch } : tab) })
  await f.cancel(); assert.deepEqual(f.commands, [])
})

for (const change of ['moved', 'replaced', 'closed', 'anchor-closed', 'revoked']) test(`cancellation preserves changed ownership: ${change}`, async () => {
  const f = fixture(), model = f.model()
  if (change === 'revoked') f.revoke()
  else if (change === 'closed') f.change({ states: model.states.filter(tab => tab.id !== 2) })
  else if (change === 'moved') f.change({ layout: { ...model.layout, slots: [{ id: 'elsewhere', root: model.layout.slots[0].root }] } })
  else f.change({ layout: { ...model.layout, slots: [{ id: 'pair', root: { kind: 'split', id: 'split', axis: 'horizontal', children: [
    { kind: 'leaf', id: 'one', tabId: change === 'anchor-closed' ? 3 : 1 },
    { kind: 'leaf', id: 'replacement', tabId: 2 },
  ] } }] } })
  await f.cancel(); assert.deepEqual(f.commands, [])
})
