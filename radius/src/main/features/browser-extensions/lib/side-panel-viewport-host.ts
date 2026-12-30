import {
  BrowserWindow,
  nativeTheme,
  session,
  type WebContents,
} from 'electron'

import {
  EXTENSION_ACTIONS_SIDE_PANEL_CHANGED_EVENT,
  type BrowserShellExtensionSidePanelChangedEvent,
  type BrowserShellExtensionSidePanelChangedReason,
  type BrowserShellExtensionSidePanelEntry,
  type BrowserShellExtensionSidePanelState,
} from '@shared/browser-extensions/action-contracts'
import type {
  NativeBrowserShellGeometry,
  NativeBrowserShellRect,
  NativeBrowserShellState,
} from '@shared/native-shell/contracts'
import type { NativeBrowserShellBrowserTabViewport } from '@shared/native-shell/viewport-geometry-controller'

import { repositionNativeBrowserSurfaceForWindow } from '../../browser-surfaces/native-surface-coordinator'
import { getNativeBrowserShellTheme } from '../../native-shell/native-browser-shell'
import { isProfileSpacePresentationHost } from '../../profiles/window-manager/profile-space-presentation'
import type {
  ExtensionActionSession,
  ExtensionSidePanelNotificationOptions,
} from './action-normalization'
import {
  EXTENSION_SIDE_PANEL_HEADER_HEIGHT_PX,
  ExtensionSidePanelController,
  isMainFrameNavigationEvent,
  MIN_EXTENSION_SIDE_PANEL_MAIN_CONTENT_WIDTH_PX,
  MIN_EXTENSION_SIDE_PANEL_WIDTH_PX,
  resolveSidePanelRightInsetLayout,
  shrinkRectForRightEdgeSidePanel,
  translateBrowserTabIdToShellHandle,
  translateShellHandleToBrowserTabId,
  type ExtensionSidePanelSurfaceHandle,
  type SidePanelNativeTabIdentity,
} from './side-panel-controller'

export { EXTENSION_SIDE_PANEL_HEADER_HEIGHT_PX }
const CLOSE_TITLE_PREFIX = 'radius-side-panel-action:close:'

type SidePanelCapableBrowserWindow = BrowserWindow & {
  browserWindowId?: number
  hasBrowserTab?: (tabId: number) => boolean
  getBrowserTab?: (tabId: number) => { id?: number; webContents?: WebContents | null } | null
  getActiveBrowserTabId?: () => number | null
  getBrowserTabs?: () => Array<{
    id: number
    webContentsHandleId?: number
    webContents?: WebContents | null
    active?: boolean
    browserSurfaceHosted?: boolean
  }>
  createBrowserTab?: (options: {
    url: string
    active?: boolean
    highlighted?: boolean
    partition?: string
  }) => unknown
  createDetachedBrowserSurface?: (options: {
    url: string
    partition?: string
    muted?: boolean
    allowPopups?: boolean
    allowChromeHistory?: boolean
    allowChromeSettings?: boolean
    allowChromeWebUI?: boolean
    metadata?: Record<string, unknown>
  }) => { webContentsHandleId: number; webContents: WebContents } | null
  attachDetachedBrowserSurface?: (webContentsHandleId: number) => boolean
  destroyDetachedBrowserSurface?: (webContentsHandleId: number) => boolean
  setBrowserSurfaceMessagesEnabled?: (webContentsHandleId: number, enabled: boolean) => boolean
  closeBrowserTab?: (tabId: number) => boolean
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function buildExtensionSidePanelHeaderDataUrl(
  entry: BrowserShellExtensionSidePanelEntry,
  dark = Boolean(nativeTheme?.shouldUseDarkColors),
): string {
  const safeTitle = escapeHtml(entry.title || entry.extensionName || entry.extensionId)
  const hasDataIcon = Boolean(entry.iconUrl && entry.iconUrl.startsWith('data:image/'))
  const fallbackSvg = `<svg class="icon fallback" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"${hasDataIcon ? ' style="display:none"' : ''}><path d="M6.5 2.5a1.5 1.5 0 0 1 3 0V3h2A1.5 1.5 0 0 1 13 4.5v2h.5a1.5 1.5 0 0 1 0 3H13v2a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 11.5v-7A1.5 1.5 0 0 1 4.5 3h2v-.5Z" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"/></svg>`
  const safeIcon = hasDataIcon && entry.iconUrl
    ? `<img class="icon" src="${escapeHtml(entry.iconUrl)}" width="16" height="16" alt="" />${fallbackSvg}`
    : fallbackSvg

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>Extension Side Panel</title>
<style>
  :root {
    color-scheme: ${dark ? 'dark' : 'light'};
    --bg: ${dark ? '#18181b' : '#f7f7f8'};
    --fg: ${dark ? '#f4f4f5' : '#18181b'};
    --muted: ${dark ? '#a1a1aa' : '#52525b'};
    --border: ${dark ? '#27272a' : '#e4e4e7'};
    --hover: ${dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.06)'};
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--bg);
    color: var(--fg);
    font: 600 12.5px/1.2 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif;
    user-select: none;
    -webkit-user-select: none;
  }
  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    height: 100%;
    padding: 0 8px 0 12px;
    border-bottom: 1px solid var(--border);
  }
  .meta {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    flex: 1;
  }
  .icon {
    width: 16px;
    height: 16px;
    border-radius: 3px;
    flex-shrink: 0;
    object-fit: contain;
  }
  .icon.fallback {
    color: var(--muted);
  }
  .title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    flex-shrink: 0;
  }
  .close:hover {
    background: var(--hover);
    color: var(--fg);
  }
  .close:focus-visible {
    outline: 2px solid #3b82f6;
    outline-offset: -2px;
  }
</style>
</head>
<body>
  <header class="bar" data-testid="extension-side-panel-header">
    <div class="meta">
      ${safeIcon}
      <span class="title" title="${safeTitle}">${safeTitle}</span>
    </div>
    <button id="close" class="close" type="button" aria-label="Close side panel" title="Close">
      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path d="M3.5 3.5L10.5 10.5M10.5 3.5L3.5 10.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
      </svg>
    </button>
  </header>
  <script>
    const iconImg = document.querySelector('img.icon');
    if (iconImg) {
      iconImg.addEventListener('error', () => {
        iconImg.style.display = 'none';
        const fb = document.querySelector('.icon.fallback');
        if (fb) fb.style.display = '';
      });
    }
    document.getElementById('close')?.addEventListener('click', () => {
      document.title = '${CLOSE_TITLE_PREFIX}' + Date.now();
    });
  </script>
</body>
</html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

function positiveBrowserWindowId(window: SidePanelCapableBrowserWindow): number | null {
  return (
    typeof window.browserWindowId === 'number' &&
    Number.isSafeInteger(window.browserWindowId) &&
    window.browserWindowId > 0
  )
    ? window.browserWindowId
    : null
}

export function extensionWindowIdForBrowserWindow(window: BrowserWindow): number {
  const capable = window as SidePanelCapableBrowserWindow
  return positiveBrowserWindowId(capable) ?? window.id
}

export function findBrowserWindowForExtensionSidePanel(
  windowId?: number,
  tabId?: number,
): SidePanelCapableBrowserWindow | null {
  const eligible = (BrowserWindow.getAllWindows() as SidePanelCapableBrowserWindow[]).filter(
    (candidate) => !candidate.isDestroyed() && !isProfileSpacePresentationHost(candidate),
  )

  if (typeof tabId === 'number' && tabId > 0) {
    const byTabId = eligible.find((candidate) => candidate.hasBrowserTab?.(tabId) === true)
    if (byTabId && (typeof windowId !== 'number' || windowId <= 0 || extensionWindowIdForBrowserWindow(byTabId) === windowId)) {
      return byTabId
    }
  }

  if (typeof windowId === 'number' && windowId > 0) {
    const byNativeBrowserWindowId = eligible.find(
      (candidate) => positiveBrowserWindowId(candidate) === windowId,
    )
    if (byNativeBrowserWindowId) return byNativeBrowserWindowId

    const byFallbackElectronId = eligible.find(
      (candidate) => positiveBrowserWindowId(candidate) === null && candidate.id === windowId,
    )
    if (byFallbackElectronId) return byFallbackElectronId
  }

  if (typeof tabId === 'number' && tabId > 0) {
    const byTabId = eligible.find((candidate) => candidate.hasBrowserTab?.(tabId) === true)
    if (byTabId) return byTabId
  }

  return null
}

function readWindowNativeTabIdentities(window: BrowserWindow | null): SidePanelNativeTabIdentity[] {
  if (!window || window.isDestroyed()) return []
  const capable = window as SidePanelCapableBrowserWindow
  if (typeof capable.getBrowserTabs !== 'function') return []
  try {
    const tabs = capable.getBrowserTabs()
    return Array.isArray(tabs) ? tabs : []
  } catch {
    return []
  }
}

export function activeBrowserTabIdForWindow(
  window: BrowserWindow | null,
  fallbackTabId?: number | null,
  preReadNativeTabs?: readonly SidePanelNativeTabIdentity[],
): number | null {
  if (typeof fallbackTabId === 'number' && fallbackTabId > 0) return fallbackTabId
  if (!window || window.isDestroyed()) return null
  const capable = window as SidePanelCapableBrowserWindow
  try {
    const active = capable.getActiveBrowserTabId?.()
    if (typeof active === 'number' && active > 0) return active
  } catch {
    // Ignore transient native query errors during teardown.
  }
  const tabs = preReadNativeTabs ?? readWindowNativeTabIdentities(window)
  const activeSnapshot = tabs.find(
    (tab) => !tab.browserSurfaceHosted && tab.active && typeof tab.id === 'number' && tab.id > 0,
  )
  return activeSnapshot?.id ?? null
}

interface HostedSidePanelSurface extends ExtensionSidePanelSurfaceHandle {
  readonly panelHandleId: number
  readonly headerHandleId: number | null
  readonly panelWebContents: WebContents
  readonly headerWebContents: WebContents | null
  readonly isDestroyed: () => boolean
  readonly syncTheme: (dark: boolean) => void
}

function isSameExtensionSidePanelUrl(candidateUrl: string, extensionId: string): boolean {
  try {
    const parsed = new URL(candidateUrl)
    return parsed.protocol === 'chrome-extension:' && parsed.hostname === extensionId
  } catch {
    return false
  }
}

type SidePanelExternalUrlOpener = (window: BrowserWindow, url: string, active: boolean) => void
let externalUrlOpener: SidePanelExternalUrlOpener | null = null

export function setExtensionSidePanelExternalUrlOpener(
  opener: SidePanelExternalUrlOpener | null,
): void {
  externalUrlOpener = opener
}

function openExternalWebUrlInOwnerWindow(
  ownerWindow: SidePanelCapableBrowserWindow,
  candidateUrl: string,
  active: boolean,
  partition: string,
): void {
  if (ownerWindow.isDestroyed()) return
  try {
    const parsed = new URL(candidateUrl)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      if (externalUrlOpener) {
        externalUrlOpener(ownerWindow, parsed.href, active)
      } else {
        ownerWindow.createBrowserTab?.({
          url: parsed.href,
          active,
          highlighted: active,
          ...(partition ? { partition } : {}),
        })
      }
    }
  } catch {
    // Ignore malformed external navigation requests.
  }
}

function destroyDetachedHolder(
  ownerWindow: SidePanelCapableBrowserWindow,
  handleId: number | null,
  attached: boolean,
  contents: WebContents | null,
): void {
  if (handleId === null) return
  let released = false
  if (!ownerWindow.isDestroyed()) {
    try {
      const closeTab = (): boolean =>
        (ownerWindow.closeBrowserTab?.(handleId) as unknown) === true
      const destroyDetached = (): boolean =>
        ownerWindow.destroyDetachedBrowserSurface?.(handleId) === true
      released = attached ? closeTab() : destroyDetached()
      if (!released) {
        released = attached ? destroyDetached() : closeTab()
      }
    } catch {
      released = false
    }
  }
  if (!released) {
    try {
      if (contents && !contents.isDestroyed()) {
        contents.close({ waitForBeforeUnload: false })
      }
    } catch {
      // Ignore teardown races on closing windows.
    }
  }
}

type WindowLayoutReconciler = (window: BrowserWindow) => void

let layoutReconciler: WindowLayoutReconciler | null = null
const watchedWindows = new WeakSet<BrowserWindow>()
let nextSurfaceSequence = 1

export function setExtensionSidePanelLayoutReconciler(
  reconciler: WindowLayoutReconciler | null,
): void {
  layoutReconciler = reconciler
}

function notifySessionSidePanel(
  kind: 'opened' | 'closed',
  partition: string,
  payload: ExtensionSidePanelNotificationOptions,
): void {
  if (!partition) return
  try {
    const browserSession = session.fromPartition(partition) as ExtensionActionSession
    const fn = kind === 'opened'
      ? browserSession.extensions?.notifySidePanelOpened
      : browserSession.extensions?.notifySidePanelClosed
    fn?.call(browserSession.extensions, payload)
  } catch (error) {
    console.warn(
      `[browser-shell] failed to notify extension side panel ${kind}`,
      error instanceof Error ? error.message : String(error),
    )
  }
}

function pruneWindowTabsForSidePanel(window: SidePanelCapableBrowserWindow, windowId: number): void {
  if (!extensionSidePanelController.hasAnyOpenPanels(windowId)) return
  if (window.isDestroyed() || typeof window.getBrowserTabs !== 'function') return
  try {
    const tabs = window.getBrowserTabs()
    const liveIds = new Set<number>()
    for (const tab of tabs) {
      if (!tab.browserSurfaceHosted && typeof tab.id === 'number') {
        liveIds.add(tab.id)
      }
    }
    extensionSidePanelController.pruneMissingTabs(windowId, liveIds)
  } catch {
    // Ignore transient tab-enumeration failures during window teardown.
  }
}

function watchOwnerWindow(window: SidePanelCapableBrowserWindow, windowId: number): void {
  if (watchedWindows.has(window)) return
  watchedWindows.add(window)
  const onTabActivated = () => {
    if (!extensionSidePanelController.hasAnyOpenPanels(windowId)) return
    broadcastWindowSidePanelState(windowId, 'updated')
  }
  const onTabClosed = (
    _event: Electron.Event,
    tab: { id?: number; browserSurfaceHosted?: boolean },
  ) => {
    if (!tab?.browserSurfaceHosted && typeof tab?.id === 'number') {
      extensionSidePanelController.closeForTab(windowId, tab.id)
    }
  }
  const onTabModelChanged = () => {
    pruneWindowTabsForSidePanel(window, windowId)
  }
  window.on('browser-tab-activated', onTabActivated)
  window.on('browser-tab-closed', onTabClosed)
  window.on('browser-tab-model-changed', onTabModelChanged)
  window.once('closed', () => {
    window.removeListener('browser-tab-activated', onTabActivated)
    window.removeListener('browser-tab-closed', onTabClosed)
    window.removeListener('browser-tab-model-changed', onTabModelChanged)
    extensionSidePanelController.closeForWindow(windowId, { notifyExtensions: true })
  })
}

function broadcastWindowSidePanelState(
  windowId: number,
  reason: BrowserShellExtensionSidePanelChangedReason,
): void {
  const ownerWindow = findBrowserWindowForExtensionSidePanel(windowId)
  if (!ownerWindow || ownerWindow.isDestroyed()) return

  // Reconcile native viewports first so detached surfaces being retired are
  // unbound from setBrowserTabViewports before macrotask teardown closes them.
  layoutReconciler?.(ownerWindow)
  repositionNativeBrowserSurfaceForWindow(ownerWindow.id, 'find-in-page')

  if (ownerWindow.webContents.isDestroyed()) return
  const activeTabId = extensionSidePanelController.hasAnyOpenPanels(windowId)
    ? activeBrowserTabIdForWindow(ownerWindow)
    : null
  const state = extensionSidePanelController.getState(windowId, activeTabId)
  const payload: BrowserShellExtensionSidePanelChangedEvent = {
    reason,
    windowId,
    panel: state.panel,
    widthPx: state.widthPx,
  }
  ownerWindow.webContents.send(EXTENSION_ACTIONS_SIDE_PANEL_CHANGED_EVENT, payload)
}

function createHostedSidePanelSurface(
  entry: BrowserShellExtensionSidePanelEntry,
  partition: string,
): HostedSidePanelSurface | null {
  const ownerWindow = findBrowserWindowForExtensionSidePanel(entry.windowId, entry.tabId)
  if (
    !ownerWindow ||
    ownerWindow.isDestroyed() ||
    typeof ownerWindow.createDetachedBrowserSurface !== 'function' ||
    typeof ownerWindow.attachDetachedBrowserSurface !== 'function'
  ) {
    return null
  }
  watchOwnerWindow(ownerWindow, entry.windowId)

  const panelCreated = ownerWindow.createDetachedBrowserSurface({
    url: entry.url,
    ...(partition ? { partition } : {}),
    muted: false,
    allowPopups: false,
    allowChromeHistory: false,
    allowChromeSettings: false,
    allowChromeWebUI: false,
    metadata: { browserSurfaceType: 'side-panel', extensionId: entry.extensionId },
  })
  if (!panelCreated || panelCreated.webContents.isDestroyed()) {
    return null
  }
  ownerWindow.setBrowserSurfaceMessagesEnabled?.(panelCreated.webContentsHandleId, false)
  const panelAttached = ownerWindow.attachDetachedBrowserSurface(panelCreated.webContentsHandleId)
  if (!panelAttached) {
    destroyDetachedHolder(ownerWindow, panelCreated.webContentsHandleId, false, panelCreated.webContents)
    return null
  }

  let currentEntry = entry
  let renderedDark = getNativeBrowserShellTheme(ownerWindow.id)?.dark ?? nativeTheme.shouldUseDarkColors
  let headerHandleId: number | null = null
  let headerWebContents: WebContents | null = null
  let headerAttached = false
  const headerCreated = ownerWindow.createDetachedBrowserSurface({
    url: buildExtensionSidePanelHeaderDataUrl(currentEntry, renderedDark),
    ...(partition ? { partition } : {}),
    muted: true,
    allowPopups: false,
    allowChromeHistory: false,
    allowChromeSettings: false,
    allowChromeWebUI: false,
    metadata: { browserSurfaceType: 'side-panel-header', extensionId: entry.extensionId },
  })
  if (headerCreated && !headerCreated.webContents.isDestroyed()) {
    ownerWindow.setBrowserSurfaceMessagesEnabled?.(headerCreated.webContentsHandleId, false)
    headerAttached = ownerWindow.attachDetachedBrowserSurface(headerCreated.webContentsHandleId)
    if (headerAttached) {
      headerHandleId = headerCreated.webContentsHandleId
      headerWebContents = headerCreated.webContents
    } else {
      destroyDetachedHolder(ownerWindow, headerCreated.webContentsHandleId, false, headerCreated.webContents)
    }
  }

  // Lock down main-frame navigation and popup creation on both detached surfaces
  // without canceling legitimate subframe (iframe) navigations or redirects.
  const handlePanelMainFrameNavigation = (
    navEvent: Electron.Event & { isMainFrame?: boolean; url?: string },
    targetUrl: string,
    legacyIsMainFrame?: boolean,
  ) => {
    if (!isMainFrameNavigationEvent(navEvent, legacyIsMainFrame)) return
    const resolvedUrl =
      typeof targetUrl === 'string' && targetUrl ? targetUrl : (navEvent.url ?? '')
    if (isSameExtensionSidePanelUrl(resolvedUrl, entry.extensionId)) return
    navEvent.preventDefault()
    openExternalWebUrlInOwnerWindow(ownerWindow, resolvedUrl, true, partition)
  }
  const onPanelWillNavigate = (
    navEvent: Electron.Event<Electron.WebContentsWillNavigateEventParams>,
    targetUrl: string,
    _isInPlace: boolean,
    isMainFrame: boolean,
  ) => {
    handlePanelMainFrameNavigation(navEvent, targetUrl, isMainFrame)
  }
  const onPanelWillRedirect = (
    navEvent: Electron.Event<Electron.WebContentsWillRedirectEventParams>,
    targetUrl: string,
    _isInPlace: boolean,
    isMainFrame: boolean,
  ) => {
    handlePanelMainFrameNavigation(navEvent, targetUrl, isMainFrame)
  }
  panelCreated.webContents.on('will-navigate', onPanelWillNavigate)
  panelCreated.webContents.on('will-redirect', onPanelWillRedirect)
  panelCreated.webContents.setWindowOpenHandler((details) => {
    if (details.postBody == null) {
      openExternalWebUrlInOwnerWindow(
        ownerWindow,
        details.url,
        details.disposition !== 'background-tab',
        partition,
      )
    }
    return { action: 'deny' }
  })

  const handleHeaderMainFrameNavigation = (
    navEvent: Electron.Event & { isMainFrame?: boolean; url?: string },
    targetUrl: string,
    legacyIsMainFrame?: boolean,
  ) => {
    if (!isMainFrameNavigationEvent(navEvent, legacyIsMainFrame)) return
    const resolvedUrl =
      typeof targetUrl === 'string' && targetUrl ? targetUrl : (navEvent.url ?? '')
    if (!resolvedUrl.startsWith('data:text/html;charset=utf-8,')) {
      navEvent.preventDefault()
    }
  }
  const onHeaderWillNavigate = (
    navEvent: Electron.Event<Electron.WebContentsWillNavigateEventParams>,
    targetUrl: string,
    _isInPlace: boolean,
    isMainFrame: boolean,
  ) => {
    handleHeaderMainFrameNavigation(navEvent, targetUrl, isMainFrame)
  }
  const onHeaderWillRedirect = (
    navEvent: Electron.Event<Electron.WebContentsWillRedirectEventParams>,
    targetUrl: string,
    _isInPlace: boolean,
    isMainFrame: boolean,
  ) => {
    handleHeaderMainFrameNavigation(navEvent, targetUrl, isMainFrame)
  }
  headerWebContents?.on('will-navigate', onHeaderWillNavigate)
  headerWebContents?.on('will-redirect', onHeaderWillRedirect)
  headerWebContents?.setWindowOpenHandler(() => ({ action: 'deny' }))

  const surfaceId = nextSurfaceSequence++
  let retired = false
  const closeThisSurface = () => {
    if (retired || ownerWindow.isDestroyed()) return
    extensionSidePanelController.closeBySurfaceId(entry.windowId, surfaceId)
  }

  const onHeaderTitle = (_event: Electron.Event, title: string) => {
    if (typeof title === 'string' && title.startsWith(CLOSE_TITLE_PREFIX)) {
      setImmediate(closeThisSurface)
    }
  }
  const onBeforeInput = (inputEvent: Electron.Event, input: Electron.Input) => {
    if (
      input.type === 'keyDown' &&
      input.key === 'Escape' &&
      entry.surface.closeOnEscape !== false
    ) {
      inputEvent.preventDefault()
      setImmediate(closeThisSurface)
    }
  }
  const onUnexpectedPanelDestroyed = () => {
    if (!retired) closeThisSurface()
  }
  const onPanelRenderProcessGone = () => {
    if (!retired) closeThisSurface()
  }

  // Watch the target tab's WebContents for tab-scoped panels without confusing
  // Electron WebContents.id with Chromium BrowserTab.id.
  const targetTabWebContents =
    entry.tabId !== undefined
      ? ownerWindow.getBrowserTab?.(entry.tabId)?.webContents ?? null
      : null
  const onTargetTabDestroyed = () => {
    if (retired || entry.tabId === undefined || ownerWindow.isDestroyed()) return
    if (ownerWindow.hasBrowserTab?.(entry.tabId) === false) {
      extensionSidePanelController.closeForTab(entry.windowId, entry.tabId)
    }
  }
  if (targetTabWebContents && !targetTabWebContents.isDestroyed()) {
    targetTabWebContents.once('destroyed', onTargetTabDestroyed)
  }

  headerWebContents?.on('page-title-updated', onHeaderTitle)
  headerWebContents?.on('before-input-event', onBeforeInput)
  panelCreated.webContents.on('before-input-event', onBeforeInput)
  panelCreated.webContents.once('destroyed', onUnexpectedPanelDestroyed)
  panelCreated.webContents.once('render-process-gone', onPanelRenderProcessGone)

  const reloadHeader = () => {
    if (retired || !headerWebContents || headerWebContents.isDestroyed()) return
    void headerWebContents.loadURL(buildExtensionSidePanelHeaderDataUrl(currentEntry, renderedDark)).catch(() => {})
  }

  return {
    surfaceId,
    webContentsHandleId: panelCreated.webContentsHandleId,
    panelHandleId: panelCreated.webContentsHandleId,
    headerHandleId,
    panelWebContents: panelCreated.webContents,
    headerWebContents,
    isDestroyed: () =>
      retired ||
      panelCreated.webContents.isDestroyed() ||
      panelCreated.webContents.isCrashed?.() === true,
    syncTheme: (dark: boolean) => {
      if (renderedDark === dark) return
      renderedDark = dark
      reloadHeader()
    },
    updateHeader: (updatedEntry: BrowserShellExtensionSidePanelEntry) => {
      currentEntry = updatedEntry
      reloadHeader()
    },
    destroy: () => {
      if (retired) return
      retired = true
      if (targetTabWebContents && !targetTabWebContents.isDestroyed()) {
        targetTabWebContents.removeListener('destroyed', onTargetTabDestroyed)
      }
      if (headerWebContents && !headerWebContents.isDestroyed()) {
        headerWebContents.removeListener('page-title-updated', onHeaderTitle)
        headerWebContents.removeListener('before-input-event', onBeforeInput)
        headerWebContents.removeListener('will-navigate', onHeaderWillNavigate)
        headerWebContents.removeListener('will-redirect', onHeaderWillRedirect)
      }
      if (!panelCreated.webContents.isDestroyed()) {
        panelCreated.webContents.removeListener('before-input-event', onBeforeInput)
        panelCreated.webContents.removeListener('will-navigate', onPanelWillNavigate)
        panelCreated.webContents.removeListener('will-redirect', onPanelWillRedirect)
        panelCreated.webContents.removeListener('destroyed', onUnexpectedPanelDestroyed)
        panelCreated.webContents.removeListener('render-process-gone', onPanelRenderProcessGone)
      }
      const panelId = panelCreated.webContentsHandleId
      const panelWc = panelCreated.webContents
      const hdrId = headerHandleId
      const hdrAttached = headerAttached
      const hdrWc = headerWebContents
      // Defer closeBrowserTab to the next macrotask so Chromium WebContentsObserver
      // stacks (e.g. TitleWasSet / PreHandleKeyboardEvent) unwind completely and
      // setBrowserTabViewports has already detached the surface viewports.
      setTimeout(() => {
        destroyDetachedHolder(ownerWindow, hdrId, hdrAttached, hdrWc)
        destroyDetachedHolder(ownerWindow, panelId, panelAttached, panelWc)
      }, 0)
    },
  }
}

export const extensionSidePanelController = new ExtensionSidePanelController({
  createSurface: createHostedSidePanelSurface,
  notifyOpened: (partition, options) => notifySessionSidePanel('opened', partition, options),
  notifyClosed: (partition, options) => notifySessionSidePanel('closed', partition, options),
  onWindowStateChanged: broadcastWindowSidePanelState,
  resolveWindowIdForTab: (tabId) => {
    const ownerWindow = findBrowserWindowForExtensionSidePanel(undefined, tabId)
    return ownerWindow ? extensionWindowIdForBrowserWindow(ownerWindow) : null
  },
})

export function getExtensionSidePanelStateForWindow(
  window: BrowserWindow | null,
  tabId?: number | null,
): BrowserShellExtensionSidePanelState {
  if (!window || window.isDestroyed()) {
    return { panel: null, widthPx: 360 }
  }
  const windowId = extensionWindowIdForBrowserWindow(window)
  const activeTabId = extensionSidePanelController.hasAnyOpenPanels(windowId)
    ? activeBrowserTabIdForWindow(window, tabId)
    : null
  return extensionSidePanelController.getState(windowId, activeTabId)
}

function contentBoundsFromGeometry(
  geometry: NativeBrowserShellGeometry | null,
  tabViewports?: readonly NativeBrowserShellBrowserTabViewport[],
): NativeBrowserShellRect | null {
  if (geometry?.viewportRect && geometry.viewportRect.width > 0 && geometry.viewportRect.height > 0) {
    return geometry.viewportRect
  }
  const rects: NativeBrowserShellRect[] =
    tabViewports && tabViewports.length > 0
      ? tabViewports.filter((viewport) => viewport.visible).map((viewport) => viewport.bounds)
      : (geometry?.splitViewports ?? []).map((pane) => pane.viewportRect)
  const visible = rects.filter((rect) => rect.width > 0 && rect.height > 0)
  if (visible.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const rect of visible) {
    minX = Math.min(minX, rect.x)
    minY = Math.min(minY, rect.y)
    maxX = Math.max(maxX, rect.x + rect.width)
    maxY = Math.max(maxY, rect.y + rect.height)
  }
  return maxX > minX && maxY > minY
    ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
    : null
}

function resolveActiveSidePanelLayout(
  window: BrowserWindow,
  state: NativeBrowserShellState,
  geometry: NativeBrowserShellGeometry | null,
  tabViewports?: readonly NativeBrowserShellBrowserTabViewport[],
): {
  contentRect: NativeBrowserShellRect
  panelWidth: number
  isSplitPaneHost: boolean
  hosted: Partial<HostedSidePanelSurface>
} | null {
  if (
    window.isDestroyed() ||
    geometry?.spaceCreationActive === true ||
    state.browserContentHidden ||
    state.contentFullscreen ||
    state.contentFullscreenWebContentsId !== null
  ) {
    return null
  }
  const windowId = extensionWindowIdForBrowserWindow(window)
  if (!extensionSidePanelController.hasAnyOpenPanels(windowId)) {
    return null
  }
  const nativeTabs = readWindowNativeTabIdentities(window)
  const activeBrowserTabId = translateShellHandleToBrowserTabId(
    state.activeTabId,
    nativeTabs,
    activeBrowserTabIdForWindow(window, undefined, nativeTabs),
  )
  const resolved = extensionSidePanelController.resolveVisibleRecord(windowId, activeBrowserTabId)
  if (!resolved) return null

  const hosted = resolved.handle as Partial<HostedSidePanelSurface>
  if (typeof hosted.panelHandleId !== 'number' || hosted.isDestroyed?.() === true) {
    return null
  }

  const contentRect = contentBoundsFromGeometry(geometry, tabViewports)
  if (!contentRect) return null

  const splitViewports = geometry?.splitViewports ?? []
  const candidateRects: NativeBrowserShellRect[] =
    splitViewports.length > 0
      ? splitViewports.map((pane) => pane.viewportRect)
      : (tabViewports ?? []).filter((vp) => vp.visible).map((vp) => vp.bounds)
  const scopedShellTabId =
    resolved.entry.tabId !== undefined
      ? translateBrowserTabIdToShellHandle(resolved.entry.tabId, nativeTabs)
      : null

  const insetLayout = resolveSidePanelRightInsetLayout(
    contentRect,
    candidateRects,
    resolved.widthPx,
    {
      minPanelWidthPx: MIN_EXTENSION_SIDE_PANEL_WIDTH_PX,
      minMainContentWidthPx: MIN_EXTENSION_SIDE_PANEL_MAIN_CONTENT_WIDTH_PX,
      ...(splitViewports.length > 0
        ? {
            splitPanes: splitViewports,
            focusedCellId: state.splitLayout?.focusedCellId ?? null,
            activeTabId: state.activeTabId,
            scopedTabId: scopedShellTabId,
          }
        : {}),
    },
  )
  if (!insetLayout) {
    return null
  }

  return {
    contentRect: insetLayout.contentRect,
    panelWidth: insetLayout.panelWidth,
    isSplitPaneHost: insetLayout.isSplitPaneHost,
    hosted,
  }
}

/**
 * Shrinks a resolved native tab viewport rect (e.g. for Find-in-Page, JS
 * dialogs, top-edge window drag, or live agent cursor) to match the active
 * extension side panel inset.
 */
export function shrinkNativeBrowserShellRectForExtensionSidePanel(
  window: BrowserWindow,
  state: NativeBrowserShellState,
  geometry: NativeBrowserShellGeometry | null,
  rect: NativeBrowserShellRect | null,
): NativeBrowserShellRect | null {
  if (!rect) return null
  const layout = resolveActiveSidePanelLayout(window, state, geometry)
  if (!layout) return rect
  return shrinkRectForRightEdgeSidePanel(
    rect,
    layout.contentRect,
    layout.panelWidth,
  ).rect
}

export interface AugmentedNativeBrowserTabViewports {
  readonly allViewports: readonly NativeBrowserShellBrowserTabViewport[]
  readonly tabViewports: readonly NativeBrowserShellBrowserTabViewport[]
}

/**
 * Carves out a right-hand dock slot from the window's active tab viewports when
 * an MV3 extension side panel is open for `(window, state.activeTabId)`, and
 * appends the header + panel auxiliary browser surfaces to the viewport batch.
 */
export function augmentNativeBrowserTabViewportsForExtensionSidePanel(
  window: BrowserWindow,
  state: NativeBrowserShellState,
  geometry: NativeBrowserShellGeometry | null,
  tabViewports: readonly NativeBrowserShellBrowserTabViewport[],
): AugmentedNativeBrowserTabViewports {
  if (
    tabViewports.length === 0 ||
    !tabViewports.some((viewport) => viewport.visible)
  ) {
    return { allViewports: tabViewports, tabViewports }
  }

  const layout = resolveActiveSidePanelLayout(window, state, geometry, tabViewports)
  if (!layout) {
    return { allViewports: tabViewports, tabViewports }
  }

  const { contentRect, panelWidth, isSplitPaneHost, hosted } = layout
  hosted.syncTheme?.(state.dark)

  const targetTabContentWidth = contentRect.width - panelWidth
  let hostSampleRadii: [number, number, number, number] | undefined
  const shrunkTabViewports = tabViewports.map((viewport): NativeBrowserShellBrowserTabViewport => {
    if (!viewport.visible || viewport.bounds.width <= 0) return viewport
    const { rect, touchesRightEdge } = shrinkRectForRightEdgeSidePanel(
      viewport.bounds,
      contentRect,
      panelWidth,
    )
    if (touchesRightEdge && !hostSampleRadii && viewport.cornerRadii) {
      hostSampleRadii = viewport.cornerRadii
    }
    const radii = viewport.cornerRadii
      ? ([
          viewport.cornerRadii[0],
          touchesRightEdge ? 0 : viewport.cornerRadii[1],
          touchesRightEdge ? 0 : viewport.cornerRadii[2],
          viewport.cornerRadii[3],
        ] as [number, number, number, number])
      : undefined
    return {
      ...viewport,
      bounds: rect,
      ...(radii ? { cornerRadii: radii } : {}),
    }
  })

  const rightSample =
    hostSampleRadii ?? tabViewports.find((viewport) => viewport.visible)?.cornerRadii
  const topRightRadius = rightSample?.[1] ?? 0
  const bottomRightRadius = rightSample?.[2] ?? (isSplitPaneHost ? 0 : 10)
  const transitionBg = state.dark ? '#18181b' : '#ffffff'

  const panelX = contentRect.x + targetTabContentWidth + 1
  const panelInnerWidth = Math.max(1, panelWidth - 1)
  const hasHeader = typeof hosted.headerHandleId === 'number' && !hosted.headerWebContents?.isDestroyed()
  const headerHeight = hasHeader ? EXTENSION_SIDE_PANEL_HEADER_HEIGHT_PX : 0

  const extraViewports: NativeBrowserShellBrowserTabViewport[] = []
  if (hasHeader && typeof hosted.headerHandleId === 'number') {
    extraViewports.push({
      webContentsHandleId: hosted.headerHandleId,
      bounds: {
        x: panelX,
        y: contentRect.y,
        width: panelInnerWidth,
        height: headerHeight,
      },
      visible: true,
      transitionBackgroundColor: transitionBg,
      cornerRadii: [0, topRightRadius, 0, 0],
    })
  }
  if (typeof hosted.panelHandleId === 'number') {
    extraViewports.push({
      webContentsHandleId: hosted.panelHandleId,
      bounds: {
        x: panelX,
        y: contentRect.y + headerHeight,
        width: panelInnerWidth,
        height: Math.max(1, contentRect.height - headerHeight),
      },
      visible: true,
      transitionBackgroundColor: transitionBg,
      cornerRadii: [0, hasHeader ? 0 : topRightRadius, bottomRightRadius, 0],
    })
  }

  return {
    allViewports: [...shrunkTabViewports, ...extraViewports],
    tabViewports: shrunkTabViewports,
  }
}
