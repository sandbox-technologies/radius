import assert from 'node:assert/strict'
import test from 'node:test'

import type { NativeBrowserShellTabsSourceSnapshot } from '../../src/renderer/features/native-shell/native-browser-shell-tabs-source.ts'
import type { BrowserTab } from '../../src/renderer/features/tabs/runtime/browser-tab-model.ts'
import {
  RendererTabSessionPersistenceService,
  type RendererTabSessionPersistenceDependencies,
} from '../../src/renderer/features/tabs/runtime/renderer-tab-session-persistence-service.ts'

function browserTab(tabId: number, url: string, active: boolean): BrowserTab {
  return {
    tabId,
    openerTabId: -1,
    webContentsId: tabId,
    rendererWebContentsId: tabId,
    browserTabId: tabId,
    browserOpenerTabId: -1,
    browserWindowId: 1,
    url,
    title: `Tab ${tabId}`,
    active,
    pinned: false,
    highlighted: active,
    groupId: -1,
    frozen: false,
    discarded: false,
    needsAttention: false,
    autoDiscardable: true,
    audible: false,
    muted: false,
    mediaCapture: {},
    materialized: true,
    loading: false,
    loadProgress: 1,
    canGoBack: false,
    canGoForward: false,
    devToolsOpened: false,
    favicons: [],
  }
}

test('a main-owned window never attaches the legacy renderer persistence lifecycle', () => {
  const forbidden = (): never => { throw new Error('Legacy persistence must remain detached') }
  const service = new RendererTabSessionPersistenceService({
    nativePersistenceOwned: () => true,
    agentOwnership: {getVersion:forbidden,ownedTabIds:forbidden,subscribe:forbidden},
    clearTimer: forbidden, completeFlush: forbidden, getCurrentWindowSnapshot: forbidden,
    saveSnapshot: forbidden, scheduleTimer: forbidden, subscribeFlush: forbidden,
  })
  service.bind({}, {getSnapshot:forbidden,subscribe:forbidden}, {offTheRecord:false})
})

test('tab session persistence debounces authoritative revisions and excludes agent-owned tabs', async () => {
  const firstHandle = {
    id: 1,
    navigationHistory: {
      getActiveIndex: () => 1,
      getAllEntries: () => [
        { url: 'https://one.test/start', title: 'Start' },
        { url: 'https://one.test/', title: 'One' },
      ],
    },
  }
  const secondHandle = { id: 2 }
  let sourceSnapshot = {
    ready: true,
    workspaceRevision: 1,
    activeTabId: 1,
    tabs: [
      browserTab(1, 'https://one.test/', true),
      browserTab(2, 'https://agent.test/', false),
    ],
    tabGroups: [],
    getWebContentsById: (tabId: number) => (
      tabId === 1 ? firstHandle : tabId === 2 ? secondHandle : null
    ),
  } as unknown as NativeBrowserShellTabsSourceSnapshot
  const sourceListeners = new Set<() => void>()
  const source = {
    getSnapshot: () => sourceSnapshot,
    subscribe: (listener: () => void) => {
      sourceListeners.add(listener)
      return () => sourceListeners.delete(listener)
    },
  }
  let ownershipVersion = 1
  const ownershipListeners = new Set<() => void>()
  let nextTimerId = 0
  const timers = new Map<number, () => void>()
  const saved: unknown[] = []
  let flushListener: ((requestId: string) => void) | null = null
  const flushResults: Array<[string, boolean]> = []
  let resolveFlush: (() => void) | null = null
  const flushCompleted = new Promise<void>((resolve) => {
    resolveFlush = resolve
  })
  const dependencies: RendererTabSessionPersistenceDependencies = {
    agentOwnership: {
      getVersion: () => ownershipVersion,
      ownedTabIds: () => new Set([2]),
      subscribe: (listener) => {
        ownershipListeners.add(listener)
        return () => ownershipListeners.delete(listener)
      },
    },
    clearTimer: (timer) => { timers.delete(timer as unknown as number) },
    completeFlush: (requestId, ok) => {
      flushResults.push([requestId, ok])
      resolveFlush?.()
    },
    getCurrentWindowSnapshot: () => ({
      ids: [1, 2],
      activeTabId: 1,
      states: [
        { id: 1, url: 'https://one.test/', highlighted: true, groupId: -1 },
        { id: 2, url: 'https://agent.test/', highlighted: false, groupId: -1 },
      ],
      groups: [],
      layout: {
        slots: [
          { id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } },
          { id: 'slot-2', root: { kind: 'leaf', id: 'cell-2', tabId: 2 } },
        ],
        activeSlotId: 'slot-1',
        focusedCellId: 'cell-1',
      },
      validation: { valid: true },
      revision: 4,
      layoutRevision: 3,
      handles: [firstHandle, secondHandle],
    } as unknown as BrowserShellElectronWebContentsCurrentWindowSnapshot),
    saveSnapshot: async (snapshot) => {
      saved.push(snapshot)
      return true
    },
    scheduleTimer: (callback) => {
      nextTimerId += 1
      timers.set(nextTimerId, callback)
      return nextTimerId as unknown as ReturnType<typeof globalThis.setTimeout>
    },
    subscribeFlush: (listener) => {
      flushListener = listener
      return () => { flushListener = null }
    },
  }
  const service = new RendererTabSessionPersistenceService(dependencies)
  const owner = {}

  service.bind(owner, source, { offTheRecord: false })
  assert.equal(timers.size, 1)

  sourceSnapshot = { ...sourceSnapshot, workspaceRevision: 2 }
  for (const listener of sourceListeners) listener()
  assert.equal(timers.size, 1)
  ownershipVersion += 1
  for (const listener of ownershipListeners) listener()
  assert.equal(timers.size, 1)

  const scheduledSave = [...timers.values()][0]
  timers.clear()
  scheduledSave?.()
  await Promise.resolve()
  await Promise.resolve()

  const savedSnapshot = saved[0] as { tabs?: Array<{ url?: string; navigationHistory?: unknown }> }
  assert.deepEqual(savedSnapshot.tabs?.map((tab) => tab.url), ['https://one.test/'])
  assert.deepEqual(savedSnapshot.tabs?.[0]?.navigationHistory, {
    activeIndex: 1,
    entries: [
      { url: 'https://one.test/start', title: 'Start' },
      { url: 'https://one.test/', title: 'One' },
    ],
  })

  flushListener?.('flush-1')
  await flushCompleted
  assert.deepEqual(flushResults, [['flush-1', true]])
  assert.equal(saved.length, 2)

  sourceSnapshot = {
    ...sourceSnapshot,
    tabs: sourceSnapshot.tabs.map((tab) => tab.tabId === 1
      ? { ...tab, metadata: { electronPersistentTab: { id: 'persistent-1' } } }
      : tab),
  }
  for (const listener of sourceListeners) listener()
  assert.equal(timers.size, 1, 'late persistent metadata must save without a workspace revision change')
  const markerSave = [...timers.values()][0]
  timers.clear()
  markerSave?.()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(saved.length, 3)
  for (const listener of sourceListeners) listener()
  assert.equal(timers.size, 0, 'the same metadata receipt should not schedule another save')

  assert.equal(service.release(owner), true)
  assert.equal(sourceListeners.size, 0)
  assert.equal(ownershipListeners.size, 0)
  assert.equal(flushListener, null)
})

test('tab session persistence remains inert for private windows', () => {
  let subscribed = 0
  let scheduled = 0
  const service = new RendererTabSessionPersistenceService({
    agentOwnership: {
      getVersion: () => 0,
      ownedTabIds: () => new Set(),
      subscribe: () => {
        subscribed += 1
        return () => {}
      },
    },
    clearTimer: () => {},
    completeFlush: () => {},
    getCurrentWindowSnapshot: () => {
      throw new Error('private persistence must not read native tabs')
    },
    saveSnapshot: async () => {
      throw new Error('private persistence must not save')
    },
    scheduleTimer: () => {
      scheduled += 1
      return 1 as unknown as ReturnType<typeof globalThis.setTimeout>
    },
    subscribeFlush: () => {
      subscribed += 1
      return () => {}
    },
  })
  const owner = {}
  service.bind(owner, {
    getSnapshot: () => ({
      ready: true,
      workspaceRevision: 1,
    } as unknown as NativeBrowserShellTabsSourceSnapshot),
    subscribe: () => {
      subscribed += 1
      return () => {}
    },
  }, { offTheRecord: true })

  assert.equal(subscribed, 0)
  assert.equal(scheduled, 0)
  assert.equal(service.release(owner), true)
})

test('86-tab activation saves reuse native receipts and refresh only changed navigation histories', async () => {
  const historyReads = new Map<number, number>()
  const handles = Array.from({ length: 86 }, (_, index) => Object.assign(new EventTarget(), {
    id: index + 1,
    activeIndex: 0,
    entries: [{ url: `https://tab-${index + 1}.test/` }],
    navigationHistory: {
      getActiveIndex: () => 0,
      getAllEntries: () => [] as Array<{ url: string }>,
    },
  }))
  for (const handle of handles) handle.navigationHistory = {
    getActiveIndex: () => handle.activeIndex,
    getAllEntries: () => {
      historyReads.set(handle.id, (historyReads.get(handle.id) ?? 0) + 1)
      return handle.entries
    },
  }
  let sourceSnapshot = {
    ready: true, workspaceRevision: 1, nativeRevision: 1, nativeLayoutRevision: 1,
    activeTabId: 1,
    tabs: handles.map(handle => browserTab(handle.id, handle.entries[0].url, handle.id === 1)),
    tabGroups: [], getWebContentsById: (id: number) => handles.find(handle => handle.id === id),
  } as unknown as NativeBrowserShellTabsSourceSnapshot
  const nativeSnapshot = () => ({
    revision: sourceSnapshot.nativeRevision, layoutRevision: 1,
    ids: handles.map(handle => handle.id), activeTabId: sourceSnapshot.activeTabId,
    states: sourceSnapshot.tabs.map(tab => ({ id: tab.tabId, url: tab.url, groupId: -1, highlighted: tab.active })),
    groups: [], handles,
    layout: {
      slots: handles.map(handle => ({ id: `slot-${handle.id}`, root: { kind: 'leaf', id: `cell-${handle.id}`, tabId: handle.id } })),
      activeSlotId: `slot-${sourceSnapshot.activeTabId}`, focusedCellId: `cell-${sourceSnapshot.activeTabId}`,
    }, validation: { valid: true },
  } as unknown as BrowserShellElectronWebContentsCurrentWindowSnapshot)
  let nativeReads = 0
  let scheduled: (() => void) | null = null
  let notifySource = () => {}
  let acceptNative: (snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot) => void = () => {}
  let flush: (requestId: string) => void = () => {}
  const saved: Array<{ tabs: Array<{ navigationHistory?: unknown }> }> = []
  const service = new RendererTabSessionPersistenceService({
    agentOwnership: { getVersion: () => 0, ownedTabIds: () => new Set(), subscribe: () => () => {} },
    clearTimer: () => { scheduled = null }, completeFlush: () => {},
    getCurrentWindowSnapshot: () => { nativeReads++; return nativeSnapshot() },
    saveSnapshot: async snapshot => { saved.push(snapshot); return true },
    scheduleTimer: callback => { scheduled = callback; return 1 as unknown as ReturnType<typeof setTimeout> },
    subscribeFlush: listener => { flush = listener; return () => {} },
    subscribeNativeSnapshot: listener => { acceptNative = listener; return () => {} },
  })
  const owner = {}
  service.bind(owner, { getSnapshot: () => sourceSnapshot, subscribe: listener => { notifySource = listener; return () => {} } }, { offTheRecord: false })
  const save = async () => {
    assert.ok(scheduled)
    const callback = scheduled
    scheduled = null
    callback()
    await Promise.resolve()
  }
  await save()
  assert.equal(nativeReads, 1)
  assert.equal([...historyReads.values()].reduce((sum, count) => sum + count, 0), 86)
  for (const activeTabId of [2, 3, 1]) {
    sourceSnapshot = { ...sourceSnapshot, workspaceRevision: sourceSnapshot.workspaceRevision + 1,
      nativeRevision: sourceSnapshot.nativeRevision + 1, activeTabId,
      tabs: sourceSnapshot.tabs.map(tab => ({ ...tab, active: tab.tabId === activeTabId })) }
    acceptNative(nativeSnapshot())
    notifySource()
    await save()
  }
  assert.equal(nativeReads, 1, 'accepted activation snapshots need no synchronous native reread')
  assert.ok([...historyReads.values()].every(count => count === 1), 'selection preserves every cached back/forward stack')

  const background = handles[70]
  background.entries.push({ url: 'https://new.test/' })
  background.activeIndex = 1
  background.dispatchEvent(new Event('did-navigate-in-page'))
  await save()
  assert.equal(historyReads.get(background.id), 2)
  assert.equal(historyReads.get(1), 1)
  assert.deepEqual(saved.at(-1)?.tabs[70].navigationHistory, { activeIndex: 1, entries: background.entries })

  // A close/quit request can arrive before the renderer receives navigation.
  background.entries.push({ url: 'https://last-committed.test/' })
  background.activeIndex = 2
  flush('shutdown')
  await Promise.resolve()
  assert.equal(nativeReads, 2, 'explicit flush reads fresh native state')
  assert.equal(historyReads.get(background.id), 3, 'flush reads through cached histories')
  assert.deepEqual(saved.at(-1)?.tabs[70].navigationHistory, { activeIndex: 2, entries: background.entries })
  service.release(owner)
  background.dispatchEvent(new Event('did-navigate'))
  assert.equal(scheduled, null, 'retired handles cannot schedule saves')
})
