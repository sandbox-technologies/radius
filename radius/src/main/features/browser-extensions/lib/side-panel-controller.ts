import type {
  BrowserShellExtensionActionInvocation,
  BrowserShellExtensionSidePanelChangedReason,
  BrowserShellExtensionSidePanelEntry,
  BrowserShellExtensionSidePanelSurface,
} from '@shared/browser-extensions/action-contracts'
import type { NativeBrowserShellRect } from '@shared/native-shell/contracts'

import {
  DEFAULT_EXTENSION_SIDE_PANEL_SURFACE,
  type ExtensionSidePanelNotificationOptions,
  type NormalizedExtensionSidePanelCloseRequest,
  type NormalizedExtensionSidePanelOpenRequest,
} from './action-normalization'

export const EXTENSION_SIDE_PANEL_HEADER_HEIGHT_PX = 36
export const MIN_EXTENSION_SIDE_PANEL_WIDTH_PX = 180
export const MIN_EXTENSION_SIDE_PANEL_MAIN_CONTENT_WIDTH_PX = 280

export interface SidePanelNativeTabIdentity {
  readonly id?: number | null
  readonly webContentsHandleId?: number | null
  readonly webContents?: { readonly id?: number | null } | null
  readonly browserSurfaceHosted?: boolean
  readonly active?: boolean
}

export interface SidePanelSplitPaneCandidate {
  readonly cellId?: string | null
  readonly tabId?: number | null
  readonly targetWebContentsId?: number | null
  readonly viewportRect: NativeBrowserShellRect
}

export interface ResolvedSidePanelRightInsetLayout {
  readonly contentRect: NativeBrowserShellRect
  readonly panelWidth: number
  readonly isSplitPaneHost: boolean
}

/**
 * Translates a native-shell viewport handle ID (`state.activeTabId`, which matches
 * `webContentsHandleId` / `webContents.id`) into the Chromium `browserTabId`
 * (`tab.id`) used to key tab-scoped `ExtensionSidePanelController` records.
 */
export function translateShellHandleToBrowserTabId(
  shellTabId: number | null | undefined,
  tabs: readonly SidePanelNativeTabIdentity[],
  fallbackActiveBrowserTabId?: number | null,
): number | null {
  if (typeof shellTabId === 'number' && shellTabId > 0) {
    for (const tab of tabs) {
      if (tab.browserSurfaceHosted) continue
      const handleId =
        typeof tab.webContentsHandleId === 'number' && tab.webContentsHandleId > 0
          ? tab.webContentsHandleId
          : typeof tab.webContents?.id === 'number' && tab.webContents.id > 0
            ? tab.webContents.id
            : null
      if (handleId === shellTabId && typeof tab.id === 'number' && tab.id > 0) {
        return tab.id
      }
    }
    for (const tab of tabs) {
      if (!tab.browserSurfaceHosted && tab.id === shellTabId) {
        return tab.id
      }
    }
    return shellTabId
  }
  return typeof fallbackActiveBrowserTabId === 'number' && fallbackActiveBrowserTabId > 0
    ? fallbackActiveBrowserTabId
    : null
}

/**
 * Translates a Chromium `browserTabId` (`entry.tabId`) back into the native-shell
 * viewport handle ID (`webContentsHandleId` / `webContents.id`) used by
 * `geometry.splitViewports` entries.
 */
export function translateBrowserTabIdToShellHandle(
  browserTabId: number | null | undefined,
  tabs: readonly SidePanelNativeTabIdentity[],
): number | null {
  if (typeof browserTabId !== 'number' || browserTabId <= 0) {
    return null
  }
  for (const tab of tabs) {
    if (tab.browserSurfaceHosted || tab.id !== browserTabId) continue
    if (typeof tab.webContentsHandleId === 'number' && tab.webContentsHandleId > 0) {
      return tab.webContentsHandleId
    }
    if (typeof tab.webContents?.id === 'number' && tab.webContents.id > 0) {
      return tab.webContents.id
    }
    return tab.id
  }
  return browserTabId
}

/**
 * Returns true only for main-frame navigation/redirect events so embedded
 * `<iframe>` redirects inside an extension side panel are never canceled or
 * promoted into new browser tabs.
 */
export function isMainFrameNavigationEvent(
  eventDetails: { isMainFrame?: boolean } | null | undefined,
  legacyIsMainFrame?: boolean,
): boolean {
  if (typeof eventDetails?.isMainFrame === 'boolean') {
    return eventDetails.isMainFrame
  }
  if (typeof legacyIsMainFrame === 'boolean') {
    return legacyIsMainFrame
  }
  return true
}

/**
 * Resolves the host rectangle and dock width for an active extension side panel:
 * - In single-pane mode, docks on the right edge of `contentRect`.
 * - In split-pane mode (`splitPanes` non-empty), docks inside a single eligible
 *   split pane's `viewportRect` (preferring `focusedCellId`, then `activeTabId`,
 *   then the rightmost/topmost eligible pane). Because each AppKit split pane's
 *   `viewportRect` already sits below its `RadiusNativeSplitTitleHeader` and
 *   inside all horizontal/vertical split dividers, the dock never overlaps
 *   stacked-pane title bars or resize handles.
 */
export function resolveSidePanelRightInsetLayout(
  contentRect: NativeBrowserShellRect,
  candidateRects: readonly NativeBrowserShellRect[],
  requestedWidthPx: number,
  options: {
    minPanelWidthPx?: number
    minMainContentWidthPx?: number
    minContentHeightPx?: number
    splitPanes?: readonly SidePanelSplitPaneCandidate[]
    focusedCellId?: string | null
    activeTabId?: number | null
    scopedTabId?: number | null
  } = {},
): ResolvedSidePanelRightInsetLayout | null {
  const minPanelWidthPx = options.minPanelWidthPx ?? MIN_EXTENSION_SIDE_PANEL_WIDTH_PX
  const minMainContentWidthPx =
    options.minMainContentWidthPx ?? MIN_EXTENSION_SIDE_PANEL_MAIN_CONTENT_WIDTH_PX
  const minContentHeightPx =
    options.minContentHeightPx ?? EXTENSION_SIDE_PANEL_HEADER_HEIGHT_PX + 40

  const splitPanes = options.splitPanes ?? []
  if (splitPanes.length > 0) {
    const candidateSplitPanes =
      typeof options.scopedTabId === 'number'
        ? splitPanes.filter(
            (pane) =>
              pane.tabId === options.scopedTabId ||
              pane.targetWebContentsId === options.scopedTabId,
          )
        : splitPanes
    const eligiblePanes = candidateSplitPanes.filter(
      (pane) =>
        pane.viewportRect.width - minMainContentWidthPx >= minPanelWidthPx &&
        pane.viewportRect.height > minContentHeightPx,
    )
    if (eligiblePanes.length === 0) {
      return null
    }
    const byFocusedCell =
      typeof options.focusedCellId === 'string' && options.focusedCellId
        ? eligiblePanes.find((pane) => pane.cellId === options.focusedCellId)
        : undefined
    const byActiveTab =
      !byFocusedCell && typeof options.activeTabId === 'number'
        ? eligiblePanes.find((pane) => pane.tabId === options.activeTabId)
        : undefined
    const fallbackRightmost = [...eligiblePanes].sort((left, right) => {
      const rightEdgeDiff =
        right.viewportRect.x + right.viewportRect.width -
        (left.viewportRect.x + left.viewportRect.width)
      if (Math.abs(rightEdgeDiff) > 2) return rightEdgeDiff
      return left.viewportRect.y - right.viewportRect.y
    })[0]
    const chosenPane = byFocusedCell ?? byActiveTab ?? fallbackRightmost
    if (!chosenPane) return null
    const hostRect = chosenPane.viewportRect
    const panelWidth = Math.min(requestedWidthPx, hostRect.width - minMainContentWidthPx)
    if (panelWidth < minPanelWidthPx) return null
    return {
      contentRect: hostRect,
      panelWidth,
      isSplitPaneHost: true,
    }
  }

  if (
    contentRect.width <= 0 ||
    contentRect.height <= minContentHeightPx
  ) {
    return null
  }

  const rightEdgeRects = candidateRects.filter(
    (rect) =>
      rect.width > 0 &&
      Math.abs((rect.x - contentRect.x) + rect.width - contentRect.width) <= 2,
  )
  const minRightEdgeWidth =
    rightEdgeRects.length > 0
      ? Math.min(...rightEdgeRects.map((rect) => rect.width))
      : contentRect.width
  const maxAllowedPanelWidth = Math.max(0, minRightEdgeWidth - minMainContentWidthPx)
  const panelWidth = Math.min(requestedWidthPx, maxAllowedPanelWidth)
  if (panelWidth < minPanelWidthPx) {
    return null
  }

  return {
    contentRect,
    panelWidth,
    isSplitPaneHost: false,
  }
}

export function shrinkRectForRightEdgeSidePanel(
  bounds: NativeBrowserShellRect,
  hostRect: NativeBrowserShellRect,
  panelWidth: number,
): { rect: NativeBrowserShellRect; touchesRightEdge: boolean } {
  const verticallyOverlapsHost =
    bounds.y < hostRect.y + hostRect.height - 1 &&
    bounds.y + bounds.height > hostRect.y + 1
  const touchesHostRightEdge =
    Math.abs((bounds.x + bounds.width) - (hostRect.x + hostRect.width)) <= 2
  const touchesRightEdge = verticallyOverlapsHost && touchesHostRightEdge
  if (!touchesRightEdge) {
    return { rect: bounds, touchesRightEdge: false }
  }
  const targetRight = hostRect.x + hostRect.width - panelWidth
  return {
    rect: {
      x: bounds.x,
      y: bounds.y,
      width: Math.max(1, targetRight - bounds.x),
      height: bounds.height,
    },
    touchesRightEdge: true,
  }
}

interface ActiveSidePanelActionDispatch {
  readonly extensionId: string
  readonly windowId: number | null
  readonly tabId: number | null
  readonly visibleBefore: BrowserShellExtensionSidePanelEntry | null
  handledEvent: 'open' | 'close' | null
  deferredSamePanelOpen: {
    partition: string
    request: NormalizedExtensionSidePanelOpenRequest
  } | null
}

/**
 * Coordinates synchronous `executeAction()` / `executeCommand()` calls with
 * `extension-side-panel-open-requested` / `extension-side-panel-close-requested`
 * events so both `action: 'sidePanel'` (open/toggle) and `action: 'clicked'`
 * (fallback to `action.onClicked` when the target tab has no active side panel)
 * behave consistently without spawning duplicate panel surfaces.
 */
export class ExtensionActionSidePanelDispatcher {
  private activeDispatch: ActiveSidePanelActionDispatch | null = null

  shouldDeferOpenRequest(
    partition: string,
    request: NormalizedExtensionSidePanelOpenRequest,
  ): boolean {
    const active = this.activeDispatch
    if (!active || active.windowId === null) return false
    if (
      active.extensionId === request.extensionId &&
      active.windowId === request.windowId &&
      active.visibleBefore?.extensionId === request.extensionId &&
      active.visibleBefore.url === request.url &&
      active.visibleBefore.path === request.path
    ) {
      active.deferredSamePanelOpen = { partition, request }
      return true
    }
    return false
  }

  noteOpenHandled(): void {
    if (this.activeDispatch) {
      this.activeDispatch.handledEvent = 'open'
    }
  }

  noteCloseHandled(): void {
    if (this.activeDispatch) {
      this.activeDispatch.handledEvent = 'close'
    }
  }

  runDispatch<TResult>(options: {
    extensionId: string
    windowId: number | null
    tabId: number | null
    visibleBefore: BrowserShellExtensionSidePanelEntry | null
    dispatch: () => TResult
    normalizeResult: (raw: TResult) => BrowserShellExtensionActionInvocation | null
    closePopup: () => void
    closeVisibleSidePanel: (windowId: number, tabId: number, extensionId: string) => void
    openSidePanel: (partition: string, request: NormalizedExtensionSidePanelOpenRequest) => void
    fallbackOpenFromResult: (result: BrowserShellExtensionActionInvocation) => void
  }): { rawResult: TResult; result: BrowserShellExtensionActionInvocation | null } {
    const dispatchState: ActiveSidePanelActionDispatch = {
      extensionId: options.extensionId,
      windowId: options.windowId,
      tabId: options.tabId,
      visibleBefore: options.visibleBefore,
      handledEvent: null,
      deferredSamePanelOpen: null,
    }
    const previousDispatch = this.activeDispatch
    this.activeDispatch = dispatchState
    let rawResult: TResult
    try {
      rawResult = options.dispatch()
    } finally {
      this.activeDispatch = previousDispatch
    }

    const result = options.normalizeResult(rawResult)
    if (!result) {
      if (dispatchState.deferredSamePanelOpen) {
        options.openSidePanel(
          dispatchState.deferredSamePanelOpen.partition,
          dispatchState.deferredSamePanelOpen.request,
        )
      }
      return { rawResult, result: null }
    }

    if (result.action === 'sidePanel') {
      options.closePopup()
      if (dispatchState.handledEvent === 'close') {
        return { rawResult, result }
      }
      const sameExtensionVisibleBefore =
        dispatchState.visibleBefore?.extensionId === result.extensionId
      if (
        sameExtensionVisibleBefore &&
        (dispatchState.deferredSamePanelOpen !== null || dispatchState.handledEvent === null)
      ) {
        options.closeVisibleSidePanel(result.windowId, result.tabId, result.extensionId)
        return { rawResult, result }
      }
      if (dispatchState.handledEvent === null) {
        options.fallbackOpenFromResult(result)
      }
      return { rawResult, result }
    }

    if (result.action === 'clicked') {
      options.closePopup()
    }

    // If a non-sidePanel invocation unexpectedly triggered a synchronous open
    // event for the same panel, replay it instead of swallowing the request.
    if (dispatchState.deferredSamePanelOpen) {
      options.openSidePanel(
        dispatchState.deferredSamePanelOpen.partition,
        dispatchState.deferredSamePanelOpen.request,
      )
    }

    return { rawResult, result }
  }
}

export interface ExtensionSidePanelSurfaceHandle {
  readonly surfaceId: number
  readonly webContentsHandleId?: number
  updateHeader?: (entry: BrowserShellExtensionSidePanelEntry) => void
  destroy: () => void
}

export interface ExtensionSidePanelControllerHost {
  createSurface: (
    entry: BrowserShellExtensionSidePanelEntry,
    partition: string,
  ) => ExtensionSidePanelSurfaceHandle | null
  notifyOpened: (
    partition: string,
    options: ExtensionSidePanelNotificationOptions,
  ) => void
  notifyClosed: (
    partition: string,
    options: ExtensionSidePanelNotificationOptions,
  ) => void
  onWindowStateChanged?: (
    windowId: number,
    reason: BrowserShellExtensionSidePanelChangedReason,
  ) => void
  resolveWindowIdForTab?: (tabId: number, partition: string) => number | null
}

interface StoredSidePanelRecord {
  readonly recordId: number
  readonly partition: string
  entry: BrowserShellExtensionSidePanelEntry
  handle: ExtensionSidePanelSurfaceHandle
  closed: boolean
}

interface WindowSidePanelSlots {
  windowPanel: StoredSidePanelRecord | null
  readonly tabPanels: Map<number, StoredSidePanelRecord>
  widthPx: number
}

function clampWidth(width: number, surface: BrowserShellExtensionSidePanelSurface | null): number {
  const min = surface?.minWidth ?? DEFAULT_EXTENSION_SIDE_PANEL_SURFACE.minWidth
  const max = surface?.maxWidth ?? DEFAULT_EXTENSION_SIDE_PANEL_SURFACE.maxWidth
  if (!Number.isFinite(width) || width <= 0) {
    return surface?.defaultWidth ?? DEFAULT_EXTENSION_SIDE_PANEL_SURFACE.defaultWidth
  }
  return Math.max(min, Math.min(max, Math.round(width)))
}

function notificationPayload(entry: BrowserShellExtensionSidePanelEntry): ExtensionSidePanelNotificationOptions {
  return {
    extensionId: entry.extensionId,
    windowId: entry.windowId,
    ...(entry.tabId !== undefined ? { tabId: entry.tabId } : {}),
    path: entry.path,
  }
}

/**
 * Window- and tab-scoped state machine for MV3 `chrome.sidePanel`.
 *
 * Guarantees under any action ordering:
 * 1. Every opened panel record emits `notifyOpened` once and `notifyClosed` +
 *    `handle.destroy()` at most once when closed, replaced, unloaded, or when
 *    its target tab/window closes.
 * 2. Tab-scoped panels (`tabId` set) override a window-scoped panel (`tabId`
 *    omitted) while that tab is active without destroying other tabs' panels;
 *    explicitly opening a new window-scoped panel while `activeTabId` holds an
 *    older tab-scoped panel closes that tab override so the user's requested
 *    panel becomes immediately visible.
 * 3. Re-opening the identical `(windowId, tabId, extensionId, url)` is
 *    idempotent (no duplicate `onOpened` or surface leak).
 */
export class ExtensionSidePanelController {
  private nextRecordId = 1
  private readonly windows = new Map<number, WindowSidePanelSlots>()

  constructor(private readonly host: ExtensionSidePanelControllerHost) {}

  open(
    partition: string,
    request: NormalizedExtensionSidePanelOpenRequest,
    options: {
      activeTabId?: number | null
      iconUrl?: string
    } = {},
  ): BrowserShellExtensionSidePanelEntry | null {
    const slots = this.ensureWindowSlots(request.windowId, request.surface.defaultWidth)
    const existing = request.tabId !== undefined
      ? slots.tabPanels.get(request.tabId) ?? null
      : slots.windowPanel

    // Idempotent re-open of the exact same extension, scope, and URL.
    if (
      existing &&
      !existing.closed &&
      existing.partition === partition &&
      existing.entry.extensionId === request.extensionId &&
      existing.entry.url === request.url &&
      existing.entry.path === request.path
    ) {
      const nextIconUrl = options.iconUrl ?? existing.entry.iconUrl
      const metadataChanged =
        existing.entry.title !== request.title ||
        existing.entry.extensionName !== request.extensionName ||
        existing.entry.iconUrl !== nextIconUrl
      if (metadataChanged) {
        existing.entry = {
          ...existing.entry,
          extensionName: request.extensionName,
          title: request.title,
          ...(nextIconUrl ? { iconUrl: nextIconUrl } : {}),
        }
        existing.handle.updateHeader?.(existing.entry)
      }
      // If a window-scoped open was requested while activeTabId was shadowed by
      // another tab-scoped panel, clear that shadow so the requested global
      // panel is visible on the active tab.
      if (request.tabId === undefined && typeof options.activeTabId === 'number') {
        const shadow = slots.tabPanels.get(options.activeTabId)
        if (shadow) {
          slots.tabPanels.delete(options.activeTabId)
          this.retireRecord(shadow)
          this.emitWindowChanged(request.windowId, 'updated')
        } else if (metadataChanged) {
          this.emitWindowChanged(request.windowId, 'updated')
        }
      } else if (metadataChanged) {
        this.emitWindowChanged(request.windowId, 'updated')
      }
      return existing.entry
    }

    const baseEntry: BrowserShellExtensionSidePanelEntry = {
      extensionId: request.extensionId,
      extensionName: request.extensionName,
      title: request.title,
      path: request.path,
      url: request.url,
      ...(options.iconUrl ? { iconUrl: options.iconUrl } : {}),
      ...(partition ? { partition } : {}),
      windowId: request.windowId,
      ...(request.tabId !== undefined ? { tabId: request.tabId } : {}),
      surface: request.surface,
    }

    const handle = this.host.createSurface(baseEntry, partition)
    if (!handle) return null

    const entry: BrowserShellExtensionSidePanelEntry = {
      ...baseEntry,
      ...(handle.webContentsHandleId !== undefined
        ? { webContentsHandleId: handle.webContentsHandleId }
        : {}),
    }
    const record: StoredSidePanelRecord = {
      recordId: this.nextRecordId++,
      partition,
      entry,
      handle,
      closed: false,
    }

    // Install the new record and retire any superseded record in the target slot.
    if (request.tabId !== undefined) {
      slots.tabPanels.set(request.tabId, record)
      if (existing) this.retireRecord(existing)
    } else {
      slots.windowPanel = record
      if (existing) this.retireRecord(existing)
      if (typeof options.activeTabId === 'number') {
        const activeShadow = slots.tabPanels.get(options.activeTabId)
        if (activeShadow) {
          slots.tabPanels.delete(options.activeTabId)
          this.retireRecord(activeShadow)
        }
      }
    }

    slots.widthPx = clampWidth(slots.widthPx, entry.surface)
    this.host.notifyOpened(partition, notificationPayload(entry))
    this.emitWindowChanged(request.windowId, existing ? 'updated' : 'opened')
    return entry
  }

  /**
   * Handles `extension-side-panel-close-requested` from `session.extensions`.
   */
  closeRequested(
    partition: string,
    request: NormalizedExtensionSidePanelCloseRequest,
  ): boolean {
    let resolvedWindowId = request.windowId
    if (resolvedWindowId === undefined && request.tabId !== undefined) {
      const candidate = this.host.resolveWindowIdForTab?.(request.tabId, partition)
      if (typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate > 0) {
        resolvedWindowId = candidate
      }
    }

    const targetWindowIds = resolvedWindowId !== undefined
      ? [resolvedWindowId]
      : Array.from(this.windows.keys())

    let closedAny = false
    for (const windowId of targetWindowIds) {
      const slots = this.windows.get(windowId)
      if (!slots) continue
      let closedInWindow = false

      if (request.tabId !== undefined) {
        const tabRecord = slots.tabPanels.get(request.tabId)
        if (
          tabRecord &&
          tabRecord.partition === partition &&
          tabRecord.entry.extensionId === request.extensionId
        ) {
          slots.tabPanels.delete(request.tabId)
          this.retireRecord(tabRecord)
          closedInWindow = true
        } else if (
          resolvedWindowId !== undefined &&
          slots.windowPanel &&
          slots.windowPanel.partition === partition &&
          slots.windowPanel.entry.extensionId === request.extensionId
        ) {
          // Some extensions pass the active tab's id when closing a panel that
          // was opened at window scope; honor the close request only within the
          // tab's resolved owning window so unrelated windows stay untouched.
          const winRecord = slots.windowPanel
          slots.windowPanel = null
          this.retireRecord(winRecord)
          closedInWindow = true
        }
      } else {
        if (
          slots.windowPanel &&
          slots.windowPanel.partition === partition &&
          slots.windowPanel.entry.extensionId === request.extensionId
        ) {
          const winRecord = slots.windowPanel
          slots.windowPanel = null
          this.retireRecord(winRecord)
          closedInWindow = true
        }
        for (const [tabId, tabRecord] of Array.from(slots.tabPanels.entries())) {
          if (
            tabRecord.partition === partition &&
            tabRecord.entry.extensionId === request.extensionId
          ) {
            slots.tabPanels.delete(tabId)
            this.retireRecord(tabRecord)
            closedInWindow = true
          }
        }
      }

      if (closedInWindow) {
        closedAny = true
        this.cleanupWindowSlotsIfEmpty(windowId)
        this.emitWindowChanged(windowId, 'closed')
        if (request.tabId !== undefined) break
      }
    }
    return closedAny
  }

  /**
   * Closes the currently visible side panel in `windowId` for `activeTabId`
   * (e.g. user clicked the header Close button or pressed Escape), optionally
   * constrained to a specific `extensionId`.
   */
  closeActive(
    windowId: number,
    activeTabId?: number | null,
    extensionId?: string | null,
  ): boolean {
    const slots = this.windows.get(windowId)
    if (!slots) return false
    const filterExt = typeof extensionId === 'string' && extensionId.trim()
      ? extensionId.trim()
      : null

    if (typeof activeTabId === 'number') {
      const tabRecord = slots.tabPanels.get(activeTabId)
      if (tabRecord && (!filterExt || tabRecord.entry.extensionId === filterExt)) {
        slots.tabPanels.delete(activeTabId)
        this.retireRecord(tabRecord)
        this.cleanupWindowSlotsIfEmpty(windowId)
        this.emitWindowChanged(windowId, 'closed')
        return true
      }
    }

    if (slots.windowPanel && (!filterExt || slots.windowPanel.entry.extensionId === filterExt)) {
      const winRecord = slots.windowPanel
      slots.windowPanel = null
      this.retireRecord(winRecord)
      this.cleanupWindowSlotsIfEmpty(windowId)
      this.emitWindowChanged(windowId, 'closed')
      return true
    }

    return false
  }

  /**
   * Updates `iconUrl` on an already-open record matching `(partition, windowId,
   * tabId, extensionId, url)` without ever opening or resurrecting a closed or
   * replaced panel.
   */
  updateOpenPanelIcon(
    partition: string,
    windowId: number,
    tabId: number | undefined,
    extensionId: string,
    url: string,
    iconUrl: string,
  ): boolean {
    if (!iconUrl) return false
    const slots = this.windows.get(windowId)
    if (!slots) return false
    const record = tabId !== undefined
      ? slots.tabPanels.get(tabId) ?? null
      : slots.windowPanel
    if (
      !record ||
      record.closed ||
      record.partition !== partition ||
      record.entry.extensionId !== extensionId ||
      record.entry.url !== url
    ) {
      return false
    }
    if (record.entry.iconUrl === iconUrl) return false
    record.entry = { ...record.entry, iconUrl }
    record.handle.updateHeader?.(record.entry)
    this.emitWindowChanged(windowId, 'updated')
    return true
  }

  /**
   * Closes the specific record owned by `surfaceId` (e.g. header Close click,
   * Escape key, or unexpected panel `WebContents` crash) without disturbing
   * any other tab- or window-scoped record.
   */
  closeBySurfaceId(windowId: number, surfaceId: number): boolean {
    const slots = this.windows.get(windowId)
    if (!slots) return false
    if (slots.windowPanel && slots.windowPanel.handle.surfaceId === surfaceId) {
      const winRecord = slots.windowPanel
      slots.windowPanel = null
      this.retireRecord(winRecord)
      this.cleanupWindowSlotsIfEmpty(windowId)
      this.emitWindowChanged(windowId, 'closed')
      return true
    }
    for (const [tabId, tabRecord] of slots.tabPanels.entries()) {
      if (tabRecord.handle.surfaceId === surfaceId) {
        slots.tabPanels.delete(tabId)
        this.retireRecord(tabRecord)
        this.cleanupWindowSlotsIfEmpty(windowId)
        this.emitWindowChanged(windowId, 'closed')
        return true
      }
    }
    return false
  }

  closeForTab(windowId: number, tabId: number): boolean {
    const slots = this.windows.get(windowId)
    const tabRecord = slots?.tabPanels.get(tabId)
    if (!slots || !tabRecord) return false
    slots.tabPanels.delete(tabId)
    this.retireRecord(tabRecord)
    this.cleanupWindowSlotsIfEmpty(windowId)
    this.emitWindowChanged(windowId, 'closed')
    return true
  }

  pruneMissingTabs(windowId: number, liveTabIds: ReadonlySet<number>): boolean {
    const slots = this.windows.get(windowId)
    if (!slots || slots.tabPanels.size === 0) return false
    let closedAny = false
    for (const [tabId, tabRecord] of Array.from(slots.tabPanels.entries())) {
      if (!liveTabIds.has(tabId)) {
        slots.tabPanels.delete(tabId)
        this.retireRecord(tabRecord)
        closedAny = true
      }
    }
    if (closedAny) {
      this.cleanupWindowSlotsIfEmpty(windowId)
      this.emitWindowChanged(windowId, 'closed')
    }
    return closedAny
  }

  closeForExtension(extensionId: string, partition?: string): boolean {
    if (!extensionId) return false
    let closedAny = false
    for (const [windowId, slots] of Array.from(this.windows.entries())) {
      let closedInWindow = false
      if (
        slots.windowPanel &&
        slots.windowPanel.entry.extensionId === extensionId &&
        (!partition || slots.windowPanel.partition === partition)
      ) {
        const winRecord = slots.windowPanel
        slots.windowPanel = null
        this.retireRecord(winRecord)
        closedInWindow = true
      }
      for (const [tabId, tabRecord] of Array.from(slots.tabPanels.entries())) {
        if (
          tabRecord.entry.extensionId === extensionId &&
          (!partition || tabRecord.partition === partition)
        ) {
          slots.tabPanels.delete(tabId)
          this.retireRecord(tabRecord)
          closedInWindow = true
        }
      }
      if (closedInWindow) {
        closedAny = true
        this.cleanupWindowSlotsIfEmpty(windowId)
        this.emitWindowChanged(windowId, 'closed')
      }
    }
    return closedAny
  }

  closeForWindow(windowId: number, options: { notifyExtensions?: boolean } = {}): boolean {
    const slots = this.windows.get(windowId)
    if (!slots) return false
    this.windows.delete(windowId)

    const notify = options.notifyExtensions !== false
    let closedAny = false
    if (slots.windowPanel) {
      this.retireRecord(slots.windowPanel, notify)
      closedAny = true
    }
    for (const tabRecord of slots.tabPanels.values()) {
      this.retireRecord(tabRecord, notify)
      closedAny = true
    }
    return closedAny
  }

  resolveVisibleRecord(
    windowId: number,
    activeTabId?: number | null,
  ): { entry: BrowserShellExtensionSidePanelEntry; handle: ExtensionSidePanelSurfaceHandle; widthPx: number } | null {
    const slots = this.windows.get(windowId)
    if (!slots) return null
    const record =
      (typeof activeTabId === 'number' ? slots.tabPanels.get(activeTabId) : undefined) ??
      slots.windowPanel
    if (!record || record.closed) return null
    const widthPx = clampWidth(slots.widthPx, record.entry.surface)
    return {
      entry: record.entry,
      handle: record.handle,
      widthPx,
    }
  }

  getState(
    windowId: number,
    activeTabId?: number | null,
  ): { panel: BrowserShellExtensionSidePanelEntry | null; widthPx: number } {
    const resolved = this.resolveVisibleRecord(windowId, activeTabId)
    if (resolved) {
      return { panel: resolved.entry, widthPx: resolved.widthPx }
    }
    const slots = this.windows.get(windowId)
    return {
      panel: null,
      widthPx: slots?.widthPx ?? DEFAULT_EXTENSION_SIDE_PANEL_SURFACE.defaultWidth,
    }
  }

  setWidth(windowId: number, widthPx: number, activeTabId?: number | null): number {
    const resolved = this.resolveVisibleRecord(windowId, activeTabId)
    const slots = this.ensureWindowSlots(windowId, DEFAULT_EXTENSION_SIDE_PANEL_SURFACE.defaultWidth)
    const clamped = clampWidth(widthPx, resolved?.entry.surface ?? null)
    if (slots.widthPx !== clamped) {
      slots.widthPx = clamped
      this.emitWindowChanged(windowId, 'updated')
    }
    return clamped
  }

  hasAnyOpenPanels(windowId?: number): boolean {
    if (windowId !== undefined) {
      const slots = this.windows.get(windowId)
      return Boolean(slots && (slots.windowPanel !== null || slots.tabPanels.size > 0))
    }
    for (const slots of this.windows.values()) {
      if (slots.windowPanel !== null || slots.tabPanels.size > 0) return true
    }
    return false
  }

  private ensureWindowSlots(windowId: number, defaultWidthPx: number): WindowSidePanelSlots {
    let slots = this.windows.get(windowId)
    if (!slots) {
      slots = {
        windowPanel: null,
        tabPanels: new Map(),
        widthPx: clampWidth(defaultWidthPx, null),
      }
      this.windows.set(windowId, slots)
    }
    return slots
  }

  private cleanupWindowSlotsIfEmpty(windowId: number): void {
    const slots = this.windows.get(windowId)
    if (slots && !slots.windowPanel && slots.tabPanels.size === 0) {
      this.windows.delete(windowId)
    }
  }

  private retireRecord(record: StoredSidePanelRecord, notify = true): void {
    if (record.closed) return
    record.closed = true
    try {
      record.handle.destroy()
    } catch {
      // Surface teardown must never block notifying Chromium of panel closure.
    }
    if (notify) {
      this.host.notifyClosed(record.partition, notificationPayload(record.entry))
    }
  }

  private emitWindowChanged(
    windowId: number,
    reason: BrowserShellExtensionSidePanelChangedReason,
  ): void {
    this.host.onWindowStateChanged?.(windowId, reason)
  }
}
