import assert from 'node:assert/strict'
import test from 'node:test'
import { toggleTabGroupCollapsed } from '../../src/renderer/features/tabs/lib/toggle-tab-group-collapsed.ts'

function harness({ collapsed = false, active = 2, reject = false, split = false, managed = false, nativeGroupId = 7 as number | null } = {}) {
  const groups = [{ id: 'g', nativeGroupId: 7, name: 'Research', tabIds: [1, 2, 3], collapsed, createdAt: 1 }]
  const tabGroupsRef = { current: groups }
  const slots = split ? [{ id: 'pair', root: { kind: 'split', id: 'split', axis: 'horizontal', sizes: [0.3, 0.7],
    children: [{ kind: 'leaf', id: 'a', tabId: 1 }, { kind: 'leaf', id: 'b', tabId: 2 }] } },
  ...[3, 4].map(id => ({ id: `slot-${id}`, root: { kind: 'leaf', id: `cell-${id}`, tabId: id } }))]
    : [1, 2, 3, 4].map(id => ({ id: `slot-${id}`, root: { kind: 'leaf', id: `cell-${id}`, tabId: id } }))
  const tabSlots = { slots, activeSlotId: split && active <= 2 ? 'pair' : `slot-${active}`,
    focusedCellId: split && active <= 2 ? active === 1 ? 'a' : 'b' : `cell-${active}` }
  const calls: Array<[string, unknown]> = []
  const toggle = toggleTabGroupCollapsed.bind(null, {
    tabGroupsRef, tabSlots, manager: { list: () => [1, 2, 3].map(id => ({ id })) },
    isMainOwnedWindow: () => managed,
    resolveLiveNativeTabGroupId: () => nativeGroupId,
    getMainWindowClient: () => ({ execute: async (command: unknown) => {
      calls.push(['main', command])
      if (reject) throw new Error('Owned test rejection')
      return { groupId: 7, collapsed: !collapsed }
    } }),
    createNativeTabGroupForExistingGroup: () => { throw new Error('Unexpected group creation') },
    applyNativeTabTransactionAndSync: (plan: { operations: Array<{ type: string; properties?: { collapsed: boolean } }> }) => {
      calls.push(['native', plan])
      if (reject) throw new Error('Owned test rejection')
      const update = plan.operations.find(op => op.type === 'updateTabGroup')!
      // Native observation can be folded synchronously before the callback returns.
      tabGroupsRef.current = groups.map(group => ({ ...group, collapsed: update.properties!.collapsed }))
      return { acceptedLayoutRevision: 9, snapshot: { layoutRevision: 9, layout: tabSlots } }
    },
    foldWorkspaceGroups: (next: typeof groups) => { calls.push(['groups', next]); tabGroupsRef.current = next },
  })
  return { toggle, calls, tabGroupsRef, tabSlots }
}

for (const split of [false, true]) for (const active of [2, 4]) {
  test(`collapse preserves selection and split layout (split=${split}, active=${active})`, () => {
    const h = harness({ split, active })
    const before = structuredClone(h.tabSlots)
    h.toggle('g')
    assert.deepEqual(h.calls.filter(([kind]) => ['selection', 'layout', 'focus', 'detach'].includes(kind)), [])
    const plans = h.calls.filter(([kind]) => kind === 'native')
    assert.equal(plans.length, 1)
    assert.deepEqual(plans[0][1], { label: 'runtime.toggle-tab-group-collapsed', operations: [
      { type: 'updateTabGroup', groupId: 7, properties: { collapsed: true } },
    ] })
    assert.equal(h.tabGroupsRef.current[0].collapsed, true, 'Do not invert an already folded native result')
    assert.deepEqual(h.tabSlots, before)
  })
}

test('expanding restores rows without moving selection or rebuilding splits', () => {
  const h = harness({ collapsed: true, split: true })
  h.toggle('g')
  assert.equal(h.tabGroupsRef.current[0].collapsed, false)
  assert.deepEqual(h.calls.filter(([kind]) => ['selection', 'layout', 'focus', 'detach'].includes(kind)), [])
})

test('native rejection leaves the group, active tab and layout unchanged', () => {
  const h = harness({ reject: true })
  h.toggle('g')
  assert.equal(h.tabGroupsRef.current[0].collapsed, false)
  assert.deepEqual(h.calls.map(([kind]) => kind), ['native'])
})

test('a stale group id is a no-op', () => {
  const h = harness()
  h.toggle('missing')
  assert.deepEqual(h.calls, [])
})

for (const split of [false, true]) for (const active of [2, 4]) {
  test(`managed collapse sends one main command without prediction or split repairs (split=${split}, active=${active})`, async () => {
    const h = harness({ managed: true, split, active })
    const before = structuredClone({ groups: h.tabGroupsRef.current, slots: h.tabSlots })
    h.toggle('g')
    await Promise.resolve()
    assert.deepEqual(h.calls, [['main', { type: 'toggle-group-collapsed', groupId: 7 }]])
    assert.deepEqual({ groups: h.tabGroupsRef.current, slots: h.tabSlots }, before,
      'Only the authoritative native observation can update the projection')
  })
}

test('managed rejected or missing native groups are never created or locally repaired', async () => {
  const h = harness({ managed: true, reject: true })
  h.toggle('g')
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(h.calls, [['main', { type: 'toggle-group-collapsed', groupId: 7 }]])
  assert.equal(h.tabGroupsRef.current[0].collapsed, false)
  const missing = harness({ managed: true, nativeGroupId: null })
  missing.toggle('g')
  assert.deepEqual(missing.calls, [])
})
