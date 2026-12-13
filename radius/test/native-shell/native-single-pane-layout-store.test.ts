import assert from 'node:assert/strict'
import test from 'node:test'

import type { TabSlotView } from '../../src/renderer/features/tabs/lib/tab-slots.ts'
import {
  NativeSinglePaneLayoutStore,
  type NativeSinglePanePresentation,
} from '../../src/renderer/features/native-shell/native-single-pane-layout-store.ts'
import {
  NativeSplitPaneToolbarStore,
  nativeFocusedSplitPaneTarget,
  nativePaneToolbarTargetWebContentsId,
} from '../../src/renderer/features/native-shell/native-split-pane-toolbar-store.ts'

function singleTabSlot(tabId: number): TabSlotView {
  const leaf = { kind: 'leaf' as const, id: `cell-${tabId}`, tabId }
  return {
    slotId: `slot-${tabId}`,
    root: leaf,
    leaves: [leaf],
    active: true,
    split: false,
  }
}

function splitSlot(leftTabId: number, rightTabId: number): TabSlotView {
  const left = { kind: 'leaf' as const, id: `cell-${leftTabId}`, tabId: leftTabId }
  const right = { kind: 'leaf' as const, id: `cell-${rightTabId}`, tabId: rightTabId }
  return {
    slotId: 'slot-split',
    root: {
      kind: 'split',
      id: 'split-1',
      axis: 'horizontal',
      children: [left, right],
    },
    leaves: [left, right],
    active: true,
    split: true,
  }
}

function presentation(
  overrides: Partial<NativeSinglePanePresentation> = {},
): NativeSinglePanePresentation {
  return {
    ready: true,
    bookmarksVisible: false,
    extensionToolbarVisible: true,
    extensionActions: [],
    terminalActionVisible: true,
    terminalActionEnabled: true,
    diffActionVisible: true,
    diffActionEnabled: true,
    pwaInstallActionVisible: false,
    pwaInstallActionEnabled: false,
    pwaInstallAppName: null,
    bookmarkActionVisible: false,
    bookmarkActionEnabled: false,
    bookmarkActionBookmarked: false,
    permissionPromptHost: null,
    permissionPromptId: null,
    permissionPromptKind: null,
    siteMenuVisible: true,
    siteActionEnabled: false,
    siteActionMenuOpen: false,
    siteActionPrivateBrowsing: false,
    ...overrides,
  }
}

test('single-pane layout store owns semantic eligibility and revisioning without a DOM host', () => {
  const store = new NativeSinglePaneLayoutStore()
  let notifications = 0
  const unsubscribe = store.subscribe(() => { notifications += 1 })

  assert.equal(store.update({
    activeTabId: 7,
    presentation: presentation(),
    tabSlots: [singleTabSlot(7)],
  }), true)
  assert.deepEqual(store.getSnapshot(), {
    layoutRevision: 1,
    enabled: true,
    targetWebContentsId: 7,
    bookmarksVisible: false,
    extensionToolbarVisible: true,
    extensionActions: [],
    terminalActionVisible: true,
    terminalActionEnabled: true,
    diffActionVisible: true,
    diffActionEnabled: true,
    pwaInstallActionVisible: false,
    pwaInstallActionEnabled: false,
    pwaInstallAppName: null,
    bookmarkActionVisible: false,
    bookmarkActionEnabled: false,
    bookmarkActionBookmarked: false,
    permissionPromptHost: null,
    permissionPromptId: null,
    permissionPromptKind: null,
    siteMenuVisible: true,
    siteActionEnabled: false,
    siteActionMenuOpen: false,
    siteActionPrivateBrowsing: false,
  })
  assert.equal(notifications, 1)

  assert.equal(store.update({
    activeTabId: 7,
    presentation: presentation(),
    tabSlots: [singleTabSlot(7)],
  }), false)
  assert.equal(notifications, 1)

  assert.equal(store.update({
    activeTabId: 7,
    presentation: presentation({ bookmarksVisible: true }),
    tabSlots: [singleTabSlot(7)],
  }), true)
  assert.equal(store.getSnapshot().layoutRevision, 2)
  assert.equal(store.getSnapshot().bookmarksVisible, true)
  assert.equal(notifications, 2)

  assert.equal(store.update({
    activeTabId: 7,
    presentation: presentation({ bookmarksVisible: true }),
    tabSlots: [splitSlot(7, 8)],
  }), true)
  assert.equal(store.getSnapshot().layoutRevision, 3)
  assert.equal(store.getSnapshot().enabled, false)
  assert.equal(store.getSnapshot().targetWebContentsId, null)

  unsubscribe()
})

test('single-pane layout requires a ready browser host', () => {
  const store = new NativeSinglePaneLayoutStore()

  store.update({
    activeTabId: 7,
    presentation: presentation({ ready: false }),
    tabSlots: [singleTabSlot(7)],
  })
  assert.equal(store.getSnapshot().enabled, false)
})

test('focused split-pane toolbar selects one authoritative leaf and revisions semantic state', () => {
  const store = new NativeSplitPaneToolbarStore()
  const slots = [splitSlot(7, 8)]
  const addressBarPresentation = {
    tabId: 8,
    url: 'https://example.com/8',
    displayTitle: null,
    displaySubtitle: null,
    displayPathLabel: null,
    displayPathLabelTrailingSlash: false,
    loading: false,
    loadProgress: 1,
    zoomPercent: null,
    zoomSequence: null,
    zoomCommand: null,
    zoomOccurredAtMs: null,
  }

  assert.deepEqual(nativeFocusedSplitPaneTarget({
    activeTabId: 7,
    focusedCellId: 'cell-8',
    tabSlots: slots,
  }), { cellId: 'cell-7', tabId: 7 })
  assert.equal(nativePaneToolbarTargetWebContentsId({
    activeTabId: 8,
    focusedCellId: 'cell-8',
    tabSlots: slots,
  }), 8)
  assert.equal(store.update({
    activeTabId: 8,
    addressBarPresentation,
    focusedCellId: 'cell-8',
    nativeSplitControlEnabled: true,
    presentation: presentation({ bookmarkActionVisible: true }),
    tabSlots: slots,
  }), true)
  assert.equal(store.getSnapshot()?.presentationRevision, 1)
  assert.equal(store.getSnapshot()?.cellId, 'cell-8')
  assert.equal(store.getSnapshot()?.tabId, 8)
  assert.equal(store.getSnapshot()?.bookmarkActionVisible, true)

  assert.equal(store.update({
    activeTabId: 8,
    addressBarPresentation,
    focusedCellId: 'cell-8',
    nativeSplitControlEnabled: true,
    presentation: presentation({ bookmarkActionVisible: true }),
    tabSlots: slots,
  }), false)
  assert.equal(store.getSnapshot()?.presentationRevision, 1)

  assert.equal(store.update({
    activeTabId: 7,
    addressBarPresentation: { ...addressBarPresentation, tabId: 7 },
    focusedCellId: null,
    nativeSplitControlEnabled: true,
    presentation: presentation(),
    tabSlots: slots,
  }), true)
  assert.equal(store.getSnapshot()?.presentationRevision, 2)
  assert.equal(store.getSnapshot()?.cellId, 'cell-7')
  assert.equal(store.getSnapshot()?.tabId, 7)

  assert.equal(store.update({
    activeTabId: 7,
    addressBarPresentation: { ...addressBarPresentation, tabId: 7 },
    focusedCellId: 'cell-7',
    nativeSplitControlEnabled: true,
    presentation: presentation(),
    tabSlots: [singleTabSlot(7)],
  }), true)
  assert.equal(store.getSnapshot(), null)
})

test('split-pane toolbar store publishes passive snapshots for ready inactive leaves', () => {
  const store = new NativeSplitPaneToolbarStore()
  const slots = [splitSlot(7, 8)]
  const address = (tabId: number) => ({
    tabId,
    url: `https://example.com/${tabId}`,
    displayTitle: `Tab ${tabId}`,
    displaySubtitle: null,
    displayPathLabel: `example.com/${tabId}`,
    displayPathLabelTrailingSlash: false,
    loading: false,
    loadProgress: 1,
    zoomPercent: null,
    zoomSequence: null,
    zoomCommand: null,
    zoomOccurredAtMs: null,
  })

  assert.equal(store.update({
    activeTabId: 7,
    addressBarPresentation: address(7),
    addressBarPresentations: new Map([[7, address(7)], [8, address(8)]]),
    focusedCellId: 'cell-7',
    nativeSplitControlEnabled: true,
    presentation: presentation({
      bookmarkActionVisible: true,
      bookmarkActionEnabled: true,
      bookmarkActionBookmarked: true,
    }),
    readyTabIds: new Set([7, 8]),
    tabSlots: slots,
    trailingOccupancies: new Map([
      [7, {
        bookmarkActionVisible: true,
        bookmarkActionEnabled: true,
        bookmarkActionBookmarked: true,
        extensionActionCount: 2,
        terminalActionVisible: true,
        diffActionVisible: false,
        closeSplitVisible: true,
      }],
      [8, {
        bookmarkActionVisible: true,
        bookmarkActionEnabled: true,
        bookmarkActionBookmarked: false,
        extensionActionCount: 0,
        terminalActionVisible: false,
        diffActionVisible: false,
        closeSplitVisible: true,
      }],
    ]),
  }), true)

  const panes = store.getPaneSnapshots()
  assert.deepEqual(panes.map(({ cellId, tabId }) => ({ cellId, tabId })), [
    { cellId: 'cell-7', tabId: 7 },
    { cellId: 'cell-8', tabId: 8 },
  ])
  assert.equal(panes[0]?.bookmarkActionVisible, true)
  assert.equal(panes[0]?.bookmarkActionEnabled, true)
  assert.equal(panes[0]?.bookmarkActionBookmarked, true)
  assert.equal(panes[0]?.splitActionVisible, true)
  assert.equal(panes[0]?.splitActionEnabled, true)
  assert.equal(panes[0]?.trailingExtensionActionCount, 2)
  assert.equal(panes[0]?.trailingTerminalActionVisible, true)
  assert.equal(panes[0]?.trailingCloseSplitVisible, true)
  assert.equal(panes[0]?.closeSplitVisible, true)
  assert.equal(panes[0]?.closeSplitEnabled, true)
  assert.equal(panes[1]?.bookmarkActionVisible, true)
  assert.equal(panes[1]?.splitActionVisible, true)
  assert.equal(store.getSnapshot(), panes[0])
})

test('focused split-pane toolbar releases when product chrome cannot safely own the pane', () => {
  const store = new NativeSplitPaneToolbarStore()
  const slots = [splitSlot(7, 8)]
  const addressBarPresentation = {
    tabId: 8,
    url: 'https://example.com/8',
    displayTitle: null,
    displaySubtitle: null,
    displayPathLabel: null,
    displayPathLabelTrailingSlash: false,
    loading: false,
    loadProgress: 1,
    zoomPercent: null,
    zoomSequence: null,
    zoomCommand: null,
    zoomOccurredAtMs: null,
  }
  const input = {
    activeTabId: 8,
    addressBarPresentation,
    focusedCellId: 'cell-8',
    nativeSplitControlEnabled: true,
    presentation: presentation(),
    tabSlots: slots,
  }

  assert.equal(store.update(input), true)
  assert.equal(store.getSnapshot()?.tabId, 8)

  assert.equal(store.update({
    ...input,
    addressBarPresentation: { ...addressBarPresentation, tabId: 7 },
  }), true)
  assert.equal(store.getSnapshot(), null)

  assert.equal(store.update({
    ...input,
    presentation: presentation({ ready: false }),
  }), false)
})
