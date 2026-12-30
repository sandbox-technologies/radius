import assert from 'node:assert/strict'
import test from 'node:test'

import {
  RendererExtensionActionToolbarRegistry,
  RendererExtensionActionToolbarService,
  type RendererExtensionActionToolbarHost,
} from '../../src/renderer/features/browser-extensions/services/renderer-extension-action-toolbar-service.ts'
import type {
  BrowserShellExtensionActionMetadata,
  BrowserShellExtensionActionsChangedEvent,
  BrowserShellExtensionActionPopupClosedEvent,
} from '../../src/shared/browser-extensions/action-contracts.ts'

function action(overrides: Partial<BrowserShellExtensionActionMetadata> = {}): BrowserShellExtensionActionMetadata {
  return {
    extensionId: 'extension-a',
    extensionName: 'Extension A',
    type: 'action',
    title: 'Action A',
    enabled: true,
    visible: true,
    pinned: true,
    toolbarOrder: 0,
    badgeText: '',
    badgeBackgroundColor: [0, 0, 0, 0],
    badgeTextColor: [255, 255, 255, 255],
    hasPopup: true,
    popupUrl: 'chrome-extension://extension-a/popup.html',
    tabId: 101,
    windowId: 7,
    ...overrides,
  }
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    if (predicate()) return
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  assert.fail('condition was not reached')
}

function createHost(overrides: Partial<RendererExtensionActionToolbarHost> = {}) {
  let changedListener: ((event: BrowserShellExtensionActionsChangedEvent) => void) | null = null
  let popupClosedListener: ((event: BrowserShellExtensionActionPopupClosedEvent) => void) | null = null
  const calls = {
    execute: [] as unknown[],
    hidePopup: [] as unknown[],
    showContextMenu: [] as unknown[],
    showPopup: [] as unknown[],
  }
  const host: RendererExtensionActionToolbarHost = {
    clearInterval: () => {},
    execute: async (request) => {
      calls.execute.push(request)
      return {
        success: true,
        result: {
          extensionId: request.extensionId,
          extensionName: 'Extension A',
          type: 'action',
          action: 'clicked',
          tabId: request.tabId,
          windowId: 7,
        },
      }
    },
    hidePopup: async (request) => {
      calls.hidePopup.push(request)
      return true
    },
    inspectPopup: async () => ({ success: true }),
    list: async () => ({ supported: true, actions: [action()] }),
    onChanged: (listener) => {
      changedListener = listener
      return () => { changedListener = null }
    },
    onPopupClosed: (listener) => {
      popupClosedListener = listener
      return () => { popupClosedListener = null }
    },
    remove: async () => true,
    reportError: () => {},
    screenOrigin: () => ({ x: 100, y: 200 }),
    setInterval: () => 1,
    setPinned: async () => ({ success: true }),
    showContextMenu: async (request) => {
      calls.showContextMenu.push(request)
      return { action: null }
    },
    showPopup: async (request) => {
      calls.showPopup.push(request)
      return { success: true }
    },
    ...overrides,
  }
  return {
    calls,
    emitChanged: (event: BrowserShellExtensionActionsChangedEvent) => changedListener?.(event),
    emitPopupClosed: (event: BrowserShellExtensionActionPopupClosedEvent) => (
      popupClosedListener?.(event)
    ),
    host,
  }
}

test('projects ordered visible pinned actions for the active Chromium tab', async () => {
  const fixture = createHost({
    list: async ({ tabId }) => ({
      supported: true,
      actions: [
        action({ extensionId: 'hidden', visible: false, toolbarOrder: 0, tabId }),
        action({ extensionId: 'later', toolbarOrder: 4, tabId }),
        action({ extensionId: 'first', toolbarOrder: 1, tabId }),
        action({ extensionId: 'unpinned', pinned: false, toolbarOrder: 2, tabId }),
      ],
    }),
  })
  const service = new RendererExtensionActionToolbarService(fixture.host)
  service.updateTarget({ tabId: 11, browserTabId: 101, openUrl: () => {} })

  await waitFor(() => service.getSnapshot().actions.length === 4)

  assert.deepEqual(
    service.getSnapshot().visibleActions.map(({ extensionId }) => extensionId),
    ['first', 'unpinned', 'later'],
  )
  assert.deepEqual(
    service.getSnapshot().pinnedActions.map(({ extensionId }) => extensionId),
    ['first', 'later'],
  )
  service.releaseTarget()
})

for (const pinned of [true, false]) {
  test(`executes ${pinned ? 'pinned' : 'unpinned'} actions against browserTabId and anchors Chromium popup`, async () => {
    const fixture = createHost({
      list: async () => ({ supported: true, actions: [action({ pinned })] }),
      execute: async (request) => {
        fixture.calls.execute.push(request)
        return {
          success: true,
          result: {
            extensionId: request.extensionId,
            extensionName: 'Extension A',
            type: 'action',
            action: 'popup',
            tabId: request.tabId,
            windowId: 7,
            popupUrl: 'chrome-extension://extension-a/popup.html',
          },
        }
      },
    })
    const service = new RendererExtensionActionToolbarService(fixture.host)
    service.updateTarget({ tabId: 11, browserTabId: 101, openUrl: () => {} })
    await waitFor(() => service.getSnapshot().visibleActions.length === 1)

    const anchorRect = { x: 900, y: 10, width: 28, height: 28 }
    assert.equal(await service.execute('extension-a', anchorRect), true)
    assert.deepEqual(fixture.calls.execute, [{ extensionId: 'extension-a', tabId: 101 }])
    assert.deepEqual(fixture.calls.showPopup, [{
      extensionId: 'extension-a',
      extensionName: 'Extension A',
      type: 'action',
      tabId: 101,
      windowId: 7,
      popupUrl: 'chrome-extension://extension-a/popup.html',
      popupSurface: undefined,
      anchorRect,
    }])
    assert.equal(service.getSnapshot().openPopupExtensionId, 'extension-a')
    assert.equal(service.getSnapshot().pinnedActions.length, pinned ? 1 : 0)

    fixture.emitPopupClosed({ extensionId: 'extension-a', reason: 'dismissed' })
    assert.equal(service.getSnapshot().openPopupExtensionId, null)
    service.releaseTarget()
  })
}

for (const pinned of [true, false]) {
  test(`routes ${pinned ? 'pinned' : 'unpinned'} action context menus and rejects stale identities`, async () => {
    const fixture = createHost({
      list: async () => ({ supported: true, actions: [action({ pinned })] }),
    })
    const service = new RendererExtensionActionToolbarService(fixture.host)
    service.updateTarget({ tabId: 11, browserTabId: 101, openUrl: () => {} })
    await waitFor(() => service.getSnapshot().visibleActions.length === 1)

    assert.equal(await service.openContextMenu('missing', { x: 20, y: 30 }), false)
    assert.equal(await service.openContextMenu('extension-a', { x: 20, y: 30 }), true)
    assert.equal(fixture.calls.showContextMenu.length, 1)
    assert.deepEqual(
      (fixture.calls.showContextMenu[0] as { screenX: number; screenY: number }),
      {
        ...(fixture.calls.showContextMenu[0] as object),
        screenX: 120,
        screenY: 230,
      },
    )
    assert.equal((fixture.calls.showContextMenu[0] as { pinned: boolean }).pinned, pinned)
    service.releaseTarget()
  })
}

test('rejects hidden, disabled, and missing actions without dispatching', async () => {
  const fixture = createHost({
    list: async () => ({
      supported: true,
      actions: [
        action({ extensionId: 'hidden', visible: false }),
        action({ extensionId: 'disabled', enabled: false, pinned: false }),
      ],
    }),
  })
  const service = new RendererExtensionActionToolbarService(fixture.host)
  service.updateTarget({ tabId: 11, browserTabId: 101, openUrl: () => {} })
  await waitFor(() => service.getSnapshot().actions.length === 2)

  for (const extensionId of ['hidden', 'disabled', 'missing']) {
    assert.equal(await service.execute(extensionId, { x: 0, y: 0, width: 28, height: 28 }), false)
  }
  assert.equal(await service.openContextMenu('hidden', { x: 0, y: 0 }), false)
  assert.deepEqual(fixture.calls.execute, [])
  assert.deepEqual(fixture.calls.showPopup, [])
  service.releaseTarget()
})

test('publishes newly loaded unpinned actions and removes unloaded actions', async () => {
  let actions: BrowserShellExtensionActionMetadata[] = []
  let listCalls = 0
  const fixture = createHost({
    list: async () => {
      listCalls += 1
      return { supported: true, actions }
    },
    setPinned: async () => assert.fail('opening an unpinned action must not pin it'),
  })
  const service = new RendererExtensionActionToolbarService(fixture.host)
  service.updateTarget({ tabId: 11, browserTabId: 101, openUrl: () => {} })
  await waitFor(() => listCalls > 0)
  assert.deepEqual(service.getSnapshot().visibleActions, [])

  actions = [action({ pinned: false, hasPopup: false, popupUrl: '' })]
  fixture.emitChanged({ reason: 'extension-loaded', extensionId: 'extension-a' })
  await waitFor(() => service.getSnapshot().visibleActions.length === 1)
  assert.deepEqual(service.getSnapshot().pinnedActions, [])
  assert.equal(await service.execute('extension-a', { x: 0, y: 0, width: 28, height: 28 }), true)
  assert.deepEqual(fixture.calls.execute, [{ extensionId: 'extension-a', tabId: 101 }])

  actions = []
  fixture.emitChanged({ reason: 'extension-unloaded', extensionId: 'extension-a' })
  await waitFor(() => service.getSnapshot().visibleActions.length === 0)
  assert.equal(await service.execute('extension-a', { x: 0, y: 0, width: 28, height: 28 }), false)
  assert.equal(fixture.calls.execute.length, 1)
  service.releaseTarget()
})

test('late list results cannot overwrite a newer target', async () => {
  let resolveFirst: ((value: {
    supported: true
    actions: BrowserShellExtensionActionMetadata[]
  }) => void) | null = null
  const fixture = createHost({
    list: ({ tabId }) => {
      if (tabId === 101) {
        return new Promise((resolve) => { resolveFirst = resolve })
      }
      return Promise.resolve({
        supported: true as const,
        actions: [action({ extensionId: 'new-target', tabId })],
      })
    },
  })
  const service = new RendererExtensionActionToolbarService(fixture.host)
  service.updateTarget({ tabId: 11, browserTabId: 101, openUrl: () => {} })
  service.updateTarget({ tabId: 12, browserTabId: 202, openUrl: () => {} })
  await waitFor(() => service.getSnapshot().pinnedActions[0]?.extensionId === 'new-target')

  resolveFirst?.({ supported: true, actions: [action({ extensionId: 'stale' })] })
  await new Promise<void>((resolve) => setImmediate(resolve))

  assert.equal(service.getSnapshot().tabId, 12)
  assert.equal(service.getSnapshot().pinnedActions[0]?.extensionId, 'new-target')
  service.releaseTarget()
})

for (const pinned of [true, false]) {
  test(`registry preserves ${pinned ? 'pinned' : 'unpinned'} inactive split actions and executes against the exact tab`, async () => {
    const executed: unknown[] = []
    const registry = new RendererExtensionActionToolbarRegistry(() => {
      const fixture = createHost({
        execute: async (request) => {
          executed.push(request)
          return {
            success: true,
            result: {
              extensionId: request.extensionId,
              extensionName: 'Extension A',
              type: 'action',
              action: 'clicked',
              tabId: request.tabId,
              windowId: 7,
            },
          }
        },
        list: async ({ tabId }) => ({
          supported: true,
          actions: [action({ extensionId: `extension-${tabId}`, pinned, tabId })],
        }),
      })
      return new RendererExtensionActionToolbarService(fixture.host)
    })
    const targets = [
      { tabId: 11, browserTabId: 101, openUrl: () => {} },
      { tabId: 12, browserTabId: 202, openUrl: () => {} },
    ]
    registry.updateTargets(targets, 12)

    await waitFor(() => registry.getSnapshotForTab(11).visibleActions.length === 1)
    await waitFor(() => registry.getSnapshotForTab(12).visibleActions.length === 1)
    assert.equal(registry.getSnapshot().tabId, 12)
    assert.equal(registry.getSnapshotForTab(11).visibleActions[0]?.extensionId, 'extension-101')

    registry.updateTargets(targets, 11)
    assert.equal(registry.getSnapshotForTab(12).visibleActions[0]?.extensionId, 'extension-202')
    assert.equal(await registry.execute(
      12,
      'extension-202',
      { x: 900, y: 10, width: 28, height: 28 },
    ), true)
    assert.deepEqual(executed, [{ extensionId: 'extension-202', tabId: 202 }])
    registry.releaseTarget()
  })
}

test('toolbar service handles both sidePanel and clicked fallback results for per-tab side panels', async () => {
  const openPanelByTab = new Map<number, string | null>([[101, null], [202, null]])
  const sidePanelListeners = new Set<(event: {
    reason: 'opened' | 'updated' | 'closed' | 'tab-changed'
    windowId: number
    panel: null
    widthPx: number
  }) => void>()
  const fixture = createHost({
    list: async ({ tabId }) => ({
      supported: true,
      actions: [action({ extensionId: 'ext-sidepanel', hasPopup: false, popupUrl: '', tabId })],
    }),
    getSidePanel: async (request) => {
      const extId = request?.tabId ? (openPanelByTab.get(request.tabId) ?? null) : null
      return {
        panel: extId
          ? {
              extensionId: extId,
              extensionName: 'Side Panel Ext',
              title: 'Side Panel Ext',
              path: 'panel.html',
              url: `chrome-extension://${extId}/panel.html`,
              windowId: 7,
              tabId: request?.tabId ?? undefined,
              surface: {
                type: 'side-panel',
                url: `chrome-extension://${extId}/panel.html`,
                defaultWidth: 360,
                minWidth: 280,
                maxWidth: 520,
                focusMode: 'side-panel',
                closeOnBlur: false,
                closeOnEscape: true,
              },
            }
          : null,
        widthPx: 360,
      }
    },
    onSidePanelChanged: (listener) => {
      sidePanelListeners.add(listener as never)
      return () => sidePanelListeners.delete(listener as never)
    },
    execute: async ({ extensionId, tabId }) => {
      if (tabId === 101) {
        openPanelByTab.set(101, extensionId)
        return {
          success: true,
          result: {
            extensionId,
            extensionName: 'Side Panel Ext',
            type: 'action',
            action: 'sidePanel',
            tabId,
            windowId: 7,
            sidePanelPath: 'panel.html',
            sidePanelUrl: `chrome-extension://${extensionId}/panel.html`,
          },
        }
      }
      // Tab 202 disabled its side panel -> falls back to action.onClicked ('clicked')
      return {
        success: true,
        result: {
          extensionId,
          extensionName: 'Side Panel Ext',
          type: 'action',
          action: 'clicked',
          tabId,
          windowId: 7,
        },
      }
    },
  })

  const service = new RendererExtensionActionToolbarService(fixture.host)
  service.updateTarget({ tabId: 11, browserTabId: 101, openUrl: () => {} })
  await waitFor(() => service.getSnapshot().visibleActions.length === 1)

  // Tab 101 returns 'sidePanel' -> hides popup, updates openSidePanelExtensionId
  assert.equal(await service.execute('ext-sidepanel', { x: 0, y: 0, width: 28, height: 28 }), true)
  assert.equal(service.getSnapshot().openSidePanelExtensionId, 'ext-sidepanel')
  assert.equal(fixture.calls.showPopup.length, 0)

  // Switch to Tab 202 where side panel is disabled -> returns 'clicked' cleanly
  service.updateTarget({ tabId: 12, browserTabId: 202, openUrl: () => {} })
  await waitFor(() => service.getSnapshot().browserTabId === 202 && service.getSnapshot().visibleActions.length === 1)
  assert.equal(await service.execute('ext-sidepanel', { x: 0, y: 0, width: 28, height: 28 }), true)
  assert.equal(service.getSnapshot().openSidePanelExtensionId, null)

  // Extension's action.onClicked asynchronously enables and opens Tab 202's side panel
  openPanelByTab.set(202, 'ext-sidepanel')
  for (const listener of sidePanelListeners) {
    listener({ reason: 'opened', windowId: 7, panel: null, widthPx: 360 })
  }
  await waitFor(() => service.getSnapshot().openSidePanelExtensionId === 'ext-sidepanel')
  service.releaseTarget()
})
