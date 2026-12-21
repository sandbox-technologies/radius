import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import ts from 'typescript'

import {
  normalizeInvocation,
  normalizeSidePanelCloseRequest,
  normalizeSidePanelOpenRequest,
  type ExtensionSidePanelNotificationOptions,
} from '../../src/main/features/browser-extensions/lib/action-normalization.ts'
import {
  ExtensionActionSidePanelDispatcher,
  ExtensionSidePanelController,
  isMainFrameNavigationEvent,
  resolveSidePanelRightInsetLayout,
  shrinkRectForRightEdgeSidePanel,
  translateBrowserTabIdToShellHandle,
  translateShellHandleToBrowserTabId,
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

function createControllerHarness(options: {
  resolveWindowIdForTab?: (tabId: number, partition: string) => number | null
} = {}) {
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
    ...(options.resolveWindowIdForTab
      ? { resolveWindowIdForTab: options.resolveWindowIdForTab }
      : {}),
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

test('ExtensionSidePanelController restricts tab-only closeRequested to the tab owning window', () => {
  const extA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const tabOwners = new Map<number, number>([
    [11, 1],
    [22, 2],
    [33, 3],
  ])
  const { controller, liveSurfaceIds, closed, changes } = createControllerHarness({
    resolveWindowIdForTab: (tabId) => tabOwners.get(tabId) ?? null,
  })

  // Open window-scoped Ext A panels in two same-profile windows (Window 1 and Window 2)
  controller.open(
    'persist:default',
    normalizeSidePanelOpenRequest({ extensionId: extA, windowId: 1, path: 'panel.html' })!,
    { activeTabId: 11 },
  )
  controller.open(
    'persist:default',
    normalizeSidePanelOpenRequest({ extensionId: extA, windowId: 2, path: 'panel.html' })!,
    { activeTabId: 22 },
  )
  assert.equal(liveSurfaceIds.size, 2)

  // 1. Tab-only close for tab 11 (owned by Window 1) closes ONLY Window 1's window-scoped panel
  const closeTab11 = normalizeSidePanelCloseRequest({ extensionId: extA, tabId: 11 })!
  assert.equal(closeTab11.windowId, undefined)
  assert.equal(controller.closeRequested('persist:default', closeTab11), true)
  assert.equal(controller.getState(1, 11).panel, null)
  assert.equal(controller.getState(2, 22).panel?.windowId, 2)
  assert.equal(liveSurfaceIds.size, 1)
  assert.equal(closed.length, 1)
  assert.deepEqual(closed[0], {
    partition: 'persist:default',
    options: { extensionId: extA, windowId: 1, path: 'panel.html' },
  })
  assert.equal(changes.filter((change) => change.reason === 'closed').length, 1)

  // 2. Tab-only close for tab 33 (owned by Window 3, which has no panel) leaves Window 2 untouched
  assert.equal(
    controller.closeRequested(
      'persist:default',
      normalizeSidePanelCloseRequest({ extensionId: extA, tabId: 33 })!,
    ),
    false,
  )
  assert.equal(controller.getState(2, 22).panel?.windowId, 2)
  assert.equal(liveSurfaceIds.size, 1)

  // 3. When a tab's owning window cannot be resolved (e.g. tab already closed),
  //    never fall back to destroying unrelated window-scoped panels, while still
  //    retiring an exact tab-scoped match if one exists.
  const unresolved = createControllerHarness()
  unresolved.controller.open(
    'persist:default',
    normalizeSidePanelOpenRequest({ extensionId: extA, windowId: 1, path: 'panel.html' })!,
    { activeTabId: 11 },
  )
  unresolved.controller.open(
    'persist:default',
    normalizeSidePanelOpenRequest({ extensionId: extA, windowId: 2, path: 'panel.html' })!,
    { activeTabId: 22 },
  )
  assert.equal(
    unresolved.controller.closeRequested(
      'persist:default',
      normalizeSidePanelCloseRequest({ extensionId: extA, tabId: 999 })!,
    ),
    false,
  )
  assert.equal(unresolved.liveSurfaceIds.size, 2)
  assert.equal(unresolved.closed.length, 0)

  // Exact tab-scoped match in Window 1 closes without touching Window 2's window panel
  unresolved.controller.open(
    'persist:default',
    normalizeSidePanelOpenRequest({ extensionId: extA, windowId: 1, tabId: 44, path: 'tab44.html' })!,
    { activeTabId: 44 },
  )
  assert.equal(unresolved.liveSurfaceIds.size, 3)
  assert.equal(
    unresolved.controller.closeRequested(
      'persist:default',
      normalizeSidePanelCloseRequest({ extensionId: extA, tabId: 44 })!,
    ),
    true,
  )
  assert.equal(unresolved.controller.getState(1, 44).panel?.path, 'panel.html')
  assert.equal(unresolved.controller.getState(2, 22).panel?.path, 'panel.html')
  assert.equal(unresolved.liveSurfaceIds.size, 2)
  assert.equal(unresolved.closed.length, 1)
  assert.equal(unresolved.closed[0]?.options.tabId, 44)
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

test('resolveSidePanelRightInsetLayout preserves AppKit split dividers and stacked pane headers', () => {
  const contentRect = { x: 0, y: 0, width: 1000, height: 800 }

  // 1. Single pane uses the full requested 360px dock width
  const singleLayout = resolveSidePanelRightInsetLayout(contentRect, [contentRect], 360)
  assert.deepEqual(singleLayout, { contentRect, panelWidth: 360, isSplitPaneHost: false })
  assert.deepEqual(shrinkRectForRightEdgeSidePanel(contentRect, contentRect, 360), {
    rect: { x: 0, y: 0, width: 640, height: 800 },
    touchesRightEdge: true,
  })

  // 2. Horizontal split (two 496px panes below 28px AppKit split headers, divider at x=500)
  //    docks inside the focused right pane's viewportRect (y=28..800), leaving left pane and headers untouched
  const leftPane = { x: 0, y: 28, width: 496, height: 772 }
  const rightPane = { x: 504, y: 28, width: 496, height: 772 }
  const splitLayout = resolveSidePanelRightInsetLayout(contentRect, [leftPane, rightPane], 360, {
    splitPanes: [
      { cellId: 'cell-left', tabId: 10, viewportRect: leftPane },
      { cellId: 'cell-right', tabId: 20, viewportRect: rightPane },
    ],
    focusedCellId: 'cell-right',
    activeTabId: 20,
  })
  assert.deepEqual(splitLayout, {
    contentRect: rightPane,
    panelWidth: 216,
    isSplitPaneHost: true,
  })
  assert.deepEqual(shrinkRectForRightEdgeSidePanel(leftPane, rightPane, 216), {
    rect: leftPane,
    touchesRightEdge: false,
  })
  assert.deepEqual(shrinkRectForRightEdgeSidePanel(rightPane, rightPane, 216), {
    rect: { x: 504, y: 28, width: 280, height: 772 },
    touchesRightEdge: true,
  })

  // 3. Narrow horizontal split where neither pane can spare 180px while retaining 280px
  //    defers the dock rather than shifting guest panes off AppKit's split divider
  const narrowContent = { x: 0, y: 0, width: 800, height: 800 }
  assert.equal(
    resolveSidePanelRightInsetLayout(
      narrowContent,
      [
        { x: 0, y: 28, width: 396, height: 772 },
        { x: 404, y: 28, width: 396, height: 772 },
      ],
      360,
      {
        splitPanes: [
          { cellId: 'cell-1', tabId: 1, viewportRect: { x: 0, y: 28, width: 396, height: 772 } },
          { cellId: 'cell-2', tabId: 2, viewportRect: { x: 404, y: 28, width: 396, height: 772 } },
        ],
        focusedCellId: 'cell-2',
      },
    ),
    null,
  )

  // 4. Vertically stacked split panes (top y=28..396, horizontal divider + bottom header y=396..432,
  //    bottom y=432..800): dock stays strictly inside the focused pane's viewportRect so it never
  //    crosses the horizontal resize divider or covers the lower pane's AppKit title header
  const topPane = { x: 0, y: 28, width: 1000, height: 368 }
  const bottomPane = { x: 0, y: 432, width: 1000, height: 368 }
  const stackedPanes = [
    { cellId: 'cell-top', tabId: 10, viewportRect: topPane },
    { cellId: 'cell-bottom', tabId: 20, viewportRect: bottomPane },
  ]
  const topHosted = resolveSidePanelRightInsetLayout(contentRect, [topPane, bottomPane], 360, {
    splitPanes: stackedPanes,
    focusedCellId: 'cell-top',
    activeTabId: 10,
  })
  assert.deepEqual(topHosted, {
    contentRect: topPane,
    panelWidth: 360,
    isSplitPaneHost: true,
  })
  assert.deepEqual(shrinkRectForRightEdgeSidePanel(topPane, topPane, 360), {
    rect: { x: 0, y: 28, width: 640, height: 368 },
    touchesRightEdge: true,
  })
  // Top-edge drag strip inside topPane also shrinks cleanly
  assert.deepEqual(
    shrinkRectForRightEdgeSidePanel({ x: 0, y: 28, width: 1000, height: 12 }, topPane, 360),
    {
      rect: { x: 0, y: 28, width: 640, height: 12 },
      touchesRightEdge: true,
    },
  )
  // Bottom pane stays completely untouched while dock is hosted in topPane
  assert.deepEqual(shrinkRectForRightEdgeSidePanel(bottomPane, topPane, 360), {
    rect: bottomPane,
    touchesRightEdge: false,
  })

  // Focusing bottomPane moves the dock cleanly into bottomPane below its title header
  const bottomHosted = resolveSidePanelRightInsetLayout(contentRect, [topPane, bottomPane], 360, {
    splitPanes: stackedPanes,
    focusedCellId: 'cell-bottom',
    activeTabId: 20,
  })
  assert.deepEqual(bottomHosted, {
    contentRect: bottomPane,
    panelWidth: 360,
    isSplitPaneHost: true,
  })
  assert.deepEqual(shrinkRectForRightEdgeSidePanel(topPane, bottomPane, 360), {
    rect: topPane,
    touchesRightEdge: false,
  })
  assert.deepEqual(shrinkRectForRightEdgeSidePanel(bottomPane, bottomPane, 360), {
    rect: { x: 0, y: 432, width: 640, height: 368 },
    touchesRightEdge: true,
  })

  // 5. Window-scoped panel on a focused narrow left pane (288px) falls back to the wide right pane,
  //    whereas a tab-scoped panel for Tab 10 defers rather than bleeding into Tab 20's pane
  const narrowLeft = { x: 240, y: 28, width: 288, height: 772 }
  const wideRight = { x: 536, y: 28, width: 664, height: 772 }
  const asymmetricPanes = [
    { cellId: 'cell-narrow', tabId: 10, viewportRect: narrowLeft },
    { cellId: 'cell-wide', tabId: 20, viewportRect: wideRight },
  ]
  const fallbackSplit = resolveSidePanelRightInsetLayout(
    { x: 240, y: 0, width: 960, height: 800 },
    [narrowLeft, wideRight],
    360,
    {
      splitPanes: asymmetricPanes,
      focusedCellId: 'cell-narrow',
      activeTabId: 10,
      scopedTabId: null,
    },
  )
  assert.deepEqual(fallbackSplit, {
    contentRect: wideRight,
    panelWidth: 360,
    isSplitPaneHost: true,
  })
  assert.equal(
    resolveSidePanelRightInsetLayout(
      { x: 240, y: 0, width: 960, height: 800 },
      [narrowLeft, wideRight],
      360,
      {
        splitPanes: asymmetricPanes,
        focusedCellId: 'cell-narrow',
        activeTabId: 10,
        scopedTabId: 10,
      },
    ),
    null,
  )
})

test('isMainFrameNavigationEvent ignores embedded iframe redirects while confining main-frame redirects', () => {
  assert.equal(isMainFrameNavigationEvent({ isMainFrame: false }, false), false)
  assert.equal(isMainFrameNavigationEvent({ isMainFrame: false }, undefined), false)
  assert.equal(isMainFrameNavigationEvent({}, false), false)
  assert.equal(isMainFrameNavigationEvent({ isMainFrame: true }, true), true)
  assert.equal(isMainFrameNavigationEvent({ isMainFrame: true }, undefined), true)
  assert.equal(isMainFrameNavigationEvent({}, true), true)
  assert.equal(isMainFrameNavigationEvent({}, undefined), true)
})

test('translateShellHandleToBrowserTabId and translateBrowserTabIdToShellHandle bridge distinct viewport and Chromium tab IDs', () => {
  const { controller } = createControllerHarness()
  const extA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const nativeTabs = [
    { id: 101, webContentsHandleId: 11, active: true },
    { id: 202, webContents: { id: 12 }, active: false },
    { id: 901, webContentsHandleId: 99, browserSurfaceHosted: true },
  ]

  // Tab-scoped panel opened under Chromium browserTabId 101
  controller.open(
    'persist:default',
    normalizeSidePanelOpenRequest({
      extensionId: extA,
      windowId: 1,
      tabId: 101,
      path: 'tab101.html',
    })!,
    { activeTabId: 101 },
  )

  // Native shell state reports activeTabId = 11 (viewport handle), which translates to 101
  const activeBrowserTabId = translateShellHandleToBrowserTabId(11, nativeTabs, null)
  assert.equal(activeBrowserTabId, 101)
  const resolved = controller.resolveVisibleRecord(1, activeBrowserTabId)
  assert.equal(resolved?.entry.path, 'tab101.html')

  // Reverse translation maps resolved.entry.tabId (101) back to viewport handle 11 for splitViewports filtering
  const scopedShellId = translateBrowserTabIdToShellHandle(resolved?.entry.tabId, nativeTabs)
  assert.equal(scopedShellId, 11)
  assert.equal(translateBrowserTabIdToShellHandle(202, nativeTabs), 12)

  // Split pane keyed by shell handle 11 matches scopedTabId: 11
  const pane11 = { x: 0, y: 28, width: 496, height: 772 }
  const pane12 = { x: 504, y: 28, width: 496, height: 772 }
  const layout = resolveSidePanelRightInsetLayout(
    { x: 0, y: 0, width: 1000, height: 800 },
    [pane11, pane12],
    360,
    {
      splitPanes: [
        { cellId: 'cell-11', tabId: 11, targetWebContentsId: 11, viewportRect: pane11 },
        { cellId: 'cell-12', tabId: 12, targetWebContentsId: 12, viewportRect: pane12 },
      ],
      focusedCellId: 'cell-11',
      activeTabId: 11,
      scopedTabId: scopedShellId,
    },
  )
  assert.deepEqual(layout, {
    contentRect: pane11,
    panelWidth: 216,
    isSplitPaneHost: true,
  })

  // Hosted auxiliary surface IDs (browserSurfaceHosted: true) are ignored, and unified-fork equal IDs still pass through
  assert.equal(translateShellHandleToBrowserTabId(99, nativeTabs, 101), 99)
  assert.equal(translateShellHandleToBrowserTabId(null, nativeTabs, 101), 101)
})

test('hasAnyOpenPanels tracks per-window panel presence so viewport sync can skip tab snapshots', () => {
  const { controller } = createControllerHarness()
  const extA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

  assert.equal(controller.hasAnyOpenPanels(1), false)
  assert.equal(controller.hasAnyOpenPanels(2), false)
  assert.equal(controller.hasAnyOpenPanels(), false)

  controller.open(
    'persist:default',
    normalizeSidePanelOpenRequest({
      extensionId: extA,
      windowId: 1,
      tabId: 101,
      path: 'tab.html',
    })!,
    { activeTabId: 101 },
  )
  assert.equal(controller.hasAnyOpenPanels(1), true)
  assert.equal(controller.hasAnyOpenPanels(2), false)
  assert.equal(controller.hasAnyOpenPanels(), true)

  controller.closeActive(1, 101, extA)
  assert.equal(controller.hasAnyOpenPanels(1), false)
  assert.equal(controller.hasAnyOpenPanels(), false)
})

test('ExtensionSidePanelController retires crashed surface and allows identical reopen to allocate a fresh surface', () => {
  const { controller, liveSurfaceIds, opened, closed } = createControllerHarness()
  const extA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const req = normalizeSidePanelOpenRequest({
    extensionId: extA,
    windowId: 4,
    tabId: 41,
    path: 'panel.html',
  })!

  const first = controller.open('persist:default', req, { activeTabId: 41 })
  assert.ok(first)
  const firstSurfaceId = controller.resolveVisibleRecord(4, 41)!.handle.surfaceId
  assert.equal(opened.length, 1)
  assert.equal(liveSurfaceIds.size, 1)

  // Simulate render-process-gone retiring the crashed surface
  assert.equal(controller.closeBySurfaceId(4, firstSurfaceId), true)
  assert.equal(closed.length, 1)
  assert.equal(liveSurfaceIds.size, 0)
  assert.equal(controller.getState(4, 41).panel, null)

  // Identical reopen must allocate a fresh live surface instead of hitting idempotent reuse
  const second = controller.open('persist:default', req, { activeTabId: 41 })
  assert.ok(second)
  const secondSurfaceId = controller.resolveVisibleRecord(4, 41)!.handle.surfaceId
  assert.notEqual(secondSurfaceId, firstSurfaceId)
  assert.equal(opened.length, 2)
  assert.equal(liveSurfaceIds.size, 1)
})

test('ExtensionActionSidePanelDispatcher handles both sidePanel toggle and per-tab clicked fallback from executeAction', () => {
  const { controller, liveSurfaceIds, opened, closed } = createControllerHarness()
  const dispatcher = new ExtensionActionSidePanelDispatcher()
  const extA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const partition = 'persist:default'
  let popupCloseCount = 0

  const handleOpenEvent = (raw: Record<string, unknown>) => {
    const normalized = normalizeSidePanelOpenRequest(raw)
    assert.ok(normalized)
    if (dispatcher.shouldDeferOpenRequest(partition, normalized)) return
    const activeTabId = normalized.tabId ?? 11
    if (controller.open(partition, normalized, { activeTabId })) {
      dispatcher.noteOpenHandled()
    }
  }
  const handleCloseEvent = (raw: Record<string, unknown>) => {
    const normalized = normalizeSidePanelCloseRequest(raw)
    assert.ok(normalized)
    if (controller.closeRequested(partition, normalized)) {
      dispatcher.noteCloseHandled()
    }
  }
  const invokeAction = (
    tabId: number,
    dispatch: () => Record<string, unknown>,
  ) => dispatcher.runDispatch({
    extensionId: extA,
    windowId: 1,
    tabId,
    visibleBefore: controller.resolveVisibleRecord(1, tabId)?.entry ?? null,
    dispatch,
    normalizeResult: (raw) => normalizeInvocation(raw),
    closePopup: () => { popupCloseCount += 1 },
    closeVisibleSidePanel: (windowId, activeTabId, extensionId) => {
      controller.closeActive(windowId, activeTabId, extensionId)
    },
    openSidePanel: (targetPartition, normalized) => {
      controller.open(targetPartition, normalized, { activeTabId: tabId })
    },
    fallbackOpenFromResult: (invocation) => {
      if (invocation.sidePanelUrl && invocation.sidePanelPath && invocation.sidePanelSurface) {
        handleOpenEvent({
          extensionId: invocation.extensionId,
          extensionName: invocation.extensionName,
          windowId: invocation.windowId,
          tabId: invocation.tabId,
          path: invocation.sidePanelPath,
          url: invocation.sidePanelUrl,
          surface: invocation.sidePanelSurface,
        })
      }
    },
  })

  // 1. Tab 11 has side panel enabled with openPanelOnActionClick: true ->
  //    executeAction emits open-requested and returns action: 'sidePanel'
  const firstClick = invokeAction(11, () => {
    handleOpenEvent({ extensionId: extA, windowId: 1, tabId: 11, path: 'panel.html' })
    return { extensionId: extA, type: 'action', action: 'sidePanel', windowId: 1, tabId: 11, path: 'panel.html' }
  })
  assert.equal(firstClick.result?.action, 'sidePanel')
  assert.equal(controller.getState(1, 11).panel?.path, 'panel.html')
  assert.equal(opened.length, 1)
  assert.equal(liveSurfaceIds.size, 1)
  assert.equal(popupCloseCount, 1)

  // 2. Clicking Tab 11 a second time emits open-requested for the same panel + returns 'sidePanel' ->
  //    defers duplicate open and toggles the panel closed without creating a second surface
  const secondClick = invokeAction(11, () => {
    handleOpenEvent({ extensionId: extA, windowId: 1, tabId: 11, path: 'panel.html' })
    return { extensionId: extA, type: 'action', action: 'sidePanel', windowId: 1, tabId: 11, path: 'panel.html' }
  })
  assert.equal(secondClick.result?.action, 'sidePanel')
  assert.equal(controller.getState(1, 11).panel, null)
  assert.equal(opened.length, 1)
  assert.equal(closed.length, 1)
  assert.equal(liveSurfaceIds.size, 0)

  // 3. Re-open on Tab 11, then update to a different path -> replaces surface instead of toggling closed
  invokeAction(11, () => {
    handleOpenEvent({ extensionId: extA, windowId: 1, tabId: 11, path: 'panel.html' })
    return { extensionId: extA, type: 'action', action: 'sidePanel', windowId: 1, tabId: 11, path: 'panel.html' }
  })
  assert.equal(controller.getState(1, 11).panel?.path, 'panel.html')
  invokeAction(11, () => {
    handleOpenEvent({ extensionId: extA, windowId: 1, tabId: 11, path: 'v2.html' })
    return { extensionId: extA, type: 'action', action: 'sidePanel', windowId: 1, tabId: 11, path: 'v2.html' }
  })
  assert.equal(controller.getState(1, 11).panel?.path, 'v2.html')
  assert.equal(liveSurfaceIds.size, 1)

  // 4. Tab 12 called setOptions({ tabId: 12, enabled: false }) -> executeAction falls back to
  //    action.onClicked and returns action: 'clicked' without disturbing Tab 11's panel
  let onClickedFired = false
  const fallbackClick = invokeAction(12, () => {
    onClickedFired = true
    return { extensionId: extA, type: 'action', action: 'clicked', windowId: 1, tabId: 12 }
  })
  assert.equal(onClickedFired, true)
  assert.equal(fallbackClick.result?.action, 'clicked')
  assert.equal(controller.getState(1, 12).panel, null)
  assert.equal(controller.getState(1, 11).panel?.path, 'v2.html')

  // Extension's action.onClicked handler can then asynchronously enable + open Tab 12's panel
  handleOpenEvent({ extensionId: extA, windowId: 1, tabId: 12, path: 'tab12.html' })
  assert.equal(controller.getState(1, 12).panel?.path, 'tab12.html')
  assert.equal(liveSurfaceIds.size, 2)

  // 5. If Electron explicitly emits close-requested during executeAction returning 'sidePanel',
  //    reconciliation honors it without double-closing
  const closedBefore = closed.length
  invokeAction(12, () => {
    handleCloseEvent({ extensionId: extA, windowId: 1, tabId: 12 })
    return { extensionId: extA, type: 'action', action: 'sidePanel', windowId: 1, tabId: 12 }
  })
  assert.equal(controller.getState(1, 12).panel, null)
  assert.equal(closed.length, closedBefore + 1)

  // 6. Window-scoped panel toggled closed via tab-scoped open-requested on the active tab
  controller.closeActive(1, 11, extA)
  handleOpenEvent({ extensionId: extA, windowId: 1, path: 'global.html' })
  assert.equal(controller.getState(1, 11).panel?.path, 'global.html')
  const openedBeforeGlobalToggle = opened.length
  invokeAction(11, () => {
    handleOpenEvent({ extensionId: extA, windowId: 1, tabId: 11, path: 'global.html' })
    return { extensionId: extA, type: 'action', action: 'sidePanel', windowId: 1, tabId: 11, path: 'global.html' }
  })
  assert.equal(controller.getState(1, 11).panel, null)
  assert.equal(opened.length, openedBeforeGlobalToggle)
  assert.equal(liveSurfaceIds.size, 0)
})

test('Radius wires chrome.sidePanel across main, native-shell, preload, and renderer', () => {
  const contractsSource = radiusSource('src/shared/browser-extensions/action-contracts.ts')
  const actionsSource = radiusSource('src/main/features/browser-extensions/extension-actions.ts')
  const viewportHostSource = radiusSource('src/main/features/browser-extensions/lib/side-panel-viewport-host.ts')
  const nativeShellSource = radiusSource('src/main/features/native-shell/native-browser-shell.ts')
  const preloadSource = radiusSource('src/preload/lib/browser-shell.ts')
  const toolbarSource = radiusSource('src/renderer/features/browser-extensions/components/extension-action-toolbar.tsx')
  const dockSource = radiusSource('src/renderer/features/browser-extensions/components/extension-side-panel-dock.tsx')

  assert.match(contractsSource, /'clicked' \| 'popup' \| 'sidePanel'/)
  assert.match(contractsSource, /EXTENSION_ACTIONS_GET_SIDE_PANEL_CHANNEL/)
  assert.match(contractsSource, /EXTENSION_ACTIONS_CLOSE_SIDE_PANEL_CHANNEL/)
  assert.match(contractsSource, /EXTENSION_ACTIONS_SIDE_PANEL_CHANGED_EVENT/)

  assert.match(actionsSource, /eventName: 'extension-side-panel-open-requested'/)
  assert.match(actionsSource, /eventName: 'extension-side-panel-close-requested'/)
  assert.match(actionsSource, /findBrowserWindowForExtensionSidePanel\(undefined, normalized\.tabId\)/)
  assert.match(actionsSource, /EXTENSION_ACTIONS_GET_SIDE_PANEL_CHANNEL/)
  assert.match(actionsSource, /EXTENSION_ACTIONS_CLOSE_SIDE_PANEL_CHANNEL/)
  assert.match(actionsSource, /ExtensionActionSidePanelDispatcher/)

  assert.match(viewportHostSource, /notifySidePanelOpened/)
  assert.match(viewportHostSource, /notifySidePanelClosed/)
  assert.match(viewportHostSource, /resolveWindowIdForTab:/)
  assert.match(viewportHostSource, /createDetachedBrowserSurface/)
  assert.match(viewportHostSource, /attachDetachedBrowserSurface/)
  assert.match(viewportHostSource, /once\('render-process-gone'/)
  assert.match(viewportHostSource, /removeListener\('render-process-gone'/)
  assert.match(viewportHostSource, /isCrashed\?\.\(\)/)
  assert.match(viewportHostSource, /isMainFrameNavigationEvent/)
  assert.match(viewportHostSource, /on\('will-redirect', onPanelWillRedirect\)/)
  assert.match(viewportHostSource, /removeListener\('will-redirect', onPanelWillRedirect\)/)
  assert.match(viewportHostSource, /resolveSidePanelRightInsetLayout/)
  assert.match(viewportHostSource, /shrinkRectForRightEdgeSidePanel/)
  assert.match(viewportHostSource, /translateShellHandleToBrowserTabId/)
  assert.match(viewportHostSource, /translateBrowserTabIdToShellHandle/)
  assert.match(
    viewportHostSource,
    /if \(!extensionSidePanelController\.hasAnyOpenPanels\(windowId\)\) \{\s*return null\s*\}\s*const nativeTabs = readWindowNativeTabIdentities\(window\)/,
  )
  assert.match(
    viewportHostSource,
    /function pruneWindowTabsForSidePanel[\s\S]*?if \(!extensionSidePanelController\.hasAnyOpenPanels\(windowId\)\) return[\s\S]*?window\.getBrowserTabs/,
  )

  assert.match(nativeShellSource, /augmentNativeBrowserTabViewportsForExtensionSidePanel/)
  assert.match(nativeShellSource, /setExtensionSidePanelLayoutReconciler/)

  assert.match(preloadSource, /getSidePanel:/)
  assert.match(preloadSource, /closeSidePanel:/)
  assert.match(preloadSource, /onSidePanelChanged:/)
  assert.match(toolbarSource, /openSidePanelExtensionId/)
  assert.match(dockSource, /ref=\{setContentViewElement\}/)
  assert.match(dockSource, /\[boundHandle, contentViewElement, showDock\]/)
  assert.match(
    viewportHostSource,
    /layoutReconciler\?\.\(ownerWindow\)\s*repositionNativeBrowserSurfaceForWindow\(ownerWindow\.id, 'find-in-page'\)/,
  )
  assert.match(viewportHostSource, /setExtensionSidePanelExternalUrlOpener/)
  assert.match(viewportHostSource, /geometry\?\.splitViewports/)
})

test('Find-in-Page presenters reposition when side-panel layout reconciles a window', () => {
  type TranspiledModule = Record<string, (...args: unknown[]) => unknown>
  const loadModule = (relPath: string, deps: Record<string, unknown>): TranspiledModule => {
    const exports: Record<string, unknown> = {}
    const mod = { exports }
    const code = ts.transpileModule(radiusSource(relPath), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const fn = new Function('require', 'exports', 'module', code) as (
      req: (id: string) => unknown,
      exp: Record<string, unknown>,
      m: { exports: Record<string, unknown> },
    ) => void
    fn((id) => {
      if (id in deps) return deps[id]
      throw new Error(`Unexpected dependency in find-in-page test harness: ${id}`)
    }, exports, mod)
    return mod.exports as TranspiledModule
  }

  const coordinator = loadModule('src/main/features/browser-surfaces/native-surface-coordinator.ts', {
    electron: { app: { isReady: () => false, isActive: () => true }, BrowserWindow: { fromId: () => null, getFocusedWindow: () => null } },
    '../profiles/window-manager/profile-space-presentation': {
      activeProfileSpaceWindow: (w: unknown) => w,
      profileSpaceHost: (w: unknown) => w,
    },
  })

  type Rect = { x: number; y: number; width: number; height: number }
  const ipcHandlers = new Map<string, (...args: unknown[]) => unknown>()
  const swiftUpdates: Array<{ shellId: string; request: Record<string, unknown> }> = []
  const legacyUpdates: Array<Record<string, unknown>> = []
  let swiftAvailable = true
  const rectByTab = new Map<number, Rect | null | undefined>([
    [101, { x: 0, y: 0, width: 1200, height: 800 }],
    [102, { x: 600, y: 0, width: 600, height: 800 }],
  ])

  const sender = Object.assign(new EventEmitter(), {
    id: 77,
    isDestroyed: () => false,
    send: () => {},
  })
  const sourceWindow = {
    id: 9,
    webContents: sender,
    isDestroyed: () => false,
    getNativeWindowHandle: () => Buffer.from('win-9'),
  }

  const nativeShellBridge = {
    isFindInPageAvailable: () => swiftAvailable,
    showFindInPage: () => true,
    updateFindInPage: (shellId: string, request: Record<string, unknown>) => {
      swiftUpdates.push({ shellId, request })
      return true
    },
    hideFindInPage: () => true,
  }
  const legacyBridge = {
    isAvailable: () => true,
    showFindInPage: () => true,
    updateFindInPage: (request: Record<string, unknown>) => {
      legacyUpdates.push(request)
      return true
    },
    hideFindInPage: () => true,
  }
  const nativeShellModule = {
    getNativeBrowserShellIdForWebContents: () => 'shell-9',
    getNativeBrowserShellViewportRect: (_wc: unknown, tabId?: number) =>
      tabId === undefined ? null : rectByTab.get(tabId),
  }

  const findInPageModule = loadModule('src/main/features/find-in-page/find-in-page.ts', {
    electron: {
      BrowserWindow: { fromWebContents: () => sourceWindow },
      ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => ipcHandlers.set(channel, handler) },
    },
    '@shared/find-in-page/contracts': {
      FIND_IN_PAGE_EVENT_CHANNEL: 'find:event',
      FIND_IN_PAGE_HIDE_CHANNEL: 'find:hide',
      FIND_IN_PAGE_SHOW_CHANNEL: 'find:show',
      FIND_IN_PAGE_UPDATE_CHANNEL: 'find:update',
    },
    '@main/features/browser-surfaces/native-surface-coordinator': coordinator,
    '@main/features/find-in-page/native-find-in-page-bridge': { getNativeFindInPageBridge: () => legacyBridge },
    '@main/lib/native-appearance': { getNativeAppearanceForWindow: () => 'light' },
    '@main/features/native-shell/native-browser-shell-bridge': { getNativeBrowserShellBridge: () => nativeShellBridge },
    '@main/features/native-shell/native-browser-shell': nativeShellModule,
  })
  findInPageModule.registerFindInPageHandlers()

  const show = ipcHandlers.get('find:show')!
  const update = ipcHandlers.get('find:update')!
  const hide = ipcHandlers.get('find:hide')!

  // 1. Swift Find-in-Page session repositions on dock open, preserves targetWebContentsId across
  //    match-count-only updates, tracks targetWebContentsId switches, and restores on dock close.
  assert.equal(
    show({ sender }, { sessionId: 's1', targetWebContentsId: 101, viewportRect: { x: 0, y: 0, width: 1200, height: 800 }, value: 'abc', matchCount: 2, activeMatchOrdinal: 1 }),
    true,
  )
  rectByTab.set(101, { x: 0, y: 0, width: 840, height: 800 })
  assert.equal(coordinator.repositionNativeBrowserSurfaceForWindow(9, 'find-in-page'), true)
  assert.equal(swiftUpdates.length, 1)
  assert.deepEqual(swiftUpdates[0], {
    shellId: 'shell-9',
    request: {
      sessionId: 's1',
      targetWebContentsId: 101,
      viewportRect: { x: 0, y: 0, width: 840, height: 800 },
      value: undefined,
      matchCount: undefined,
      activeMatchOrdinal: undefined,
    },
  })

  // Unrelated window or non-matching surface kind does not reposition window 9's Find panel.
  assert.equal(coordinator.repositionNativeBrowserSurfaceForWindow(999, 'find-in-page'), false)
  assert.equal(coordinator.repositionNativeBrowserSurfaceForWindow(9, 'omnibar'), false)
  assert.equal(swiftUpdates.length, 1)

  // Updating targetWebContentsId redirects future dock repositions to the new split pane.
  assert.equal(update({ sender }, { sessionId: 's1', targetWebContentsId: 102, matchCount: 4, activeMatchOrdinal: 2 }), true)
  rectByTab.set(102, { x: 600, y: 0, width: 240, height: 800 })
  assert.equal(coordinator.repositionNativeBrowserSurfaceForWindow(9, 'find-in-page'), true)
  assert.deepEqual(swiftUpdates.at(-1)?.request.viewportRect, { x: 600, y: 0, width: 240, height: 800 })

  // Null/undefined native rect (hidden tab or non-native fallback) is a safe no-op.
  const countBeforeNull = swiftUpdates.length
  rectByTab.set(102, null)
  assert.equal(coordinator.repositionNativeBrowserSurfaceForWindow(9, 'find-in-page'), true)
  assert.equal(swiftUpdates.length, countBeforeNull)

  // Closing Find-in-Page unregisters reposition cleanly.
  assert.equal(hide({ sender }, { sessionId: 's1' }), true)
  assert.equal(coordinator.repositionNativeBrowserSurfaceForWindow(9, 'find-in-page'), false)
  assert.equal(swiftUpdates.length, countBeforeNull)

  // 2. Legacy Find-in-Page presenter also repositions on dock layout change.
  swiftAvailable = false
  rectByTab.set(101, { x: 0, y: 0, width: 840, height: 800 })
  assert.equal(
    show({ sender }, { sessionId: 's2', targetWebContentsId: 101, viewportRect: { x: 0, y: 0, width: 840, height: 800 }, value: 'xyz', matchCount: 1, activeMatchOrdinal: 1 }),
    true,
  )
  rectByTab.set(101, { x: 0, y: 0, width: 1200, height: 800 })
  assert.equal(coordinator.repositionNativeBrowserSurfaceForWindow(9, 'find-in-page'), true)
  assert.equal(legacyUpdates.length, 1)
  assert.deepEqual(legacyUpdates[0].viewportRect, { x: 0, y: 0, width: 1200, height: 800 })
  assert.equal(hide({ sender }, { sessionId: 's2' }), true)

  // 3. Main-owned omnibox Find-in-Page (window-find.ts) repositions and unregisters on dispose.
  swiftAvailable = true
  const windowFindModule = loadModule('src/main/browser-runtime/window-find.ts', {
    'node:crypto': { randomUUID: () => 'wf-1' },
    '../features/native-shell/native-browser-shell-bridge': { getNativeBrowserShellBridge: () => nativeShellBridge },
    '../features/native-shell/native-browser-shell': nativeShellModule,
    '../features/browser-surfaces/native-surface-coordinator': coordinator,
  })
  const tabContents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    findInPage: () => 1,
    stopFindInPage: () => {},
  })
  const windowFind = windowFindModule.createWindowFind(
    sourceWindow,
    () => tabContents,
    () => true,
    () => () => {},
  ) as { show: (tabId: number, query: string) => void; dispose: () => void }

  rectByTab.set(101, { x: 0, y: 0, width: 1200, height: 800 })
  windowFind.show(101, 'hello')
  rectByTab.set(101, { x: 0, y: 0, width: 840, height: 800 })
  assert.equal(coordinator.repositionNativeBrowserSurfaceForWindow(9, 'find-in-page'), true)
  assert.deepEqual(swiftUpdates.at(-1), {
    shellId: 'shell-9',
    request: {
      sessionId: 'wf-1',
      targetWebContentsId: 101,
      viewportRect: { x: 0, y: 0, width: 840, height: 800 },
    },
  })
  windowFind.dispose()
  assert.equal(coordinator.repositionNativeBrowserSurfaceForWindow(9, 'find-in-page'), false)
})
