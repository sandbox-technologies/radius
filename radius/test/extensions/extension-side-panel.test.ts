import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

import {
  normalizeInvocation,
  normalizeSidePanelCloseRequest,
  normalizeSidePanelOpenRequest,
  type ExtensionSidePanelNotificationOptions,
} from '../../src/main/features/browser-extensions/lib/action-normalization.ts'
import {
  ExtensionSidePanelController,
  type ExtensionSidePanelSurfaceHandle,
} from '../../src/main/features/browser-extensions/lib/side-panel-controller.ts'

const radiusRoot = resolve(import.meta.dirname, '..', '..')

function radiusSource(path: string): string {
  return readFileSync(resolve(radiusRoot, path), 'utf8')
}

test('normalizeInvocation preserves sidePanel action kind and metadata', () => {
  const extId = 'gkmjffhledjokgjigdgklngbddnmebgo'
  const sidePanelInvocation = normalizeInvocation({
    extensionId: extId,
    extensionName: 'Side Panel Helper',
    type: 'action',
    action: 'sidePanel',
    tabId: 42,
    windowId: 7,
    path: '/panels/main.html',
    surface: {
      type: 'side-panel',
      url: `chrome-extension://${extId}/panels/main.html`,
      defaultWidth: 380,
      minWidth: 280,
      maxWidth: 520,
      focusMode: 'side-panel',
      anchorHint: 'side-panel-button',
      closeOnBlur: false,
      closeOnEscape: true,
    },
  })

  assert.ok(sidePanelInvocation)
  assert.equal(sidePanelInvocation.action, 'sidePanel')
  assert.equal(sidePanelInvocation.tabId, 42)
  assert.equal(sidePanelInvocation.windowId, 7)
  assert.equal(sidePanelInvocation.sidePanelPath, 'panels/main.html')
  assert.equal(
    sidePanelInvocation.sidePanelUrl,
    `chrome-extension://${extId}/panels/main.html`,
  )
  assert.equal(sidePanelInvocation.sidePanelSurface?.type, 'side-panel')
  assert.equal(sidePanelInvocation.sidePanelSurface?.defaultWidth, 380)

  const popupInvocation = normalizeInvocation({
    extensionId: extId,
    extensionName: 'Popup Helper',
    type: 'action',
    action: 'popup',
    tabId: 42,
    windowId: 7,
    popupUrl: `chrome-extension://${extId}/popup.html`,
  })
  assert.equal(popupInvocation?.action, 'popup')

  const clickedInvocation = normalizeInvocation({
    extensionId: extId,
    extensionName: 'Click Helper',
    type: 'action',
    action: 'clicked',
    tabId: 42,
    windowId: 7,
  })
  assert.equal(clickedInvocation?.action, 'clicked')
})

test('normalizeSidePanelOpenRequest and normalizeSidePanelCloseRequest validate scope and origin', () => {
  const extId = 'bnafaankdlpjgejpjnfjglfboejdmmbb'

  const windowScoped = normalizeSidePanelOpenRequest({
    extensionId: extId,
    extensionName: 'By Your Side',
    title: 'By Your Side',
    ownerWindowId: 100,
    windowId: 100,
    path: 'sidepanel.html',
    url: `chrome-extension://${extId}/sidepanel.html`,
    surface: {
      type: 'side-panel',
      url: `chrome-extension://${extId}/sidepanel.html`,
      ownerWindowId: 100,
      defaultWidth: 360,
      minWidth: 280,
      maxWidth: 520,
      focusMode: 'side-panel',
      anchorHint: 'side-panel-button',
      closeOnBlur: false,
      closeOnEscape: true,
    },
  })
  assert.ok(windowScoped)
  assert.equal(windowScoped.windowId, 100)
  assert.equal(windowScoped.tabId, undefined)
  assert.equal(windowScoped.path, 'sidepanel.html')
  assert.equal(windowScoped.url, `chrome-extension://${extId}/sidepanel.html`)

  const tabScoped = normalizeSidePanelOpenRequest({
    extensionId: extId,
    windowId: 100,
    tabId: 55,
    path: '/nested/view.html',
  })
  assert.ok(tabScoped)
  assert.equal(tabScoped.tabId, 55)
  assert.equal(tabScoped.path, 'nested/view.html')
  assert.equal(tabScoped.url, `chrome-extension://${extId}/nested/view.html`)
  assert.equal(tabScoped.surface.ownerTabId, 55)
  assert.equal(tabScoped.surface.ownerWindowId, 100)

  // Reject cross-extension host mismatch and non-extension URLs
  assert.equal(
    normalizeSidePanelOpenRequest({
      extensionId: extId,
      windowId: 100,
      url: 'chrome-extension://differentextensionid/panel.html',
    }),
    null,
  )
  assert.equal(
    normalizeSidePanelOpenRequest({
      extensionId: extId,
      windowId: 100,
      url: 'https://example.com/panel.html',
    }),
    null,
  )

  // Cross-extension surface.url is overwritten by the validated same-extension sidePanelUrl
  const crossSurfaceUrl = normalizeSidePanelOpenRequest({
    extensionId: extId,
    windowId: 100,
    path: 'safe.html',
    surface: {
      type: 'side-panel',
      url: 'chrome-extension://differentextensionid/spoof.html',
    },
  })
  assert.ok(crossSurfaceUrl)
  assert.equal(crossSurfaceUrl.surface.url, `chrome-extension://${extId}/safe.html`)

  // Encoded traversal in rawUrl is rejected when no valid fallback path exists
  assert.equal(
    normalizeSidePanelOpenRequest({
      extensionId: extId,
      windowId: 100,
      url: `chrome-extension://${extId}/%2e%2e/secret.html`,
    }),
    null,
  )

  const closeReq = normalizeSidePanelCloseRequest({
    extensionId: extId,
    ownerWindowId: 100,
    ownerTabId: 55,
    path: '/nested/view.html',
  })
  assert.deepEqual(closeReq, {
    extensionId: extId,
    windowId: 100,
    tabId: 55,
    path: 'nested/view.html',
  })
})

function createControllerHarness() {
  let nextId = 1
  const liveSurfaceIds = new Set<number>()
  const opened: Array<{ partition: string; options: ExtensionSidePanelNotificationOptions }> = []
  const closed: Array<{ partition: string; options: ExtensionSidePanelNotificationOptions }> = []
  const changes: Array<{ windowId: number; reason: string }> = []

  const controller = new ExtensionSidePanelController({
    createSurface: () => {
      const surfaceId = nextId++
      const webContentsHandleId = 10_000 + surfaceId
      liveSurfaceIds.add(surfaceId)
      const handle: ExtensionSidePanelSurfaceHandle = {
        surfaceId,
        webContentsHandleId,
        updateHeader: () => {},
        destroy: () => {
          assert.equal(liveSurfaceIds.has(surfaceId), true, 'surface should be destroyed once')
          liveSurfaceIds.delete(surfaceId)
        },
      }
      return handle
    },
    notifyOpened: (partition, options) => {
      opened.push({ partition, options })
    },
    notifyClosed: (partition, options) => {
      closed.push({ partition, options })
    },
    onWindowStateChanged: (windowId, reason) => {
      changes.push({ windowId, reason })
    },
  })

  return { controller, liveSurfaceIds, opened, closed, changes }
}

test('ExtensionSidePanelController scopes tab and window panels and pairs onOpened/onClosed', () => {
  const { controller, liveSurfaceIds, opened, closed } = createControllerHarness()
  const extA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const extB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

  // 1. Open tab-scoped panel on tab 11 in window 1
  const reqTab11 = normalizeSidePanelOpenRequest({
    extensionId: extA,
    extensionName: 'Ext A',
    windowId: 1,
    tabId: 11,
    path: 'a.html',
  })!
  const openedA = controller.open('persist:default', reqTab11, { activeTabId: 11 })
  assert.ok(openedA)
  assert.equal(opened.length, 1)
  assert.deepEqual(opened[0], {
    partition: 'persist:default',
    options: { extensionId: extA, windowId: 1, tabId: 11, path: 'a.html' },
  })
  assert.equal(liveSurfaceIds.size, 1)

  // Idempotent re-open with enriched iconUrl must not emit a duplicate onOpened or create a new surface
  controller.open('persist:default', reqTab11, {
    activeTabId: 11,
    iconUrl: 'data:image/png;base64,AAAA',
  })
  assert.equal(opened.length, 1)
  assert.equal(liveSurfaceIds.size, 1)
  assert.equal(controller.getState(1, 11).panel?.iconUrl, 'data:image/png;base64,AAAA')

  // Tab 12 has no panel yet, while Tab 11 still keeps Ext A
  assert.equal(controller.getState(1, 12).panel, null)
  assert.equal(controller.getState(1, 11).panel?.extensionId, extA)

  // 2. Open window-scoped panel for Ext B while on Tab 12
  const reqWinB = normalizeSidePanelOpenRequest({
    extensionId: extB,
    extensionName: 'Ext B',
    windowId: 1,
    path: 'b.html',
  })!
  controller.open('persist:default', reqWinB, { activeTabId: 12 })
  assert.equal(opened.length, 2)
  assert.deepEqual(opened[1], {
    partition: 'persist:default',
    options: { extensionId: extB, windowId: 1, path: 'b.html' },
  })
  // Tab 12 sees global Ext B; Tab 11 still sees tab-specific Ext A
  assert.equal(controller.getState(1, 12).panel?.extensionId, extB)
  assert.equal(controller.getState(1, 11).panel?.extensionId, extA)
  assert.equal(liveSurfaceIds.size, 2)

  // 3. Closing Tab 11 retires Ext A and fires notifySidePanelClosed once
  assert.equal(controller.closeForTab(1, 11), true)
  assert.equal(closed.length, 1)
  assert.deepEqual(closed[0], {
    partition: 'persist:default',
    options: { extensionId: extA, windowId: 1, tabId: 11, path: 'a.html' },
  })
  assert.equal(liveSurfaceIds.size, 1)

  // 4. Extension-requested close for Ext B retires global panel and fires notifySidePanelClosed
  const closeReqB = normalizeSidePanelCloseRequest({
    extensionId: extB,
    windowId: 1,
  })!
  assert.equal(controller.closeRequested('persist:default', closeReqB), true)
  assert.equal(closed.length, 2)
  assert.deepEqual(closed[1], {
    partition: 'persist:default',
    options: { extensionId: extB, windowId: 1, path: 'b.html' },
  })
  assert.equal(liveSurfaceIds.size, 0)
  assert.equal(controller.hasAnyOpenPanels(), false)
})

test('ExtensionSidePanelController cleans up on extension unload and active close', () => {
  const { controller, liveSurfaceIds, opened, closed } = createControllerHarness()
  const extA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

  controller.open(
    'persist:default',
    normalizeSidePanelOpenRequest({
      extensionId: extA,
      windowId: 2,
      tabId: 21,
      path: 'panel.html',
    })!,
    { activeTabId: 21 },
  )
  controller.open(
    'persist:default',
    normalizeSidePanelOpenRequest({
      extensionId: extA,
      windowId: 2,
      tabId: 22,
      path: 'panel.html',
    })!,
    { activeTabId: 22 },
  )
  assert.equal(opened.length, 2)
  assert.equal(liveSurfaceIds.size, 2)

  // User clicks Close on Tab 22 -> only Tab 22 closes
  assert.equal(controller.closeActive(2, 22), true)
  assert.equal(closed.length, 1)
  assert.equal(closed[0]?.options.tabId, 22)
  assert.equal(liveSurfaceIds.size, 1)

  // Unloading Ext A closes remaining Tab 21 panel
  assert.equal(controller.closeForExtension(extA, 'persist:default'), true)
  assert.equal(closed.length, 2)
  assert.equal(closed[1]?.options.tabId, 21)
  assert.equal(liveSurfaceIds.size, 0)
})

test('ExtensionSidePanelController guards async icon updates, closeBySurfaceId, and pruneMissingTabs', () => {
  const { controller, liveSurfaceIds, opened, closed } = createControllerHarness()
  const extA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const extB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

  // Open window-scoped Ext A (surfaceId 1) and tab-scoped Ext A on tab 31 (surfaceId 2)
  const reqWinA = normalizeSidePanelOpenRequest({
    extensionId: extA,
    windowId: 3,
    path: 'win.html',
  })!
  const reqTabA = normalizeSidePanelOpenRequest({
    extensionId: extA,
    windowId: 3,
    tabId: 31,
    path: 'tab.html',
  })!
  controller.open('persist:default', reqWinA, { activeTabId: 30 })
  controller.open('persist:default', reqTabA, { activeTabId: 31 })
  assert.equal(liveSurfaceIds.size, 2)

  // Background window-scoped surfaceId 1 crashes -> closeBySurfaceId(3, 1) must NOT kill tab 31's surfaceId 2!
  assert.equal(controller.closeBySurfaceId(3, 1), true)
  assert.equal(liveSurfaceIds.has(1), false)
  assert.equal(liveSurfaceIds.has(2), true)
  assert.equal(controller.getState(3, 31).panel?.path, 'tab.html')

  // Late async icon update for closed window-scoped Ext A must be a no-op and never resurrect it!
  assert.equal(
    controller.updateOpenPanelIcon(
      'persist:default',
      3,
      undefined,
      extA,
      reqWinA.url,
      'data:image/png;base64,BBBB',
    ),
    false,
  )
  assert.equal(opened.length, 2)
  assert.equal(controller.getState(3, 30).panel, null)

  // Live async icon update for open tab 31 succeeds without extra notifyOpened
  assert.equal(
    controller.updateOpenPanelIcon(
      'persist:default',
      3,
      31,
      extA,
      reqTabA.url,
      'data:image/png;base64,CCCC',
    ),
    true,
  )
  assert.equal(opened.length, 2)
  assert.equal(controller.getState(3, 31).panel?.iconUrl, 'data:image/png;base64,CCCC')

  // Renderer tab-model prune closes tab 31 when live tabs become {30, 32}
  assert.equal(controller.pruneMissingTabs(3, new Set([30, 32])), true)
  assert.equal(liveSurfaceIds.size, 0)
  assert.equal(closed.length, 2)

  // Replacement followed by stale Ext A icon update never overwrites Ext B
  const reqTabB = normalizeSidePanelOpenRequest({
    extensionId: extB,
    windowId: 3,
    tabId: 32,
    path: 'b.html',
  })!
  controller.open('persist:default', reqTabB, { activeTabId: 32 })
  assert.equal(
    controller.updateOpenPanelIcon(
      'persist:default',
      3,
      32,
      extA,
      reqTabA.url,
      'data:image/png;base64,STALE',
    ),
    false,
  )
  assert.equal(controller.getState(3, 32).panel?.extensionId, extB)
})

test('Radius wires chrome.sidePanel across main, native-shell, preload, and renderer', () => {
  const contractsSource = radiusSource('src/shared/browser-extensions/action-contracts.ts')
  const actionsSource = radiusSource('src/main/features/browser-extensions/extension-actions.ts')
  const viewportHostSource = radiusSource('src/main/features/browser-extensions/lib/side-panel-viewport-host.ts')
  const nativeShellSource = radiusSource('src/main/features/native-shell/native-browser-shell.ts')
  const preloadSource = radiusSource('src/preload/lib/browser-shell.ts')
  const toolbarSource = radiusSource('src/renderer/features/browser-extensions/components/extension-action-toolbar.tsx')

  assert.match(contractsSource, /'clicked' \| 'popup' \| 'sidePanel'/)
  assert.match(contractsSource, /EXTENSION_ACTIONS_GET_SIDE_PANEL_CHANNEL/)
  assert.match(contractsSource, /EXTENSION_ACTIONS_CLOSE_SIDE_PANEL_CHANNEL/)
  assert.match(contractsSource, /EXTENSION_ACTIONS_SIDE_PANEL_CHANGED_EVENT/)

  assert.match(actionsSource, /eventName: 'extension-side-panel-open-requested'/)
  assert.match(actionsSource, /eventName: 'extension-side-panel-close-requested'/)
  assert.match(actionsSource, /EXTENSION_ACTIONS_GET_SIDE_PANEL_CHANNEL/)
  assert.match(actionsSource, /EXTENSION_ACTIONS_CLOSE_SIDE_PANEL_CHANNEL/)

  assert.match(viewportHostSource, /notifySidePanelOpened/)
  assert.match(viewportHostSource, /notifySidePanelClosed/)
  assert.match(viewportHostSource, /createDetachedBrowserSurface/)
  assert.match(viewportHostSource, /attachDetachedBrowserSurface/)

  assert.match(nativeShellSource, /augmentNativeBrowserTabViewportsForExtensionSidePanel/)
  assert.match(nativeShellSource, /setExtensionSidePanelLayoutReconciler/)

  assert.match(preloadSource, /getSidePanel:/)
  assert.match(preloadSource, /closeSidePanel:/)
  assert.match(preloadSource, /onSidePanelChanged:/)
  assert.match(toolbarSource, /openSidePanelExtensionId/)
  assert.match(viewportHostSource, /setExtensionSidePanelExternalUrlOpener/)
  assert.match(viewportHostSource, /geometry\?\.splitViewports/)
})
