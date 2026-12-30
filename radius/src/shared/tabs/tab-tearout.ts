export const TEAROUT_PREVIEW_BEGIN_CHANNEL = 'browser-shell:tearout:preview-begin'
export const TEAROUT_PREVIEW_BEGIN_LIFT_CHANNEL = 'browser-shell:tearout:preview-begin-lift'
export const TEAROUT_PREVIEW_RETURN_TO_DOCKED_CHANNEL = 'browser-shell:tearout:preview-return-to-docked'
export const TEAROUT_PREVIEW_UPDATE_CHANNEL = 'browser-shell:tearout:preview-update'
export const TEAROUT_PREVIEW_CANCEL_CHANNEL = 'browser-shell:tearout:preview-cancel'
export const TEAROUT_PREVIEW_COMMIT_CHANNEL = 'browser-shell:tearout:preview-commit'
export const TEAROUT_PREVIEW_GET_SPLIT_INTENT_CHANNEL = 'browser-shell:tearout:preview-get-split-intent'
export const TEAROUT_TARGET_ADOPTED_CHANNEL = 'browser-shell:tearout:target-adopted'
export const TEAROUT_TARGET_FAILED_CHANNEL = 'browser-shell:tearout:target-failed'
export const TEAROUT_CONSUME_PENDING_CHANNEL = 'browser-shell:tearout:consume-pending'
export const TEAROUT_HAS_PENDING_CHANNEL = 'browser-shell:tearout:has-pending'
export const TEAROUT_PENDING_AVAILABLE_EVENT = 'browser-shell:tearout:pending-available'

/**
 * Renderer → main: fire a one-shot trackpad haptic pulse via
 * `NSHapticFeedbackManager`. Used during in-strip reordering so each
 * neighbour-swap gets a soft `alignment` tick. Lift-out and re-dock
 * haptics are still owned by the main process inside their respective
 * IPC handlers — this channel is for the renderer-driven taps that
 * don't have a dedicated main-side handler.
 */
export const TEAROUT_PERFORM_HAPTIC_CHANNEL = 'browser-shell:tearout:perform-haptic'

export type TearOutHapticPattern = 'alignment' | 'levelChange' | 'generic'

/**
 * Renderer → main: every TabsBar publishes its tab-strip screen geometry
 * (tab-bar bounding rect + per-slot rects, in screen coords) on mount,
 * resize, tab-mutation, and window move/resize. Main caches the latest
 * payload per windowId and uses it during a tear-out drag to hit-test the
 * cursor against same-profile windows for cross-window drop targeting.
 */
export const TEAROUT_TARGET_BAR_LAYOUT_CHANNEL = 'browser-shell:tearout:target-bar-layout'

/**
 * Main → target window renderer: cursor entered this window's tab bar
 * during an active tear-out from another same-profile window. Target
 * renderer renders an insertion-gap phantom slot at `insertionIndex` and
 * holds it until update/leave/release.
 */
export const TEAROUT_TARGET_HOVER_ENTER_EVENT = 'browser-shell:tearout:target-hover-enter'
/** Main → target: insertion index changed within the same hover session. */
export const TEAROUT_TARGET_HOVER_UPDATE_EVENT = 'browser-shell:tearout:target-hover-update'
/** Main → target: cursor left this window's tab bar; clear insertion gap. */
export const TEAROUT_TARGET_HOVER_LEAVE_EVENT = 'browser-shell:tearout:target-hover-leave'
/**
 * Main → target: tear-out committed into this window. The target consumes
 * the pending adoption (already wired) AND splices the new tab into its
 * renderer-side order at `insertionIndex`. Distinct from
 * `TEAROUT_PENDING_AVAILABLE_EVENT` so the existing window-adoption
 * path stays append-only.
 */
export const TEAROUT_TARGET_COMMIT_EVENT = 'browser-shell:tearout:target-commit'

/**
 * Main → *source* renderer: the source-side gesture is currently hovering
 * another same-profile window's tab bar (or just stopped). The source's
 * pointerEnd handler uses this to override its in-source-Y-band check so
 * a release over a target window's bar always commits — without this, a
 * target window whose tab bar sits at the same screen Y as the source's
 * (a common alignment) would mis-classify the release as "back into my
 * own strip" and cancel the cross-window drop.
 */
export const TEAROUT_SOURCE_HOVER_STATE_EVENT = 'browser-shell:tearout:source-hover-state'

export interface ScreenPoint {
  x: number
  y: number
}

export interface ScreenRect extends ScreenPoint {
  width: number
  height: number
}

/**
 * Orientation of a tab strip. Horizontal strips reorder along X (main
 * axis = X) and tear out along Y; vertical sidebar strips reorder along
 * Y (main axis = Y) and tear out along X. Threaded through the
 * tear-out IPC chain so main can pick the right midpoint hit-test, the
 * native preview panel can pick the right docked-replica geometry, and
 * the receiving renderer can pick the right phantom slot rendering.
 */
export type TabsOrientation = 'horizontal' | 'vertical'

export interface TearOutTabSnapshot {
  active: boolean
  favicons: string[]
  tabId: number
  title: string
  url: string
  webContentsId: number
}

export interface TearOutChatTransfer {
  sourceTabId: number
  activeConversationId?: string
  profileId?: string
  projectPath?: string
  projectLabel?: string
  browsingSessionId?: string
  persistenceRootPath?: string
}

export interface TearOutGroupSnapshot {
  metadata?: unknown
  collapsed: boolean
  color?: string
  id: string
  name: string
  nativeGroupId?: number
  tabs: TearOutTabSnapshot[]
}

export type TearOutTabLayoutAxis = 'horizontal' | 'vertical'

export interface TearOutTabLayoutLeaf {
  kind: 'leaf'
  id: string
  tabId: number
  metadata?: unknown
}

export interface TearOutTabLayoutSplit {
  kind: 'split'
  id: string
  axis: TearOutTabLayoutAxis
  children: TearOutTabLayoutNode[]
  sizes?: number[]
  metadata?: unknown
}

export type TearOutTabLayoutNode = TearOutTabLayoutLeaf | TearOutTabLayoutSplit

export interface TearOutTabLayoutSlot {
  id: string
  root: TearOutTabLayoutNode
  metadata?: unknown
}

/**
 * Renderer-independent layout payload accepted by the Electron transfer API.
 * A split-block tear-out carries only the transferred source slot, preserving
 * its stable slot/cell/split ids, axes, sizes, metadata, and focused cell.
 */
export interface TearOutTabLayoutState {
  slots: TearOutTabLayoutSlot[]
  activeSlotId: string | null
  focusedCellId: string | null
}

export interface BeginTearOutPreviewRequest {
  /** Identity of the live AppKit drag, for an atomic native preview handoff. */
  nativeDragOperationId?: string
  /**
   * Optional native panel alpha override for sessions whose side effects
   * should start before native owns the visible drag affordance.
   */
  alphaOverride?: number
  /** Resolved app/profile accent color for native split-drop affordances. */
  accentColor?: string
  debugRunId?: string
  group?: TearOutGroupSnapshot
  pointer: ScreenPoint
  tab: TearOutTabSnapshot
  /** Optional rasterised SVG snapshot of the source tab DOM. Drives the native lift morph. */
  tabSnapshotDataUrl?: string
  tabRect: ScreenRect
  /**
   * Initial drag stage requested by the renderer. When beginning directly
   * in `reordering`, main can create the native docked replica at its
   * first follow position instead of briefly showing it at the source row.
   */
  initialPhase?: TearOutUpdatePhase
  /**
   * Orientation of the source tab strip. Defaults to `'horizontal'`
   * for backward compatibility with callers that haven't been updated.
   * Determines which axis the docked replica locks during reordering
   * and the visual shape of the lifted preview panel.
   */
  orientation?: TabsOrientation
}

export interface BeginTearOutPreviewResponse {
  previewSessionId: string
  /** A retired native gesture is normal cancellation, not an IPC error. */
  cancelled?: true
  /** Immutable native drag payload: one pane or the complete sidebar row. */
  sourceTabIds?: number[]
}

export type TearOutUpdatePhase = 'reordering' | 'lifting'

export interface UpdateTearOutPreviewRequest {
  /**
   * Optional native panel alpha override. Used when another visual owner
   * (React ghost / target phantom slot) should remain visible while native
   * continues receiving drag phase updates.
   */
  alphaOverride?: number
  previewSessionId: string
  pointer: ScreenPoint
  /**
   * Drag stage. Defaults to `'lifting'` for backward compatibility. When
   * `'reordering'`, main keeps the panel at the docked tab size (with flare),
   * Y locked to the source tab strip, X following the pointer with the
   * pointer-vs-tab offset captured at session begin. The torn-out target
   * window is NOT moved during reordering.
   */
  phase?: TearOutUpdatePhase
  /**
   * Live position of the dragged tab's slot in the source tab strip. Sent
   * during the reordering phase so the cancel snapback target tracks the
   * tab's current layout slot (after any mid-drag reorders), not the
   * drag-start position. Without this the panel visibly animates back to
   * the original slot on release even though the tab has been reordered.
   */
  tabRect?: ScreenRect
  /** Fresh raster of the source tab DOM when styling changes mid-drag. */
  tabSnapshotDataUrl?: string
}

export interface BeginTearOutPreviewLiftRequest {
  previewSessionId: string
}

export interface ReturnTearOutToDockedReplicaRequest {
  /**
   * Optional native panel alpha override for the returned docked replica.
   * React-owned in-strip drags keep this at 0 so native side effects continue
   * without drawing a second tab.
   */
  alphaOverride?: number
  previewSessionId: string
  /**
   * Pointer position to re-dock the panel under. Main computes the docked
   * target frame from the session's stored `tabRect` +
   * `dockedReplicaPointerOffsetX`, so the cursor stays "grabbing" the same
   * point on the tab regardless of where the lift carried it.
   */
  pointer: ScreenPoint
}

export interface CancelTearOutPreviewRequest {
  /**
   * `cancel` plays the normal snapback animation into the source tab.
   * `discard` tears down the native preview immediately; use it when the
   * renderer is about to mutate the source tab layout into a different shape
   * (for example, dropping onto split-tab cards).
   */
  mode?: 'cancel' | 'discard'
  previewSessionId: string
}

export interface GetTearOutSplitIntentRequest {
  previewSessionId: string
}

export interface CommitTearOutPreviewRequest {
  targetSpaceId?: string
  chatTransfer?: TearOutChatTransfer
  closeSourceWindow: boolean
  group?: TearOutGroupSnapshot
  /** Exact source-slot layout when the transfer contains a split block. */
  layout?: TearOutTabLayoutState
  previewSessionId: string
  /** Native tab-model revision observed by the source before detachment. */
  sourceRevision?: number
  /** Single-tab handoff snapshot. Target resolves `webContentsId` to adopt the live handle. */
  tab?: TearOutTabSnapshot
  /**
   * Whole-block handoff for split rows: every leaf of the torn-out slot in
   * strip order. When present (length > 1) the target adopts all of them and
   * re-splits; `tab` still carries the grabbed leaf for the preview panel
   * and for targets that predate this field.
   */
  tabs?: TearOutTabSnapshot[]
  transferToken: string
}

export interface TargetTearOutAdoptedRequest {
  previewSessionId: string
  transferToken: string
}

export interface PendingTearOutAdoption {
  /** Main already committed native ownership. Adapters only bind presentation. */
  nativeCommit?: { tabIds: number[]; revision: number; sourceRevision: number }
  chatTransfer?: TearOutChatTransfer
  group?: TearOutGroupSnapshot
  /** Exact source-slot layout when the transfer contains a split block. */
  layout?: TearOutTabLayoutState
  previewSessionId: string
  /** Native tab-model revision observed by the source before detachment. */
  sourceRevision?: number
  /** Present for single-tab adoptions; omitted when a group snapshot is replayed. */
  tab?: TearOutTabSnapshot
  /** Whole-block adoption for torn-out split rows (see CommitTearOutPreviewRequest.tabs). */
  tabs?: TearOutTabSnapshot[]
  transferToken: string
  /**
   * Browser-minted, destination-bound Electron transfer token authorizing
   * renderer-driven `transferTabsIntoCurrentWindow` when main did not already
   * commit native ownership via `BrowserWindow.transferBrowserTabs`.
   */
  nativeTransferToken?: string
  /**
   * Renderer-side insertion index for the adopted tab. Set when the tab
   * tear-out commits into an existing same-profile target window via
   * cross-window drop. Undefined for the legacy "create new window" path
   * where the new tab is the only tab in the window.
   */
  insertionIndex?: number
}

/**
 * Per-slot rect in *screen* coords for a single tab in a window's strip.
 * `tabId` is the contentview-internal tabId so main can correlate slots
 * with the renderer's reordered tab list when computing insertion index.
 */
export interface TearOutTargetTabSlot {
  tabId: number
  rect: ScreenRect
  /**
   * All tab ids the visual slot (entry) represents, in strip order. Split
   * rows publish one slot for the whole block, so slot indexes are
   * entry-aligned; consumers converting an entry insertion index into a
   * tab-strip index sum these lengths. Absent for plain single-tab slots
   * published by older strips (treat as `[tabId]`).
   */
  tabIds?: number[]
}

export interface TearOutTargetBarLayoutRequest {
  /**
   * Bounding rect of the entire tab strip in screen coords. Used for the
   * coarse hit-test (cursor inside tab bar?). Width/height already account
   * for window scaling and DPI.
   */
  tabBarRect: ScreenRect
  /**
   * Per-tab slot rects in main-axis order (left-to-right for horizontal
   * strips, top-to-bottom for vertical strips), screen coords. Used to
   * compute the insertion index by midpoint comparison. Empty array means
   * the strip has no tabs (insertion index 0).
   */
  slots: TearOutTargetTabSlot[]
  /**
   * Orientation of this window's tab strip. Defaults to `'horizontal'`
   * for backward compatibility. Main uses this to pick the right
   * midpoint axis when computing the insertion index during a
   * cross-window hover (X for horizontal, Y for vertical).
   */
  orientation?: TabsOrientation
}

/** Compact tab snapshot forwarded to the target so it can render the
 * phantom slot's flare/title hint matching what's about to be adopted. */
export interface TearOutTargetTabSnapshot {
  active: boolean
  favicon?: string
  tabId: number
  title: string
  url: string
}

export interface TearOutTargetHoverEnterEvent {
  previewSessionId: string
  group?: TearOutGroupSnapshot
  insertionIndex: number
  /**
   * Size to reserve for the phantom insertion-gap slot along the
   * strip's main axis: width in horizontal strips, height in vertical
   * strips. Computed from the target window's existing tab geometry
   * so the gap visually matches a real tab. Renderer can ignore and
   * use its own slot size if it prefers; the field exists so
   * main → renderer geometry is self-contained.
   */
  slotSizePx: number
  /**
   * Source-pointer screen coords. Used by the target renderer to slide
   * the phantom ghost's inner content under the cursor (via direct DOM
   * transform; no React re-render) so the visible drop preview tracks
   * the cursor smoothly between insertion-index midpoint crossings —
   * matching how the source's native panel slides during in-strip
   * reorder in a single window. Horizontal strips read `cursorScreenX`,
   * vertical strips read `cursorScreenY`.
   */
  cursorScreenX: number
  cursorScreenY: number
  /**
   * Target window's strip orientation. Tells the receiving renderer
   * which axis to use when laying out the phantom slot and animating
   * the ghost (X / width for horizontal, Y / height for vertical).
   * Defaults to `'horizontal'` if absent.
   */
  orientation?: TabsOrientation
  tab: TearOutTargetTabSnapshot
}

export interface TearOutTargetHoverUpdateEvent {
  previewSessionId: string
  insertionIndex: number
  slotSizePx: number
  cursorScreenX: number
  cursorScreenY: number
  orientation?: TabsOrientation
}

export interface TearOutTargetHoverLeaveEvent {
  previewSessionId: string
}

/**
 * Main → target window: the tear-out has committed into this window. The
 * pending adoption (transferToken) is already set via the existing
 * pendingAdoptions map; this event carries the insertion index so the
 * target's renderer can splice the new tabId into its renderer-side order
 * at the right slot rather than appending.
 */
export interface TearOutTargetCommitEvent {
  group?: TearOutGroupSnapshot
  previewSessionId: string
  insertionIndex: number
}

/** Main → AppKit target-sidebar presentation command. */
export type NativeTearOutTargetPresentationEvent =
  | ({ action: 'enter' } & TearOutTargetHoverEnterEvent)
  | ({ action: 'update' } & TearOutTargetHoverUpdateEvent)
  | ({ action: 'leave' } & TearOutTargetHoverLeaveEvent)
  | ({ action: 'commit' } & TearOutTargetCommitEvent)

/**
 * Main → source renderer: the source's drag is (or is no longer) hovering
 * a same-profile target window's tab bar. Source uses `active` to decide
 * whether to commit on pointer-up regardless of where the cursor lands
 * relative to its own tab band.
 */
export interface TearOutSourceHoverStateEvent {
  previewSessionId: string
  active: boolean
}
