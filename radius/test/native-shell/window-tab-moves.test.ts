import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { nativeTabMovePlan, WindowTabMoveService } from '../../src/main/browser-runtime/window-tab-moves'
import { nativeTabMoveStructure } from '../../src/main/browser-runtime/tab-move-fence'

function model(): BrowserWindowModel {
  return { revision: 4, layoutRevision: 2, ids: [1, 2, 3, 4, 5], activeTabId: 3,
    states: [{ id: 1, pinned: true }, { id: 2, groupId: 7 }, { id: 3, groupId: 7 }, { id: 4 }, { id: 5 }],
    groups: [{ id: 7, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { id: 'group' } } }) }],
    layout: { slots: [{ id: 'one', root: { kind: 'leaf', id: 'one', tabId: 1 } },
      { id: 'pair', root: { kind: 'split', id: 'split', axis: 'horizontal', children: [
        { kind: 'leaf', id: 'two', tabId: 2 }, { kind: 'leaf', id: 'three', tabId: 3 }] } },
      { id: 'four', root: { kind: 'leaf', id: 'four', tabId: 4 } },
      { id: 'five', root: { kind: 'leaf', id: 'five', tabId: 5 } }], activeSlotId: 'pair', focusedCellId: 'three' } }
}
const request = { tabIds: [3], index: 4, targetGroup: null, expectedRevision: 4, anchorTabId: 5, anchorPosition: 'after' } as const
const plan = (patch: Record<string, unknown> = {}, source = model(), excluded = new Set<number>()) => nativeTabMovePlan(source, { ...request, ...patch }, excluded)

test('a main-captured structural fence permits property-only publications but never structural or policy changes', () => {
  const before = model(), expectedStructure = nativeTabMoveStructure(before), after = structuredClone(before)
  after.revision++
  Object.assign(after.states[0], { frozen: true, title: 'Background title', loading: true, muted: true })
  assert.deepEqual(plan({ expectedStructure }, after), plan({}, before))
  for (const change of [
    (m: BrowserWindowModel) => { m.ids.reverse() },
    (m: BrowserWindowModel) => { m.states[0].pinned = false },
    (m: BrowserWindowModel) => { m.states[1].groupId = -1 },
    (m: BrowserWindowModel) => { m.groups[0].metadataJson = JSON.stringify({ radius: { group: { managed: true } } }) },
    (m: BrowserWindowModel) => { m.groups[0].index = 4 },
    (m: BrowserWindowModel) => { m.groups[0].collapsed = true },
    (m: BrowserWindowModel) => { m.layoutRevision++ },
    (m: BrowserWindowModel) => { m.activeTabId = 4 },
    (m: BrowserWindowModel) => { m.layout.focusedCellId = 'other' },
  ]) {
    const changed = structuredClone(after); change(changed)
    assert.throws(() => plan({ expectedStructure }, changed), /stale/)
  }
  assert.throws(() => plan({ expectedStructure: 'invalid' }, before))
  assert.throws(() => plan({ expectedStructure, expectedRevision: 100 }, before))
  assert.throws(() => plan({ expectedStructure }, after, new Set([2])), /agent-owned/)
  assert.throws(() => plan({}, after), /stale/, 'legacy callers retain their strict revision fence')
})

test('a normal drop expands its entire native collection and never supplies replacement layout or activation', () => {
  const source = model(), before = structuredClone(source)
  assert.deepEqual(plan({}, source), [{ type: 'ungroupTabs', wcIds: [2, 3] }, { type: 'moveTabs', wcIds: [2, 3], toIndex: 3 }])
  assert.deepEqual(source, before)
  assert.deepEqual(plan({ tabIds: [5], anchorTabId: 3, anchorPosition: 'before' }), [{ type: 'moveTabs', wcIds: [5], toIndex: 1 }], 'anchor denotes the whole split')
})

test('group drops join once, including an empty preserved group, and unpin in the same transaction', () => {
  assert.deepEqual(plan({ tabIds: [1], targetGroup: { groupId: 'group', tabIndex: 0 } }), [
    { type: 'setPinnedStateAndOrder', wcIds: [1], pinned: false, pinnedWcIds: [] },
    { type: 'moveTabs', wcIds: [1], hasGroupId: true, groupId: 7, toIndex: 0 },
  ])
  const empty = model(); empty.states = empty.states.map(tab => ({ ...tab, groupId: undefined }))
  assert.deepEqual(plan({ tabIds: [4], targetGroup: { groupId: 'group' } }, empty), [{ type: 'groupTabs', wcIds: [4], groupId: 7 }])
  assert.deepEqual(plan({ targetGroup: { groupId: 'native-7' } }), [], 'a whole-group self drop cannot submit an empty-destination JOIN')
})

test('the first regular tab can drop after the remaining pins without an existing regular anchor', () => {
  const source = model()
  source.groups = []
  source.states = source.states.map(({ id }) => ({ id, pinned: true }))
  assert.deepEqual(plan({ tabIds: [1], anchorTabId: 1, targetPinned: false, index: 4 }, source), [
    { type: 'setPinnedStateAndOrder', wcIds: [1], pinned: false, pinnedWcIds: [2, 3, 4, 5] },
    { type: 'moveTabs', wcIds: [1], toIndex: 4 },
  ])
  assert.deepEqual(plan({ tabIds: [2, 3], anchorTabId: 2, targetPinned: false, index: 3 }, source), [
    { type: 'setPinnedStateAndOrder', wcIds: [2, 3], pinned: false, pinnedWcIds: [1, 4, 5] },
    { type: 'moveTabs', wcIds: [2, 3], toIndex: 3 },
  ])
})

test('pin tile placement keeps every existing and moved native split together', () => {
  const source = model(); source.states = source.states.map(tab => ({ ...tab, pinned: tab.id < 4, groupId: undefined }))
  assert.deepEqual(plan({ tabIds: [5], targetPinned: true, targetPinnedIndex: 1 }, source), [
    { type: 'setPinnedStateAndOrder', wcIds: [5], pinned: true, pinnedWcIds: [1, 5, 2, 3] },
  ])
  assert.deepEqual(plan({ targetPinned: true, targetPinnedIndex: 0 }), [
    { type: 'setPinnedStateAndOrder', wcIds: [2, 3], pinned: true, pinnedWcIds: [2, 3, 1] },
  ])
  assert.deepEqual(plan({ tabIds: [1], targetPinned: false, anchorTabId: 5 }), [
    { type: 'setPinnedStateAndOrder', wcIds: [1], pinned: false, pinnedWcIds: [] },
    { type: 'moveTabs', wcIds: [1], toIndex: 4 },
  ])
})

test('invalid/stale/agent-owned/bisecting requests cannot produce a native plan', () => {
  for (const patch of [{ expectedRevision: 3 }, { expectedRevision: undefined }, { tabIds: [9] }, { tabIds: [2, 2] },
    { tabIds: [] }, { index: -1 }, { anchorTabId: 9 }, { anchorPosition: 'inside' }, { targetPinned: 'true' },
    { targetPinned: true, targetPinnedIndex: 7 }, { targetGroup: undefined }, { targetGroup: { groupId: 'missing' } },
    { targetGroup: { groupId: 'group', tabIndex: -1 } }, { targetGroup: { groupId: 'group' }, targetPinned: true },
    { tabIds: [5], targetGroup: { groupId: 'group', tabIndex: 1 } },
    { tabIds: [5], index: 2, anchorTabId: null }, { tabIds: [5], index: 0, anchorTabId: null }, { layout: {} }]) {
    assert.throws(() => plan(patch), JSON.stringify(patch))
  }
  assert.throws(() => plan({}, model(), new Set([2])), /agent-owned/)
  const source = model(); source.groups[0].metadataJson = JSON.stringify({ radius: { group: { id: 'group', managed: true } } })
  assert.throws(() => plan({}, source), /Managed/)
  assert.throws(() => plan({ tabIds: [4], targetGroup: { groupId: 'group' } }, source), /protected/)
})

test('main commits exactly once, validates its compact receipt and preserves native rejection without retry', async () => {
  const source = model(), calls: unknown[] = []
  let authorized = true, accept = true
  const service = new WindowTabMoveService({ read: () => source, authorize: () => authorized, excludedTabIds: () => new Set(),
    transaction: plan => { calls.push(plan); return { success: accept, error: 'native rejected', revision: 5, layoutRevision: 3 } } })
  assert.deepEqual(await service.execute('move', request), { acceptedRevision: 5, acceptedLayoutRevision: 3 })
  assert.equal(calls.length, 1)
  accept = false
  await assert.rejects(service.execute('move', request), /native rejected/)
  assert.equal(calls.length, 2)
  authorized = false
  await assert.rejects(service.execute('move', request), /authorized/)
  assert.equal(calls.length, 2)
})

test('a structural match commits once against the current native revision, not a replayed captured revision', async () => {
  const source = model(), expectedStructure = nativeTabMoveStructure(source), calls: unknown[] = []
  source.revision = 5
  const service = new WindowTabMoveService({ read: () => source, authorize: () => true, excludedTabIds: () => new Set(),
    transaction: plan => { calls.push(plan); return { success: true, error: '', revision: 6, layoutRevision: 3 } } })
  assert.deepEqual(await service.execute('move', { ...request, expectedStructure }), { acceptedRevision: 6, acceptedLayoutRevision: 3 })
  assert.deepEqual(calls, [{ expectedRevision: 5, operations: plan() }])
})
