import assert from 'node:assert/strict'
import test from 'node:test'
import { WindowGroupService, type WindowGroupPort } from '../../src/main/browser-runtime/window-groups'
import type { BrowserWindowModel } from '@inspector/browser-runtime'

function fixture(overrides: Partial<WindowGroupPort> = {}) {
  let allowed = true
  let model: BrowserWindowModel = { revision: 3, layoutRevision: 2, ids: [1, 2, 3], activeTabId: 1,
    states: [{ id: 1 }, { id: 2, groupId: 7 }, { id: 3, groupId: 7 }],
    groups: [{ id: 7, title: 'Old', collapsed: false, metadataJson: JSON.stringify({ opaque: { retained: 42 }, radius: { group: { id: 'group', pinned: false } } }) }],
    layout: { slots: [{ id: 'first', root: { kind: 'leaf', id: 'one', tabId: 1 } },
      { id: 'pair', root: { kind: 'split', id: 'split', axis: 'horizontal', children: [{ kind: 'leaf', id: 'two', tabId: 2 }, { kind: 'leaf', id: 'three', tabId: 3 }] } }],
    activeSlotId: 'first', focusedCellId: 'one' } }
  const plans: Parameters<WindowGroupPort['transaction']>[0][] = [], updates: unknown[] = [], removed: number[] = []
  const service = new WindowGroupService({ read: () => model, authorize: () => () => allowed,
    excludedTabIds: () => new Set(),
    transaction: plan => { plans.push(plan); return { success: true, error: '', groupIds: { created: 8 } } },
    closeGroup: async () => { throw Error('unexpected group close') },
    ungroup: id => { removed.push(id); return true },
    renameWorktree: async () => { throw Error('unexpected worktree action') },
    ...overrides,
  })
  return { service, plans, updates, removed,
    change: (patch: Partial<BrowserWindowModel>) => { model = { ...model, ...patch } },
    revoke: () => { allowed = false },
  }
}

test('main group creation submits one native transaction for the complete split collection', async () => {
  const f = fixture()
  await f.service.execute('create', { tabId: 2, expectedRevision: 3 })
  assert.equal(f.plans.length, 1)
  assert.equal(f.plans[0].expectedRevision, 3)
  assert.deepEqual(f.plans[0].operations[0].wcIds, [2, 3])
  assert.equal(f.plans[0].operations[0].type, 'groupTabs')
})

test('ordinary creation owns default names, collapsed state and pinned section placement', async () => {
  const f = fixture()
  f.change({ groups: [{ id: 7, title: 'Folder', collapsed: false, metadataJson: JSON.stringify({
    opaque: 42, radius: { group: { id: 'folder', kind: 'project-chat', projectId: 'project:x', pinned: true } },
  }) }] })
  await f.service.execute('create', { tabId: 1, pinned: true, collapsed: true, pinnedGroupIndex: 0, expectedRevision: 3 })
  assert.equal(f.plans.length, 1)
  const operations = f.plans[0].operations
  assert.equal(operations[0].type, 'updateTabGroup')
  assert.deepEqual(operations.at(-1), {
    type: 'groupTabs', wcIds: [1], title: 'Group 2', collapsed: true, ref: 'created', toIndex: 2,
    metadata: operations.at(-1)?.metadata,
  })
  const metadata = operations.at(-1)?.metadata as { electronPersistentTabGroupPlacement: unknown; radius: { group: { pinned: boolean } } }
  assert.deepEqual(metadata.electronPersistentTabGroupPlacement, { sectionRank: 1, sectionOrder: 0 })
  assert.equal(metadata.radius.group.pinned, true)
  assert.equal((operations[0].metadata as { opaque: number }).opaque, 42)
  await assert.rejects(f.service.execute('create', { tabId: 1, pinned: true, pinnedGroupIndex: 0 }), /stale/)
  await assert.rejects(f.service.execute('create', { tabId: 1, collapsed: 'yes' }), /placement/)
  assert.equal(f.plans.length, 1)
})

test('agent-labelled source collections and disposed group services cannot create groups', async () => {
  const f = fixture()
  f.change({ groups: [{ id: 7, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { kind: 'agent' } } }) }] })
  await assert.rejects(f.service.execute('create', { tabId: 2 }), /managed/)
  assert.equal(f.plans.length, 0)
  f.service.dispose()
  await assert.rejects(f.service.execute('create', { tabId: 1 }), /authorized/)
})

test('explicitly named group creation and rename resolve current native state without an implicit publication fence', async () => {
  const f = fixture()
  await f.service.execute('create', { tabId: 2, name: '  CLI group  ' })
  assert.equal(f.plans.length, 1)
  assert.deepEqual(f.plans[0].operations[0].wcIds, [2, 3])
  assert.equal(f.plans[0].operations[0].title, 'CLI group')
  assert.equal((f.plans[0].operations[0].metadata as { radius: { group: { name: string } } }).radius.group.name, 'CLI group')
  await f.service.execute('rename', { groupId: 'group', name: 'Renamed' })
  assert.equal(f.plans.length, 2)
  for (const name of ['', '  ', false, null, 'a'.repeat(1025)]) {
    await assert.rejects(f.service.execute('create', { tabId: 1, name }), /Invalid group name/)
  }
  await assert.rejects(f.service.execute('create', { tabId: 1, name: 'Name', expectedRevision: 2 }), /stale/)
  await assert.rejects(f.service.execute('rename', { groupId: 'group', name: 'Name', expectedRevision: 2 }), /stale/)
  assert.equal(f.plans.length, 2)
})

test('semantic membership resolves a complete native collection and commits once', async () => {
  const f = fixture()
  f.change({ groups: [
    { id: 7, title: 'Old', collapsed: false, metadataJson: JSON.stringify({ radius: { group: { id: 'group' } } }) },
    { id: 8, title: 'Target', collapsed: false, metadataJson: JSON.stringify({ radius: { group: { id: 'target' } } }) },
  ], states: [{ id: 1, groupId: 8 }, { id: 2, groupId: 7 }, { id: 3, groupId: 7 }] })
  assert.deepEqual(await f.service.execute('join', { tabId: 2, groupId: 'native-8' }),
    { tabId: 2, groupId: 'target', accepted: true, clearedEditingGroupId: 'group' })
  assert.deepEqual(f.plans, [{ expectedRevision: 3, operations: [
    { type: 'moveTabs', wcIds: [2, 3], hasGroupId: true, groupId: 8, toIndex: 1 },
  ] }])
})

test('joining a pinned tab and pinning its destination group is one atomic policy transaction', async () => {
  const f = fixture()
  f.change({ states: [{ id: 1, pinned: true }, { id: 2, groupId: 7 }, { id: 3, groupId: 7 }] })
  await f.service.execute('join', { tabId: 1, groupId: 'group', pinned: true })
  assert.equal(f.plans.length, 1)
  assert.deepEqual(f.plans[0].operations.map(operation => operation.type),
    ['updateTabGroup', 'setPinnedStateAndOrder', 'moveTabs', 'moveTabGroup'])
  assert.deepEqual(f.plans[0].operations[1], { type: 'setPinnedStateAndOrder', wcIds: [1], pinned: false, pinnedWcIds: [] })
  assert.deepEqual(f.plans[0].operations[3], { type: 'moveTabGroup', groupId: 7, toIndex: 0 })
  assert.equal(f.plans[0].operations[0].anchorWcId, 1)
  const metadata = f.plans[0].operations[0].metadata as { opaque: unknown; radius: { group: { pinned: boolean } } }
  assert.deepEqual(metadata.opaque, { retained: 42 }); assert.equal(metadata.radius.group.pinned, true)
})

test('membership into an empty native folder and an existing own collection need no local reconstruction', async () => {
  const f = fixture()
  assert.deepEqual(await f.service.execute('join', { tabId: 2, groupId: 'group' }),
    { tabId: 2, groupId: 'group', accepted: true, clearedEditingGroupId: null })
  assert.equal(f.plans.length, 0)
  f.change({ states: [{ id: 1 }, { id: 2 }, { id: 3 }] })
  await f.service.execute('join', { tabId: 2, groupId: 'group' })
  assert.deepEqual(f.plans[0].operations, [{ type: 'groupTabs', wcIds: [2, 3], groupId: 7 }])
})

test('membership placement rejects stale, malformed, protected and split-bisecting requests before any mutation', async () => {
  const f = fixture()
  for (const request of [
    { tabIndex: 0 }, { tabIndex: 0, expectedRevision: 2 }, { tabIndex: -1, expectedRevision: 3 },
    { tabIndex: 1, expectedRevision: 3 }, { pinned: 'true' }, { groupId: 'missing' }, { tabId: 99 }, { tabIds: [1] },
  ]) await assert.rejects(f.service.execute('join', { tabId: 1, groupId: 'group', ...request }))
  assert.deepEqual(f.plans, [])
  const protectedGroup = fixture({ excludedTabIds: () => new Set([3]) })
  await assert.rejects(protectedGroup.service.execute('join', { tabId: 1, groupId: 'group' }), /protected/)
  assert.deepEqual(protectedGroup.plans, [])
  f.revoke()
  await assert.rejects(f.service.execute('join', { tabId: 1, groupId: 'group' }), /authorized/)
})

test('failed membership reports rejection without replaying or emitting an accepted receipt', async () => {
  let count = 0
  const f = fixture({ transaction: () => { count++; return { success: false, error: 'native reject' } } })
  await assert.rejects(f.service.execute('join', { tabId: 1, groupId: 'group', pinned: true }), /native reject/)
  assert.equal(count, 1)
})

test('agent-labelled groups cannot be joined or drained even before ownership is attached', async () => {
  for (const tabId of [1, 2]) {
    const f = fixture()
    f.change({ groups: [
      { id: 7, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { id: 'group', kind: 'agent' } } }) },
      { id: 8, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { id: 'empty' } } }) },
    ] })
    await assert.rejects(f.service.execute('join', { tabId, groupId: tabId === 1 ? 'group' : 'empty' }), /Agent groups/)
    assert.deepEqual(f.plans, [])
  }
})

test('section annotations precede membership that can remove a source group identity', async () => {
  const f = fixture()
  f.change({ states: [{ id: 1, groupId: 8 }, { id: 2, groupId: 7 }, { id: 3, groupId: 7 }], groups: [
    { id: 7, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { id: 'source', pinned: true } } }) },
    { id: 8, collapsed: false, metadataJson: JSON.stringify({ radius: { group: { id: 'destination' } } }) },
  ] })
  await f.service.execute('join', { tabId: 2, groupId: 'destination', pinned: true })
  const operations = f.plans[0].operations
  assert.deepEqual(operations.map(op => op.type), ['updateTabGroup', 'updateTabGroup', 'moveTabs', 'moveTabGroup'])
  assert.equal(operations[0].groupId, 7)
  assert.deepEqual(operations[3], { type: 'moveTabGroup', groupId: 8, toIndex: 0 })
})

test('main pin capability fences one complete collection plan and never changes the model itself', async () => {
  const f = fixture()
  assert.deepEqual(await f.service.execute('pin-tab', { tabId: 2, pinned: true, expectedRevision: 3 }), { tabId: 2, accepted: true })
  assert.deepEqual(f.plans, [{ expectedRevision: 3, operations: [
    { type: 'setPinnedStateAndOrder', wcIds: [2, 3], pinned: true, pinnedWcIds: [2, 3] },
  ] }])
  await assert.rejects(f.service.execute('pin-tab', { tabId: 2, pinned: true, expectedRevision: 2 }), /stale/)
  assert.equal(f.plans.length, 1)
})

test('semantic pin and ungroup resolve current native state; a captured full-order gesture still requires its fence', async () => {
  const f = fixture()
  f.change({ revision: 8 })
  await f.service.execute('pin-tab', { tabId: 2, pinned: true, options: { index: 0 } })
  await f.service.execute('ungroup-tab', { tabId: 2 })
  assert.deepEqual(f.plans.map(plan => plan.expectedRevision), [8, 8])
  for (const expectedRevision of [undefined, 3]) {
    await assert.rejects(f.service.execute('pin-tab', { tabId: 2, pinned: true, options: { order: [2, 3] }, expectedRevision }), /stale/)
  }
  assert.equal(f.plans.length, 2)
})

test('a pin-band drop into an existing group commits unpin and native join atomically', async () => {
  const f = fixture()
  f.change({ states: [{ id: 1, pinned: true }, { id: 2, groupId: 7 }, { id: 3, groupId: 7 }] })
  await f.service.execute('pin-tab', { tabId: 1, pinned: false, options: { targetGroup: { groupId: 'group', tabIndex: 0 } } })
  assert.deepEqual(f.plans, [{ expectedRevision: 3, operations: [
    { type: 'setPinnedStateAndOrder', wcIds: [1], pinned: false, pinnedWcIds: [] },
    { type: 'moveTabs', wcIds: [1], hasGroupId: true, groupId: 7, toIndex: 0 },
  ] }])
})

test('empty preserved groups accept a pin drop without creating a second group or reconstructing layout', async () => {
  const f = fixture()
  f.change({ states: [{ id: 1, pinned: true }, { id: 2 }, { id: 3 }] })
  await f.service.execute('pin-tab', { tabId: 1, pinned: false, options: { targetGroup: { groupId: 'native-7' } } })
  assert.deepEqual(f.plans[0].operations[1], { type: 'groupTabs', wcIds: [1], groupId: 7 })
  assert.equal(f.plans.length, 1)
})

test('dropping a collection back into its own one-collection group is an idempotent native observation', async () => {
  const f = fixture()
  await f.service.execute('pin-tab', { tabId: 2, pinned: false, options: { targetGroup: { groupId: 'group', tabIndex: 0 } } })
  assert.deepEqual(f.plans, [], 'never issue a redundant one-collection JOIN')
})

test('invalid or protected pin-drop destinations reject before even the unpin can commit', async () => {
  const f = fixture({ excludedTabIds: () => new Set([3]) })
  f.change({ states: [{ id: 1, pinned: true }, { id: 2, groupId: 7 }, { id: 3, groupId: 7 }] })
  for (const targetGroup of [{ groupId: 'missing' }, { groupId: 'group' }, { groupId: 'group', tabIndex: -1 }]) {
    await assert.rejects(f.service.execute('pin-tab', { tabId: 1, pinned: false, options: { targetGroup } }))
  }
  assert.deepEqual(f.plans, [])
  const split = fixture()
  split.change({ states: [{ id: 1, pinned: true }, { id: 2, groupId: 7 }, { id: 3, groupId: 7 }] })
  await assert.rejects(split.service.execute('pin-tab', { tabId: 1, pinned: false, options: { targetGroup: { groupId: 'group', tabIndex: 1 } } }), /bisects/)
  assert.deepEqual(split.plans, [])
})

test('rename preserves opaque metadata and uses the native group identity', async () => {
  const f = fixture()
  await f.service.execute('rename', { groupId: 'group', name: ' New ', expectedRevision: 3 })
  assert.deepEqual(f.plans, [{ expectedRevision: 3, operations: [{ type: 'updateTabGroup', anchorWcId: 1,
    groupId: 7, title: 'New', metadata: { opaque: { retained: 42 }, radius: { group: { id: 'group', pinned: false, name: 'New' } } } }] }])
})

test('pinning a group commits section annotations and native order together', async () => {
  const f = fixture()
  await f.service.execute('set-pinned', { groupId: 'native-7', pinned: true, expectedRevision: 3 })
  assert.equal(f.plans.length, 1)
  assert.deepEqual(f.plans[0].operations.map(op => op.type), ['updateTabGroup', 'moveTabGroup'])
  assert.deepEqual(f.plans[0].operations[1], { type: 'moveTabGroup', anchorWcId: 2, groupId: 7, toIndex: 0 })
  assert.deepEqual(f.updates, [])
})

test('ungrouping deletes the native group without closing its tabs', async () => {
  const f = fixture()
  await f.service.execute('ungroup', { groupId: 'group', expectedRevision: 3 })
  assert.deepEqual(f.removed, [7]); assert.deepEqual(f.plans, [])
})

test('ungrouping one pane removes its complete native split collection in one transaction', async () => {
  const f = fixture()
  assert.deepEqual(await f.service.execute('ungroup-tab', { tabId: 2, expectedRevision: 3 }), { clearedEditingGroupId: 'group' })
  assert.deepEqual(f.plans, [{ expectedRevision: 3, operations: [{ type: 'ungroupTabs', wcIds: [2, 3] }] }])
  assert.deepEqual(f.removed, [], 'do not delete or reconstruct the group through another operation')
})

test('ungrouping an ordinary tab preserves its remaining group and ungrouped tabs are a native no-op', async () => {
  const f = fixture()
  f.change({ layout: { slots: [1, 2, 3].map(id => ({ id: String(id), root: { kind: 'leaf', id: String(id), tabId: id } })), activeSlotId: '1', focusedCellId: '1' } })
  assert.deepEqual(await f.service.execute('ungroup-tab', { tabId: 2, expectedRevision: 3 }), { clearedEditingGroupId: null })
  assert.deepEqual(f.plans[0].operations, [{ type: 'ungroupTabs', wcIds: [2] }])
  await f.service.execute('ungroup-tab', { tabId: 1, expectedRevision: 3 })
  assert.equal(f.plans.length, 1)
})

test('ungroup-tab rejects foreign, stale, agent-owned and unauthorized collections without mutation', async () => {
  const f = fixture({ excludedTabIds: () => new Set([3]) })
  for (const value of [{ tabId: 999, expectedRevision: 3 }, { tabId: 2, expectedRevision: 2 },
    { tabId: 2, expectedRevision: 3 }, { tabId: 2, expectedRevision: 3, tabIds: [2] }]) {
    await assert.rejects(f.service.execute('ungroup-tab', value))
  }
  f.revoke()
  await assert.rejects(f.service.execute('ungroup-tab', { tabId: 1, expectedRevision: 3 }), /authorized/)
  assert.deepEqual(f.plans, [])
})

test('project membership may detach one native collection without dissolving its managed project group', async () => {
  const f = fixture()
  f.change({ groups: [{ id: 7, title: 'Project', collapsed: false, metadataJson: JSON.stringify({
    radius: { group: { id: 'project', managed: true, kind: 'project-chat', projectId: '/project' } },
  }) }] })
  await f.service.execute('ungroup-tab', { tabId: 2, expectedRevision: 3 })
  assert.deepEqual(f.plans[0].operations, [{ type: 'ungroupTabs', wcIds: [2, 3] }])
  assert.deepEqual(f.removed, [])
})

test('native ungroup rejection never issues a secondary mutation or returns an accepted editing receipt', async () => {
  let attempts = 0
  const f = fixture({ transaction: () => { attempts++; return { success: false, error: 'native rejected' } } })
  await assert.rejects(f.service.execute('ungroup-tab', { tabId: 2, expectedRevision: 3 }), /native rejected/)
  assert.equal(attempts, 1)
  assert.deepEqual(f.removed, [])
})

test('pinning preserved groups in an empty window is still one atomic native transaction', async () => {
  const f = fixture()
  f.change({ ids: [], states: [], activeTabId: null, layout: { slots: [], activeSlotId: null, focusedCellId: null },
    groups: [7, 8].map(id => ({ id, title: 'Empty', collapsed: false, metadataJson: JSON.stringify({
      radius: { group: { id: id === 7 ? 'group' : 'peer', pinned: id === 8 } },
    }) })) })
  await f.service.execute('set-pinned', { groupId: 'group', pinned: true, expectedRevision: 3 })
  assert.equal(f.plans.length, 1)
  assert.equal(f.plans[0].operations.length, 2)
  assert.ok(f.plans[0].operations.every(op => op.type === 'updateTabGroup' && op.anchorWcId === undefined))
})

test('managed groups reject all metadata edits and ungroup commands', async () => {
  const f = fixture()
  f.change({ groups: [{ id: 7, title: 'Managed', collapsed: false,
    metadataJson: JSON.stringify({ radius: { group: { id: 'group', managed: true } } }) }] })
  for (const [command, value] of [['rename', { name: 'No' }], ['set-pinned', { pinned: true }], ['ungroup', {}]] as const) {
    await assert.rejects(f.service.execute(command, { groupId: 'group', expectedRevision: 3, ...value }), /Managed/)
  }
  await assert.rejects(f.service.execute('create', { tabId: 2, expectedRevision: 3 }), /managed groups/)
  assert.deepEqual(f.plans, [])
  assert.deepEqual(f.removed, [])
})

test('worktree rename publishes its group and matching tab annotations in one native commit', async () => {
  const workspace = { id: 'workspace', kind: 'worktree' as const, rootPath: '/project/worktree',
    label: 'Renamed', createdAt: 1, updatedAt: 2, lastUsedAt: 1, sourceProjectPath: '/project' }
  const f = fixture({ renameWorktree: async (_group, name, authorized) => {
    assert.equal(name, workspace.label); assert.equal(authorized(), true); return workspace
  } })
  f.change({ groups: [{ id: 7, title: 'Old', collapsed: false, metadataJson: JSON.stringify({
    opaque: 'keep', radius: { group: { id: 'group', kind: 'project-chat', managed: true,
      projectId: workspace.rootPath, workspaceKind: 'worktree' } },
  }) }] })
  assert.deepEqual(await f.service.execute('rename', { groupId: 'group', name: workspace.label, expectedRevision: 3 }),
    { groupId: 'group', worktreeRenamed: true, nativeCommitted: true })
  assert.equal(f.plans.length, 1)
  assert.deepEqual(f.plans[0].operations.map(op => op.type), ['setTabMetadata', 'setTabMetadata', 'updateTabGroup'])
  assert.equal((f.plans[0].operations[2].metadata as { opaque: string }).opaque, 'keep')
})

test('authorization loss during worktree rename reports a partial policy result without native mutation', async () => {
  const f = fixture({ renameWorktree: async () => {
    f.revoke()
    return { id: 'workspace', kind: 'worktree', rootPath: '/project/worktree',
      label: 'Renamed', createdAt: 1, updatedAt: 2, lastUsedAt: 1 }
  } })
  f.change({ groups: [{ id: 7, title: 'Old', collapsed: false, metadataJson: JSON.stringify({
    radius: { group: { id: 'group', kind: 'project-chat', projectId: '/project/worktree', workspaceKind: 'worktree' } },
  }) }] })
  const result = await f.service.execute('rename', { groupId: 'group', name: 'Renamed', expectedRevision: 3 }) as { warning: string; nativeCommitted: boolean }
  assert.equal(result.nativeCommitted, false)
  assert.match(result.warning, /authorization changed/)
  assert.deepEqual(f.plans, [])
})

test('project names are editable without permitting managed collection topology changes', async () => {
  const f = fixture()
  f.change({ groups: [{ id: 7, title: 'Old', collapsed: false, metadataJson: JSON.stringify({
    radius: { group: { id: 'group', managed: true, kind: 'project-chat', projectId: '/project', workspaceKind: 'project' } },
  }) }] })
  await f.service.execute('rename', { groupId: 'group', name: 'Project label', expectedRevision: 3 })
  assert.equal(f.plans[0].operations[0].title, 'Project label')
  for (const [command, extra] of [['ungroup', {}], ['set-pinned', { pinned: true }]] as const) {
    await assert.rejects(f.service.execute(command, { groupId: 'group', expectedRevision: 3, ...extra }), /Managed groups/)
  }
  assert.equal(f.plans.length, 1)
  assert.deepEqual(f.removed, [])
})

test('agent ownership protects every group mutation even when native metadata is not marked managed', async () => {
  const f = fixture({ excludedTabIds: () => new Set([2]) })
  for (const [command, value] of [['create', { tabId: 3 }], ['rename', { groupId: 'group', name: 'No' }],
    ['set-pinned', { groupId: 'group', pinned: true }], ['ungroup', { groupId: 'group' }]] as const) {
    await assert.rejects(f.service.execute(command, { ...value, expectedRevision: 3 }), /Agent-owned/)
  }
  assert.deepEqual(f.plans, [])
  assert.deepEqual(f.removed, [])
})

test('a worktree rename reports a durable partial result when an agent acquires the group during the await', async () => {
  let owned = false
  const f = fixture({ excludedTabIds: () => new Set(owned ? [2] : []), renameWorktree: async () => {
    owned = true
    return { id: 'workspace', kind: 'worktree', rootPath: '/project/worktree', label: 'Renamed', createdAt: 1, updatedAt: 2, lastUsedAt: 1 }
  } })
  f.change({ groups: [{ id: 7, title: 'Old', collapsed: false, metadataJson: JSON.stringify({
    radius: { group: { id: 'group', kind: 'project-chat', managed: true, projectId: '/project/worktree', workspaceKind: 'worktree' } },
  }) }] })
  const result = await f.service.execute('rename', { groupId: 'group', name: 'Renamed', expectedRevision: 3 }) as { warning: string; nativeCommitted: boolean }
  assert.equal(result.nativeCommitted, false)
  assert.match(result.warning, /became agent-owned/)
  assert.deepEqual(f.plans, [])
})

test('stale, malformed, foreign and unauthorized group commands cannot mutate', async () => {
  const f = fixture()
  for (const [command, argument] of [
    ['create', { tabId: 88, expectedRevision: 3 }],
    ['create', { tabId: 1, expectedRevision: 2 }],
    ['rename', { groupId: 'other', name: 'No', expectedRevision: 3 }],
    ['rename', { groupId: 'group', name: '', expectedRevision: 3 }],
    ['set-pinned', { groupId: 'group', pinned: 'yes', expectedRevision: 3 }],
    ['ungroup', { groupId: 'group', expectedRevision: 3, tabIds: [1] }],
  ] as const) await assert.rejects(f.service.execute(command, argument))
  f.revoke()
  await assert.rejects(f.service.execute('create', { tabId: 1, expectedRevision: 3 }), /authorized/)
  assert.deepEqual(f.plans, []); assert.deepEqual(f.updates, []); assert.deepEqual(f.removed, [])
})

for (const empty of [false, true]) test(`clear closes the native group including its tabs (empty=${empty})`, async () => {
  const closed: number[] = []
  const f = fixture({ closeGroup: async id => {
    closed.push(id)
    return { blockedTabIds: [], groupRemoved: true }
  } })
  if (empty) f.change({
    states: [{ id: 1 }, { id: 2 }, { id: 3 }],
    groups: [{ id: 7, collapsed: false, metadataJson: JSON.stringify({
      preserveWhenEmpty: true, radius: { group: { id: 'group', preserveWhenEmpty: true } },
    }) }],
  })
  await assert.rejects(f.service.execute('clear', { groupId: 'group', expectedRevision: 2 }))
  assert.deepEqual(closed, [])
  await f.service.execute('clear', { groupId: 'group', expectedRevision: 3 })
  assert.deepEqual(closed, [7])
  assert.deepEqual(f.plans, [])
})

test('clear rejects blocked or incomplete group removal', async () => {
  for (const blockedTabIds of [[2], []]) {
    const f = fixture({ closeGroup: async () => ({ blockedTabIds, groupRemoved: false }) })
    await assert.rejects(f.service.execute('clear', { groupId: 'group', expectedRevision: 3 }), /could not be cleared/)
  }
})
