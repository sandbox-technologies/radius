import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RendererTabTearOutAdoptionService,
  type RendererTabTearOutAdoptionRuntimeBinding,
} from '../../src/renderer/features/tabs/runtime/renderer-tab-tear-out-adoption-service.ts'
import type { WebContentsHandle } from '../../src/renderer/features/tabs/runtime/tab-manager.ts'
import type {
  PendingTearOutAdoption,
  TearOutTabLayoutState,
} from '../../src/shared/tabs/tab-tearout.ts'
import type { WorkspaceSnapshot } from '../../src/renderer/features/tabs/workspace/tab-workspace-model.ts'

type MutableHandle = WebContentsHandle & { isDestroyed: boolean }

function handle(id: number): MutableHandle {
  return { id, isDestroyed: false } as MutableHandle
}

function nativeSnapshot(
  ids: readonly number[],
  handlesById: ReadonlyMap<number, MutableHandle>,
  overrides: Partial<BrowserShellElectronWebContentsCurrentWindowSnapshot> = {},
): BrowserShellElectronWebContentsCurrentWindowSnapshot {
  const activeTabId = overrides.activeTabId ?? ids[0] ?? null
  return {
    revision: 7,
    cause: { source: 'native', label: 'test.snapshot' },
    ids: [...ids],
    membershipComplete: true,
    activeTabId,
    handles: ids.map((id) => handlesById.get(id)).filter(Boolean) as MutableHandle[],
    states: ids.map((id) => ({
      id,
      highlighted: id === activeTabId,
      groupId: -1,
      pinned: false,
    })) as Array<ElectronWebContentsObservedState & { id: number }>,
    groups: [],
    layout: {
      slots: ids.map((id) => ({
        id: `slot-${id}`,
        root: { kind: 'leaf', id: `cell-${id}`, tabId: id },
      })),
      activeSlotId: activeTabId === null ? null : `slot-${activeTabId}`,
      focusedCellId: activeTabId === null ? null : `cell-${activeTabId}`,
    },
    layoutRevision: 3,
    validation: { valid: true, errors: [] },
    ...overrides,
  }
}

function tabSnapshot(tabId: number, active = true) {
  return {
    active,
    favicons: [],
    tabId,
    title: `Tab ${tabId}`,
    url: `https://example.com/${tabId}`,
    webContentsId: tabId,
  }
}

function splitLayout(): TearOutTabLayoutState {
  return {
    slots: [{
      id: 'source-slot',
      metadata: { slot: 'preserved' },
      root: {
        kind: 'split',
        id: 'source-split',
        axis: 'vertical',
        sizes: [0.31, 0.69],
        metadata: { split: 'preserved' },
        children: [
          { kind: 'leaf', id: 'source-cell-42', tabId: 42, metadata: { pane: 'top' } },
          { kind: 'leaf', id: 'source-cell-43', tabId: 43, metadata: { pane: 'bottom' } },
        ],
      },
    }],
    activeSlotId: 'source-slot',
    focusedCellId: 'source-cell-43',
  }
}

function pendingTab(
  tabIds: readonly number[],
  options: {
    grabbedTabId?: number
    insertionIndex?: number
    layout?: TearOutTabLayoutState
    sourceRevision?: number
  } = {},
): PendingTearOutAdoption {
  const grabbedTabId = options.grabbedTabId ?? tabIds[0]!
  const tabs = tabIds.map((tabId) => tabSnapshot(tabId, tabId === grabbedTabId))
  return {
    previewSessionId: 'preview-1',
    sourceRevision: options.sourceRevision ?? 41,
    tab: tabs.find((tab) => tab.tabId === grabbedTabId),
    ...(tabs.length > 1 ? { tabs } : {}),
    ...(options.layout ? { layout: options.layout } : {}),
    transferToken: 'transfer-1',
    ...(options.insertionIndex === undefined ? {} : { insertionIndex: options.insertionIndex }),
  }
}

function createHarness(
  pending: PendingTearOutAdoption,
  options: { failTransfer?: boolean; pendingInitially?: boolean } = {},
) {
  const prewarm = handle(1)
  const transferredIds = pending.group
    ? pending.group.tabs.map((tab) => tab.webContentsId)
    : (pending.tabs ?? (pending.tab ? [pending.tab] : [])).map((tab) => tab.webContentsId)
  const handlesById = new Map<number, MutableHandle>([
    [prewarm.id, prewarm],
    ...transferredIds.map((id) => [id, handle(id)] as const),
  ])
  let managerHandles: MutableHandle[] = [prewarm]
  let currentNativeSnapshot = nativeSnapshot([prewarm.id], handlesById)
  let workspace: WorkspaceSnapshot = {
    workspaceRevision: 1,
    nativeRevision: currentNativeSnapshot.revision,
    nativeLayoutRevision: currentNativeSnapshot.layoutRevision,
    orderedTabIds: [prewarm.id],
    displayTabIds: [prewarm.id],
    statesById: new Map([[prewarm.id, currentNativeSnapshot.states[0]]]),
    activeTabId: prewarm.id,
    groups: [],
    sections: [],
    splits: currentNativeSnapshot.layout,
    cause: null,
  }
  const calls: unknown[][] = []
  let pendingAvailable = options.pendingInitially === true
  let pendingListener: ((payload: { previewSessionId: string }) => void) | null = null

  const binding: RendererTabTearOutAdoptionRuntimeBinding = {
    browserShell: {
      consumePendingTabTearOut: async () => {
        calls.push(['consume'])
        pendingAvailable = false
        return pending
      },
      hasPendingTabTearOut: () => pendingAvailable,
      markTabTearOutTargetAdopted: async (request) => {
        calls.push(['ack', request])
      },
      markTabTearOutTargetFailed: async (request) => {
        calls.push(['nack', request])
        return true
      },
      onTabTearOutPendingAdoption: (listener) => {
        calls.push(['subscribe-pending'])
        pendingListener = listener
        return () => {
          calls.push(['unsubscribe-pending'])
          if (pendingListener === listener) pendingListener = null
        }
      },
    },
    markSourceTabsAdopted: (tabIds) => calls.push(['source-adopted', tabIds]),
    nativeWindow: {
      getCurrentWindowSnapshot: () => {
        calls.push(['snapshot', currentNativeSnapshot.ids])
        return currentNativeSnapshot
      },
      transferTabsIntoCurrentWindow: (ids, transferOptions) => {
        calls.push(['transfer', ids, transferOptions])
        assert.equal(transferOptions?.expectedRevision, currentNativeSnapshot.revision)
        if (options.failTransfer) {
          return {
            handles: [],
            snapshot: currentNativeSnapshot,
            acceptedRevision: currentNativeSnapshot.revision,
            acceptedLayoutRevision: currentNativeSnapshot.layoutRevision,
          }
        }

        const transferredHandles = ids
          .map((ref) => handlesById.get(Number(ref)))
          .filter(Boolean) as MutableHandle[]
        const retainedIds = transferOptions?.replaceCurrentTabs
          ? []
          : [...currentNativeSnapshot.ids]
        const insertionIndex = transferOptions?.index ?? retainedIds.length
        retainedIds.splice(insertionIndex, 0, ...transferredHandles.map((entry) => entry.id))
        const activeTabId = Number(transferOptions?.activeTab)
        const groupId = transferOptions?.group?.groupId ?? 9
        currentNativeSnapshot = nativeSnapshot(retainedIds, handlesById, {
          activeTabId: Number.isFinite(activeTabId) ? activeTabId : retainedIds[0] ?? null,
          revision: currentNativeSnapshot.revision + 1,
          layoutRevision: currentNativeSnapshot.layoutRevision + 1,
          ...(transferOptions?.layout ? { layout: transferOptions.layout } : {}),
          ...(transferOptions?.group
            ? {
                groups: [{
                  id: groupId,
                  groupId,
                  windowId: 1,
                  collapsed: transferOptions.group.collapsed ?? false,
                  color: transferOptions.group.color ?? 'grey',
                  title: transferOptions.group.title,
                  metadata: transferOptions.group.metadata,
                  shared: false,
                }],
                states: retainedIds.map((id) => ({
                  id,
                  highlighted: id === activeTabId,
                  groupId: transferredIds.includes(id) ? groupId : -1,
                  pinned: false,
                })),
              }
            : {}),
        })
        return {
          handles: transferredHandles,
          snapshot: currentNativeSnapshot,
          acceptedRevision: currentNativeSnapshot.revision,
          acceptedLayoutRevision: currentNativeSnapshot.layoutRevision,
        }
      },
      resolveHandlesById: (ids) => ids
        .map((id) => handlesById.get(id))
        .filter(Boolean) as MutableHandle[],
    },
    now: () => 100,
    tabManager: {
      adopt: (target) => {
        if (!managerHandles.some((candidate) => candidate.id === target.id)) {
          managerHandles.push(target as MutableHandle)
        }
      },
      foldNativeSnapshotOrder: (ids, knownHandles = []) => {
        const knownById = new Map(knownHandles.map((entry) => [entry.id, entry as MutableHandle]))
        managerHandles = ids
          .map((id) => knownById.get(id) ?? handlesById.get(id))
          .filter(Boolean) as MutableHandle[]
        calls.push(['fold-order', ids])
        return true
      },
      list: () => managerHandles,
    },
    workspaceModel: {
      foldNativeCommit: (commit, containers) => {
        calls.push(['fold-workspace', commit.revision, commit.layoutRevision, commit.ids])
        if (
          commit.revision < workspace.nativeRevision ||
          (commit.revision === workspace.nativeRevision && commit.layoutRevision < workspace.nativeLayoutRevision)
        ) {
          return false
        }
        workspace = {
          ...workspace,
          workspaceRevision: workspace.workspaceRevision + 1,
          nativeRevision: commit.revision,
          nativeLayoutRevision: commit.layoutRevision,
          orderedTabIds: [...commit.ids],
          displayTabIds: [...commit.ids],
          statesById: commit.statesById ?? workspace.statesById,
          activeTabId: commit.activeTabId,
          ...containers,
          cause: commit.cause ?? null,
        }
        return true
      },
      getLatest: () => workspace,
    },
  }

  return {
    binding,
    calls,
    managerHandles: () => managerHandles,
    publishPending: () => {
      pendingAvailable = true
      pendingListener?.({ previewSessionId: pending.previewSessionId })
    },
    workspace: () => workspace,
  }
}

test('a main-committed transfer only attaches its cached native projection, even if renderer transfer is unavailable', async () => {
  const pending = pendingTab([42])
  pending.nativeCommit = { tabIds: [42], revision: 8, sourceRevision: 42 }
  const harness = createHarness(pending)
  const target = handle(42), handles = new Map([[42, target]])
  harness.binding.nativeWindow.getCurrentWindowSnapshot = () => nativeSnapshot([42], handles, { revision: 8 })
  harness.binding.nativeWindow.transferTabsIntoCurrentWindow = () => { throw Error('Renderer must never mutate ownership') }
  const service = new RendererTabTearOutAdoptionService()
  service.bind({}, harness.binding)
  assert.equal(await service.consumePendingAdoption(), true)
  assert.deepEqual(harness.managerHandles().map(handle => handle.id), [42])
  assert.equal(harness.calls.filter(call => call[0] === 'ack').length, 1)
  assert.equal(harness.calls.some(call => call[0] === 'transfer' || call[0] === 'nack'), false)
})

test('a missing main-committed projection never replays transfer or returns ownership to the source', async () => {
  const pending = pendingTab([42])
  pending.nativeCommit = { tabIds: [42], revision: 8, sourceRevision: 42 }
  const harness = createHarness(pending)
  const service = new RendererTabTearOutAdoptionService()
  service.bind({}, harness.binding)
  assert.equal(await service.consumePendingAdoption(), false)
  assert.equal(harness.calls.some(call => ['ack', 'transfer', 'nack'].includes(String(call[0]))), false)
})

test('pending adoption availability is owned by the service instead of a React effect', async () => {
  const harness = createHarness(pendingTab([42]), { pendingInitially: true })
  const service = new RendererTabTearOutAdoptionService()
  const owner = {}

  service.bind(owner, harness.binding)
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(harness.calls.filter((call) => call[0] === 'subscribe-pending').length, 1)
  assert.equal(harness.calls.filter((call) => call[0] === 'consume').length, 1)
  assert.equal(harness.calls.filter((call) => call[0] === 'transfer').length, 1)

  harness.publishPending()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(harness.calls.filter((call) => call[0] === 'consume').length, 2)

  assert.equal(service.release(owner), true)
  assert.equal(harness.calls.filter((call) => call[0] === 'unsubscribe-pending').length, 1)
  harness.publishPending()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(harness.calls.filter((call) => call[0] === 'consume').length, 2)
})

test('new-window adoption uses one fenced transfer that replaces prewarmed tabs', async () => {
  const harness = createHarness(pendingTab([42], { sourceRevision: 41 }))
  const service = new RendererTabTearOutAdoptionService()
  service.bind({}, harness.binding)

  assert.equal(await service.consumePendingAdoption(), true)
  const transfers = harness.calls.filter((call) => call[0] === 'transfer')
  assert.equal(transfers.length, 1)
  assert.deepEqual(transfers[0]?.[1], [42])
  assert.deepEqual(transfers[0]?.[2], {
    expectedRevision: 7,
    expectedSourceRevision: 41,
    replaceCurrentTabs: true,
    activeTab: 42,
    cause: { source: 'radius', label: 'runtime.transfer-pending-tearout-tab' },
  })
  assert.deepEqual(harness.workspace().orderedTabIds, [42])
  assert.deepEqual(harness.managerHandles().map((entry) => entry.id), [42])
  const foldIndex = harness.calls.findIndex((call) => call[0] === 'fold-workspace')
  const orderIndex = harness.calls.findIndex((call) => call[0] === 'fold-order')
  const ackIndex = harness.calls.findIndex((call) => call[0] === 'ack')
  assert.ok(foldIndex >= 0)
  assert.ok(orderIndex > foldIndex)
  assert.ok(ackIndex > orderIndex)
  assert.deepEqual(harness.calls.at(-1), [
    'ack',
    { previewSessionId: 'preview-1', transferToken: 'transfer-1' },
  ])
})

test('existing-window adoption fences the target revision and clamps its insertion index', async () => {
  const harness = createHarness(pendingTab([42], { insertionIndex: 99, sourceRevision: 52 }))
  const service = new RendererTabTearOutAdoptionService()
  service.bind({}, harness.binding)

  assert.equal(await service.consumePendingAdoption(), true)
  const transferOptions = harness.calls.find((call) => call[0] === 'transfer')?.[2] as
    BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowOptions
  assert.equal(transferOptions.index, 1)
  assert.equal(transferOptions.expectedRevision, 7)
  assert.equal(transferOptions.expectedSourceRevision, 52)
  assert.equal(transferOptions.replaceCurrentTabs, false)
  assert.deepEqual(harness.workspace().orderedTabIds, [1, 42])
})

test('failed transfer preserves target state and does not acknowledge', async () => {
  const harness = createHarness(pendingTab([42]), { failTransfer: true })
  const service = new RendererTabTearOutAdoptionService()
  service.bind({}, harness.binding)

  assert.equal(await service.consumePendingAdoption(), false)
  assert.deepEqual(harness.managerHandles().map((entry) => entry.id), [1])
  assert.equal(harness.calls.filter((call) => call[0] === 'transfer').length, 1)
  assert.equal(harness.calls.some((call) => call[0] === 'ack'), false)
  assert.equal(harness.calls.filter((call) => call[0] === 'nack').length, 1)
})

test('a native session rejection is reported so main can release the source', async () => {
  const harness = createHarness(pendingTab([42]))
  harness.binding.nativeWindow.transferTabsIntoCurrentWindow = () => {
    throw new Error('Cannot transfer tabs across sessions')
  }
  const service = new RendererTabTearOutAdoptionService()
  service.bind({}, harness.binding)
  assert.equal(await service.consumePendingAdoption(), false)
  assert.equal(harness.calls.filter((call) => call[0] === 'nack').length, 1)
  assert.equal(harness.calls.some((call) => call[0] === 'ack'), false)
  assert.deepEqual(harness.managerHandles().map((entry) => entry.id), [1])
})

test('split-block adoption forwards the exact source layout and focused tab in one call', async () => {
  const layout = splitLayout()
  const harness = createHarness(pendingTab([42, 43], {
    grabbedTabId: 42,
    layout,
    sourceRevision: 61,
  }))
  const service = new RendererTabTearOutAdoptionService()
  service.bind({}, harness.binding)

  assert.equal(await service.consumePendingAdoption(), true)
  const transfers = harness.calls.filter((call) => call[0] === 'transfer')
  assert.equal(transfers.length, 1)
  const transferOptions = transfers[0]?.[2] as
    BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowOptions
  assert.equal(transferOptions.expectedRevision, 7)
  assert.equal(transferOptions.expectedSourceRevision, 61)
  assert.equal(transferOptions.activeTab, 43)
  assert.deepEqual(transferOptions.layout, layout)
  assert.deepEqual(harness.workspace().splits, layout)
  assert.equal(harness.workspace().activeTabId, 43)
  assert.equal(harness.calls.some((call) => call[0] === 'transaction'), false)
})

test('existing-window split adoption merges the transferred slot with target layout', async () => {
  const layout = splitLayout()
  const harness = createHarness(pendingTab([42, 43], {
    grabbedTabId: 42,
    insertionIndex: 1,
    layout,
    sourceRevision: 62,
  }))
  const service = new RendererTabTearOutAdoptionService()
  service.bind({}, harness.binding)

  assert.equal(await service.consumePendingAdoption(), true)
  const transferOptions = harness.calls.find((call) => call[0] === 'transfer')?.[2] as
    BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowOptions
  assert.deepEqual(transferOptions.layout, {
    slots: [
      {
        id: 'slot-1',
        root: { kind: 'leaf', id: 'cell-1', tabId: 1 },
      },
      ...layout.slots,
    ],
    activeSlotId: 'source-slot',
    focusedCellId: 'source-cell-43',
  })
  assert.deepEqual(harness.workspace().orderedTabIds, [1, 42, 43])
})

test('group adoption forwards preserved group id and product metadata in the transfer', async () => {
  const metadata = { radius: { group: { id: 'group-product', name: 'Moved group', createdAt: 123, pinned: true } } }
  const pending: PendingTearOutAdoption = {
    previewSessionId: 'preview-1',
    sourceRevision: 73,
    group: {
      collapsed: true,
      color: 'blue',
      id: 'group-product',
      name: 'Moved group',
      nativeGroupId: 77,
      metadata,
      tabs: [tabSnapshot(42, false), tabSnapshot(43)],
    },
    transferToken: 'transfer-1',
  }
  const harness = createHarness(pending)
  const service = new RendererTabTearOutAdoptionService()
  service.bind({}, harness.binding)

  assert.equal(await service.consumePendingAdoption(), true)
  const transfers = harness.calls.filter((call) => call[0] === 'transfer')
  assert.equal(transfers.length, 1)
  const transferOptions = transfers[0]?.[2] as
    BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowOptions
  assert.equal(transferOptions.expectedRevision, 7)
  assert.equal(transferOptions.expectedSourceRevision, 73)
  assert.equal(transferOptions.activeTab, 43)
  assert.equal(transferOptions.group?.groupId, 77)
  assert.equal(transferOptions.group?.collapsed, true)
  assert.equal(transferOptions.group?.color, 'blue')
  assert.equal(transferOptions.group?.title, 'Moved group')
  assert.deepEqual(transferOptions.group?.metadata, metadata)
  assert.equal(
    ((transferOptions.group?.metadata as { radius?: { group?: { id?: string } } })
      ?.radius?.group?.id),
    'group-product',
  )
  assert.deepEqual(harness.workspace().groups[0]?.tabIds, [42, 43])
  assert.equal(harness.calls.some((call) => call[0] === 'transaction'), false)
  assert.equal(harness.calls.some((call) => call[0] === 'group-move'), false)
})

test('concurrent consume requests share one atomic transfer operation', async () => {
  const harness = createHarness(pendingTab([42]))
  const service = new RendererTabTearOutAdoptionService()
  service.bind({}, harness.binding)

  const [first, second] = await Promise.all([
    service.consumePendingAdoption(),
    service.consumePendingAdoption(),
  ])

  assert.deepEqual([first, second], [true, true])
  assert.equal(harness.calls.filter((call) => call[0] === 'consume').length, 1)
  assert.equal(harness.calls.filter((call) => call[0] === 'transfer').length, 1)
})

test('a released owner cannot transfer or acknowledge a late pending adoption', async () => {
  const pending = pendingTab([42])
  const harness = createHarness(pending)
  const service = new RendererTabTearOutAdoptionService()
  const owner = {}
  let resolvePending: ((value: PendingTearOutAdoption) => void) | null = null
  harness.binding.browserShell.consumePendingTabTearOut = () => new Promise((resolve) => {
    resolvePending = resolve
  })
  service.bind(owner, harness.binding)

  const consume = service.consumePendingAdoption()
  assert.equal(service.release(owner), true)
  assert.ok(resolvePending)
  resolvePending(pending)

  assert.equal(await consume, false)
  assert.equal(harness.calls.some((call) => call[0] === 'transfer'), false)
  assert.equal(harness.calls.some((call) => call[0] === 'ack'), false)
})

test('a completed transfer token is acknowledged idempotently without another native transfer', async () => {
  const harness = createHarness(pendingTab([42]))
  const service = new RendererTabTearOutAdoptionService()
  service.bind({}, harness.binding)

  assert.equal(await service.consumePendingAdoption(), true)
  assert.equal(await service.consumePendingAdoption(), true)

  assert.equal(harness.calls.filter((call) => call[0] === 'transfer').length, 1)
  assert.equal(harness.calls.filter((call) => call[0] === 'ack').length, 2)
})

test('forwards browser-minted nativeTransferToken to transferTabsIntoCurrentWindow for tabs and groups', async () => {
  const tabPending: PendingTearOutAdoption = {
    ...pendingTab([42, 43]),
    nativeTransferToken: 'electron-token-tab-block',
  }
  const tabHarness = createHarness(tabPending)
  const tabService = new RendererTabTearOutAdoptionService()
  tabService.bind({}, tabHarness.binding)

  assert.equal(await tabService.consumePendingAdoption(), true)
  const tabTransfer = tabHarness.calls.find((call) => call[0] === 'transfer')
  assert.equal(
    (tabTransfer?.[2] as BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowOptions)
      ?.transferToken,
    'electron-token-tab-block',
  )

  const groupPending: PendingTearOutAdoption = {
    previewSessionId: 'preview-group',
    sourceRevision: 12,
    group: {
      collapsed: false,
      color: 'green',
      id: 'group-token',
      name: 'Token Group',
      nativeGroupId: 55,
      tabs: [tabSnapshot(51, false), tabSnapshot(52)],
    },
    transferToken: 'correlation-group-1',
    nativeTransferToken: 'electron-token-group',
  }
  const groupHarness = createHarness(groupPending)
  const groupService = new RendererTabTearOutAdoptionService()
  groupService.bind({}, groupHarness.binding)

  assert.equal(await groupService.consumePendingAdoption(), true)
  const groupTransfer = groupHarness.calls.find((call) => call[0] === 'transfer')
  assert.equal(
    (groupTransfer?.[2] as BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowOptions)
      ?.transferToken,
    'electron-token-group',
  )
})
