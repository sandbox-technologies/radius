import { rampartPreviewPolicy, onRampartPreviewPolicyChanged } from '../rampart/preview-policy-state'
import { randomUUID } from 'crypto'
import { BrowserWindow, ipcMain, nativeImage, screen } from 'electron'
import {
  getNativeBrowserShellTheme,
  getNativeBrowserShellTearOutTargetLayout,
  nativeBrowserShellTearOutSource,
  updateNativeBrowserShellTearOutTarget,
} from '@main/features/native-shell/native-browser-shell'
import { getNativeSidebarOverlayBridge } from '@main/features/sidebar/native-sidebar-overlay-bridge'
import { activeProfileSpaceWindow, profileSpaceHost } from '@main/features/profiles/window-manager/profile-space-presentation'
import { createNativeTabTearOutPreviewBridge } from '@main/features/tabs/native-tab-tearout-preview-bridge'
import { hitTestTearOutTargetLayout } from '@main/features/tabs/tab-tearout-target'
import { captureTearOutContentSnapshot } from '@main/features/tabs/tab-tearout-snapshot'
import { NativeTabDragEndedError, returnNativeTabTearOutPreview, updateNativeTabDragPreview, type NativeTabDragState } from '@main/features/tabs/native-tab-tearout-handoff'
import { getNativeAppearanceForWindow, type NativeAppearance } from '@main/lib/native-appearance'
import {
  getTabTearOutDebugConfig,
  getTabTearOutDebugExport,
  getTabTearOutDebugRuns,
  resetTabTearOutDebugConfig,
  updateTabTearOutDebugConfig,
} from '@main/features/tabs/tab-tearout-debug-store'
import {
  getDockedReplicaBoundsForReorder,
  getDockedReplicaPointerOffset,
  getPreviewBounds,
  getPreviewOffset,
  getPreviewSizeForSourceBounds,
  getTargetWindowBoundsForSourceBounds,
} from '@main/features/tabs/tab-tearout-geometry'
import type {
  BeginTearOutPreviewLiftRequest,
  BeginTearOutPreviewRequest,
  BeginTearOutPreviewResponse,
  CancelTearOutPreviewRequest,
  CommitTearOutPreviewRequest,
  NativeTearOutTargetPresentationEvent,
  PendingTearOutAdoption,
  ReturnTearOutToDockedReplicaRequest,
  ScreenPoint,
  ScreenRect,
  TabsOrientation,
  TargetTearOutAdoptedRequest,
  TearOutGroupSnapshot,
  TearOutSourceHoverStateEvent,
  TearOutTargetBarLayoutRequest,
  TearOutTargetCommitEvent,
  TearOutTargetHoverEnterEvent,
  TearOutTargetHoverLeaveEvent,
  TearOutTargetHoverUpdateEvent,
  TearOutHapticPattern,
  TearOutTargetTabSnapshot,
  UpdateTearOutPreviewRequest,
} from '@shared/tabs/tab-tearout'
import {
  TEAROUT_CONSUME_PENDING_CHANNEL,
  TEAROUT_HAS_PENDING_CHANNEL,
  TEAROUT_PENDING_AVAILABLE_EVENT,
  TEAROUT_PERFORM_HAPTIC_CHANNEL,
  TEAROUT_PREVIEW_BEGIN_CHANNEL,
  TEAROUT_PREVIEW_BEGIN_LIFT_CHANNEL,
  TEAROUT_PREVIEW_CANCEL_CHANNEL,
  TEAROUT_PREVIEW_COMMIT_CHANNEL,
  TEAROUT_PREVIEW_GET_SPLIT_INTENT_CHANNEL,
  TEAROUT_PREVIEW_RETURN_TO_DOCKED_CHANNEL,
  TEAROUT_PREVIEW_UPDATE_CHANNEL,
  TEAROUT_SOURCE_HOVER_STATE_EVENT,
  TEAROUT_TARGET_ADOPTED_CHANNEL,
  TEAROUT_TARGET_FAILED_CHANNEL,
  TEAROUT_TARGET_BAR_LAYOUT_CHANNEL,
  TEAROUT_TARGET_COMMIT_EVENT,
  TEAROUT_TARGET_HOVER_ENTER_EVENT,
  TEAROUT_TARGET_HOVER_LEAVE_EVENT,
  TEAROUT_TARGET_HOVER_UPDATE_EVENT,
} from '@shared/tabs/tab-tearout'
import type {
  DeepPartial,
  TabTearOutDebugConfig,
  TabTearOutDebugExportFormat,
} from '@shared/tabs/tab-tearout-debug'
import type { BrowserShellTabSessionSnapshot } from '@shared/tabs/tab-session'
import {
  TEAROUT_DEBUG_GET_CONFIG_CHANNEL,
  TEAROUT_DEBUG_GET_EXPORT_CHANNEL,
  TEAROUT_DEBUG_GET_RUNS_CHANNEL,
  TEAROUT_DEBUG_RESET_CONFIG_CHANNEL,
  TEAROUT_DEBUG_UPDATE_CONFIG_CHANNEL,
} from '@shared/tabs/tab-tearout-debug'

const tearOutPreviewBridge = createNativeTabTearOutPreviewBridge()
const PREVIEW_READY_WAIT_TIMEOUT_MS = 250

type CreateTearOutWindow = (options?: {
  bounds?: Electron.Rectangle
  browserTabSessionWindow?: BrowserShellTabSessionSnapshot
  profileId?: string
  show?: boolean
  beforeLoad?: (window: BrowserWindow) => void
}) => BrowserWindow


async function waitForNativePreviewReady(previewSessionId: string): Promise<void> {
  const startedAt = Date.now()
  while (!tearOutPreviewBridge.isPreviewReady(previewSessionId)) {
    if (Date.now() - startedAt >= PREVIEW_READY_WAIT_TIMEOUT_MS) {
      break
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

type CrossWindowHoverState = {
  /** Window currently being hovered as a cross-window drop target. */
  targetWindowId: number
  /** Insertion index inside the target's renderer-side tab order. */
  insertionIndex: number
  /** Native tab-strip insertion index resolved from the visual entry slots. */
  tabInsertionIndex: number
  /**
   * Slot size in CSS px that the target should reserve for the phantom.
   * Width when the target's strip is horizontal, height when vertical.
   */
  slotSizePx: number
  /** Target's strip orientation — passed back to the target so it can
   *  render the phantom in the right axis. */
  orientation: TabsOrientation
}

type TearOutPreviewSession = NativeTabDragState & {
  nativeDragOperationId?: string
  sourceTabIds?: number[]
  sourceKind?: 'pane'
  closeSourceWindow: boolean
  debugRunId: string
  /**
   * Pointer-along-main-axis offset from the docked replica panel's
   * leading edge, captured at session begin. Used by the in-strip
   * `reordering` update phase to slide the panel along the strip's
   * main axis while keeping the cursor "grabbing" the same point on
   * the tab. Main-axis is X for horizontal strips, Y for vertical.
   */
  dockedReplicaPointerOffset: number
  /**
   * Source-strip orientation. Determines which axis the docked replica
   * locks during reordering and how the lifted preview / cancel snap
   * back are sized.
   */
  orientation: TabsOrientation
  /**
   * Whether the source tab was the active tab at session begin. Active tabs
   * have visible flare wings (CSS `.tab[data-active='true'] .tab-flare`);
   * inactive tabs do not. This flag controls flare expansion in the docked
   * replica panel sizing, the snapshot crop, and the cancel snapback target.
   */
  isActive: boolean
  lastPointer: ScreenPoint
  lastPreviewBounds: ScreenRect
  previewOffset: ScreenPoint
  previewSize: { width: number; height: number }
  /**
   * Profile id of the source window. Cached at session begin because the
   * source window may close while the gesture is in flight (its `tabs` go
   * to zero on commit) and we need it for the cross-window same-profile
   * eligibility filter on every update.
   */
  sourceProfileId: string | null
  group?: TearOutGroupSnapshot
  sourceWindowId: number
  tab: BeginTearOutPreviewRequest['tab']
  tabRect: ScreenRect
  /** Allocated only after a committed drop needs a new window. */
  targetWindow: BrowserWindow | null
  targetWindowBounds: Electron.Rectangle
  targetWindowOffset: ScreenPoint
  /** Currently-hovered cross-window drop target, or null when no other
   *  window's strip is under the cursor. */
  crossWindowHover: CrossWindowHoverState | null
  /** Existing window selected by a committed cross-window drop. */
  committedCrossWindow: { adoptingWindowId: number } | null
  adoptionClaimed?: boolean
  commitCompletion?: {
    promise: Promise<void>
    resolve: () => void
    reject: (error: Error) => void
  }
  /**
   * Bounds cold startup first, then ACK after the receiver claims the handoff.
   * A claim is not an ownership commit:
   * failure can cancel only while the native source still owns every tab.
   */
  adoptAckTimeoutId?: ReturnType<typeof setTimeout>
  startAdoptionAckTimeout?: () => void
  stopWatchingAdoptionTarget?: () => void
}

type TabBarLayoutCacheEntry = {
  layout: TearOutTargetBarLayoutRequest
  updatedAtMs: number
}

const tearOutPreviewSessions = new Map<string, TearOutPreviewSession>()
const pendingAdoptions = new Map<number, PendingTearOutAdoption>()
/**
 * Per-window cached tab-bar layout (strip rect + per-slot rects in screen
 * coords) published by every TabsBar on mount/resize/tab-mutation/window-
 * move. Drives cross-window tear-out hit-testing without polling renderers
 * during the drag's hot path.
 */
const tabBarLayoutCache = new Map<number, TabBarLayoutCacheEntry>()
/** A cached layout older than this is considered stale and ignored by the
 *  hit-test, defending against missed window-move polls. */
const TAB_BAR_LAYOUT_STALE_MS = 5_000

// Match the existing Space startup bound; this is not an input delay.
const TEAROUT_STARTUP_TIMEOUT_MS = 30_000
const TEAROUT_ADOPT_ACK_TIMEOUT_MS = 5_000

/** Tracks which window currently holds an active cross-window hover for a
 *  given session. Defensive: at most one target per session at a time. */
const sessionToHoveredTargetWindowId = new Map<string, number>()
const nativeTargetOverlaySessions = new Set<string>()

function setNativeTargetOverlaySession(previewSessionId: string, active: boolean): void {
  if (active) {
    nativeTargetOverlaySessions.add(previewSessionId)
  } else {
    nativeTargetOverlaySessions.delete(previewSessionId)
  }
  getNativeSidebarOverlayBridge().setSuppressedForNativeTarget(
    nativeTargetOverlaySessions.size > 0,
  )
}

/**
 * AppKit exclusively owns target presentation when a native shell is attached.
 * Renderer events remain only for horizontal/non-native windows; a failed
 * native update must not wake the hidden vertical React phantom as a fallback.
 */
function publishTearOutTargetPresentation(
  targetWindow: BrowserWindow,
  event: NativeTearOutTargetPresentationEvent,
): boolean {
  const nativeLayout = getNativeBrowserShellTearOutTargetLayout(targetWindow.id)
  if (nativeLayout !== undefined) {
    const handled = updateNativeBrowserShellTearOutTarget(targetWindow.id, event)
    if (event.action === 'enter' && handled) {
      // The legacy focus-mode panel is a separate child NSPanel and can sit
      // above the integrated Swift shell. Suspend it without destroying its
      // session while AppKit owns the tear-out target presentation.
      setNativeTargetOverlaySession(event.previewSessionId, true)
    } else if (event.action === 'leave' || event.action === 'commit') {
      setNativeTargetOverlaySession(event.previewSessionId, false)
    }
    return handled
  }
  const channel = event.action === 'enter'
    ? TEAROUT_TARGET_HOVER_ENTER_EVENT
    : event.action === 'update'
      ? TEAROUT_TARGET_HOVER_UPDATE_EVENT
      : event.action === 'leave'
        ? TEAROUT_TARGET_HOVER_LEAVE_EVENT
        : TEAROUT_TARGET_COMMIT_EVENT
  targetWindow.webContents.send(channel, event)
  return true
}

type BrowserWindowWithTransferToken = BrowserWindow & {
  createBrowserTabTransferToken?: (
    wcIds: number[],
    options?: { groupId?: number; targetWindowId?: number },
  ) => string
}

function mintNativeTransferToken(
  sourceWindow: BrowserWindow,
  targetWindow: BrowserWindow,
  pending: Pick<PendingTearOutAdoption, 'group' | 'tab' | 'tabs'>,
): string | undefined {
  const createToken = (sourceWindow as BrowserWindowWithTransferToken).createBrowserTabTransferToken
  if (typeof createToken !== 'function' || sourceWindow.isDestroyed() || targetWindow.isDestroyed()) {
    return undefined
  }
  const sourceTabs = pending.group?.tabs
    ?? (pending.tabs && pending.tabs.length > 0 ? pending.tabs : (pending.tab ? [pending.tab] : []))
  const wcIds = sourceTabs
    .map((tab) => tab.webContentsId)
    .filter((id): id is number => Number.isInteger(id) && id > 0)
  if (wcIds.length === 0) return undefined
  const token = createToken.call(sourceWindow, wcIds, { targetWindowId: targetWindow.id })
  return typeof token === 'string' && token.length > 0 ? token : undefined
}

export function queuePendingTabAdoption(
  targetWindow: BrowserWindow,
  pending: Omit<PendingTearOutAdoption, 'previewSessionId'> & { previewSessionId?: string },
): string {
  const previewSessionId = pending.previewSessionId ?? `external:${randomUUID()}`
  pendingAdoptions.set(targetWindow.id, {
    ...pending,
    previewSessionId,
  })
  if (!targetWindow.isDestroyed()) {
    targetWindow.webContents.send(TEAROUT_PENDING_AVAILABLE_EVENT, {
      previewSessionId,
    })
  }
  return previewSessionId
}

async function captureWindowSnapshotDataUrl(window: BrowserWindow): Promise<string | undefined> {
  const policy = rampartPreviewPolicy()
  if (window.isDestroyed() || policy.enabled) {
    return undefined
  }

  const image = await window.webContents.capturePage()
  if (image.isEmpty() || rampartPreviewPolicy().generation !== policy.generation) {
    return undefined
  }

  const windowSnapshotDataUrl = `data:image/png;base64,${image.toPNG().toString('base64')}`
  return windowSnapshotDataUrl
}

function cleanupPreviewSession(previewSessionId: string, reasonWindowId?: number, mode: 'cancel' | 'commit' | 'discard' = 'discard'): Promise<void> | void {
  const session = tearOutPreviewSessions.get(previewSessionId)
  if (!session) {
    return
  }

  tearOutPreviewSessions.delete(previewSessionId)
  if (mode === 'commit') session.commitCompletion?.resolve()
  else session.commitCompletion?.reject(new Error('Tab tear-out was not accepted by the destination'))
  const nativeOperationId = session.nativeDragOperationId
  const nativeReturn = mode === 'cancel' && nativeOperationId
    ? returnNativeTabTearOutPreview(previewSessionId, tearOutPreviewBridge,
      action => nativeBrowserShellTearOutSource(session.sourceWindowId, nativeOperationId, session.tab.tabId, action),
      session.nativePresentation === 'floating' || session.nativePresentation === 'floating-docked')
      .catch(error => console.warn('[tab-tearout] native return failed', error))
    : undefined
  if (session.nativeDragOperationId && !nativeReturn) {
    nativeBrowserShellTearOutSource(session.sourceWindowId, session.nativeDragOperationId,
      session.tab.tabId, 'release')
  }
  setNativeTargetOverlaySession(previewSessionId, false)
  session.stopWatchingAdoptionTarget?.()
  if (session.adoptAckTimeoutId !== undefined) {
    clearTimeout(session.adoptAckTimeoutId)
    session.adoptAckTimeoutId = undefined
  }
  if (session.targetWindow) {
    pendingAdoptions.delete(session.targetWindow.id)
  }
  if (session.committedCrossWindow) {
    pendingAdoptions.delete(session.committedCrossWindow.adoptingWindowId)
  }
  // Always tear down any cross-window hover state for this session so a
  // stale phantom slot cannot persist in a target's tab bar after the
  // session dies for any reason (cancel, commit, source-window close).
  const hoveredTargetId = sessionToHoveredTargetWindowId.get(previewSessionId)
  if (hoveredTargetId !== undefined) {
    sessionToHoveredTargetWindowId.delete(previewSessionId)
    const previousTargetWindow = BrowserWindow.fromId(hoveredTargetId)
    if (previousTargetWindow && !previousTargetWindow.isDestroyed()) {
      const payload: TearOutTargetHoverLeaveEvent = { previewSessionId }
      publishTearOutTargetPresentation(previousTargetWindow, {
        action: 'leave',
        ...payload,
      })
    }
  }
  if (!nativeReturn) {
    if (mode === 'cancel') {
      tearOutPreviewBridge.cancelPreview(previewSessionId)
    } else {
      tearOutPreviewBridge.endPreview(previewSessionId)
    }
  }

  // A committed window survives its preview. Failed handoffs release it.
  const targetWindow = session.targetWindow
  if (mode !== 'commit' && targetWindow && reasonWindowId !== targetWindow.id && !targetWindow.isDestroyed()) {
    targetWindow.close()
  }
  return nativeReturn
}

function sourceOwnsPendingTransfer(session: TearOutPreviewSession, pending: PendingTearOutAdoption): boolean {
  const source = BrowserWindow.fromId(session.sourceWindowId)
  if (!source || source.isDestroyed()) return false
  const tabs = pending.group?.tabs ?? pending.tabs ?? (pending.tab ? [pending.tab] : [])
  const liveIds = new Set(source.getBrowserTabs().map((tab) => tab.id))
  return tabs.length > 0 && tabs.every((tab) => liveIds.has(tab.webContentsId))
}

function returnUnconsumedAdoptionToSource(
  previewSessionId: string,
  session: TearOutPreviewSession,
  adoptingWindowId: number,
  reasonWindowId?: number,
): boolean {
  if (tearOutPreviewSessions.get(previewSessionId) !== session) return false
  const pending = pendingAdoptions.get(adoptingWindowId)
  // A claimed transfer may already have committed. Consult native ownership
  // before closing a destination; never duplicate or discard transferred tabs.
  if (!pending || pending.previewSessionId !== previewSessionId) return false
  if (session.adoptionClaimed && !sourceOwnsPendingTransfer(session, pending)) return false
  pendingAdoptions.delete(adoptingWindowId)
  session.closeSourceWindow = false
  const sourceWindow = BrowserWindow.fromId(session.sourceWindowId)
  cleanupPreviewSession(previewSessionId, reasonWindowId, 'cancel')
  if (!session.commitCompletion && sourceWindow && !sourceWindow.isDestroyed()) {
    queuePendingTabAdoption(sourceWindow, {
      ...pending,
      // The source clamps this to the end of its surviving native tab strip.
      insertionIndex: Number.MAX_SAFE_INTEGER,
    })
  }
  return true
}

export function cleanupTabTearOutState(windowId: number): void {
  tabBarLayoutCache.delete(windowId)

  for (const [previewSessionId, session] of tearOutPreviewSessions) {
    if (session.targetWindow?.id === windowId || session.committedCrossWindow?.adoptingWindowId === windowId) {
      if (!returnUnconsumedAdoptionToSource(previewSessionId, session, windowId, windowId)) {
        cleanupPreviewSession(previewSessionId, windowId)
      }
    } else if (session.sourceWindowId === windowId) {
      cleanupPreviewSession(previewSessionId, windowId, session.adoptionClaimed ? 'commit' : 'discard')
    } else if (session.crossWindowHover?.targetWindowId === windowId) {
      session.crossWindowHover = null
      sessionToHoveredTargetWindowId.delete(previewSessionId)
    }
  }
  pendingAdoptions.delete(windowId)
}

/** Read by Space preparation so construction, refresh, and native attach
 * all respect the same pending handoff barrier. */
export function hasPendingTabTearOut(windowId: number): boolean {
  const pending = pendingAdoptions.get(windowId)
  return Boolean(pending && !pending.nativeCommit)
}

export interface MainTabTearOutPreviewPort {
  begin(request: BeginTearOutPreviewRequest): Promise<BeginTearOutPreviewResponse>
  update(request: UpdateTearOutPreviewRequest): void
  cancel(request: CancelTearOutPreviewRequest): Promise<void> | void
  commit(request: CommitTearOutPreviewRequest): Promise<void>
}
let mainPreviewPort: ((window: BrowserWindow) => MainTabTearOutPreviewPort) | null = null
export function getMainTabTearOutPreviewPort(window: BrowserWindow): MainTabTearOutPreviewPort {
  if (!mainPreviewPort) throw Error('The main tear-out preview service has not started')
  return mainPreviewPort(window)
}

export function registerTabTearOutHandlers(
  createWindow: CreateTearOutWindow,
  getWindowProfileId: (windowId: number) => string | null,
  /**
   * Enumerator for all live windows belonging to a given profile. Drives
   * cross-window tear-out hit-testing — main hit-tests the cursor against
   * every other same-profile window's cached tab-bar layout to decide
   * whether the user is hovering an existing window's strip.
   */
  getWindowsForProfile: (profileId: string) => BrowserWindow[],
  onWindowAdopted: (window: BrowserWindow) => void = () => {},
  prepareSpaceTarget?: (source: BrowserWindow, spaceId: string) => Promise<BrowserWindow>,
  transferNative?: (source: BrowserWindow, target: BrowserWindow, pending: PendingTearOutAdoption) => Promise<NonNullable<PendingTearOutAdoption['nativeCommit']>>,
): void {
  onRampartPreviewPolicyChanged(() => {
    if (!rampartPreviewPolicy().enabled) return
    const opaque = nativeImage.createFromBitmap(Buffer.from([240, 240, 240, 255]), { width: 1, height: 1 }).toDataURL()
    for (const id of tearOutPreviewSessions.keys()) {
      tearOutPreviewBridge.updatePreview(id, { contentSnapshotDataUrl: opaque })
    }
  })

  /**
   * Hit-test `pointer` (in screen coords) against every same-profile,
   * non-source candidate window's cached tab-bar layout. Returns the first
   * window whose strip contains the pointer along with the insertion index
   * computed from the slot midpoints. Returns null when no candidate
   * matches (typical case: cursor is over empty space or a different app).
   */
  function hitTestTargetWindow(
    sourceWindowId: number,
    sourceProfileId: string | null,
    pointer: ScreenPoint,
  ): {
    windowId: number
    insertionIndex: number
    tabInsertionIndex: number
    slotSizePx: number
    orientation: TabsOrientation
  } | null {
    if (!sourceProfileId) return null
    const candidates = getWindowsForProfile(sourceProfileId)
    const nowMs = Date.now()
    for (const candidate of candidates) {
      if (candidate.id === sourceWindowId) continue
      if (candidate.isDestroyed()) continue
      const host = profileSpaceHost(candidate)
      if (activeProfileSpaceWindow(candidate) !== candidate || host.isMinimized() || !host.isVisible()) continue
      const nativeLayout = getNativeBrowserShellTearOutTargetLayout(candidate.id)
      const layout = nativeLayout === undefined
        ? (() => {
            const cached = tabBarLayoutCache.get(candidate.id)
            if (!cached || nowMs - cached.updatedAtMs > TAB_BAR_LAYOUT_STALE_MS) return null
            return cached.layout
          })()
        : nativeLayout
      // `null` means AppKit owns this window but has no eligible target bar.
      // Never fall back to renderer geometry for a native-shell window.
      if (!layout) continue
      const hit = hitTestTearOutTargetLayout(layout, pointer)
      if (!hit) continue
      return {
        windowId: candidate.id,
        ...hit,
      }
    }
    return null
  }


  /** Document readiness precedes async renderer imports and runtime mounting.
   * Keep startup bounded separately, and start the short transfer deadline
   * only when the receiver consumes the pending handoff. */
  function watchAdoptionTarget(
    previewSessionId: string,
    session: TearOutPreviewSession,
    adoptingWindow: BrowserWindow,
  ): void {
    session.stopWatchingAdoptionTarget?.()
    const adoptingWindowId = adoptingWindow.id
    const targetContents = adoptingWindow.webContents
    let stopped = false
    const stopWatching = () => {
      if (stopped) return
      stopped = true
      session.startAdoptionAckTimeout = undefined
      targetContents.removeListener('did-fail-load', onLoadFailed)
      targetContents.removeListener('render-process-gone', onTargetFailed)
      adoptingWindow.removeListener('closed', onTargetClosed)
      if (session.adoptAckTimeoutId !== undefined) {
        clearTimeout(session.adoptAckTimeoutId)
        session.adoptAckTimeoutId = undefined
      }
      if (session.stopWatchingAdoptionTarget === stopWatching) {
        session.stopWatchingAdoptionTarget = undefined
      }
    }
    const onTargetFailed = () => {
      returnUnconsumedAdoptionToSource(previewSessionId, session, adoptingWindowId)
    }
    const onTargetClosed = () => {
      returnUnconsumedAdoptionToSource(previewSessionId, session, adoptingWindowId, adoptingWindowId)
    }
    const onLoadFailed = (
      _event: Electron.Event,
      errorCode: number,
      _errorDescription: string,
      _validatedURL: string,
      isMainFrame: boolean,
    ) => {
      // Subframe failures and superseded navigations do not fail the host.
      if (isMainFrame && errorCode !== -3) onTargetFailed()
    }
    const armTimeout = (milliseconds: number) => {
      if (stopped || targetContents.isDestroyed()) return
      if (session.adoptAckTimeoutId !== undefined) clearTimeout(session.adoptAckTimeoutId)
      session.adoptAckTimeoutId = setTimeout(() => {
        session.adoptAckTimeoutId = undefined
        onTargetFailed()
      }, milliseconds)
    }
    session.startAdoptionAckTimeout = () => {
      // Repeated consume calls must not extend the acknowledgement deadline.
      session.startAdoptionAckTimeout = undefined
      armTimeout(TEAROUT_ADOPT_ACK_TIMEOUT_MS)
    }
    session.stopWatchingAdoptionTarget = stopWatching
    targetContents.on('did-fail-load', onLoadFailed)
    targetContents.on('render-process-gone', onTargetFailed)
    adoptingWindow.on('closed', onTargetClosed)
    armTimeout(session.targetWindow === adoptingWindow
      ? TEAROUT_STARTUP_TIMEOUT_MS
      : TEAROUT_ADOPT_ACK_TIMEOUT_MS)
  }

  function buildHoverTabSnapshot(
    session: TearOutPreviewSession,
  ): TearOutTargetTabSnapshot {
    return {
      active: Boolean(session.tab.active),
      favicon: session.tab.favicons[0] || undefined,
      tabId: session.tab.tabId,
      title: session.tab.title,
      url: session.tab.url,
    }
  }

  function getSessionAppearance(session: TearOutPreviewSession): NativeAppearance {
    const theme = getNativeBrowserShellTheme(session.sourceWindowId)
    return theme ? theme.dark ? 'dark' : 'light' : getNativeAppearanceForWindow(
      BrowserWindow.fromId(session.sourceWindowId) ?? session.targetWindow,
    )
  }

  /**
   * Mirror the cross-window hover state to the *source* renderer so its
   * pointerEnd handler can override its in-source-Y-band check and
   * commit when releasing over a target window's bar that happens to
   * sit at the same screen Y as the source's strip. Idempotent.
   */
  function publishSourceHoverState(
    previewSessionId: string,
    session: TearOutPreviewSession,
    active: boolean,
  ): void {
    const sourceWindow = BrowserWindow.fromId(session.sourceWindowId)
    if (!sourceWindow || sourceWindow.isDestroyed()) return
    const payload: TearOutSourceHoverStateEvent = { previewSessionId, active }
    sourceWindow.webContents.send(TEAROUT_SOURCE_HOVER_STATE_EVENT, payload)
  }

  /**
   * Send a `target-hover-leave` IPC to the previously-hovered target (if
   * any) so it can clear its phantom slot. Idempotent.
   */
  function clearCrossWindowHover(
    previewSessionId: string,
    session: TearOutPreviewSession,
  ): void {
    const previousTargetId = sessionToHoveredTargetWindowId.get(previewSessionId)
    if (previousTargetId === undefined) return
    sessionToHoveredTargetWindowId.delete(previewSessionId)
    session.crossWindowHover = null
    const previousWindow = BrowserWindow.fromId(previousTargetId)
    if (previousWindow && !previousWindow.isDestroyed()) {
      const payload: TearOutTargetHoverLeaveEvent = { previewSessionId }
      publishTearOutTargetPresentation(previousWindow, {
        action: 'leave',
        ...payload,
      })
    }
    // Source loses its "hovering target" state too — pointerEnd should
    // fall back to the standard band-check after this.
    publishSourceHoverState(previewSessionId, session, false)
  }

  /**
   * Reconcile the renderer-reported hover state with what we just hit-
   * tested. Fires enter / update / leave IPCs as needed. Returns a
   * directive describing what the native panel should do — `enter`
   * (animated dock-in via returnToDockedReplica), `leave` (animated
   * re-lift via beginLift), or `sliding` (continuous updatePreview with
   * the current sliding bounds). Returning a directive instead of
   * touching the native panel here keeps the panel call adjacent to the
   * "lifted bounds" call in the parent so we never fire conflicting
   * animations on the same frame.
   */
  function applyCrossWindowHover(
    previewSessionId: string,
    session: TearOutPreviewSession,
    pointer: ScreenPoint,
    hit: {
      windowId: number
      insertionIndex: number
      tabInsertionIndex: number
      slotSizePx: number
      orientation: TabsOrientation
    } | null,
  ): 'enter' | 'leave' | 'sliding' | 'idle' {
    const previousHover = session.crossWindowHover
    if (!hit) {
      if (previousHover) {
        clearCrossWindowHover(previewSessionId, session)
        return 'leave'
      }
      return 'idle'
    }

    const targetWindow = BrowserWindow.fromId(hit.windowId)
    if (!targetWindow || targetWindow.isDestroyed()) {
      if (previousHover) {
        clearCrossWindowHover(previewSessionId, session)
        return 'leave'
      }
      return 'idle'
    }

    const groupSlotMultiplier = Math.max(1, session.group?.tabs.length ?? 1)
    const slotSizePx = hit.slotSizePx * groupSlotMultiplier

    if (!previousHover || previousHover.targetWindowId !== hit.windowId) {
      // New hover target — clear the previous one (different window) then
      // fire `enter` on the new one.
      if (previousHover) clearCrossWindowHover(previewSessionId, session)
      session.crossWindowHover = {
        targetWindowId: hit.windowId,
        insertionIndex: hit.insertionIndex,
        tabInsertionIndex: hit.tabInsertionIndex,
        slotSizePx,
        orientation: hit.orientation,
      }
      sessionToHoveredTargetWindowId.set(previewSessionId, hit.windowId)
      const enterPayload: TearOutTargetHoverEnterEvent = {
        previewSessionId,
        group: session.group,
        insertionIndex: hit.insertionIndex,
        slotSizePx,
        cursorScreenX: pointer.x,
        cursorScreenY: pointer.y,
        orientation: hit.orientation,
        tab: buildHoverTabSnapshot(session),
      }
      const accepted = publishTearOutTargetPresentation(targetWindow, {
        action: 'enter',
        ...enterPayload,
      })
      if (!accepted) {
        // A native target may already own a local pane/tab gesture. Never
        // dock the floating panel or commit to a destination it rejected.
        clearCrossWindowHover(previewSessionId, session)
        return previousHover ? 'leave' : 'idle'
      }
      // Tell the SOURCE the cursor is now over a target's bar so its
      // pointerEnd handler treats releases as commit, regardless of
      // whether the cursor lands inside the source's own Y band (a
      // common false-positive when both windows share a screen Y).
      publishSourceHoverState(previewSessionId, session, true)
      return 'enter'
    }

    // Same target — fire `target-hover-update` on EVERY pointer move so
    // the target's phantom ghost can slide under the cursor smoothly
    // between insertion-index midpoint crossings. The renderer uses a
    // direct DOM transform (rAF-coalesced, no React re-render unless
    // insertionIndex/slotSize actually changed) so the per-pointer
    // cost is just one IPC + one style write.
    if (
      previousHover.insertionIndex !== hit.insertionIndex ||
      previousHover.tabInsertionIndex !== hit.tabInsertionIndex ||
      previousHover.slotSizePx !== slotSizePx
    ) {
      session.crossWindowHover = {
        ...previousHover,
        insertionIndex: hit.insertionIndex,
        tabInsertionIndex: hit.tabInsertionIndex,
        slotSizePx,
      }
    }
    const updatePayload: TearOutTargetHoverUpdateEvent = {
      previewSessionId,
      insertionIndex: hit.insertionIndex,
      slotSizePx,
      cursorScreenX: pointer.x,
      cursorScreenY: pointer.y,
      orientation: hit.orientation,
    }
    const accepted = publishTearOutTargetPresentation(targetWindow, {
      action: 'update',
      ...updatePayload,
    })
    if (!accepted) {
      clearCrossWindowHover(previewSessionId, session)
      return 'leave'
    }
    return 'sliding'
  }

  ipcMain.on(
    TEAROUT_TARGET_BAR_LAYOUT_CHANNEL,
    (event, request: TearOutTargetBarLayoutRequest) => {
      const window = BrowserWindow.fromWebContents(event.sender)
      if (!window) return
      if (request.tabBarRect.width <= 0 || request.tabBarRect.height <= 0) {
        tabBarLayoutCache.delete(window.id)
        return
      }
      tabBarLayoutCache.set(window.id, {
        layout: request,
        updatedAtMs: Date.now(),
      })
    },
  )

  // Renderer-driven haptic taps (e.g. neighbour-swap during in-strip
  // reorder). Lift-out and re-dock haptics live in their own channels
  // since they're already main-side transitions; this one exists for
  // taps that have no main-side counterpart.
  ipcMain.on(TEAROUT_PERFORM_HAPTIC_CHANNEL, (_event, pattern: TearOutHapticPattern) => {
    tearOutPreviewBridge.performHapticFeedback(pattern)
  })

  ipcMain.handle(TEAROUT_DEBUG_GET_CONFIG_CHANNEL, () => {
    return getTabTearOutDebugConfig()
  })

  ipcMain.handle(
    TEAROUT_DEBUG_UPDATE_CONFIG_CHANNEL,
    (_event, patch: DeepPartial<TabTearOutDebugConfig>) => {
      return updateTabTearOutDebugConfig(patch)
    },
  )

  ipcMain.handle(TEAROUT_DEBUG_RESET_CONFIG_CHANNEL, () => {
    return resetTabTearOutDebugConfig()
  })

  ipcMain.handle(TEAROUT_DEBUG_GET_RUNS_CHANNEL, async () => {
    return getTabTearOutDebugRuns()
  })

  ipcMain.handle(
    TEAROUT_DEBUG_GET_EXPORT_CHANNEL,
    (_event, format: TabTearOutDebugExportFormat) => {
      return getTabTearOutDebugExport(format)
    },
  )


  async function beginPreview(sourceWindow: BrowserWindow, request: BeginTearOutPreviewRequest): Promise<BeginTearOutPreviewResponse> {

      const nativeSource = request.nativeDragOperationId
        ? nativeBrowserShellTearOutSource(sourceWindow.id, request.nativeDragOperationId, request.tab.tabId, 'capture')
        : null
      if (request.nativeDragOperationId && !nativeSource) {
        return { previewSessionId: '', cancelled: true }
      }
      if (nativeSource && !nativeSource.tabSnapshotDataUrl) {
        throw new Error('The native drag snapshot could not be captured')
      }

      const previewSessionId = randomUUID()
      const debugRunId = request.debugRunId ?? previewSessionId
      // A Space's runtime window can be hidden at an old position. Native
      // preview geometry belongs to the visible host, while tab ownership and
      // IPC continue to use the source runtime window.
      const sourceHost = profileSpaceHost(sourceWindow)

      // The native panel owns the preview. Creating a BrowserWindow here
      // restores the entire persistent profile even for a same-window split.
      // A pane is not the whole split window. Its source-owned page capture
      // arrives below; never flash the sibling panes in the floating preview.
      // Sidebar press no longer activates an inactive drag source. A one-tab
      // preview must use that tab's capture, never the currently visible page.
      const windowSnapshotDataUrl = nativeSource?.kind === 'pane' || nativeSource?.tabIds?.length === 1
        ? undefined : await captureWindowSnapshotDataUrl(sourceHost)
      if (request.nativeDragOperationId && !nativeBrowserShellTearOutSource(
        sourceWindow.id, request.nativeDragOperationId, request.tab.tabId, 'position')) {
        return { previewSessionId: '', cancelled: true }
      }
      if (sourceWindow.isDestroyed() || sourceHost.isDestroyed()) {
        throw new Error('Tear-out source window closed during preview capture')
      }
      const sourceBounds = sourceHost.getBounds()
      const targetBounds = getTargetWindowBoundsForSourceBounds(sourceBounds, request.pointer, request.tabRect)

      const previewSize = getPreviewSizeForSourceBounds(sourceBounds)
      const sourceOrientation: TabsOrientation = request.orientation ?? 'horizontal'
      const previewOffset = getPreviewOffset(request.pointer, request.tabRect, previewSize, sourceOrientation)
      const previewBounds = getPreviewBounds(request.pointer, previewOffset, previewSize)
      const isActive = Boolean(request.tab.active)
      const dockedReplicaPointerOffset = getDockedReplicaPointerOffset(
        request.pointer,
        request.tabRect,
        isActive,
        sourceOrientation,
      )
      const initialReorderPointer = nativeSource?.pointer ?? (request.initialPhase === 'reordering'
        ? screen.getCursorScreenPoint()
        : request.pointer)
      const initialPanelBounds = request.initialPhase === 'reordering'
        ? getDockedReplicaBoundsForReorder(
            initialReorderPointer,
            request.tabRect,
            dockedReplicaPointerOffset,
            isActive,
            sourceOrientation,
          )
        : undefined

      tearOutPreviewSessions.set(previewSessionId, {
        nativeDragOperationId: request.nativeDragOperationId,
        sourceTabIds: nativeSource?.tabIds,
        sourceKind: nativeSource?.kind,
        closeSourceWindow: false,
        debugRunId,
        dockedReplicaPointerOffset,
        orientation: sourceOrientation,
        isActive,
        lastPointer: request.pointer,
        lastPreviewBounds: previewBounds,
        previewOffset,
        previewSize,
        sourceProfileId: getWindowProfileId(sourceWindow.id),
        group: request.group,
        sourceWindowId: sourceWindow.id,
        tab: request.tab,
        tabRect: request.tabRect,
        targetWindow: null,
        targetWindowBounds: targetBounds,
        targetWindowOffset: {
          x: Math.round(request.pointer.x - targetBounds.x),
          y: Math.round(request.pointer.y - targetBounds.y),
        },
        crossWindowHover: null,
        committedCrossWindow: null,
      })

      const sourceTheme = getNativeBrowserShellTheme(sourceWindow.id)
      const started = tearOutPreviewBridge.startPreview(previewSessionId, sourceHost.getNativeWindowHandle(), {
        sourceAlreadyLifted: nativeSource?.kind === 'pane',
        accentColor: sourceTheme?.accentColor ?? request.accentColor,
        appearance: sourceTheme ? sourceTheme.dark ? 'dark' : 'light' : getNativeAppearanceForWindow(sourceWindow),
        alphaOverride: nativeSource ? 0 : request.alphaOverride,
        bounds: previewBounds,
        debugTuning: getTabTearOutDebugConfig(),
        debugRunId,
        initialPanelBounds: nativeSource?.tabRect ?? initialPanelBounds,
        pointer: request.pointer,
        orientation: sourceOrientation,
        tab: {
          active: isActive,
          favicon: request.tab.favicons[0] || undefined,
          title: request.tab.title,
          url: request.tab.url,
        },
        windowSnapshotDataUrl,
        tabSnapshotDataUrl: nativeSource?.tabSnapshotDataUrl ?? request.tabSnapshotDataUrl,
        nativeTabGlass: Boolean(nativeSource),
        nativeTabGlassCornerRadius: nativeSource?.tabCornerRadius,
        tabRect: request.tabRect,
      })
      if (!started) {
        cleanupPreviewSession(previewSessionId)
        throw new Error('The native tear-out preview could not be started')
      }

      // Start the native preview immediately. Capturing a page can wait for a
      // compositor frame; it must not stall the drag or change which tab owns it.
      void captureTearOutContentSnapshot(sourceWindow, request.tab).then((contentSnapshotDataUrl) => {
        const session = tearOutPreviewSessions.get(previewSessionId)
        if (!contentSnapshotDataUrl || !session || sourceWindow.isDestroyed() || session.sourceWindowId !== sourceWindow.id) return
        tearOutPreviewBridge.updatePreview(previewSessionId, {
          contentSnapshotDataUrl,
          appearance: getSessionAppearance(session),
          accentColor: getNativeBrowserShellTheme(session.sourceWindowId)?.accentColor,
        })
      }).catch((error: unknown) => {
        console.warn('[browser-shell] tear-out preview capture delivery failed', { previewSessionId, error })
      })

      await waitForNativePreviewReady(previewSessionId)

      if (request.nativeDragOperationId) {
        const nativeDragOperationId = request.nativeDragOperationId
        // Preparing split targets does not transfer the row. Re-read AppKit's
        // live placement: allocation can finish before or after detach.
        const session = tearOutPreviewSessions.get(previewSessionId)
        if (!session) {
          cleanupPreviewSession(previewSessionId)
          return { previewSessionId: '', cancelled: true }
        }
        try {
          const current = nativeBrowserShellTearOutSource(sourceWindow.id,
            nativeDragOperationId, request.tab.tabId, 'position')
          if (!current) {
            cleanupPreviewSession(previewSessionId)
            return { previewSessionId: '', cancelled: true }
          }
          updateNativeTabDragPreview(previewSessionId, session, tearOutPreviewBridge, current,
            (action, returnFromRect) => nativeBrowserShellTearOutSource(sourceWindow.id,
              nativeDragOperationId, request.tab.tabId, action, returnFromRect))
          session.lastPointer = current.pointer
          session.lastPreviewBounds = current.docked ? current.tabRect
            : getPreviewBounds(current.pointer, session.previewOffset, session.previewSize)
        } catch (error) {
          cleanupPreviewSession(previewSessionId)
          if (error instanceof NativeTabDragEndedError) return { previewSessionId: '', cancelled: true }
          throw error
        }
      }

      // Native-sidebar drags use AppKit's live placement above. Other drag
      // callers can still request an immediate lift through their initial phase.
      if (!request.nativeDragOperationId && request.initialPhase === 'lifting' && tearOutPreviewSessions.has(previewSessionId)) {
        tearOutPreviewBridge.beginLift(previewSessionId)
      }

      return {
        previewSessionId,
        ...(nativeSource?.tabIds ? { sourceTabIds: nativeSource.tabIds } : {}),
      }
  }
  ipcMain.handle(TEAROUT_PREVIEW_BEGIN_CHANNEL, (event, request: BeginTearOutPreviewRequest) => {
    const source = BrowserWindow.fromWebContents(event.sender)
    if (!source) throw Error('Could not resolve source BrowserWindow for tear-out preview')
    return beginPreview(source, request)
  })

  function updatePreview(request: UpdateTearOutPreviewRequest) {
    const session = tearOutPreviewSessions.get(request.previewSessionId)
    if (!session) {
      return
    }

    // Ignore late pointer updates after adoption has started.
    if (session.targetWindow || session.committedCrossWindow) return

    const phase = request.phase ?? 'lifting'
    // Transport may deliver an older pointer after native has already claimed
    // a newer row position. Keep AppKit's current drag authoritative, and stop
    // accepting old geometry after native re-entry/cancellation.
    const nativeOperationId = session.nativeDragOperationId
    const liveSource = nativeOperationId
      ? nativeBrowserShellTearOutSource(session.sourceWindowId, nativeOperationId,
        session.tab.tabId, 'position')
      : null
    if (nativeOperationId && !liveSource) return
    const pointer = liveSource?.pointer ?? request.pointer
    if (liveSource?.docked) {
      if (session.crossWindowHover) clearCrossWindowHover(request.previewSessionId, session)
      session.tabRect = liveSource.tabRect
      session.lastPointer = pointer
      session.lastPreviewBounds = liveSource.tabRect
    }
    if (liveSource && nativeOperationId) {
      try {
        if (updateNativeTabDragPreview(request.previewSessionId, session, tearOutPreviewBridge, liveSource,
          (action, returnFromRect) => nativeBrowserShellTearOutSource(session.sourceWindowId, nativeOperationId,
            session.tab.tabId, action, returnFromRect))) return
      } catch (error) {
        if (!(error instanceof NativeTabDragEndedError)) throw error
        cleanupPreviewSession(request.previewSessionId)
        return
      }
    }
    if (phase === 'reordering') {
      // In-strip drag: keep the panel at docked size + tab strip Y, slide
      // X with the pointer. The eventual window bounds matter only after
      // transitioning to lifting and committing a tear-out.
      //
      // Cross-window hover does not apply during reordering (cursor is
      // still inside the source's tab band). Defensively clear any stale
      // hover state from a previous lifting → reordering transition.
      if (session.crossWindowHover) {
        clearCrossWindowHover(request.previewSessionId, session)
      }
      // If the renderer supplied an updated `tabRect` (the current slot
      // position after any reorders), store it on the session AND forward
      // it to native so the merged `lastPayload.tabRect` drives the cancel
      // snapback target. Without this the panel visibly snaps back to the
      // drag-start slot even if the tab has been moved elsewhere.
      if (request.tabRect) {
        session.tabRect = request.tabRect
      }
      const nextPanelBounds = getDockedReplicaBoundsForReorder(
        pointer,
        session.tabRect,
        session.dockedReplicaPointerOffset,
        session.isActive,
        session.orientation,
      )
      session.lastPointer = pointer
      session.lastPreviewBounds = nextPanelBounds
      tearOutPreviewBridge.updatePreview(request.previewSessionId, {
        alphaOverride: request.alphaOverride,
        appearance: getSessionAppearance(session),
        accentColor: getNativeBrowserShellTheme(session.sourceWindowId)?.accentColor,
        bounds: nextPanelBounds,
        debugTuning: getTabTearOutDebugConfig(),
        debugRunId: session.debugRunId,
        pointer: pointer,
        tabSnapshotDataUrl: request.tabSnapshotDataUrl,
        tabRect: request.tabRect ?? session.tabRect,
      })
      return
    }

    const bounds = session.targetWindowBounds
    const liftedPanelBounds = getPreviewBounds(pointer, session.previewOffset, session.previewSize)

    // Cross-window hit-test: is the cursor over another same-profile
    // window's tab bar? Returns a directive that tells us whether to
    // animate-in (returnToDockedReplica), animate-out (beginLift), or
    // continuously slide (updatePreview) — mirrors the same-window
    // in-strip-drag transitions exactly so the visual is identical.
    const hit = hitTestTargetWindow(
      session.sourceWindowId,
      session.sourceProfileId,
      pointer,
    )
    const directive = applyCrossWindowHover(
      request.previewSessionId,
      session,
      pointer,
      hit,
    )

    // While hovering a target, the native panel is hidden via alpha
    // override (alphaOverride: 0) — see comment block below. The bounds
    // we send still need to be sane, so use the lifted bounds (panel
    // would be there if it were visible). The visible drop preview is
    // the *target window's renderer-side phantom slot*, which renders
    // an inactive-styled tab matching where the dropped tab will
    // actually land. This is the cross-window equivalent of "dragging
    // an unselected tab" — the source's selected-tab snapshot is
    // intentionally suppressed because it would misrepresent the drop
    // outcome (the dropped tab joins as a background tab; the target
    // window's currently-active tab keeps focus).
    const nextPanelBounds = liftedPanelBounds

    // Keep geometry current even over another window, in case that target
    // closes before release and the drop needs a new window instead.
    session.targetWindowBounds = {
      ...bounds,
      x: Math.round(pointer.x - session.targetWindowOffset.x),
      y: Math.round(pointer.y - session.targetWindowOffset.y),
    }
    session.lastPointer = pointer
    session.lastPreviewBounds = nextPanelBounds

    if (directive === 'enter') {
      // Hide the native panel — phantom slot in the target's strip is
      // the visual owner of the drop preview. Sticky alpha (the native
      // bridge merges last-payload) keeps the panel hidden across
      // subsequent sliding-phase updates without re-sending the field.
      tearOutPreviewBridge.updatePreview(request.previewSessionId, {
        appearance: getSessionAppearance(session),
        accentColor: getNativeBrowserShellTheme(session.sourceWindowId)?.accentColor,
        bounds: liftedPanelBounds,
        debugTuning: getTabTearOutDebugConfig(),
        debugRunId: session.debugRunId,
        pointer: pointer,
        alphaOverride: 0,
      })
    } else if (directive === 'leave') {
      // Restore the panel to its lifted appearance. The panel was never
      // unlifted (we kept it in lift-phase the whole time and just hid
      // it via alpha), so we don't need `beginLift` here — just the
      // bounds + alpha restore.
      tearOutPreviewBridge.updatePreview(request.previewSessionId, {
        appearance: getSessionAppearance(session),
        accentColor: getNativeBrowserShellTheme(session.sourceWindowId)?.accentColor,
        bounds: liftedPanelBounds,
        debugTuning: getTabTearOutDebugConfig(),
        debugRunId: session.debugRunId,
        pointer: pointer,
        alphaOverride: 1,
      })
    } else if (directive === 'sliding') {
      // Panel is hidden; do nothing native. The phantom slot in the
      // target's strip handles all visible motion via framer-motion's
      // layout animation when insertion-index changes (fired from
      // applyCrossWindowHover above).
    } else {
      // `idle`: standard lifted-follow update.
      tearOutPreviewBridge.updatePreview(request.previewSessionId, {
        appearance: getSessionAppearance(session),
        accentColor: getNativeBrowserShellTheme(session.sourceWindowId)?.accentColor,
        bounds: liftedPanelBounds,
        debugTuning: getTabTearOutDebugConfig(),
        debugRunId: session.debugRunId,
        pointer: pointer,
      })
    }
  }

  ipcMain.handle(TEAROUT_PREVIEW_UPDATE_CHANNEL, (_event, request: UpdateTearOutPreviewRequest) => updatePreview(request))

  ipcMain.handle(TEAROUT_PREVIEW_BEGIN_LIFT_CHANNEL, (_event, request: BeginTearOutPreviewLiftRequest) => {
    const session = tearOutPreviewSessions.get(request.previewSessionId)
    if (!session) {
      return false
    }
    // Tactile cue: tab is leaving the strip. `levelChange` is the
    // sharpest pattern NSHapticFeedbackManager exposes (mirrors the
    // `return-to-docked` haptic below so the lift-out and re-dock pair
    // feel symmetric on the trackpad).
    tearOutPreviewBridge.performHapticFeedback('levelChange')
    return tearOutPreviewBridge.beginLift(request.previewSessionId)
  })

  ipcMain.handle(
    TEAROUT_PREVIEW_RETURN_TO_DOCKED_CHANNEL,
    (_event, request: ReturnTearOutToDockedReplicaRequest) => {
      const session = tearOutPreviewSessions.get(request.previewSessionId)
      if (!session) {
        return false
      }
      // Source-band priority: re-entering the source's strip cancels any
      // active cross-window hover so the phantom slot in the previous
      // target window collapses immediately.
      if (session.crossWindowHover) {
        clearCrossWindowHover(request.previewSessionId, session)
      }
      const dockedBounds = getDockedReplicaBoundsForReorder(
        request.pointer,
        session.tabRect,
        session.dockedReplicaPointerOffset,
        session.isActive,
        session.orientation,
      )
      session.lastPointer = request.pointer
      session.lastPreviewBounds = dockedBounds
      // Tactile cue: tab is snapping back into the strip — symmetric
      // pair with the `begin-lift` haptic above so the in/out gesture
      // reads as a single connected motion on the trackpad.
      tearOutPreviewBridge.performHapticFeedback('levelChange')
      return tearOutPreviewBridge.returnToDockedReplica(request.previewSessionId, {
        alphaOverride: request.alphaOverride,
        appearance: getSessionAppearance(session),
        accentColor: getNativeBrowserShellTheme(session.sourceWindowId)?.accentColor,
        bounds: dockedBounds,
      })
    },
  )

  function cancelPreview(request: CancelTearOutPreviewRequest): Promise<void> | void {
    const session = tearOutPreviewSessions.get(request.previewSessionId)
    // Release transferred ownership to the destination. A late pointer-cancel
    // cannot roll that transfer back by closing the destination window.
    if (session?.targetWindow || session?.committedCrossWindow) return
    const cancelMode = (request as CancelTearOutPreviewRequest & { mode?: 'cancel' | 'discard' }).mode
    if (session && session.crossWindowHover) {
      // Snap the phantom slot closed before the panel snaps back into
      // the source so the user does not see two stale insertion gaps.
      clearCrossWindowHover(request.previewSessionId, session)
    }
    return cleanupPreviewSession(
      request.previewSessionId,
      undefined,
      cancelMode === 'discard' ? 'discard' : 'cancel',
    )
  }
  ipcMain.handle(TEAROUT_PREVIEW_CANCEL_CHANNEL, (event, request: CancelTearOutPreviewRequest) => {
    const session = tearOutPreviewSessions.get(request.previewSessionId)
    if (session && BrowserWindow.fromWebContents(event.sender)?.id !== session.sourceWindowId) throw Error('Invalid tear-out preview owner')
    return cancelPreview(request)
  })

  ipcMain.handle(
    TEAROUT_PREVIEW_GET_SPLIT_INTENT_CHANNEL,
    // Compatibility for existing drag clients. Pane placement now owns split
    // targets; a legacy native addon must not supply invisible split magnets.
    (): null => null,
  )

  async function commitNativeAdoption(session: TearOutPreviewSession, target: BrowserWindow): Promise<void> {
    const pending = pendingAdoptions.get(target.id)
    const source = BrowserWindow.fromId(session.sourceWindowId)
    if (!transferNative || !pending || !source || source.isDestroyed()) throw Error('The native transfer owner is unavailable')
    // No renderer ACK or document readiness controls native ownership. Preserve
    // the small application handoff for an adapter that may attach much later.
    session.adoptionClaimed = true
    let committed = false
    try {
      const nativeCommit = await transferNative(source, target, pending)
      committed = true
      const applicationHandoff = { ...pending, nativeCommit }
      cleanupPreviewSession(pending.previewSessionId, undefined, 'commit')
      if (!target.isDestroyed()) {
        pendingAdoptions.set(target.id, applicationHandoff)
        if (!target.isVisible()) target.showInactive()
        onWindowAdopted(target)
        target.webContents.send(TEAROUT_PENDING_AVAILABLE_EVENT, { previewSessionId: pending.previewSessionId })
      }
      if (session.closeSourceWindow && !source.isDestroyed() && source.getBrowserTabs().length === 0) source.close()
    } catch (error) {
      // A presentation failure cannot return already-transferred tabs or close
      // their destination. Only a verified unconsumed native transfer cancels.
      if (!committed && sourceOwnsPendingTransfer(session, pending)) {
        cleanupPreviewSession(pending.previewSessionId, undefined, 'cancel')
      }
      throw error
    }
  }

  async function commitPreview(sourceWindow: BrowserWindow, request: CommitTearOutPreviewRequest): Promise<void> {
    const session = tearOutPreviewSessions.get(request.previewSessionId)
    if (!session) {
      throw new Error(`No tear-out preview session found for commit: ${request.previewSessionId}`)
    }

    if (sourceWindow.id !== session.sourceWindowId) throw new Error('Invalid tab transfer source.')
    const sourceTabIds = session.sourceTabIds
    if (sourceTabIds) {
      const ids = (request.tabs ?? [request.tab]).map(tab => tab.tabId)
      if (ids.length !== sourceTabIds.length || ids.some((id, index) => id !== sourceTabIds[index])) {
        throw new Error('The transfer must match the native drag payload')
      }
    }
    let spaceTarget: BrowserWindow | undefined
    if (request.targetSpaceId) {
      if (!prepareSpaceTarget) throw new Error('Space transfers are unavailable.')
      spaceTarget = await prepareSpaceTarget(sourceWindow, request.targetSpaceId)
      if (spaceTarget.isDestroyed() || sourceWindow.isDestroyed()
        || spaceTarget.id === sourceWindow.id
        || getWindowProfileId(spaceTarget.id) !== session.sourceProfileId
        || tearOutPreviewSessions.get(request.previewSessionId) !== session) {
        throw new Error('This Space is no longer available for the transfer.')
      }
      if (session.targetWindow || session.committedCrossWindow) return session.commitCompletion?.promise
      if (pendingAdoptions.has(spaceTarget.id)) throw new Error('A tab transfer to this Space is already in progress.')
    }

    // Resolve the release position even when no additional drag sample arrived
    // after the floating handoff. Never commit a cached hover from another point.
    if (session.nativeDragOperationId && !session.targetWindow && !session.committedCrossWindow) {
      const live = nativeBrowserShellTearOutSource(session.sourceWindowId,
        session.nativeDragOperationId, session.tab.tabId, 'position')
      if (!live || live.docked) throw new Error('The drag no longer has a detached destination')
      updatePreview({ previewSessionId: request.previewSessionId, pointer: live.pointer, phase: 'lifting' })
    }

    // A repeated release must not start another handoff or reject a transfer
    // already in progress. Both callers await the same destination ACK.
    if (session.targetWindow || session.committedCrossWindow) return session.commitCompletion?.promise

    let resolve!: () => void
    let reject!: (error: Error) => void
    const promise = new Promise<void>((resolveCommit, rejectCommit) => {
      resolve = resolveCommit
      reject = rejectCommit
    })
    // Allocation can fail synchronously before IPC receives the promise.
    void promise.catch(() => {})
    session.commitCompletion = { promise, resolve, reject }

    // Existing windows receive the handoff without allocating another one.
    const crossWindowHover = spaceTarget ? {
      targetWindowId: spaceTarget.id,
      tabInsertionIndex: spaceTarget.getBrowserTabs().length,
      insertionIndex: spaceTarget.getBrowserTabs().length,
    } : session.crossWindowHover
    if (crossWindowHover) {
      const adoptingWindow = BrowserWindow.fromId(crossWindowHover.targetWindowId)
      if (adoptingWindow && !adoptingWindow.isDestroyed()) {
        session.closeSourceWindow = !spaceTarget && request.closeSourceWindow
        session.committedCrossWindow = { adoptingWindowId: adoptingWindow.id }
        // Clear hover so a stray late update does not fire a leave event
        // back into the (about-to-adopt) target window.
        session.crossWindowHover = null
        sessionToHoveredTargetWindowId.delete(request.previewSessionId)
        const pendingGroup = request.group ?? session.group
        const pendingTab = request.tab ?? session.tab
        const nativeTransferToken = !transferNative
          ? mintNativeTransferToken(sourceWindow, adoptingWindow, {
              group: pendingGroup,
              tab: pendingTab,
              tabs: request.tabs,
            })
          : undefined
        pendingAdoptions.set(adoptingWindow.id, {
          chatTransfer: request.chatTransfer,
          group: pendingGroup,
          layout: request.layout,
          previewSessionId: request.previewSessionId,
          sourceRevision: request.sourceRevision,
          tab: pendingTab,
          tabs: request.tabs,
          transferToken: request.transferToken,
          ...(nativeTransferToken ? { nativeTransferToken } : {}),
          // The hover hit-test yields an entry-aligned index (split rows
          // publish one slot); adoption addresses tab-strip indexes.
          insertionIndex: crossWindowHover.tabInsertionIndex,
        })
        if (!transferNative) {
          watchAdoptionTarget(request.previewSessionId, session, adoptingWindow)
          adoptingWindow.webContents.send(TEAROUT_PENDING_AVAILABLE_EVENT, { previewSessionId: request.previewSessionId })
        }
        const commitPayload: TearOutTargetCommitEvent = {
          group: request.group ?? session.group,
          previewSessionId: request.previewSessionId,
          insertionIndex: crossWindowHover.insertionIndex,
        }
        if (!spaceTarget) publishTearOutTargetPresentation(adoptingWindow, {
          action: 'commit',
          ...commitPayload,
        })

        if (transferNative) await commitNativeAdoption(session, adoptingWindow)
        return promise
      }
      // The hovered window vanished before release; create a new destination.
    }

    session.closeSourceWindow = request.closeSourceWindow
    try {
      const targetWindow = createWindow({
        bounds: session.targetWindowBounds,
        browserTabSessionWindow: { version: 3, tabs: [], groups: [], activeTabId: null },
        profileId: session.sourceProfileId ?? undefined,
        show: false,
        // Bootstrap must see the adoption before it considers restoring the
        // renderer session. No speculative window or pending marker is needed.
        beforeLoad: (targetWindow) => {
          session.targetWindow = targetWindow
          const pendingGroup = request.group ?? session.group
          const pendingTab = request.tab ?? session.tab
          const nativeTransferToken = !transferNative
            ? mintNativeTransferToken(sourceWindow, targetWindow, {
                group: pendingGroup,
                tab: pendingTab,
                tabs: request.tabs,
              })
            : undefined
          pendingAdoptions.set(targetWindow.id, {
            chatTransfer: request.chatTransfer,
            group: pendingGroup,
            layout: request.layout,
            sourceRevision: request.sourceRevision,
            previewSessionId: request.previewSessionId,
            tab: pendingTab,
            tabs: request.tabs,
            transferToken: request.transferToken,
            ...(nativeTransferToken ? { nativeTransferToken } : {}),
          })
          if (!transferNative) watchAdoptionTarget(request.previewSessionId, session, targetWindow)
        },
      })
      if (transferNative) await commitNativeAdoption(session, targetWindow)
      else targetWindow.webContents.send(TEAROUT_PENDING_AVAILABLE_EVENT, { previewSessionId: request.previewSessionId })
      return promise
    } catch (error) {
      cleanupPreviewSession(request.previewSessionId, undefined, 'cancel')
      // The source keeps its handles and releases its close latch on rejection.
      throw error
    }
  }
  ipcMain.handle(TEAROUT_PREVIEW_COMMIT_CHANNEL, async (event, request: CommitTearOutPreviewRequest) => {
    const source = BrowserWindow.fromWebContents(event.sender)
    if (!source) throw Error('Invalid tab transfer source')
    return commitPreview(source, request)
  })

  ipcMain.handle(TEAROUT_TARGET_FAILED_CHANNEL, (event, request: TargetTearOutAdoptedRequest) => {
    const target = BrowserWindow.fromWebContents(event.sender)
    if (!target || target.isDestroyed()) return false
    const pending = pendingAdoptions.get(target.id)
    if (!pending || pending.previewSessionId !== request.previewSessionId ||
      pending.transferToken !== request.transferToken) return false
    const session = tearOutPreviewSessions.get(request.previewSessionId)
    if (!session || !sourceOwnsPendingTransfer(session, pending)) return false
    return returnUnconsumedAdoptionToSource(request.previewSessionId, session, target.id)
  })

  ipcMain.handle(TEAROUT_TARGET_ADOPTED_CHANNEL, (event, request: TargetTearOutAdoptedRequest) => {
    const adoptingWindow = BrowserWindow.fromWebContents(event.sender)
    if (!adoptingWindow || adoptingWindow.isDestroyed()) return
    const pending = pendingAdoptions.get(adoptingWindow.id) ?? null
    if (
      !pending ||
      pending.previewSessionId !== request.previewSessionId ||
      pending.transferToken !== request.transferToken
    ) return

    const session = tearOutPreviewSessions.get(request.previewSessionId)
    if (!session) {
      pendingAdoptions.delete(adoptingWindow.id)
      if (request.previewSessionId.startsWith('external:')) {
        if (!adoptingWindow.isVisible()) {
          adoptingWindow.show()
        }
        onWindowAdopted(adoptingWindow)
      }
      return
    }
    const expectedAdoptingWindowId = session.committedCrossWindow?.adoptingWindowId
      ?? session.targetWindow?.id
    if (adoptingWindow.id !== expectedAdoptingWindowId) return
    pendingAdoptions.delete(adoptingWindow.id)
    if (session.adoptAckTimeoutId !== undefined) {
      clearTimeout(session.adoptAckTimeoutId)
      session.adoptAckTimeoutId = undefined
    }

    if (session.committedCrossWindow) {
      // The existing destination is already visible; finish its native preview.
      cleanupPreviewSession(request.previewSessionId, undefined, 'commit')
      const sourceWindow = BrowserWindow.fromId(session.sourceWindowId)
      if (session.closeSourceWindow && sourceWindow && !sourceWindow.isDestroyed() &&
        sourceWindow.getBrowserTabs().length === 0) {
        sourceWindow.close()
      }
      return
    }

    const targetWindow = session.targetWindow
    if (targetWindow && !targetWindow.isDestroyed()) {
      targetWindow.showInactive()
    }
    cleanupPreviewSession(request.previewSessionId, undefined, 'commit')
    if (targetWindow && !targetWindow.isDestroyed()) onWindowAdopted(targetWindow)

    const sourceWindow = BrowserWindow.fromId(session.sourceWindowId)
    if (session.closeSourceWindow && sourceWindow && !sourceWindow.isDestroyed() &&
      sourceWindow.getBrowserTabs().length === 0) {
      sourceWindow.close()
    }
  })

  ipcMain.handle(TEAROUT_CONSUME_PENDING_CHANNEL, (event): PendingTearOutAdoption | null => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) {
      return null
    }

    // Reading is not adoption. Retain the receipt and failure watchers until
    // the target acknowledges, or a native-ownership-checked failure cancels it.
    const pending = pendingAdoptions.get(window.id) ?? null
    const session = pending && tearOutPreviewSessions.get(pending.previewSessionId)
    if (session) {
      session.adoptionClaimed = true
      session.startAdoptionAckTimeout?.()
    }
    return pending
  })

  ipcMain.on(TEAROUT_HAS_PENDING_CHANNEL, (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    event.returnValue = window
      ? pendingAdoptions.has(window.id)
      : false
  })
  mainPreviewPort = window => {
    const owns = (id: string) => {
      if (window.isDestroyed()) throw Error('The tear-out source window closed')
      const session = tearOutPreviewSessions.get(id)
      if (session && session.sourceWindowId !== window.id) throw Error('Invalid tear-out preview owner')
    }
    return {
      begin: request => {
        if (window.isDestroyed()) throw Error('The tear-out source window closed')
        return beginPreview(window, request)
      },
      update: request => { owns(request.previewSessionId); updatePreview(request) },
      cancel: request => { owns(request.previewSessionId); return cancelPreview(request) },
      commit: request => { owns(request.previewSessionId); return commitPreview(window, request) },
    }
  }
}
