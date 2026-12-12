import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { nativeTabPinPlan } from '../../src/main/browser-runtime/window-tab-pin'

function model(): BrowserWindowModel {
  return { revision: 7, layoutRevision: 2, ids: [1, 2, 3, 4, 5], activeTabId: 3,
    states: [{ id: 1, pinned: true }, { id: 2, pinned: true }, { id: 3 }, { id: 4 }, { id: 5, groupId: 8 }],
    groups: [{ id: 8, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { id: 'pinned-group', pinned: true } } }) }],
    layout: { slots: [1, 2, 3, 4, 5].map(id => ({ id: String(id), root: { kind: 'leaf', id: String(id), tabId: id } })),
      activeSlotId: '3', focusedCellId: '3' } }
}
const plan = (m: BrowserWindowModel, id: number, pinned: boolean, options?: unknown) => nativeTabPinPlan(m, id, pinned, options, new Set())

test('pin intent produces one native pin/order operation without changing the observed model', () => {
  const m = model(), before = structuredClone(m)
  assert.deepEqual(plan(m, 3, true), { type: 'setPinnedStateAndOrder', wcIds: [3], pinned: true, pinnedWcIds: [1, 2, 3] })
  assert.deepEqual(plan(m, 3, true, { index: 1 }), { type: 'setPinnedStateAndOrder', wcIds: [3], pinned: true, pinnedWcIds: [1, 3, 2] })
  assert.deepEqual(m, before)
})

test('pinning a split expands its native collection once and keeps explicit drag order contiguous', () => {
  const m = model()
  m.layout.slots = [m.layout.slots[0], m.layout.slots[1], { id: 'split', root: { kind: 'split', id: 'split', axis: 'horizontal',
    children: [{ kind: 'leaf', id: '3', tabId: 3 }, { kind: 'leaf', id: '4', tabId: 4 }] } }, m.layout.slots[4]]
  assert.deepEqual(plan(m, 4, true, { order: [2, 4, 1, 3] }), { type: 'setPinnedStateAndOrder', wcIds: [3, 4], pinned: true, pinnedWcIds: [2, 3, 4, 1] })
  assert.throws(() => nativeTabPinPlan(m, 3, true, {}, new Set([4])), /agent-owned/)
})

test('pin ordering preserves every existing split collection and rejects insertion inside a normal split', () => {
  const m = model()
  m.layout.slots = [{ id: 'pinned', root: { kind: 'split', id: 'pinned', axis: 'horizontal', children: [
    { kind: 'leaf', id: '1', tabId: 1 }, { kind: 'leaf', id: '2', tabId: 2 },
  ] } }, ...m.layout.slots.slice(2)]
  assert.deepEqual(plan(m, 3, true, { order: [2, 3, 1] })?.pinnedWcIds, [1, 2, 3])
  m.layout.slots = [m.layout.slots[0], { id: 'normal', root: { kind: 'split', id: 'normal', axis: 'horizontal', children: [
    { kind: 'leaf', id: '3', tabId: 3 }, { kind: 'leaf', id: '4', tabId: 4 },
  ] } }, m.layout.slots[3]]
  assert.throws(() => plan(m, 1, false, { anchorTabId: 4, anchorPosition: 'before' }), /bisects/)
})

test('unpin placement ignores legacy group pins and respects explicit anchors and preserveOrder', () => {
  const m = model()
  assert.deepEqual(plan(m, 1, false), { type: 'setPinnedStateAndOrder', wcIds: [1], pinned: false, pinnedWcIds: [2], targetIndex: 1 })
  assert.equal(plan(m, 1, false, { index: 99 })?.targetIndex, 4)
  assert.equal(plan(m, 1, false, { anchorTabId: 4, anchorPosition: 'before' })?.targetIndex, 2)
  assert.equal(plan(m, 1, false, { anchorTabId: 4, anchorPosition: 'after' })?.targetIndex, 3)
  assert.equal(plan(m, 1, false, { preserveOrder: true })?.targetIndex, undefined)
})

test('already-matching native state is idempotent, while an explicit pinned reorder is retained', () => {
  const m = model()
  assert.equal(plan(m, 1, true), null)
  assert.equal(plan(m, 3, false), null)
  assert.equal(plan(m, 1, true, { order: [1, 2] }), null)
  assert.deepEqual(plan(m, 1, true, { order: [2, 1] })?.pinnedWcIds, [2, 1])
  assert.deepEqual(plan(m, 3, true, { order: [2], index: 0 })?.pinnedWcIds, [3, 2, 1])
})

test('foreign targets, stale anchors, invalid ordering and malformed options cannot produce a pin plan', () => {
  const m = model()
  assert.throws(() => plan(m, 999, true), /target/)
  for (const options of [null, [], { index: -1 }, { index: 1.5 }, { preserveOrder: 1 }, { order: [2, 2] },
    { order: [999] }, { order: [4] }, { anchorTabId: 3, anchorPosition: 'before' }, { anchorPosition: 'before' },
    { anchorTabId: 999, anchorPosition: 'after' }, { nativeRevision: 7 }]) {
    assert.throws(() => plan(m, 3, true, options))
  }
})

test('pin policy rejects protected managed groups, but project collections can detach through native pinning', () => {
  const m = model()
  m.groups[0].metadataJson = JSON.stringify({ radius: { group: { id: 'protected', managed: true } } })
  assert.throws(() => plan(m, 5, true), /Managed/)
  m.groups[0].metadataJson = JSON.stringify({ radius: { group: { id: 'project', managed: true, kind: 'project-chat', projectId: '/project' } } })
  assert.equal(plan(m, 5, true)?.pinned, true)
})
