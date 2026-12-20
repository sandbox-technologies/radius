import assert from 'node:assert/strict'
import test from 'node:test'
import { commitPinnedTabDrop } from '../../src/renderer/features/tabs/lib/commit-pinned-tab-drop.ts'

// Exercise the pointer-release branch, including its async boundary.
function fixture({ managed = true, pin = false, group = false, accept = true } = {}) {
  const mutations: unknown[] = [], cleanup: string[] = []
  let resolvePin!: (accepted: boolean) => void
  const deps = {
    isMainOwnedWindow: () => managed, shouldPinTab: pin, shouldReorderPinnedTab: false, shouldUnpinTab: !pin,
    shouldCommitReleasedGroupDrop: group, releasedPendingGroupDrop: group ? { targetGroupId: 'target', targetGroupTabIndex: 2 } : null,
    current: { tabId: 3, draggedTabIds: [3, 4], previewSessionId: null },
    finalPinnedDropIndex: 1, unpinnedDropIndex: 2, pinnedTabSlotEntries: [], sourceHoverActiveRef: { current: true },
    buildHorizontalPinnedDropOrder: () => [9, 3, 4], updatePendingGroupDrop: () => cleanup.push('preview'),
    setTabPinned: (...args: unknown[]) => { mutations.push(['pin', ...args]); return new Promise<boolean>(resolve => { resolvePin = resolve }) },
    commitPendingGroupDrop: (...args: unknown[]) => mutations.push(['legacy-group', ...args]),
    reorderHorizontalUnpinnedBlock: (...args: unknown[]) => mutations.push(['legacy-reorder', ...args]),
    setPinnedDropPreviewIndex: () => {}, setPinnedDropTargetActive: () => {}, setTornOutTabId: () => {}, setReorderingTabId: () => {},
    cancelTabTearOutPreview: () => {}, settleHorizontalDragGhostToSlot: async () => {},
    clearHorizontalDragGhost: () => {}, clearHorizontalPinnedDragGhost: () => {},
  }
  return { run: () => commitPinnedTabDrop(deps), mutations, cleanup, accept: () => resolvePin(accept) }
}

for (const group of [false, true]) test(`managed unpin drop commits only one main command, group=${group}`, async () => {
  const f = fixture({ group }), pending = f.run()
  assert.deepEqual(f.mutations, [['pin', 3, false, { index: 2, order: undefined,
    ...(group ? { targetGroup: { groupId: 'target', tabIndex: 2 } } : {}) }]])
  f.accept(); await pending
  assert.equal(f.mutations.length, 1, 'no renderer reorder or join after IPC acceptance')
  assert.ok(f.cleanup.includes('preview'))
})

test('managed pin drag retains its captured order and never follows a rejection with another mutation', async () => {
  const f = fixture({ pin: true, accept: false }), pending = f.run()
  assert.deepEqual(f.mutations, [['pin', 3, true, { index: 1, order: [9, 3, 4] }]])
  f.accept(); await pending
  assert.equal(f.mutations.length, 1)
})

for (const group of [false, true]) test(`standalone pin drop waits for acceptance before its legacy follow-up, group=${group}`, async () => {
  const f = fixture({ managed: false, group }), pending = f.run()
  assert.equal(f.mutations.length, 1)
  f.accept(); await pending
  assert.deepEqual(f.mutations[1], group ? ['legacy-group', 3] : ['legacy-reorder', [3, 4], 2])
})
