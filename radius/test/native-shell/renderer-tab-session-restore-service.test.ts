import assert from 'node:assert/strict'
import test from 'node:test'

import type { BrowserShellTabSessionSnapshot } from '../../src/shared/tabs/tab-session.ts'
import type { TabGroup } from '../../src/renderer/features/tabs/groups/tab-groups.ts'
import {
  RendererTabSessionRestoreService,
  type RendererNativeTabSessionRestoreResult,
  type RendererTabSessionRestoreRuntimeBinding,
} from '../../src/renderer/features/tabs/runtime/renderer-tab-session-restore-service.ts'
import type {
  WebContentsHandle,
  WebContentsObservedState,
} from '../../src/renderer/features/tabs/runtime/tab-manager.ts'
import type { WorkspaceSnapshot } from '../../src/renderer/features/tabs/workspace/tab-workspace-model.ts'

function managedProjectionFixture(empty = false) {
  const service = new RendererTabSessionRestoreService(), owner = {}
  const handles = [handle(11, 7), handle(12, 7)]
  let native = nativeRestoreResult(handles, handles).snapshot
  native.states[0] = { ...native.states[0], title: 'Current native title', metadata: { native: true } }
  if (empty) native = { ...native, ids: [], activeTabId: null, handles: [], states: [], groups: [],
    layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  const adopted: unknown[] = [], folded: unknown[] = []
  let committed = 0, current = workspaceSnapshot({ groups: [{
    id: 'removed-project', name: 'Stale UI group', tabIds: [], createdAt: 1, collapsed: false,
    managed: true, kind: 'project-chat', projectId: 'removed-project',
  }] })
  const forbidden = (): never => { throw Error('Managed projection called a legacy native read or mutation') }
  const binding: RendererTabSessionRestoreRuntimeBinding = {
    nativeProjectionSnapshot: () => native,
    tabManager: { adopt: (candidate, options) => adopted.push({ id: candidate.id, ...options }),
      batch: operation => operation(), foldNativeSnapshotOrder: ids => { folded.push([...ids]); return true },
      list: () => [], open: forbidden, allowChromeHistory: true, allowChromeSettings: true, allowChromeWebUI: true,
      browserName: 'Radius', browserLogo: '' },
    workspaceModel: { getLatest: () => current, publishCoherent: () => {},
      restoreCommittedSnapshot: (snapshot, projection) => {
        current = workspaceSnapshot({ orderedTabIds: snapshot.ids, activeTabId: projection.activeTabId,
          groups: projection.groups, splits: projection.splits, nativeRevision: snapshot.revision })
        return true
      } },
    getCurrentWindowSnapshot: forbidden, applyNativeTransaction: forbidden, restoreNativeSession: forbidden,
    getContentViewKeybindingsPreloadPath: forbidden, getContentWebPreferences: forbidden, getNewtabPresentationSeed: forbidden,
    warmFavicons: () => {}, onCommitted: () => { committed++ },
  }
  service.bind(owner, binding)
  return { service, owner, binding, native, adopted, folded, committed: () => committed, projection: () => current }
}

test('managed late attachment projects only native state, ignoring stale saved props and handle order', () => {
  const f = managedProjectionFixture()
  const saved = { version: 3 as const, activeTabId: 'old', tabs: [{ id: 'old', url: 'https://stale.test', metadata: { stale: true } }], groups: [] }
  const before = JSON.stringify(f.native)
  const outcome = f.service.adoptPrecreated([handle(999)], saved)!
  assert.equal(outcome.persistedSnapshot, null)
  assert.equal(outcome.createdTabId, null)
  assert.equal(outcome.activeTabId, f.native.activeTabId)
  assert.deepEqual(outcome.restoredTabIds, [11, 12])
  assert.deepEqual(f.folded, [[11, 12]])
  assert.deepEqual(f.adopted, f.native.states.map(state => ({ id: state.id, initialObservedState: state, seedFromNative: false })))
  assert.deepEqual(f.projection().splits, f.native.layout)
  assert.deepEqual(f.projection().groups.map(group => group.id), ['restored-group'])
  assert.equal(JSON.stringify(f.native), before)
  assert.equal(f.committed(), 1)
})

test('an empty managed session never permits renderer creation, restore, or saved-group resurrection', async () => {
  const f = managedProjectionFixture(true)
  const saved = { version: 3 as const, activeTabId: 'old', tabs: [{ id: 'old', url: 'https://stale.test' }], groups: [] }
  const outcome = f.service.adoptPrecreated([], saved)!
  assert.deepEqual(outcome.restoredTabIds, [])
  assert.deepEqual(f.projection().groups, [])
  assert.equal(outcome.activeTabId, null)
  assert.equal(outcome.createdTabId, null)
  assert.throws(() => f.service.bootstrapEmptyWindow({ initialUrl: 'about:blank', offTheRecord: false }), /main window session/)
  await assert.rejects(f.service.restore(saved), /main window session/)
  assert.deepEqual(f.adopted, [])
  assert.equal(f.committed(), 1)
})

test('invalid or detached managed projections cannot reach legacy restore repairs', () => {
  const f = managedProjectionFixture()
  f.native.membershipComplete = false
  assert.throws(() => f.service.adoptPrecreated([]), /complete native projection/)
  assert.deepEqual(f.adopted, [])
  f.native.membershipComplete = true
  f.native.states = []
  assert.throws(() => f.service.adoptPrecreated([]), /inconsistent native identities/)
  assert.deepEqual(f.adopted, [])
  f.service.release(f.owner)
  assert.equal(f.service.adoptPrecreated([]), null)
})

function handle(id: number, groupId = -1): WebContentsHandle {
  return {
    id,
    groupId,
    isDestroyed: false,
  } as unknown as WebContentsHandle
}

function workspaceSnapshot(overrides: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return {
    workspaceRevision: 1,
    nativeRevision: 2,
    nativeLayoutRevision: 3,
    orderedTabIds: [5],
    displayTabIds: [5],
    statesById: new Map(),
    activeTabId: 5,
    groups: [],
    sections: [],
    splits: {
      slots: [{ id: 'slot-5', root: { kind: 'leaf', id: 'cell-5', tabId: 5 } }],
      activeSlotId: 'slot-5',
      focusedCellId: 'cell-5',
    },
    cause: null,
    ...overrides,
  }
}

function nativeRestoreResult(
  handles: readonly WebContentsHandle[],
  allHandles: readonly WebContentsHandle[],
): RendererNativeTabSessionRestoreResult {
  const layout = {
    slots: [{
      id: 'slot-restored',
      root: {
        kind: 'split' as const,
        id: 'split-restored',
        axis: 'horizontal' as const,
        children: [
          { kind: 'leaf' as const, id: 'cell-11', tabId: 11 },
          { kind: 'leaf' as const, id: 'cell-12', tabId: 12 },
        ],
        sizes: [0.4, 0.6],
      },
    }],
    activeSlotId: 'slot-restored',
    focusedCellId: 'cell-12',
  }
  const groups = [{
    id: 7,
    groupId: 7,
    index: 1,
    collapsed: false,
    color: 'blue',
    title: 'Restored Group',
    shared: false,
    metadata: {
      radius: {
        group: {
          id: 'restored-group',
          name: 'Restored Group',
          createdAt: 20,
        },
      },
    },
  }]
  return {
    handles,
    active: handles[1] ?? handles[0] ?? null,
    activeIndex: handles.length > 1 ? 1 : 0,
    groups,
    groupIdMap: { 'persisted-group': 7 },
    layout,
    snapshot: {
      revision: 9,
      layoutRevision: 4,
      ids: allHandles.map((candidate) => candidate.id),
      membershipComplete: true,
      activeTabId: handles[1]?.id ?? handles[0]?.id ?? null,
      handles: [...allHandles],
      states: allHandles.map((candidate) => ({
        id: candidate.id,
        groupId: (candidate as WebContentsHandle & { groupId?: number }).groupId ?? -1,
        highlighted: candidate.id === (handles[1]?.id ?? handles[0]?.id ?? -1),
      })),
      groups,
      layout,
      validation: { valid: true },
    } as BrowserShellElectronWebContentsCurrentWindowSnapshot,
    errors: [],
  }
}

test('restore materializes one native session and publishes its authoritative workspace snapshot', async () => {
  const service = new RendererTabSessionRestoreService()
  const owner = {}
  const existing = handle(5)
  const first = handle(11, 7)
  const second = handle(12, 7)
  const result = nativeRestoreResult([first, second], [existing, first, second])
  const persisted: BrowserShellTabSessionSnapshot = {
    version: 3,
    tabs: [
      {
        id: 'persisted-a',
        url: 'https://one.example/',
        title: 'One',
        pinned: true,
        groupId: 'persisted-group',
      },
      {
        id: 'persisted-b',
        url: 'https://two.example/',
        title: 'Two',
        groupId: 'persisted-group',
      },
    ],
    groups: [{
      id: 'persisted-group',
      nativeGroupId: 7,
      name: 'Persisted Group',
      collapsed: false,
      color: 'blue',
      createdAt: 20,
      tabIds: ['persisted-a', 'persisted-b'],
    }],
    activeTabId: 'persisted-b',
  }
  const projectGroup: TabGroup = {
    id: 'project-group',
    name: 'Project',
    tabIds: [5],
    collapsed: false,
    createdAt: 1,
    managed: true,
    kind: 'project-chat',
    projectId: 'project-1',
  }
  let current = workspaceSnapshot({ groups: [projectGroup], sections: [projectGroup] })
  const events: string[] = []
  const adopted: Array<{ handle: WebContentsHandle; state?: WebContentsObservedState }> = []
  let nativeRestoreCount = 0
  let committedGroups: readonly TabGroup[] = []
  let committedSplits: WorkspaceSnapshot['splits'] | null = null

  service.bind(owner, {
    tabManager: {
      adopt: (candidate, options) => {
        events.push(`adopt:${candidate.id}`)
        adopted.push({ handle: candidate, state: options.initialObservedState })
      },
      batch: <T>(operation: () => T) => {
        events.push('batch:start')
        const value = operation()
        events.push('batch:end')
        return value
      },
      foldNativeSnapshotOrder: (ids) => {
        events.push(`fold:${ids.join(',')}`)
        return true
      },
      list: () => [existing, first, second],
      open: () => {
        throw new Error('unexpected startup tab creation')
      },
      partition: 'persist:profile-1',
      allowChromeHistory: true,
      allowChromeSettings: false,
      allowChromeWebUI: true,
      browserName: 'Radius',
      browserLogo: 'radius-logo',
    },
    applyNativeTransaction: () => {
      throw new Error('unexpected native tab transaction')
    },
    workspaceModel: {
      getLatest: () => current,
      restoreCommittedSnapshot: (snapshot, options) => {
        events.push('workspace:restore')
        committedGroups = options.groups
        committedSplits = options.splits
        current = workspaceSnapshot({
          workspaceRevision: current.workspaceRevision + 1,
          nativeRevision: snapshot.revision,
          nativeLayoutRevision: snapshot.layoutRevision,
          orderedTabIds: snapshot.ids,
          displayTabIds: snapshot.ids,
          activeTabId: options.activeTabId ?? snapshot.activeTabId,
          groups: options.groups,
          sections: options.groups,
          splits: options.splits,
          cause: options.cause,
        })
        return true
      },
      publishCoherent: () => events.push('workspace:publish'),
    },
    getContentViewKeybindingsPreloadPath: () => '/tmp/keybindings.js',
    getContentWebPreferences: () => 'sandbox=yes,backgroundColor=#ffffff',
    getCurrentWindowSnapshot: () => result.snapshot,
    getNewtabPresentationSeed: () => null,
    restoreNativeSession: (snapshot, options) => {
      nativeRestoreCount += 1
      events.push('native:restore')
      assert.equal(snapshot, persisted)
      assert.equal(options.partition, 'persist:profile-1')
      assert.equal(options.maxTabs, 2)
      assert.equal(options.preloadPath, '/tmp/keybindings.js')
      assert.equal(options.webPreferences, 'sandbox=yes,backgroundColor=#ffffff')
      return result
    },
    warmFavicons: (tabs, handles) => {
      events.push(`favicons:${tabs.length}:${handles.length}`)
    },
    onCommitted: (outcome) => {
      events.push(`committed:${outcome.activeTabId}`)
    },
  })

  const outcome = await service.restore(persisted)

  assert.equal(nativeRestoreCount, 1)
  assert.deepEqual(outcome?.restoredTabIds, [11, 12])
  assert.equal(outcome?.activeTabId, 12)
  assert.deepEqual(adopted.map((entry) => entry.handle.id), [11, 12])
  assert.equal(adopted[0]?.state?.pinned, true)
  assert.equal(adopted[0]?.state?.groupId, 7)
  assert.equal(adopted[1]?.state?.highlighted, true)
  assert.deepEqual(committedGroups.map((group) => group.id), [
    'project-group',
    'restored-group',
  ])
  assert.deepEqual(committedGroups[1]?.tabIds, [11, 12])
  assert.equal(committedGroups[1]?.nativeGroupId, 7)
  assert.deepEqual(committedSplits, result.snapshot.layout)
  assert.deepEqual(events, [
    'native:restore',
    'batch:start',
    'adopt:11',
    'adopt:12',
    'fold:5,11,12',
    'batch:end',
    'favicons:2:2',
    'workspace:restore',
    'workspace:publish',
    'committed:12',
  ])
})

test('restore rejects a non-empty session when Electron returns no handles', async () => {
  const service = new RendererTabSessionRestoreService()
  const owner = {}
  const persisted: BrowserShellTabSessionSnapshot = {
    version: 3,
    tabs: [{ id: 'persisted-a', url: 'https://one.example/' }],
    groups: [],
    activeTabId: 'persisted-a',
  }
  let nativeRestoreCount = 0
  let workspaceCommitCount = 0
  let publishCount = 0
  let compatibilityCommitCount = 0
  const originalWarn = console.warn
  console.warn = () => {}
  try {
    service.bind(owner, {
      tabManager: {
        adopt: () => {},
        batch: <T>(operation: () => T) => operation(),
        foldNativeSnapshotOrder: () => true,
        list: () => [],
        open: () => {
          throw new Error('unexpected startup tab creation')
        },
        allowChromeHistory: true,
        allowChromeSettings: true,
        allowChromeWebUI: true,
        browserName: 'Radius',
        browserLogo: '',
      },
      applyNativeTransaction: () => {
        throw new Error('unexpected native tab transaction')
      },
      workspaceModel: {
        getLatest: () => workspaceSnapshot(),
        restoreCommittedSnapshot: () => {
          workspaceCommitCount += 1
          return true
        },
        publishCoherent: () => {
          publishCount += 1
        },
      },
      getContentViewKeybindingsPreloadPath: () => undefined,
      getContentWebPreferences: () => '',
      getCurrentWindowSnapshot: () => nativeRestoreResult([], []).snapshot,
      getNewtabPresentationSeed: () => null,
      restoreNativeSession: () => {
        nativeRestoreCount += 1
        return nativeRestoreResult([], [])
      },
      warmFavicons: () => {},
      onCommitted: () => {
        compatibilityCommitCount += 1
      },
    })

    assert.equal(await service.restore(persisted), null)
  } finally {
    console.warn = originalWarn
  }

  assert.equal(nativeRestoreCount, 1)
  assert.equal(workspaceCommitCount, 0)
  assert.equal(publishCount, 0)
  assert.equal(compatibilityCommitCount, 0)
})

test('restore ignores an empty no-op snapshot without calling Electron', async () => {
  const service = new RendererTabSessionRestoreService()
  let nativeRestoreCount = 0
  service.bind({}, {
    tabManager: {
      adopt: () => {},
      batch: <T>(operation: () => T) => operation(),
      foldNativeSnapshotOrder: () => true,
      list: () => [],
      open: () => {
        throw new Error('unexpected startup tab creation')
      },
      allowChromeHistory: true,
      allowChromeSettings: true,
      allowChromeWebUI: true,
      browserName: 'Radius',
      browserLogo: '',
    },
    applyNativeTransaction: () => {
      throw new Error('unexpected native tab transaction')
    },
    workspaceModel: {
      getLatest: () => workspaceSnapshot(),
      restoreCommittedSnapshot: () => true,
      publishCoherent: () => {},
    },
    getContentViewKeybindingsPreloadPath: () => undefined,
    getContentWebPreferences: () => '',
    getCurrentWindowSnapshot: () => nativeRestoreResult([], []).snapshot,
    getNewtabPresentationSeed: () => null,
    restoreNativeSession: () => {
      nativeRestoreCount += 1
      return nativeRestoreResult([], [])
    },
    warmFavicons: () => {},
    onCommitted: () => {},
  })

  assert.equal(await service.restore({
    version: 3,
    tabs: [],
    groups: [],
    activeTabId: null,
  }), null)
  assert.equal(nativeRestoreCount, 0)
})

test('startup adoption repairs metadata, layout, and missing groups in one revision-fenced transaction', () => {
  const service = new RendererTabSessionRestoreService()
  const owner = {}
  const first = handle(11)
  const second = handle(12)
  const persisted: BrowserShellTabSessionSnapshot = {
    version: 3,
    tabs: [
      {
        id: 'persisted-a',
        url: 'https://one.example/',
        title: 'One',
        metadata: { restored: 'one' },
        groupId: 'persisted-group',
      },
      {
        id: 'persisted-b',
        url: 'https://two.example/',
        title: 'Two',
        groupId: 'persisted-group',
      },
    ],
    groups: [{
      id: 'persisted-group',
      nativeGroupId: 7,
      name: 'Persisted Group',
      collapsed: true,
      color: 'blue',
      createdAt: 20,
      tabIds: ['persisted-a', 'persisted-b'],
    }],
    activeTabId: 'persisted-b',
    layout: {
      slots: [{
        id: 'slot-restored',
        root: {
          kind: 'split',
          id: 'split-restored',
          axis: 'horizontal',
          children: [
            { kind: 'leaf', id: 'cell-11', tabId: 'persisted-a' },
            { kind: 'leaf', id: 'cell-12', tabId: 'persisted-b' },
          ],
          sizes: [0.4, 0.6],
        },
      }],
      activeSlotId: 'slot-restored',
      focusedCellId: 'cell-12',
    },
  }
  const restoredResult = nativeRestoreResult([first, second], [first, second])
  const initialSnapshot = {
    ...restoredResult.snapshot,
    revision: 4,
    layoutRevision: 1,
    groups: [],
    states: [
      { id: 11, groupId: -1, highlighted: false },
      { id: 12, groupId: -1, highlighted: true },
    ],
    layout: {
      slots: [
        { id: 'slot-11', root: { kind: 'leaf', id: 'cell-initial-11', tabId: 11 } },
        { id: 'slot-12', root: { kind: 'leaf', id: 'cell-initial-12', tabId: 12 } },
      ],
      activeSlotId: 'slot-12',
      focusedCellId: 'cell-initial-12',
    },
  } as unknown as BrowserShellElectronWebContentsCurrentWindowSnapshot
  const repairedSnapshot = {
    ...restoredResult.snapshot,
    revision: 5,
    states: [
      { id: 11, groupId: 7, highlighted: false, metadata: { restored: 'one' } },
      { id: 12, groupId: 7, highlighted: true },
    ],
  } as unknown as BrowserShellElectronWebContentsCurrentWindowSnapshot
  const events: string[] = []
  const transactions: BrowserShellElectronWebContentsTabTransaction[] = []
  const adoptedStates = new Map<number, WebContentsObservedState | undefined>()
  let current = workspaceSnapshot()

  service.bind(owner, {
    tabManager: {
      adopt: (candidate, options) => {
        events.push(`adopt:${candidate.id}`)
        adoptedStates.set(candidate.id, options.initialObservedState)
      },
      batch: <T>(operation: () => T) => operation(),
      foldNativeSnapshotOrder: (ids) => {
        events.push(`fold:${ids.join(',')}`)
        return true
      },
      list: () => [first, second],
      open: () => {
        throw new Error('unexpected startup tab creation')
      },
      allowChromeHistory: true,
      allowChromeSettings: true,
      allowChromeWebUI: true,
      browserName: 'Radius',
      browserLogo: '',
    },
    applyNativeTransaction: (transaction) => {
      events.push('native:repair')
      transactions.push(transaction)
      return {
        acceptedRevision: repairedSnapshot.revision,
        acceptedLayoutRevision: repairedSnapshot.layoutRevision,
        snapshot: repairedSnapshot,
        createdTabs: {},
        createdTabIds: {},
        groupIds: { 'restored-group-0': 7 },
      }
    },
    workspaceModel: {
      getLatest: () => current,
      restoreCommittedSnapshot: (snapshot, options) => {
        events.push('workspace:restore')
        current = workspaceSnapshot({
          workspaceRevision: 2,
          nativeRevision: snapshot.revision,
          nativeLayoutRevision: snapshot.layoutRevision,
          orderedTabIds: snapshot.ids,
          displayTabIds: snapshot.ids,
          activeTabId: options.activeTabId ?? snapshot.activeTabId,
          groups: options.groups,
          sections: options.groups,
          splits: options.splits,
          cause: options.cause,
        })
        return true
      },
      publishCoherent: () => events.push('workspace:publish'),
    },
    getContentViewKeybindingsPreloadPath: () => undefined,
    getContentWebPreferences: () => '',
    getCurrentWindowSnapshot: () => initialSnapshot,
    getNewtabPresentationSeed: () => null,
    restoreNativeSession: () => {
      throw new Error('startup adoption must not restore duplicate tabs')
    },
    warmFavicons: () => events.push('favicons'),
    onCommitted: () => events.push('committed'),
  })

  const outcome = service.adoptPrecreated([first, second], persisted)

  assert.equal(transactions.length, 1)
  assert.equal(transactions[0]?.expectedRevision, 4)
  assert.equal(transactions[0]?.label, 'renderer.startup.restore-reconcile')
  assert.deepEqual(
    transactions[0]?.operations.map((operation) => operation.type),
    ['setTabMetadata', 'setLayout', 'groupTabs'],
  )
  assert.equal(outcome?.activeTabId, 12)
  assert.deepEqual(outcome?.restoredTabIds, [11, 12])
  assert.equal(outcome?.nativeSnapshot.revision, 5)
  assert.equal(outcome?.snapshot.nativeRevision, 5)
  assert.equal(outcome?.snapshot.groups[0]?.id, 'restored-group')
  assert.deepEqual(outcome?.snapshot.groups[0]?.tabIds, [11, 12])
  assert.equal(adoptedStates.get(11)?.metadata &&
    (adoptedStates.get(11)?.metadata as { restored?: string }).restored, 'one')
  assert.equal(adoptedStates.get(11)?.groupId, 7)
  assert.equal(adoptedStates.get(12)?.highlighted, true)
  assert.deepEqual(events, [
    'native:repair',
    'adopt:11',
    'adopt:12',
    'fold:11,12',
    'favicons',
    'workspace:restore',
    'workspace:publish',
    'committed',
  ])
})

for (const activeHandleOnly of [false, true]) {
  test(`startup adoption warms all native pins with ${activeHandleOnly ? 'only the active handle' : 'all handles'} managed`, () => {
    const service = new RendererTabSessionRestoreService()
    const first = handle(31)
    const second = handle(32)
    const completeSnapshot = nativeRestoreResult([first, second], [first, second]).snapshot
    // Native profile-persistent pins may exist without a Radius session payload.
    // The engine keeps favicon URLs; the native sidebar still needs their pixels.
    completeSnapshot.states = [
      { ...completeSnapshot.states[1], url: 'https://two.example/', favicons: [] },
      { ...completeSnapshot.states[0], url: 'https://one.example/', pinned: true,
        favicons: ['https://one.example/icon.png'] },
    ]
    const warmed: Array<{ tabs: BrowserShellTabSessionSnapshot['tabs']; ids: number[] }> = []
    let transactionCount = 0
    const seedFromNative: boolean[] = []
    let current = workspaceSnapshot()

    service.bind({}, {
      tabManager: {
        adopt: (_candidate, options) => seedFromNative.push(options.seedFromNative === true),
        batch: <T>(operation: () => T) => operation(),
        foldNativeSnapshotOrder: () => true,
        list: () => activeHandleOnly ? [second] : [first, second],
        open: () => {
          throw new Error('unexpected startup tab creation')
        },
        allowChromeHistory: true,
        allowChromeSettings: true,
        allowChromeWebUI: true,
        browserName: 'Radius',
        browserLogo: '',
      },
      applyNativeTransaction: () => {
        transactionCount += 1
        throw new Error('unexpected native repair transaction')
      },
      workspaceModel: {
        getLatest: () => current,
        restoreCommittedSnapshot: (snapshot, options) => {
          current = workspaceSnapshot({
            workspaceRevision: 2,
            nativeRevision: snapshot.revision,
            nativeLayoutRevision: snapshot.layoutRevision,
            orderedTabIds: snapshot.ids,
            displayTabIds: snapshot.ids,
            activeTabId: options.activeTabId ?? snapshot.activeTabId,
            groups: options.groups,
            sections: options.groups,
            splits: options.splits,
          })
          return true
        },
        publishCoherent: () => {},
      },
      getContentViewKeybindingsPreloadPath: () => undefined,
      getContentWebPreferences: () => '',
      getCurrentWindowSnapshot: () => completeSnapshot,
      getNewtabPresentationSeed: () => null,
      restoreNativeSession: () => {
        throw new Error('unexpected native session restore')
      },
      warmFavicons: (tabs, handles) => warmed.push({ tabs, ids: handles.map(handle => handle.id) }),
      onCommitted: () => {},
    })

    const outcome = service.adoptPrecreated(activeHandleOnly ? [second] : [first, second])

    assert.equal(transactionCount, 0)
    assert.deepEqual(seedFromNative, activeHandleOnly ? [true] : [true, true])
    assert.equal(outcome?.activeTabId, 32)
    assert.deepEqual(outcome?.snapshot.orderedTabIds, [31, 32])
    assert.equal(warmed.length, 1)
    assert.deepEqual(warmed[0]?.ids, [31, 32])
    assert.deepEqual(warmed[0]?.tabs.map(tab => ({ url: tab.url, favicons: tab.favicons })), [
      { url: 'https://one.example/', favicons: ['https://one.example/icon.png'] },
      { url: 'https://two.example/', favicons: [] },
    ], 'warm native metadata by tab ID, not snapshot array position')
  })
}

test('empty-window bootstrap creates one native tab and preserves empty project groups', () => {
  const service = new RendererTabSessionRestoreService()
  const created = handle(91)
  const nativeSnapshot = {
    ...nativeRestoreResult([created], [created]).snapshot,
    ids: [91],
    handles: [created],
    activeTabId: 91,
    groups: [],
    states: [{ id: 91, highlighted: true, groupId: -1 }],
    layout: {
      slots: [{ id: 'slot-91', root: { kind: 'leaf', id: 'cell-91', tabId: 91 } }],
      activeSlotId: 'slot-91',
      focusedCellId: 'cell-91',
    },
  } as unknown as BrowserShellElectronWebContentsCurrentWindowSnapshot
  const persisted: BrowserShellTabSessionSnapshot = {
    version: 3,
    tabs: [],
    groups: [{
      id: 'empty-project',
      name: 'Project',
      collapsed: false,
      createdAt: 10,
      tabIds: [],
      preserveWhenEmpty: true,
      emptyGroupOrderIndex: 0,
      metadata: {
        radius: {
          group: {
            id: 'empty-project',
            name: 'Project',
            kind: 'project-chat',
            managed: true,
            projectId: 'project-1',
            createdAt: 10,
            emptyGroupOrderIndex: 0,
          },
        },
      },
    }],
    activeTabId: null,
  }
  const events: string[] = []
  let current = workspaceSnapshot({
    orderedTabIds: [],
    displayTabIds: [],
    activeTabId: null,
    splits: { slots: [], activeSlotId: null, focusedCellId: null },
  })

  service.bind({}, {
    tabManager: {
      adopt: () => {},
      batch: <T>(operation: () => T) => operation(),
      foldNativeSnapshotOrder: (ids) => {
        events.push(`fold:${ids.join(',')}`)
        return true
      },
      list: () => [created],
      open: (url) => {
        events.push(`open:${url}`)
        return created
      },
      allowChromeHistory: true,
      allowChromeSettings: true,
      allowChromeWebUI: true,
      browserName: 'Radius',
      browserLogo: '',
    },
    applyNativeTransaction: () => {
      throw new Error('unexpected startup repair transaction')
    },
    workspaceModel: {
      getLatest: () => current,
      restoreCommittedSnapshot: (snapshot, options) => {
        events.push('workspace:restore')
        current = workspaceSnapshot({
          workspaceRevision: 2,
          nativeRevision: snapshot.revision,
          nativeLayoutRevision: snapshot.layoutRevision,
          orderedTabIds: snapshot.ids,
          displayTabIds: snapshot.ids,
          activeTabId: options.activeTabId ?? snapshot.activeTabId,
          groups: options.groups,
          sections: options.groups,
          splits: options.splits,
          cause: options.cause,
        })
        return true
      },
      publishCoherent: () => events.push('workspace:publish'),
    },
    getContentViewKeybindingsPreloadPath: () => undefined,
    getContentWebPreferences: () => '',
    getCurrentWindowSnapshot: () => nativeSnapshot,
    getNewtabPresentationSeed: () => null,
    restoreNativeSession: () => {
      throw new Error('unexpected native session restore')
    },
    warmFavicons: () => {},
    onCommitted: () => events.push('committed'),
  })

  const outcome = service.bootstrapEmptyWindow({
    initialUrl: 'radius://newtab/',
    offTheRecord: false,
    persistedSnapshot: persisted,
  })

  assert.equal(outcome?.createdTabId, 91)
  assert.equal(outcome?.activeTabId, 91)
  assert.deepEqual(outcome?.snapshot.orderedTabIds, [91])
  assert.deepEqual(outcome?.snapshot.groups.map((group) => group.id), ['empty-project'])
  assert.deepEqual(events, [
    'open:radius://newtab/',
    'fold:91',
    'workspace:restore',
    'workspace:publish',
    'committed',
  ])
})

test('empty-window bootstrap rejects a missing constructor restore before creating a tab', () => {
  const service = new RendererTabSessionRestoreService()
  let openCount = 0
  service.bind({}, {
    tabManager: {
      adopt: () => {},
      batch: <T>(operation: () => T) => operation(),
      foldNativeSnapshotOrder: () => true,
      list: () => [],
      open: () => {
        openCount += 1
        return handle(99)
      },
      allowChromeHistory: true,
      allowChromeSettings: true,
      allowChromeWebUI: true,
      browserName: 'Radius',
      browserLogo: '',
    },
    applyNativeTransaction: () => {
      throw new Error('unexpected startup repair transaction')
    },
    workspaceModel: {
      getLatest: () => workspaceSnapshot(),
      restoreCommittedSnapshot: () => true,
      publishCoherent: () => {},
    },
    getContentViewKeybindingsPreloadPath: () => undefined,
    getContentWebPreferences: () => '',
    getCurrentWindowSnapshot: () => nativeRestoreResult([], []).snapshot,
    getNewtabPresentationSeed: () => null,
    restoreNativeSession: () => {
      throw new Error('unexpected native session restore')
    },
    warmFavicons: () => {},
    onCommitted: () => {},
  })

  assert.throws(() => service.bootstrapEmptyWindow({
    initialUrl: 'radius://newtab/',
    offTheRecord: false,
    persistedSnapshot: {
      version: 3,
      tabs: [{ id: 'missing', url: 'https://missing.example/', title: 'Private title', metadata: { projectPath: '/private/project' } }],
      groups: [],
      activeTabId: 'missing',
    },
  }), (error: Error & { code?: string; diagnostics?: unknown }) => {
    assert.match(error.message, /native startup restore invariant failed: expected 1/)
    assert.equal(error.code, 'NATIVE_STARTUP_RESTORE_EMPTY')
    assert.deepEqual(error.diagnostics, {
      expectedTabs: 1,
      expectedGroups: 0,
      nativeTabs: 0,
      nativeHandles: 0,
      managedTabs: 0,
      nativeRevision: 9,
      membershipComplete: true,
      nativeValid: true,
    })
    assert.doesNotMatch(error.message + JSON.stringify(error.diagnostics), /missing\.example|Private title|\/private\/project/)
    return true
  })
  assert.equal(openCount, 0)
})

function startupConflictHarness() {
  const service = new RendererTabSessionRestoreService()
  const handles = [handle(11), handle(12)]
  let native = { ...nativeRestoreResult(handles, handles).snapshot, revision: 4, groups: [],
    states: handles.map((candidate) => ({ id: candidate.id, groupId: -1 })),
  } as BrowserShellElectronWebContentsCurrentWindowSnapshot
  const persisted: BrowserShellTabSessionSnapshot = { version: 3,
    tabs: [{ id: 'a', url: 'https://one.example/', metadata: { saved: 'a' } },
      { id: 'b', url: 'https://two.example/', metadata: { saved: 'b' } }],
    groups: [], activeTabId: 'a' }
  const transactions: BrowserShellElectronWebContentsTabTransaction[] = []
  const adopted: Array<{ id: number; seedFromNative?: boolean }> = []
  let beforeApply: (attempt: number) => void = () => {}
  let published = 0
  let reads = 0
  let current = workspaceSnapshot()
  service.bind({}, {
    tabManager: {
      adopt: (candidate, options) => adopted.push({ id: candidate.id, seedFromNative: options.seedFromNative }),
      batch: (operation) => operation(), foldNativeSnapshotOrder: () => true,
      list: () => handles, open: () => { throw new Error('must not create tabs') },
      allowChromeHistory: true, allowChromeSettings: true, allowChromeWebUI: true,
      browserName: 'Radius', browserLogo: '',
    },
    workspaceModel: { getLatest: () => current, restoreCommittedSnapshot: (_native, projection) => {
      current = workspaceSnapshot({ groups: projection.groups, splits: projection.splits })
      return true
    },
      publishCoherent: () => { published += 1 } },
    getCurrentWindowSnapshot: () => { reads += 1; return native },
    getContentViewKeybindingsPreloadPath: () => undefined, getContentWebPreferences: () => '',
    getNewtabPresentationSeed: () => null, restoreNativeSession: () => { throw new Error('no duplicate restore') },
    warmFavicons: () => {}, onCommitted: () => {},
    applyNativeTransaction: (transaction) => {
      transactions.push(transaction)
      beforeApply(transactions.length)
      assert.equal(transaction.expectedRevision, native.revision)
      native = { ...native, revision: native.revision + 1, states: native.states.map((state) => {
        const update = transaction.operations.find((op) => op.type === 'setTabMetadata' && op.tab.id === state.id)
        return update?.type === 'setTabMetadata' ? { ...state, metadata: update.metadata } : state
      }) }
      return { snapshot: native, acceptedRevision: native.revision, acceptedLayoutRevision: native.layoutRevision,
        createdTabs: {}, createdTabIds: {}, groupIds: {} }
    },
  })
  return {
    service, handles, persisted, transactions, adopted,
    native: () => native, reads: () => reads, published: () => published,
    setBeforeApply: (fn: typeof beforeApply) => { beforeApply = fn },
    change: (patch: Partial<typeof native>) => { native = { ...native, ...patch } },
    run: () => service.adoptPrecreated(handles, persisted),
  }
}

const revisionConflict = () => Object.assign(new Error('expected revision is stale'), { code: 'REVISION_CONFLICT' })

test('startup adoption rereads and rebuilds repairs after an unrelated native commit', () => {
  const h = startupConflictHarness()
  h.setBeforeApply((attempt) => {
    if (attempt === 1) { h.change({ revision: 5 }); throw revisionConflict() }
  })
  const outcome = h.run()
  assert.deepEqual(h.transactions.map((tx) => tx.expectedRevision), [4, 5])
  assert.equal(h.reads(), 2)
  assert.equal(h.published(), 1)
  assert.equal(outcome?.nativeSnapshot.revision, 6)
  assert.deepEqual(h.native().states.map((s) => s.metadata), [{ saved: 'a' }, { saved: 'b' }])
})

test('startup reconciliation preserves concurrent metadata and repairs only untouched tabs', () => {
  const h = startupConflictHarness()
  h.setBeforeApply((attempt) => {
    if (attempt === 1) {
      h.change({ revision: 5, states: [{ id: 11, metadata: { newer: true } }, { id: 12 }] })
      throw revisionConflict()
    }
  })
  const outcome = h.run()
  assert.deepEqual(h.transactions[1].operations.map((op) => op.type === 'setTabMetadata' ? op.tab.id : op.type), [12])
  assert.deepEqual(h.native().states.map((s) => s.metadata), [{ newer: true }, { saved: 'b' }])
  assert.deepEqual(outcome?.persistedSnapshot?.tabs[0].metadata, { newer: true }, 'chat adoption must also receive current metadata')
  assert.ok(h.adopted.every((entry) => entry.seedFromNative), 'do not re-seed persisted metadata after a conflict')
})

test('startup reconciliation does not recreate a tab removed by the competing native commit', () => {
  const h = startupConflictHarness()
  h.setBeforeApply((attempt) => {
    if (attempt === 1) {
      h.change({ revision: 5, ids: [12], handles: [h.handles[1]], states: [{ id: 12 }], activeTabId: 12 })
      throw revisionConflict()
    }
  })
  const outcome = h.run()
  assert.deepEqual(outcome?.restoredTabIds, [12])
  assert.equal(outcome?.activeTabId, 12)
  assert.deepEqual(h.adopted.map((entry) => entry.id), [12])
})

test('startup reconciliation stops when another writer has already applied all repairs', () => {
  const h = startupConflictHarness()
  h.setBeforeApply(() => {
    h.change({ revision: 5, states: [{ id: 11, metadata: { saved: 'a' } }, { id: 12, metadata: { saved: 'b' } }] })
    throw revisionConflict()
  })
  assert.equal(h.run()?.nativeSnapshot.revision, 5)
  assert.equal(h.transactions.length, 1)
  assert.equal(h.published(), 1)
})

test('startup reconciliation bounds conflicts and never retries ambiguous failures', () => {
  const h = startupConflictHarness()
  h.setBeforeApply(() => { h.change({ revision: h.native().revision + 1 }); throw revisionConflict() })
  assert.throws(h.run, { code: 'REVISION_CONFLICT' })
  assert.equal(h.transactions.length, 3)
  assert.equal(h.published(), 0)
  const ambiguous = startupConflictHarness()
  ambiguous.setBeforeApply(() => { throw new Error('expected revision is stale') })
  assert.throws(ambiguous.run, /expected revision/)
  assert.equal(ambiguous.transactions.length, 1)
  assert.equal(ambiguous.published(), 0)
})

test('startup rebase preserves a newer native layout rather than replaying the saved split', () => {
  const h = startupConflictHarness()
  h.persisted.layout = {
    slots: [{ id: 'saved', root: { kind: 'split', id: 'saved-split', axis: 'vertical',
      children: [{ kind: 'leaf', id: 'a', tabId: 'a' }, { kind: 'leaf', id: 'b', tabId: 'b' }], sizes: [0.5, 0.5] } }],
    activeSlotId: 'saved', focusedCellId: 'a',
  }
  const newerLayout = h.native().layout
  h.setBeforeApply((attempt) => {
    if (attempt === 1) { h.change({ revision: 5, layoutRevision: 5 }); throw revisionConflict() }
  })
  const outcome = h.run()
  assert.ok(h.transactions[0].operations.some((op) => op.type === 'setLayout'))
  assert.ok(h.transactions[1].operations.every((op) => op.type !== 'setLayout'))
  assert.deepEqual(outcome?.nativeSnapshot.layout, newerLayout)
})

test('startup rebase preserves concurrent native grouping through workspace adoption', () => {
  const h = startupConflictHarness()
  h.persisted.groups = [{ id: 'saved-group', nativeGroupId: 7, name: 'Saved group',
    collapsed: false, color: 'blue', createdAt: 20, tabIds: ['a', 'b'] }]
  h.setBeforeApply((attempt) => {
    if (attempt !== 1) return
    h.change({
      revision: 5,
      groups: [{ id: 42, groupId: 42, index: 0, collapsed: true, color: 'red', title: 'Current group', shared: false }],
      states: [{ id: 11, groupId: 42 }, { id: 12, groupId: 42 }],
    })
    throw revisionConflict()
  })
  const outcome = h.run()
  assert.ok(h.transactions[0].operations.some((op) => op.type === 'groupTabs'))
  assert.ok(h.transactions[1].operations.every((op) => op.type !== 'groupTabs'))
  assert.equal(outcome?.snapshot.groups.length, 1)
  assert.deepEqual(outcome?.snapshot.groups.map((group) => ({
    nativeGroupId: group.nativeGroupId, name: group.name, collapsed: group.collapsed, tabIds: group.tabIds,
  })), [{ nativeGroupId: 42, name: 'Current group', collapsed: true, tabIds: [11, 12] }])
})
