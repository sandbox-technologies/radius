import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { nativeGroupMovePlan } from '../../src/main/browser-runtime/window-group-moves'
import { WindowTabMoveService } from '../../src/main/browser-runtime/window-tab-moves'
import { nativeProductGroups } from '../../src/shared/tabs/native-product-groups'
import { nativeTabMoveStructure } from '../../src/main/browser-runtime/tab-move-fence'

const metadata = (id: string, extra: object = {}) => JSON.stringify({ opaque: 'keep', radius: { group: { id, ...extra } } })
function model(): BrowserWindowModel {
  return { revision: 4, layoutRevision: 2, ids: [1, 2, 3, 4, 5], activeTabId: 2,
    states: [{ id: 1, pinned: true }, { id: 2, groupId: 7 }, { id: 3, groupId: 7 }, { id: 4 }, { id: 5, groupId: 10 }],
    groups: [{ id: 7, index: 1, collapsed: false, metadataJson: metadata('a') },
      { id: 8, index: 3, collapsed: false, metadataJson: metadata('empty-a') },
      { id: 9, index: 3, collapsed: false, metadataJson: metadata('empty-b') },
      { id: 10, index: 4, collapsed: false, metadataJson: metadata('b') }],
    layout: { activeSlotId: '2', focusedCellId: '2', slots: [1, 2, 3, 4, 5].map(id => ({
      id: String(id), root: { kind: 'leaf', id: String(id), tabId: id } })) } }
}
const plan = (source = model(), patch: object = {}, excluded = new Set<number>()) => nativeGroupMovePlan(source, {
  groupId: 'a', index: 3, expectedRevision: 4, options: { pinned: false, normalGroupOrderIndex: 3 }, ...patch,
}, excluded)
const moves = (operations: Record<string, unknown>[]) => operations.filter(op => op.type === 'moveTabGroup')

test('group drops tolerate property-only native publications but not changed section policy', () => {
  const before = model(), expectedStructure = nativeTabMoveStructure(before), after = structuredClone(before)
  after.revision++
  Object.assign(after.states[0], { frozen: true })
  assert.deepEqual(plan(after, { expectedStructure }), plan(before))
  after.groups[1].metadataJson = metadata('empty-a', { pinned: true })
  assert.throws(() => plan(after, { expectedStructure }), /stale/)
})

test('group movement preserves native block ownership and shifts empty folder boundaries atomically', () => {
  const source = model(), before = structuredClone(source), operations = plan(source)
  assert.deepEqual(moves(operations), [
    { type: 'moveTabGroup', groupId: 7, toIndex: 3 },
    { type: 'moveTabGroup', groupId: 8, toIndex: 1 },
    { type: 'moveTabGroup', groupId: 9, toIndex: 1 },
  ])
  assert(operations.every(op => !('layoutJson' in op) && !('wcIds' in op)))
  assert.deepEqual(source, before)
  assert.deepEqual(moves(plan(source, { groupId: 'b', index: 3, options: { normalGroupOrderIndex: 1 } })), [
    { type: 'moveTabGroup', groupId: 10, toIndex: 3 },
    { type: 'moveTabGroup', groupId: 8, toIndex: 4 },
    { type: 'moveTabGroup', groupId: 9, toIndex: 4 },
  ])
})

test('zero-tab groups have durable ordered metadata and need no invented tab anchor', () => {
  const source = model()
  source.ids = []; source.states = []; source.layout = { slots: [], activeSlotId: null, focusedCellId: null }
  source.activeTabId = null; source.groups = source.groups.slice(1, 3).map((group, index) => ({ ...group, index }))
  const operations = plan(source, { groupId: 'empty-b', index: 0, options: { normalGroupOrderIndex: 0 } })
  assert(operations.every(op => !('anchorWcId' in op)))
  const after = structuredClone(source)
  for (const op of operations) {
    const group = after.groups.find(group => group.id === op.groupId)!
    if (op.type === 'moveTabGroup') group.index = Number(op.toIndex)
    else group.metadataJson = JSON.stringify(op.metadata)
  }
  assert.deepEqual(nativeProductGroups(after).map(group => group.id), ['empty-b', 'empty-a'])
  assert(after.groups.every(group => JSON.parse(group.metadataJson!).opaque === 'keep'))
  assert.deepEqual(nativeProductGroups(JSON.parse(JSON.stringify(after))).map(group => group.id), ['empty-b', 'empty-a'])
})

test('pinned section ordering is Radius policy but does not individually pin grouped native tabs', () => {
  const operations = plan(model(), { index: 0, options: { pinned: true, pinnedGroupIndex: 0 } })
  assert.deepEqual(moves(operations)[0], { type: 'moveTabGroup', groupId: 7, toIndex: 1 })
  assert(!operations.some(op => op.type === 'setPinnedStateAndOrder'))
  const value = operations.find(op => op.type === 'updateTabGroup' && op.groupId === 7)!.metadata as Record<string, unknown>
  assert.deepEqual(value.electronPersistentTabGroupPlacement, { sectionRank: 1, sectionOrder: 0 })
})

test('stale, forged, protected, inconsistent and collection-bisecting group drops are rejected before mutation', () => {
  for (const patch of [{ expectedRevision: 3 }, { groupId: 'foreign' }, { index: -1 }, { options: null },
    { options: { pinned: 'yes' } }, { options: { normalGroupOrderIndex: 99 } }, { layout: {} },
    { index: 2, options: { normalGroupOrderIndex: 3 } },
    { groupId: 'b', index: 2, options: { normalGroupOrderIndex: 0 } },
    { index: 0, options: { pinned: false } }, { options: { pinned: false, pinnedGroupIndex: 0 } }]) {
    assert.throws(() => plan(model(), patch), JSON.stringify(patch))
  }
  assert.throws(() => plan(model(), {}, new Set([3])), /protected/)
  for (const annotation of [{ managed: true }, { kind: 'agent' }]) {
    const source = model(); source.groups[0].metadataJson = metadata('a', annotation)
    assert.throws(() => plan(source), /protected/)
  }
  const split = model(); split.layout.slots = [{ id: 'split', root: { kind: 'split', id: 'split', axis: 'horizontal',
    children: [{ kind: 'leaf', id: '2', tabId: 2 }, { kind: 'leaf', id: '4', tabId: 4 }] } }]
  assert.throws(() => plan(split), /split/)
})

test('legacy pinned group metadata does not block reordering folders in the single Tabs list', () => {
  const legacy = model()
  legacy.groups[0].metadataJson = JSON.stringify({
    opaque: 'keep',
    electronPersistentTabGroupPlacement: { sectionRank: 0, sectionOrder: 0 },
    radius: { group: { id: 'a', pinned: true, kind: 'project-chat', projectId: 'project:%2Fa', workspaceKind: 'project', managed: true } },
  })
  legacy.groups[3].metadataJson = JSON.stringify({
    opaque: 'keep',
    electronPersistentTabGroupPlacement: { sectionRank: 1, sectionOrder: 0 },
    radius: { group: { id: 'b', pinned: true } },
  })
  assert.deepEqual(nativeProductGroups(legacy).map(g => g.pinned), [false, false, false, false])
  // Move group 'b' above legacy-pinned group 'a' (right after pinned tab tile 1).
  const operations = nativeGroupMovePlan(legacy, {
    groupId: 'b', index: 1, expectedRevision: 4, options: { pinned: false, normalGroupOrderIndex: 0 },
  }, new Set())
  assert.deepEqual(moves(operations).find(op => op.groupId === 10), { type: 'moveTabGroup', groupId: 10, toIndex: 1 })
  const updatedA = operations.find(op => op.type === 'updateTabGroup' && op.groupId === 7)?.metadata as Record<string, unknown> | undefined
  const updatedB = operations.find(op => op.type === 'updateTabGroup' && op.groupId === 10)?.metadata as Record<string, unknown> | undefined
  assert.equal((updatedA?.radius as { group?: { pinned?: boolean } } | undefined)?.group?.pinned, false)
  assert.equal(updatedA?.electronPersistentTabGroupPlacement, undefined)
  assert.equal((updatedB?.radius as { group?: { pinned?: boolean } } | undefined)?.group?.pinned, false)
  assert.equal(updatedB?.electronPersistentTabGroupPlacement, undefined)
})

test('main group capability commits one fenced transaction and never replays rejection', async () => {
  let count = 0
  const service = new WindowTabMoveService({ read: model, authorize: () => true, excludedTabIds: () => new Set(),
    transaction: request => { count++; assert.equal(request.expectedRevision, 4); return { success: false, error: 'rejected', revision: 4, layoutRevision: 2 } } })
  await assert.rejects(service.execute('move-group', { groupId: 'a', index: 3, expectedRevision: 4 }), /rejected/)
  assert.equal(count, 1)
})
