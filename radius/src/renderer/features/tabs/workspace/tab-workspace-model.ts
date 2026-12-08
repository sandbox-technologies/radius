import type {
  ReorderTabGroupOptions,
  TabGroup,
  TabGroupMembershipTarget,
} from '../groups/tab-groups'
import {
  addTabToGroup as addTabToGroupModel,
  buildTabGroupsFromNativeSnapshots,
  createGroupWithTab as createGroupWithTabModel,
  createTabGroupId,
  defaultTabGroupName,
  deleteTabGroup as deleteTabGroupModel,
  emptyProjectFolderOrderIndexForClosingLastTab,
  isProjectFolderTabGroup,
  moveTabGroupMembershipBlock,
  reorderPinnedTabGroupOrder,
  mergeNativeAndProductTabGroups,
  nativeIdFromTabGroupId,
  nativeMetadataForGroup,
  nativeTabGroupTitleProperties,
  orderPinnedTabGroupsBySection,
  orderTabIdsWithPinnedGroups,
  preserveEmptyProjectFolderOrderAfterRemovingTabs,
  preserveTabGroupRecordOrder,
  pruneTabGroups,
  pruneTabGroupsAfterRemovingTabs,
  renameTabGroup as renameTabGroupModel,
  setTabGroupPinned as setTabGroupPinnedModel,
  radiusGroupIdFromNativeGroupMetadata,
  ungroupTab as ungroupTabModel,
} from '../groups/tab-groups'
import type { TabSlotsState } from '../lib/tab-slots'
import { pinnedDropLeafIndex } from '../lib/sidebar-pinned-drop-placement'
import {
  EMPTY_TAB_SLOTS,
  cloneTabSlotsState,
  closeTabsPreservingActiveSlotIdentity,
  expandTabIdsToContainingSplitSlots,
  findLeaf,
  findSlotContainingCell,
  findSlotContainingTab,
  orderTabSlotsByTabIds,
  setActiveCell,
  setActiveTab,
  tabSlotsFromTabIds,
  tabToActivateAfterClosingTabSlot,
  visibleTabIds,
} from '../lib/tab-slots'
import {
  logProjectGroupOrderDebug,
  projectGroupOrderTraceIdFromCause,
  summarizeProjectGroupNativeSnapshot,
  summarizeProjectGroupOrder,
} from '../lib/project-group-order-debug-log'
import { isNativeTabRevisionConflict } from './native-tab-transaction-errors'
import { enqueueWindowProjection } from '@renderer/browser-runtime/window-projection-queue'

// TabWorkspaceModel — renderer structural authority.
//
// Spec: specs/tab-workspace-model-spec.md. One composed, revisioned snapshot
// per accepted native commit (or workspace-only change). Chromium-owned state
// (order, active, per-tab states) passes through untouched from the folded
// native commit; workspace-owned containers (groups/projects, split geometry,
// section policy) are joined in. Consumers fence on `workspaceRevision`
// alone. This module holds no repair logic by design: a fold is accepted or
// dropped by revision, never patched.
//
// Two-phase publication: folds synchronously update the PENDING snapshot, then
// `publishCoherent()` promotes the complete operation to the PUBLISHED snapshot
// that React renders. Normal operations schedule one microtask-coalesced
// publish. Compact native bursts may explicitly defer that promotion until the
// next display frame so every native revision is accepted immediately without
// forcing React to render intermediate states that cannot be displayed. The
// runtime layout effect may eagerly flush a non-deferred pending snapshot
// before paint. React consumes the published snapshot directly; imperative
// refs are command cursors, not containers.

export type WorkspaceNativeCommit = {
  revision: number
  layoutRevision: number
  ids: readonly number[]
  /** Pass-through per-tab states from the native snapshot, keyed by tab id. */
  statesById?: ReadonlyMap<number, unknown>
  /** null = unknown (not "no active tab"): the previous active is retained while it is still live. */
  activeTabId: number | null
  cause?: unknown
}

export type WorkspaceContainers = {
  groups?: readonly TabGroup[]
  splits?: TabSlotsState
}

export type WorkspaceFoldOptions = {
  publication?: 'microtask' | 'manual'
}

export type WorkspaceSnapshot = {
  workspaceRevision: number
  nativeRevision: number
  nativeLayoutRevision: number
  orderedTabIds: readonly number[]
  /**
   * Display projection: the section-policy order the user sees (pinned tabs,
   * then pinned groups Projects-first, then the remaining strip order). Raw
   * `orderedTabIds` is native strip truth; the strip is continuously
   * reconciled TOWARD this policy, so the two can transiently differ after a
   * raw group move. A future render flip consumes this, never `orderedTabIds`.
   */
  displayTabIds: readonly number[]
  statesById: ReadonlyMap<number, unknown>
  activeTabId: number | null
  groups: readonly TabGroup[]
  /** Projects-above-Tabs projection of `groups` (section policy applied). */
  sections: readonly TabGroup[]
  splits: TabSlotsState
  cause: unknown
}

const EMPTY_STATES: ReadonlyMap<number, unknown> = new Map()

export const EMPTY_WORKSPACE_SNAPSHOT: WorkspaceSnapshot = {
  workspaceRevision: 0,
  nativeRevision: 0,
  nativeLayoutRevision: 0,
  orderedTabIds: [],
  displayTabIds: [],
  statesById: EMPTY_STATES,
  activeTabId: null,
  groups: [],
  sections: [],
  splits: EMPTY_TAB_SLOTS,
  cause: null,
}

export type WorkspaceModelListener = (snapshot: WorkspaceSnapshot) => void

export type WorkspaceBeforeClose = (
  tabId: number,
  context: {
    orderedTabIds: readonly number[]
    tabIndex: number
    phase: 'initial' | 'beforeunload-retry'
  },
) => { restoreToken?: string } | void

export type WorkspaceCreateActiveTabOptions = Pick<
  BrowserShellElectronWebContentsCreateActiveTabOptions,
  | 'cause'
  | 'deferredLoadDelayMs'
  | 'deferredLoadOnlyIfHighlighted'
  | 'deferredLoadUrl'
  | 'expectedRevision'
  | 'group'
  | 'initialObservedState'
  | 'metadata'
  | 'muted'
  | 'opener'
  | 'pinned'
  | 'placement'
> & {
  workspaceGroup?: TabGroup
  workspaceGroupId?: string
}

export type WorkspacePromoteActiveTabOptions = {
  cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
  placement?: BrowserShellElectronWebContentsPlacement
}

/**
 * The model's only doorway to native state (spec §2: outputs are fork
 * semantic commands). `applyTransaction` must fold its committed reply
 * through the standard acceptance pipeline; the runtime binds
 * `applyNativeTabTransactionAndSync`, which does.
 */
export type WorkspaceNativeCapabilities = {
  applyTransaction: (
    transaction: BrowserShellElectronWebContentsTabTransaction,
  ) => BrowserShellElectronWebContentsTabTransactionResult
  /**
   * Async variant used by model-owned gesture commits. Unlike the synchronous
   * capability, the caller folds the final native result together with its
   * derived groups/splits so subscribers never observe an intermediate tuple.
   */
  applyTransactionAsync: (
    transaction: BrowserShellElectronWebContentsTabTransaction,
  ) => Promise<BrowserShellElectronWebContentsTabTransactionResult>
  /**
   * One fresh native snapshot read. Gesture commits fence on the live
   * revision, which can legitimately lead the model's accepted tuple (e.g.
   * right after saved-group metadata transactions).
   */
  readNativeSnapshot: () => BrowserShellElectronWebContentsCurrentWindowSnapshot
  resolveLiveNativeGroupId: (group: TabGroup | string) => number | null
  /** Deletes a live native group; false when the native side declines. */
  deleteNativeGroup: (nativeGroupId: number) => boolean
  closeActiveTab?: (options: {
    activeTabId: number
    nextActiveTabId: number | null
    cause: BrowserShellElectronWebContentsCurrentWindowOperationCause
    beforeClose?: WorkspaceBeforeClose
    expectedLayoutRevision?: number
    expectedRevision?: number
  }) => Promise<BrowserShellElectronWebContentsCloseTabsResult>
  closeTabs?: (options: {
    tabIds: readonly number[]
    nextActiveTabId: number | null
    cause: BrowserShellElectronWebContentsCurrentWindowOperationCause
    expectedLayoutRevision?: number
    expectedRevision?: number
  }) => Promise<BrowserShellElectronWebContentsCloseTabsResult>
  createActiveTab?: (
    url: string,
    options: Omit<WorkspaceCreateActiveTabOptions, 'workspaceGroupId'>,
  ) => Promise<WorkspaceNativeCreateResult>
  createGroupedTab?: (
    options: BrowserShellElectronWebContentsCreateGroupedTabOptions,
  ) => WorkspaceNativeGroupedCreateResult
  promoteActiveTab?: (
    tabId: number,
    options: Required<Pick<WorkspacePromoteActiveTabOptions, 'cause'>> &
      Pick<WorkspacePromoteActiveTabOptions, 'placement'>,
  ) => WorkspaceNativeCreateResult
  activateTab?: (
    tabId: number,
    cause: BrowserShellElectronWebContentsCurrentWindowOperationCause,
    expectedRevision?: number,
  ) => BrowserShellElectronWebContentsActivateTabResult
  activateAdjacentTabSlot?: (
    direction: 'previous' | 'next',
  ) => BrowserShellElectronWebContentsActivateAdjacentTabSlotResult
  activateTabSlot?: (
    target: number | 'last',
  ) => BrowserShellElectronWebContentsActivateTabSlotResult
  splitWithNewTab?: (
    anchorTabId: number,
    url: string,
    options: {
      direction: BrowserShellElectronWebContentsTabSplitDirection
      activeTab: 'anchor' | 'created'
      expectedRevision?: number
      metadata?: unknown
      size?: number
    },
  ) => WorkspaceNativeSplitCreateResult
}

export type WorkspaceNativeCreateResult = {
  tabId: number
  groupId?: number
  activeTabId?: number | null
  acceptedRevision: number
  acceptedLayoutRevision: number
  snapshot?: BrowserShellElectronWebContentsCurrentWindowSnapshot
  snapshotDeferred?: boolean
  ids?: readonly number[]
  index?: number
  state?: unknown
  timing?: BrowserShellElectronWebContentsCreateActiveTabResult['timing']
}

export type WorkspaceNativeGroupedCreateResult = WorkspaceNativeCreateResult & {
  groupId: number
  activeTabId: number | null
  index: number
}

export type WorkspaceNewTabGroupDestination = {
  group: BrowserShellElectronWebContentsTabGroupOptions
  workspaceGroup: TabGroup
  workspaceGroupId: string
}

export type WorkspaceCloseOutcome = {
  closeResult: BrowserShellElectronWebContentsCloseTabsResult
  closedTabIds: readonly number[]
  orderedTabIdsBeforeClose: readonly number[]
  plannedSuccessorTabId: number | null
  lastTabDisposition: WorkspaceLastTabDisposition
  snapshot: WorkspaceSnapshot
}

export type WorkspaceLastTabDisposition = 'none' | 'replace' | 'close-window'

export type WorkspaceCreateOutcome = {
  nativeResult: WorkspaceNativeCreateResult
  snapshot: WorkspaceSnapshot
  tabId: number
}

export type WorkspaceActivationOutcome = {
  nativeResult: BrowserShellElectronWebContentsActivateTabResult
  snapshot: WorkspaceSnapshot
}

export type WorkspaceAdjacentActivationOutcome = {
  nativeResult: BrowserShellElectronWebContentsActivateAdjacentTabSlotResult
  snapshot: WorkspaceSnapshot
}

export type WorkspaceTabSlotActivationOutcome = {
  nativeResult: BrowserShellElectronWebContentsActivateTabSlotResult
  snapshot: WorkspaceSnapshot
}

export type WorkspaceNativeSplitCreateResult = {
  tabId: number
  acceptedRevision: number
  acceptedLayoutRevision: number
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
}

export type WorkspaceSplitOutcome = {
  nativeResult: BrowserShellElectronWebContentsTabTransactionResult
  snapshot: WorkspaceSnapshot
}

export type WorkspaceSplitCreateOutcome = {
  nativeResult: WorkspaceNativeSplitCreateResult
  snapshot: WorkspaceSnapshot
  tabId: number
}

export type WorkspaceMoveSplitTabOptions = {
  cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
  expectedRevision?: number
}

export type WorkspaceSetSplitSizesOptions = {
  anchorTabId?: number | null
  expectedRevision?: number
}

export type WorkspaceProjectAttachmentOutcome = {
  groupId: string
  nativeResult: BrowserShellElectronWebContentsTabTransactionResult
  snapshot: WorkspaceSnapshot
}

export type WorkspaceGroupRenameOutcome = {
  groupId: string
  nativeResult: BrowserShellElectronWebContentsTabTransactionResult
  snapshot: WorkspaceSnapshot
}

export type WorkspaceTabPinnedOptions = {
  anchorPosition?: 'after' | 'before'
  anchorTabId?: number | null
  expectedRevision?: number
  index?: number | null
  order?: readonly number[]
  preserveOrder?: boolean
}

export type WorkspaceTabPinnedOutcome = {
  changed: boolean
  nativeResult: BrowserShellElectronWebContentsTabTransactionResult | null
  snapshot: WorkspaceSnapshot
}

function statesByIdAfterActivation(
  statesById: ReadonlyMap<number, unknown>,
  activeTabId: number,
): ReadonlyMap<number, unknown> {
  let changed = false
  const next = new Map<number, unknown>()
  for (const [tabId, state] of statesById) {
    if (!state || typeof state !== 'object') {
      next.set(tabId, state)
      continue
    }
    const record = state as Record<string, unknown>
    const highlighted = tabId === activeTabId
    const needsAttention = highlighted ? false : record.needsAttention
    if (record.highlighted === highlighted && record.needsAttention === needsAttention) {
      next.set(tabId, state)
      continue
    }
    changed = true
    next.set(tabId, {
      ...record,
      highlighted,
      ...(highlighted ? { needsAttention: false } : {}),
    })
  }
  return changed ? next : statesById
}

function splitsAfterActivation(
  splits: TabSlotsState,
  activeTabId: number,
  focusedCellId?: string | null,
): TabSlotsState {
  if (focusedCellId) {
    const slot = findSlotContainingCell(splits, focusedCellId)
    const leaf = slot ? findLeaf(slot.root, focusedCellId) : null
    if (leaf?.tabId === activeTabId) return setActiveCell(splits, focusedCellId)
  }
  return setActiveTab(splits, activeTabId)
}

function pinnedTabIdsFrom(snapshot: WorkspaceSnapshot): number[] {
  return snapshot.orderedTabIds.filter((tabId) => {
    const state = snapshot.statesById.get(tabId) as { pinned?: boolean } | undefined
    return state?.pinned === true
  })
}

function composeDisplayTabIds(snapshot: WorkspaceSnapshot): readonly number[] {
  return orderTabIdsWithPinnedGroups(
    snapshot.orderedTabIds,
    pinnedTabIdsFrom(snapshot),
    snapshot.groups,
  )
}

// On an authoritative TabStripModel a native group exists iff it has a live
// member, so the per-tab states are the live-group source of truth.
function liveNativeGroupIdsFrom(snapshot: WorkspaceSnapshot): Set<number> {
  const liveIds = new Set<number>()
  for (const tabId of snapshot.orderedTabIds) {
    const state = snapshot.statesById.get(tabId) as { groupId?: number } | undefined
    if (typeof state?.groupId === 'number' && state.groupId > 0) {
      liveIds.add(state.groupId)
    }
  }
  return liveIds
}

function resolveNativeGroupIdFromRecord(group: TabGroup): number | null {
  if (typeof group.nativeGroupId === 'number') return group.nativeGroupId
  if (isProjectFolderTabGroup(group)) return null
  return nativeIdFromTabGroupId(group.id)
}

/**
 * The section-policy strip index the group's block should occupy — the same
 * projection as `displayTabIds`, evaluated against the model's last accepted
 * native tuple instead of a synchronous native read.
 */
function placementIndexForGroup(
  snapshot: WorkspaceSnapshot,
  group: TabGroup,
  groups: readonly TabGroup[],
): number | undefined {
  if (group.tabIds.length === 0) return undefined
  const projected = { ...group, tabIds: [...group.tabIds] }
  if (projected.tabIds.length > 0) delete projected.emptyGroupOrderIndex
  const projectedGroups = orderPinnedTabGroupsBySection(
    groups.some((candidate) => candidate.id === group.id)
      ? groups.map((candidate) => (candidate.id === group.id ? projected : candidate))
      : [...groups, projected],
  )
  const desiredOrder = orderTabIdsWithPinnedGroups(
    snapshot.orderedTabIds,
    pinnedTabIdsFrom(snapshot),
    projectedGroups,
  )
  const tabIdSet = new Set(group.tabIds)
  const desiredIndex = desiredOrder.findIndex((tabId) => tabIdSet.has(tabId))
  return desiredIndex >= 0 ? desiredIndex : undefined
}

function moveTabIdBlockInOrder(
  orderedTabIds: readonly number[],
  blockTabIds: readonly number[],
  toIndex: number,
): number[] {
  const blockSet = new Set(blockTabIds)
  const liveBlockTabIds = orderedTabIds.filter((tabId) => blockSet.has(tabId))
  if (liveBlockTabIds.length === 0) return [...orderedTabIds]
  const remainingTabIds = orderedTabIds.filter((tabId) => !blockSet.has(tabId))
  const targetIndex = Math.max(0, Math.min(remainingTabIds.length, Math.floor(toIndex)))
  return [
    ...remainingTabIds.slice(0, targetIndex),
    ...liveBlockTabIds,
    ...remainingTabIds.slice(targetIndex),
  ]
}

function insertTabIdAtNativeIndex(
  orderedTabIds: readonly number[],
  tabId: number,
  index: number,
): number[] {
  const next = orderedTabIds.filter((candidate) => candidate !== tabId)
  next.splice(Math.max(0, Math.min(next.length, Math.floor(index))), 0, tabId)
  return next
}

function nativeGroupIndexFromTransaction(
  result: BrowserShellElectronWebContentsTabTransactionResult,
  nativeGroupId: number,
  fallback: number,
): number {
  const index = result.snapshot.groups.find((entry) =>
    entry.id === nativeGroupId || entry.groupId === nativeGroupId)?.index
  return typeof index === 'number' && Number.isFinite(index) ? index : fallback
}

function groupRecordWithMemberTabIds(group: TabGroup, tabIds: readonly number[]): TabGroup {
  const next = { ...group, tabIds: [...tabIds] }
  if (next.tabIds.length > 0) delete next.emptyGroupOrderIndex
  return next
}

function pinnedGroupMetadataUpdateOperations(
  groups: readonly TabGroup[],
  liveNativeGroupIds: ReadonlySet<number>,
  excludedGroupIds: ReadonlySet<string> = new Set(),
): Array<Record<string, unknown>> {
  const canonicalGroups = orderPinnedTabGroupsBySection(groups)
  return canonicalGroups.flatMap((group) => {
    if (
      group.pinned !== true ||
      group.tabIds.length === 0 ||
      excludedGroupIds.has(group.id)
    ) {
      return []
    }
    const nativeGroupId = resolveNativeGroupIdFromRecord(group)
    if (nativeGroupId === null || !liveNativeGroupIds.has(nativeGroupId)) return []
    return [{
      type: 'updateTabGroup' as const,
      groupId: nativeGroupId,
      properties: {
        metadata: nativeMetadataForGroup(group, canonicalGroups),
      },
    }]
  })
}

function nativeGroupBlockPlacementForNewGroup(
  workspace: WorkspaceSnapshot,
  groups: readonly TabGroup[],
  targetGroupId: string,
  resolveLiveNativeGroupId: (group: TabGroup | string) => number | null,
): BrowserShellElectronWebContentsTabGroupBlockPlacement {
  const target = groups.find((group) => group.id === targetGroupId)
  if (!target) return { index: workspace.orderedTabIds.length }
  const peers = target.pinned === true
    ? orderPinnedTabGroupsBySection(groups).filter((group) => group.pinned === true)
    : groups.filter((group) => group.pinned !== true)
  const targetIndex = peers.findIndex((group) => group.id === targetGroupId)
  const nativeGroupIdFor = (group: TabGroup): number | null => (
    resolveLiveNativeGroupId(group) ?? resolveNativeGroupIdFromRecord(group)
  )

  for (let index = targetIndex - 1; index >= 0; index -= 1) {
    const nativeGroupId = nativeGroupIdFor(peers[index])
    if (nativeGroupId !== null && nativeGroupId > 0) return { afterGroup: nativeGroupId }
  }
  for (let index = targetIndex + 1; index < peers.length; index += 1) {
    const nativeGroupId = nativeGroupIdFor(peers[index])
    if (nativeGroupId !== null && nativeGroupId > 0) return { beforeGroup: nativeGroupId }
  }

  return target.pinned === true
    ? { index: pinnedTabIdsFrom(workspace).length }
    : { index: workspace.orderedTabIds.length }
}

type SlotMoveCommit = {
  committedResult: BrowserShellElectronWebContentsTabTransactionResult
  committedSnapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
  nextOrder: readonly number[]
  liveTabIds: readonly number[]
  uniqueTabIds: readonly number[]
  nativeJoinMemberTabIds: readonly number[] | null
  committedTargetNativeGroupId: number | null
}

export type SlotMoveOutcome = SlotMoveCommit & {
  groups: readonly TabGroup[]
  snapshot: WorkspaceSnapshot
}

/**
 * Pure group projection for a committed sidebar slot move. Runs inside the
 * caller's functional state updater (post-reconcile `prev`), so it must stay
 * side-effect free: optimistic membership move, read-your-writes member fold
 * for the JOIN target (the fence marks the JOIN's own echo stale, so no
 * reconcile re-derives membership from native afterwards), native-id
 * binding, and empty-project slot preservation.
 */
export function composeGroupsAfterSlotMove(
  prev: readonly TabGroup[],
  targetGroup: TabGroupMembershipTarget,
  outcome: SlotMoveCommit,
): TabGroup[] {
  const optimistic = pruneTabGroups(
    moveTabGroupMembershipBlock(prev, outcome.uniqueTabIds, targetGroup),
    outcome.nextOrder,
  )
  let next = outcome.nativeJoinMemberTabIds && targetGroup
    ? optimistic.map((group) => group.id === targetGroup.groupId
        ? groupRecordWithMemberTabIds(group, outcome.nativeJoinMemberTabIds ?? [])
        : group)
    : optimistic
  if (targetGroup && outcome.committedTargetNativeGroupId !== null) {
    const boundNativeId = outcome.committedTargetNativeGroupId
    next = next.map((group) => group.id === targetGroup.groupId
      ? { ...group, nativeGroupId: boundNativeId }
      : group)
  }
  return preserveEmptyProjectFolderOrderAfterRemovingTabs(
    prev,
    next,
    outcome.liveTabIds,
    outcome.uniqueTabIds,
  )
}

function tabIdsForNativeGroupInSnapshot(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  nativeGroupId: number,
  fallbackTabIds: readonly number[],
): number[] {
  const tabIds = snapshot.states
    .filter((state) => state.groupId === nativeGroupId)
    .map((state) => state.id)
  if (tabIds.length > 0) return tabIds
  const snapshotIds = new Set(snapshot.ids)
  return fallbackTabIds.filter((tabId) => snapshotIds.has(tabId))
}

/**
 * Adopt-by-identity: the live native group already carrying this record's
 * durable identity (metadata `radius.group.id`). A record whose runtime binding
 * went stale must JOIN that group rather than lazily materialize a duplicate
 * native group for the same workspace identity — duplicate-identity groups
 * merge in downstream projections and in the fork's persistent-tab
 * reconciler, swallowing every member of both.
 */
export function nativeGroupIdForRecordIdentity(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  recordId: string,
): number | null {
  for (const group of snapshot.groups ?? []) {
    const nativeGroupId = Number(group.groupId ?? group.id)
    if (!Number.isInteger(nativeGroupId) || nativeGroupId <= 0) continue
    if (radiusGroupIdFromNativeGroupMetadata(group.metadata) === recordId) return nativeGroupId
  }
  return null
}

function projectGroupsFromCommittedSnapshot(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  productGroups: readonly TabGroup[],
): TabGroup[] {
  const nativeSnapshots = snapshot.states.map((state) => ({
    tabId: state.id,
    groupId: typeof state.groupId === 'number' ? state.groupId : -1,
  }))
  const nativeGroups = snapshot.groups.length > 0
    ? buildTabGroupsFromNativeSnapshots(nativeSnapshots, snapshot.groups, productGroups)
    : pruneTabGroups([...productGroups], snapshot.ids)
  return mergeNativeAndProductTabGroups(productGroups, nativeGroups, snapshot.ids)
}

function activeTabIdFromCloseSnapshot(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot | undefined,
): number | null {
  if (!snapshot) return null
  if (typeof snapshot.activeTabId === 'number' && snapshot.ids.includes(snapshot.activeTabId)) {
    return snapshot.activeTabId
  }
  return snapshot.states.find((state) => state.highlighted === true)?.id ?? null
}

function statesByIdAfterClose(
  previous: ReadonlyMap<number, unknown>,
  closeResult: BrowserShellElectronWebContentsCloseTabsResult,
  activeTabId: number | null,
): ReadonlyMap<number, unknown> {
  if (closeResult.snapshot) {
    return new Map(closeResult.snapshot.states.map((state) => [state.id, state]))
  }
  const closed = new Set(closeResult.closedTabIds)
  return new Map(
    [...previous]
      .filter(([tabId]) => !closed.has(tabId))
      .map(([tabId, state]) => {
        if (!state || typeof state !== 'object' || Array.isArray(state)) return [tabId, state]
        return [tabId, {
          ...(state as Record<string, unknown>),
          highlighted: activeTabId === tabId,
        }]
      }),
  )
}

function groupsWithDrainingProjectOrder(
  groups: readonly TabGroup[],
  orderedTabIds: readonly number[],
  closingTabIds: readonly number[],
  pinnedTabIds: readonly number[],
): readonly TabGroup[] {
  const projected = pruneTabGroupsAfterRemovingTabs(groups, orderedTabIds, closingTabIds)
  const projectedById = new Map(projected.map((group) => [group.id, group]))
  let changed = false
  const draining = groups.map((group) => {
    const after = projectedById.get(group.id)
    if (
      !after ||
      !isProjectFolderTabGroup(group) ||
      group.tabIds.length === 0 ||
      after.tabIds.length !== 0 ||
      typeof after.emptyGroupOrderIndex !== 'number' ||
      after.emptyGroupOrderIndex === group.emptyGroupOrderIndex
    ) {
      return group
    }
    const representativeTabId = group.tabIds.find((tabId) => closingTabIds.includes(tabId))
    const emptyGroupOrderIndex = representativeTabId === undefined
      ? after.emptyGroupOrderIndex
      : emptyProjectFolderOrderIndexForClosingLastTab(
          orderedTabIds,
          representativeTabId,
          groups,
          pinnedTabIds,
        )
    changed = true
    return { ...group, emptyGroupOrderIndex }
  })
  return changed ? draining : groups
}

function successorAfterClosingTabs(
  snapshot: WorkspaceSnapshot,
  closingTabIds: ReadonlySet<number>,
): number | null {
  const activeTabId = snapshot.activeTabId
  if (activeTabId !== null && !closingTabIds.has(activeTabId)) return activeTabId
  if (activeTabId === null) return null

  // A split is the current browsing context. Keep its surviving panes ahead
  // of an opener elsewhere in the strip, including when a batch closes the
  // adjacent pane too. This is a request to the native close transaction;
  // finishCloseAttempt still folds native's accepted selection unchanged.
  const slot = findSlotContainingTab(snapshot.splits, activeTabId)
  if (slot) {
    const paneIds = visibleTabIds(slot.root)
    const paneIndex = paneIds.indexOf(activeTabId)
    const sibling = [
      ...paneIds.slice(paneIndex + 1),
      ...paneIds.slice(0, paneIndex).reverse(),
    ].find((id) => snapshot.orderedTabIds.includes(id) && !closingTabIds.has(id))
    if (sibling !== undefined) return sibling
  }

  const state = snapshot.statesById.get(activeTabId) as { openerTabId?: number } | undefined
  const openerTabId = typeof state?.openerTabId === 'number' ? state.openerTabId : null
  if (
    openerTabId !== null &&
    openerTabId !== activeTabId &&
    snapshot.orderedTabIds.includes(openerTabId) &&
    !closingTabIds.has(openerTabId)
  ) {
    return openerTabId
  }

  const slotCandidate = tabToActivateAfterClosingTabSlot(
    snapshot.splits,
    activeTabId,
    snapshot.orderedTabIds,
  )
  if (slotCandidate !== null && !closingTabIds.has(slotCandidate)) return slotCandidate

  const activeIndex = snapshot.orderedTabIds.indexOf(activeTabId)
  for (let offset = 1; offset < snapshot.orderedTabIds.length; offset += 1) {
    const right = snapshot.orderedTabIds[activeIndex + offset]
    if (right !== undefined && !closingTabIds.has(right)) return right
    const left = snapshot.orderedTabIds[activeIndex - offset]
    if (left !== undefined && !closingTabIds.has(left)) return left
  }
  return null
}

export class TabWorkspaceModel {
  private published: WorkspaceSnapshot = EMPTY_WORKSPACE_SNAPSHOT
  private pending: WorkspaceSnapshot = EMPTY_WORKSPACE_SNAPSHOT
  private readonly listeners = new Set<WorkspaceModelListener>()
  private native: WorkspaceNativeCapabilities | null = null
  private coherentPublishScheduled = false
  private coherentPublishDeferred = false
  private untouchedAutoReplacementTabId: number | null = null
  // Session-local eligibility: restored/explicitly named groups are never
  // inferred to be automatic from their display text (even "Group 1").
  private readonly automaticGroupNames = new Map<string, { name: string; tabIds?: readonly number[] }>()

  canAutomaticallyNameGroup(groupId: string): boolean {
    const originalName = this.automaticGroupNames.get(groupId)
    return originalName !== undefined &&
      this.pending.groups.some((group) => group.id === groupId && group.name === originalName.name)
  }

  automaticallyNamedGroupTabIds(groupId: string): readonly number[] | undefined {
    return this.automaticGroupNames.get(groupId)?.tabIds
  }

  /** Ephemeral presentation only: never stored in Chromium's group metadata. */
  setGroupNameLoading(groupId: string, loading: boolean): void {
    const target = this.pending.groups.find((group) => group.id === groupId)
    if (!target || Boolean(target.nameLoading) === loading) return
    this.foldWorkspaceChange({ groups: this.pending.groups.map((group) => {
      if (group.id !== groupId) return group
      const { nameLoading: _loading, ...rest } = group
      return loading ? { ...rest, nameLoading: true } : rest
    }) })
  }

  private stopAutomaticallyNamingGroup(groupId: string): void {
    this.automaticGroupNames.delete(groupId)
    const target = this.pending.groups.find(group => group.id === groupId)
    if (!target || (target.nameLoading === undefined && target.nameGeneration === undefined)) return
    this.foldWorkspaceChange({ groups: this.pending.groups.map(group => {
      if (group.id !== groupId) return group
      const { nameLoading: _loading, nameGeneration: _generation, ...rest } = group
      return rest
    }) })
  }

  bindNativeCapabilities(capabilities: WorkspaceNativeCapabilities): void {
    this.native = capabilities
  }

  markAutoLastTabReplacement(tabId: number): void {
    this.untouchedAutoReplacementTabId = tabId
  }

  clearAutoLastTabReplacement(tabId?: number | null): void {
    if (
      tabId !== undefined &&
      tabId !== null &&
      this.untouchedAutoReplacementTabId !== tabId
    ) {
      return
    }
    this.untouchedAutoReplacementTabId = null
  }

  /**
   * Accept a complete restored window as one workspace generation. Session
   * restore is a native commit just like a live mutation; the adapter only
   * translates durable Radius group records and recursive layout geometry before
   * folding the authoritative snapshot.
   */
  restoreCommittedSnapshot(
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
    options: {
      groups: readonly TabGroup[]
      splits: TabSlotsState
      activeTabId?: number | null
      cause?: unknown
    },
  ): boolean {
    return this.foldNativeCommit({
      revision: snapshot.revision,
      layoutRevision: snapshot.layoutRevision,
      ids: snapshot.ids,
      statesById: new Map(snapshot.states.map((state) => [state.id, state])),
      activeTabId: options.activeTabId ?? snapshot.activeTabId,
      cause: options.cause ?? snapshot.cause,
    }, {
      groups: options.groups,
      splits: options.splits,
    })
  }

  /**
   * Close the native active tab as one semantic workspace operation. The
   * model chooses the successor from split/opener/strip policy, stages the
   * Live→Draining empty-project slot before native can delete the group, then
   * folds the acknowledged order, selection, groups, and split geometry as a
   * single committed generation. Handle-specific restore preparation remains
   * an adapter callback; it cannot mutate workspace structure.
   */
  async closeActiveTab(options: {
    activeTabId?: number | null
    cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
    beforeClose?: WorkspaceBeforeClose
    lastTabPolicy?: Exclude<WorkspaceLastTabDisposition, 'none'>
    closeWindowOnLastTab?: boolean
    expectedLayoutRevision?: number
    expectedRevision?: number
  } = {}): Promise<WorkspaceCloseOutcome | null> {
    const closeActiveTab = this.native?.closeActiveTab
    if (!closeActiveTab) return null
    const before = this.pending
    const activeTabId = typeof options.activeTabId === 'number'
      ? options.activeTabId
      : before.activeTabId
    if (activeTabId === null || !before.orderedTabIds.includes(activeTabId)) return null
    const orderTraceId = projectGroupOrderTraceIdFromCause(options.cause)

    // An empty normal window is a valid workspace, rendered by the native blank
    // placeholder. Only explicit popup/legacy policies may replace or close it.
    const lastTabDisposition: WorkspaceLastTabDisposition = before.orderedTabIds.length <= 1
      ? options.lastTabPolicy ?? (options.closeWindowOnLastTab ? 'close-window' : 'none')
      : 'none'
    const plannedSuccessorTabId = successorAfterClosingTabs(before, new Set([activeTabId]))
    const drainingGroups = groupsWithDrainingProjectOrder(
      before.groups,
      before.orderedTabIds,
      [activeTabId],
      pinnedTabIdsFrom(before),
    )
    logProjectGroupOrderDebug(orderTraceId, 'workspace-model', 'close-active:planned', {
      activeTabId,
      groupsBefore: summarizeProjectGroupOrder(before.groups, before.orderedTabIds),
      groupsDraining: summarizeProjectGroupOrder(drainingGroups, before.orderedTabIds),
      plannedSuccessorTabId,
    })
    if (drainingGroups !== before.groups) {
      this.foldWorkspaceChange(
        { groups: drainingGroups },
        { source: 'radius', label: 'workspace.close-active-tab.draining' },
      )
    }

    let closeResult: BrowserShellElectronWebContentsCloseTabsResult
    try {
      closeResult = await closeActiveTab({
        activeTabId,
        nextActiveTabId: plannedSuccessorTabId,
        cause: options.cause ?? { source: 'radius', label: 'workspace.close-active-tab' },
        ...(options.expectedRevision !== undefined
          ? { expectedRevision: options.expectedRevision }
          : {}),
        ...(options.expectedLayoutRevision !== undefined
          ? { expectedLayoutRevision: options.expectedLayoutRevision }
          : {}),
        ...(options.beforeClose ? { beforeClose: options.beforeClose } : {}),
      })
    } catch (error) {
      if (drainingGroups !== before.groups) {
        this.foldWorkspaceChange(
          { groups: before.groups },
          { source: 'radius', label: 'workspace.close-active-tab.rollback' },
        )
      }
      throw error
    }

    const outcome = this.finishCloseAttempt({
      before,
      closeResult,
      drainingGroups,
      plannedSuccessorTabId,
      requiredClosedTabIds: [activeTabId],
      cause: options.cause ?? { source: 'radius', label: 'workspace.close-active-tab' },
      blockedLabel: 'workspace.close-active-tab.blocked',
      lastTabDisposition,
    })
    if (outcome.closedTabIds.includes(activeTabId)) {
      this.clearAutoLastTabReplacement(activeTabId)
    }
    return outcome
  }

  /** Close arbitrary tabs (sidebar close, close-right/others, group delete). */
  async closeTabs(
    tabIds: readonly number[],
    options: {
      cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
      nextActiveTabId?: number
      expectedLayoutRevision?: number
      expectedRevision?: number
    } = {},
  ): Promise<WorkspaceCloseOutcome | null> {
    const closeTabs = this.native?.closeTabs
    if (!closeTabs) return null
    const before = this.pending
    const requestedTabIds = Array.from(new Set(tabIds)).filter((tabId) =>
      before.orderedTabIds.includes(tabId))
    if (requestedTabIds.length === 0) return null
    const requestedTabIdSet = new Set(requestedTabIds)
    const preferredSuccessor = options.nextActiveTabId
    const plannedSuccessorTabId = preferredSuccessor !== undefined
      && before.activeTabId !== null && requestedTabIdSet.has(before.activeTabId)
      && before.orderedTabIds.includes(preferredSuccessor) && !requestedTabIdSet.has(preferredSuccessor)
      ? preferredSuccessor
      : successorAfterClosingTabs(before, requestedTabIdSet)
    const drainingGroups = groupsWithDrainingProjectOrder(
      before.groups,
      before.orderedTabIds,
      requestedTabIds,
      pinnedTabIdsFrom(before),
    )
    if (drainingGroups !== before.groups) {
      this.foldWorkspaceChange(
        { groups: drainingGroups },
        { source: 'radius', label: 'workspace.close-tabs.draining' },
      )
    }
    const cause = options.cause ?? { source: 'radius', label: 'workspace.close-tabs' }
    const orderTraceId = projectGroupOrderTraceIdFromCause(cause)
    logProjectGroupOrderDebug(orderTraceId, 'workspace-model', 'close-tabs:planned', {
      groupsBefore: summarizeProjectGroupOrder(before.groups, before.orderedTabIds),
      groupsDraining: summarizeProjectGroupOrder(drainingGroups, before.orderedTabIds),
      plannedSuccessorTabId,
      requestedTabIds,
    })
    let closeResult: BrowserShellElectronWebContentsCloseTabsResult
    try {
      closeResult = await closeTabs({
        tabIds: requestedTabIds,
        nextActiveTabId: plannedSuccessorTabId,
        cause,
        ...(options.expectedRevision !== undefined
          ? { expectedRevision: options.expectedRevision }
          : {}),
        ...(options.expectedLayoutRevision !== undefined
          ? { expectedLayoutRevision: options.expectedLayoutRevision }
          : {}),
      })
    } catch (error) {
      if (drainingGroups !== before.groups) {
        this.foldWorkspaceChange(
          { groups: before.groups },
          { source: 'radius', label: 'workspace.close-tabs.rollback' },
        )
      }
      throw error
    }
    return this.finishCloseAttempt({
      before,
      closeResult,
      drainingGroups,
      plannedSuccessorTabId,
      requiredClosedTabIds: requestedTabIds,
      cause,
      blockedLabel: 'workspace.close-tabs.blocked',
      lastTabDisposition: 'none',
    })
  }

  /**
   * Fold a close that Electron committed outside this model, such as the
   * browser-window Cmd+W fast path. The acknowledgement still has to carry an
   * authoritative surviving order and accepted revisions; no renderer-side
   * close simulation is permitted.
   */
  adoptCommittedClose(
    closeResult: BrowserShellElectronWebContentsCloseTabsResult,
    options: {
      cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
    } = {},
  ): WorkspaceCloseOutcome | null {
    if (closeResult.closedTabIds.length === 0) return null
    const before = this.pending
    const requiredClosedTabIds = closeResult.closedTabIds.filter((tabId) => (
      before.orderedTabIds.includes(tabId)
    ))
    if (requiredClosedTabIds.length === 0) return null
    const plannedSuccessorTabId = closeResult.activeTabId ??
      successorAfterClosingTabs(before, new Set(requiredClosedTabIds))
    return this.finishCloseAttempt({
      before,
      closeResult,
      drainingGroups: groupsWithDrainingProjectOrder(
        before.groups,
        before.orderedTabIds,
        requiredClosedTabIds,
        pinnedTabIdsFrom(before),
      ),
      plannedSuccessorTabId,
      requiredClosedTabIds,
      cause: options.cause ?? { source: 'radius', label: 'workspace.adopt-committed-close' },
      blockedLabel: 'workspace.adopt-committed-close.blocked',
      lastTabDisposition: 'none',
    })
  }

  private finishCloseAttempt(options: {
    before: WorkspaceSnapshot
    closeResult: BrowserShellElectronWebContentsCloseTabsResult
    drainingGroups: readonly TabGroup[]
    plannedSuccessorTabId: number | null
    requiredClosedTabIds: readonly number[]
    cause: BrowserShellElectronWebContentsCurrentWindowOperationCause
    blockedLabel: string
    lastTabDisposition: WorkspaceLastTabDisposition
  }): WorkspaceCloseOutcome {
    const {
      before,
      closeResult,
      drainingGroups,
      plannedSuccessorTabId,
      requiredClosedTabIds,
      cause,
      blockedLabel,
      lastTabDisposition,
    } = options
    const closedTabIdSet = new Set(closeResult.closedTabIds)
    const anyRequiredTabClosed = requiredClosedTabIds.some((tabId) => closedTabIdSet.has(tabId))
    if (!anyRequiredTabClosed) {
      if (drainingGroups !== before.groups) {
        this.foldWorkspaceChange(
          { groups: before.groups },
          { source: 'radius', label: blockedLabel },
        )
      }
      return {
        closeResult,
        closedTabIds: closeResult.closedTabIds,
        orderedTabIdsBeforeClose: before.orderedTabIds,
        plannedSuccessorTabId,
        lastTabDisposition,
        snapshot: this.pending,
      }
    }

    const committedNativeSnapshot = closeResult.snapshot ?? this.native?.readNativeSnapshot()
    if (!committedNativeSnapshot && !closeResult.ids) {
      throw new Error('workspace close committed without an authoritative native snapshot')
    }
    const committedIds = closeResult.ids ?? committedNativeSnapshot?.ids
    if (!committedIds) {
      throw new Error('workspace close committed without authoritative tab ids')
    }
    const committedIdSet = new Set(committedIds)
    const acknowledgedActiveTabId = closeResult.activeTabId ??
      activeTabIdFromCloseSnapshot(closeResult.snapshot) ??
      (plannedSuccessorTabId !== null && committedIdSet.has(plannedSuccessorTabId)
        ? plannedSuccessorTabId
        : before.activeTabId !== null && committedIdSet.has(before.activeTabId)
          ? before.activeTabId
          : null)
    const committedDrainingGroups = groupsWithDrainingProjectOrder(
      before.groups,
      before.orderedTabIds,
      closeResult.closedTabIds,
      pinnedTabIdsFrom(before),
    )
    const nextGroupsBeforeNativeProjection = pruneTabGroupsAfterRemovingTabs(
      committedDrainingGroups,
      before.orderedTabIds,
      closeResult.closedTabIds,
    )
    const projectedGroups = closeResult.snapshot
      ? projectGroupsFromCommittedSnapshot(closeResult.snapshot, nextGroupsBeforeNativeProjection)
      : nextGroupsBeforeNativeProjection
    const nextGroups = preserveTabGroupRecordOrder(
      nextGroupsBeforeNativeProjection,
      projectedGroups,
    )
    const orderTraceId = projectGroupOrderTraceIdFromCause(cause)
    logProjectGroupOrderDebug(orderTraceId, 'workspace-model', 'close:projected', {
      closedTabIds: closeResult.closedTabIds,
      committedIds,
      groupsAfterRemoval: summarizeProjectGroupOrder(nextGroupsBeforeNativeProjection, committedIds),
      nativeSnapshot: summarizeProjectGroupNativeSnapshot(committedNativeSnapshot),
      projectedGroups: summarizeProjectGroupOrder(projectedGroups, committedIds),
      preservedGroups: summarizeProjectGroupOrder(nextGroups, committedIds),
    })
    const nextSplits = closeTabsPreservingActiveSlotIdentity(
      before.splits,
      closeResult.closedTabIds,
      committedIds,
      acknowledgedActiveTabId,
    )
    this.foldNativeCommit({
      revision: Math.max(closeResult.acceptedRevision, committedNativeSnapshot?.revision ?? 0),
      layoutRevision: Math.max(
        closeResult.acceptedLayoutRevision,
        committedNativeSnapshot?.layoutRevision ?? 0,
      ),
      ids: committedIds,
      statesById: statesByIdAfterClose(before.statesById, closeResult, acknowledgedActiveTabId),
      activeTabId: acknowledgedActiveTabId,
      cause,
    }, {
      groups: nextGroups,
      splits: nextSplits,
    })
    return {
      closeResult,
      closedTabIds: closeResult.closedTabIds,
      orderedTabIdsBeforeClose: before.orderedTabIds,
      plannedSuccessorTabId,
      lastTabDisposition,
      snapshot: this.pending,
    }
  }

  /** Create and activate one native tab, then fold its committed identity. */
  async createActiveTab(
    url: string,
    options: WorkspaceCreateActiveTabOptions = {},
  ): Promise<WorkspaceCreateOutcome | null> {
    const createActiveTab = this.native?.createActiveTab
    if (!createActiveTab) return null
    const before = this.pending
    const { workspaceGroup, workspaceGroupId, ...nativeOptions } = options
    const productGroups = workspaceGroup && !before.groups.some((group) => group.id === workspaceGroup.id)
      ? [...before.groups, workspaceGroup]
      : before.groups
    const cause = nativeOptions.cause ?? { source: 'radius', label: 'workspace.create-active-tab' }
    const nativeResult = await createActiveTab(url, {
      ...nativeOptions,
      cause,
    })
    const committedNativeSnapshot = nativeResult.snapshot ??
      (!nativeResult.ids && nativeResult.index === undefined
        ? this.native?.readNativeSnapshot()
        : undefined)
    const committedIds = nativeResult.ids ?? committedNativeSnapshot?.ids ??
      (nativeResult.index !== undefined
        ? insertTabIdAtNativeIndex(before.orderedTabIds, nativeResult.tabId, nativeResult.index)
        : undefined)
    if (!committedIds || !committedIds.includes(nativeResult.tabId)) {
      throw new Error('workspace active create committed without authoritative tab order')
    }
    const compactState = nativeResult.state && typeof nativeResult.state === 'object'
      ? nativeResult.state as Record<string, unknown>
      : {}
    const nativeGroupIdFromOptions = typeof nativeOptions.group === 'number'
      ? nativeOptions.group
      : nativeOptions.group && typeof nativeOptions.group === 'object'
        ? nativeOptions.group.groupId
        : undefined
    const acknowledgedNativeGroupId = typeof nativeGroupIdFromOptions === 'number'
      ? nativeGroupIdFromOptions
      : typeof compactState.groupId === 'number' && compactState.groupId > 0
        ? compactState.groupId
        : undefined
    const statesById = nativeResult.snapshot
      ? new Map(nativeResult.snapshot.states.map((state) => [state.id, state]))
      : new Map(before.statesById)
    if (!nativeResult.snapshot) {
      statesById.set(nativeResult.tabId, {
        ...compactState,
        highlighted: true,
        pinned: nativeOptions.pinned === true,
        groupId: acknowledgedNativeGroupId ?? -1,
      })
      for (const [tabId, previousState] of statesById) {
        if (tabId === nativeResult.tabId || !previousState || typeof previousState !== 'object') continue
        statesById.set(tabId, {
          ...(previousState as Record<string, unknown>),
          highlighted: false,
        })
      }
    }
    let groups = nativeResult.snapshot
      ? projectGroupsFromCommittedSnapshot(nativeResult.snapshot, productGroups)
      : productGroups
    if (!nativeResult.snapshot && workspaceGroupId) {
      groups = addTabToGroupModel(groups, nativeResult.tabId, workspaceGroupId)
      if (typeof acknowledgedNativeGroupId === 'number') {
        groups = groups.map((group) => group.id === workspaceGroupId
          ? { ...group, nativeGroupId: acknowledgedNativeGroupId }
          : group)
      }
    }
    const splits = nativeResult.snapshot
      ? cloneTabSlotsState(nativeResult.snapshot.layout as TabSlotsState)
      : tabSlotsFromTabIds(committedIds, nativeResult.tabId, before.splits)
    this.foldNativeCommit({
      revision: Math.max(
        nativeResult.acceptedRevision,
        committedNativeSnapshot?.revision ?? 0,
      ),
      layoutRevision: Math.max(
        nativeResult.acceptedLayoutRevision,
        committedNativeSnapshot?.layoutRevision ?? 0,
      ),
      ids: committedIds,
      statesById,
      activeTabId: nativeResult.activeTabId ?? nativeResult.tabId,
      cause,
    }, { groups, splits })
    return {
      nativeResult,
      snapshot: this.pending,
      tabId: nativeResult.tabId,
    }
  }

  /**
   * Resolve the complete native destination for a new member of a Radius
   * group. Live groups are joined by native id; preserved empty groups are
   * materialized by the same create/promote transaction with their durable
   * identity, section placement, and pinned-group metadata already applied.
   */
  resolveNewTabGroupDestination(
    groupOrId: string | TabGroup,
    placement?: BrowserShellElectronWebContentsPlacement,
  ): WorkspaceNewTabGroupDestination | null {
    const existingGroups = this.pending.groups
    const requestedGroup = typeof groupOrId === 'string'
      ? existingGroups.find((candidate) => candidate.id === groupOrId)
      : groupOrId
    if (!requestedGroup) return null
    const existingGroup = existingGroups.find((candidate) => candidate.id === requestedGroup.id)
    const group = existingGroup ?? requestedGroup
    const groups = existingGroup ? existingGroups : [...existingGroups, group]
    let nativeGroupId = this.native?.resolveLiveNativeGroupId(group) ?? null
    if (
      existingGroup &&
      (nativeGroupId === null || nativeGroupId <= 0) &&
      this.native?.readNativeSnapshot
    ) {
      nativeGroupId = nativeGroupIdForRecordIdentity(this.native.readNativeSnapshot(), group.id)
    }
    const color = group.color && group.color !== 'grey' ? group.color : undefined
    const common = {
      collapsed: group.collapsed,
      ...nativeTabGroupTitleProperties(group, groups),
      ...(color ? { color } : {}),
    }
    if (nativeGroupId !== null && nativeGroupId > 0) {
      return {
        workspaceGroup: group,
        workspaceGroupId: group.id,
        group: {
          ...common,
          groupId: nativeGroupId,
          index: group.tabIds.length,
        },
      }
    }
    const groupPlacementIndex = placementIndexForGroup(this.pending, group, groups)
    return {
      workspaceGroup: group,
      workspaceGroupId: group.id,
      group: {
        ...common,
        ...(placement !== undefined
          ? { groupPlacement: placement }
          : groupPlacementIndex !== undefined
            ? { groupPlacement: { index: groupPlacementIndex } }
            : {}),
      },
    }
  }

  /** Promote one prewarmed detached WebContents into the active tab strip. */
  promoteActiveTab(
    tabId: number,
    options: WorkspacePromoteActiveTabOptions = {},
  ): WorkspaceCreateOutcome | null {
    const promoteActiveTab = this.native?.promoteActiveTab
    if (!promoteActiveTab) return null
    const cause = options.cause ?? {
      source: 'radius' as const,
      label: 'workspace.promote-active-tab',
    }
    const before = this.pending
    const nativeResult = promoteActiveTab(tabId, {
      cause,
      placement: options.placement,
    })
    const committedNativeSnapshot = nativeResult.snapshot ??
      (!nativeResult.ids ? this.native?.readNativeSnapshot() : undefined)
    const committedIds = nativeResult.ids ?? committedNativeSnapshot?.ids
    if (!committedIds || !committedIds.includes(tabId)) {
      throw new Error('workspace warm promotion committed without authoritative tab order')
    }
    const statesById = new Map(before.statesById)
    for (const [existingTabId, state] of statesById) {
      if (!state || typeof state !== 'object') continue
      statesById.set(existingTabId, {
        ...(state as Record<string, unknown>),
        highlighted: existingTabId === tabId,
      })
    }
    const promotedState = nativeResult.state && typeof nativeResult.state === 'object'
      ? nativeResult.state as Record<string, unknown>
      : {}
    statesById.set(tabId, {
      ...promotedState,
      highlighted: true,
      pinned: false,
      groupId: -1,
    })
    const splits = tabSlotsFromTabIds(committedIds, tabId, before.splits)
    this.foldNativeCommit({
      revision: Math.max(nativeResult.acceptedRevision, committedNativeSnapshot?.revision ?? 0),
      layoutRevision: Math.max(
        nativeResult.acceptedLayoutRevision,
        committedNativeSnapshot?.layoutRevision ?? 0,
      ),
      ids: committedIds,
      statesById,
      activeTabId: tabId,
      cause,
    }, { splits })
    return { nativeResult, snapshot: this.pending, tabId }
  }

  /**
   * Activate one browser tab through Chromium and fold the compact native
   * acknowledgement into the same workspace generation as Radius's focused
   * split cell. The caller may project presentation before invoking this;
   * this method remains the structural/selection authority.
   */
  activateTab(
    tabId: number,
    options: {
      focusedCellId?: string | null
      cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
      expectedRevision?: number
    } = {},
  ): WorkspaceActivationOutcome | null {
    const activateTab = this.native?.activateTab
    const before = this.pending
    if (!activateTab || !before.orderedTabIds.includes(tabId)) return null
    const cause = options.cause ?? { source: 'radius', label: 'workspace.activate-tab' }
    const nativeResult = activateTab(tabId, cause, options.expectedRevision)
    if (!nativeResult.success || nativeResult.activeTabId !== tabId) {
      return { nativeResult, snapshot: before }
    }
    this.foldNativeCommit({
      revision: nativeResult.acceptedRevision,
      layoutRevision: nativeResult.acceptedLayoutRevision,
      ids: before.orderedTabIds,
      statesById: statesByIdAfterActivation(before.statesById, tabId),
      activeTabId: tabId,
      cause,
    }, {
      splits: splitsAfterActivation(before.splits, tabId, options.focusedCellId),
    })
    return { nativeResult, snapshot: this.pending }
  }

  /** Activate the next Chromium slot while retaining Radius's recursive cell identity. */
  activateAdjacentTabSlot(
    direction: 'previous' | 'next',
  ): WorkspaceAdjacentActivationOutcome | null {
    const activateAdjacentTabSlot = this.native?.activateAdjacentTabSlot
    const before = this.pending
    if (!activateAdjacentTabSlot) return null
    const nativeResult = activateAdjacentTabSlot(direction)
    const activeTabId = nativeResult.activeTabId
    if (
      !nativeResult.success ||
      activeTabId === null ||
      !before.orderedTabIds.includes(activeTabId)
    ) {
      return { nativeResult, snapshot: before }
    }
    const cause = { source: 'radius' as const, label: 'workspace.activate-adjacent-tab-slot' }
    this.foldNativeCommit({
      revision: nativeResult.acceptedRevision,
      layoutRevision: nativeResult.acceptedLayoutRevision,
      ids: before.orderedTabIds,
      statesById: statesByIdAfterActivation(before.statesById, activeTabId),
      activeTabId,
      cause,
    }, {
      splits: splitsAfterActivation(before.splits, activeTabId, nativeResult.focusedCellId),
    })
    return { nativeResult, snapshot: this.pending }
  }

  /** Activate an indexed Chromium slot while retaining split focus identity. */
  activateTabSlot(
    target: number | 'last',
  ): WorkspaceTabSlotActivationOutcome | null {
    const activateTabSlot = this.native?.activateTabSlot
    const before = this.pending
    if (!activateTabSlot) return null
    const nativeResult = activateTabSlot(target)
    const activeTabId = nativeResult.activeTabId
    if (
      !nativeResult.success ||
      activeTabId === null ||
      !before.orderedTabIds.includes(activeTabId)
    ) {
      return { nativeResult, snapshot: before }
    }
    const cause = { source: 'radius' as const, label: 'workspace.activate-tab-slot' }
    this.foldNativeCommit({
      revision: nativeResult.acceptedRevision,
      layoutRevision: nativeResult.acceptedLayoutRevision,
      ids: before.orderedTabIds,
      statesById: statesByIdAfterActivation(before.statesById, activeTabId),
      activeTabId,
      cause,
    }, {
      splits: splitsAfterActivation(before.splits, activeTabId, nativeResult.focusedCellId),
    })
    return { nativeResult, snapshot: this.pending }
  }

  /** Form or extend one recursive split and commit its native membership atomically. */
  splitTabs(
    anchorTabId: number,
    targetTabIds: readonly number[],
    options: {
      direction?: BrowserShellElectronWebContentsTabSplitDirection
      activeTabId?: number
      cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
      expectedRevision?: number
      size?: number
    } = {},
  ): WorkspaceSplitOutcome | null {
    if (!this.native || targetTabIds.length === 0) return null
    const before = this.pending
    const liveTargetTabIds = Array.from(new Set(targetTabIds)).filter((tabId) => (
      tabId !== anchorTabId && before.orderedTabIds.includes(tabId)
    ))
    if (!before.orderedTabIds.includes(anchorTabId) || liveTargetTabIds.length === 0) return null
    const activeTabId = options.activeTabId ?? liveTargetTabIds.at(-1) ?? anchorTabId
    const cause = options.cause ?? { source: 'radius', label: 'workspace.split-tabs' }
    const nativeResult = this.native.applyTransaction({
      label: cause.label ?? 'workspace.split-tabs',
      cause,
      ...(options.expectedRevision !== undefined
        ? { expectedRevision: options.expectedRevision }
        : {}),
      operations: [
        ...liveTargetTabIds.map((targetTabId) => ({
          type: 'splitTabs' as const,
          anchorTab: anchorTabId,
          targetTab: targetTabId,
          options: {
            direction: options.direction ?? 'right',
            ...(options.size !== undefined ? { size: options.size } : {}),
          },
        })),
        { type: 'activateTab' as const, tab: activeTabId },
      ],
    })
    this.foldCommittedSplitSnapshot(nativeResult.snapshot, {
      acceptedRevision: nativeResult.acceptedRevision,
      acceptedLayoutRevision: nativeResult.acceptedLayoutRevision,
      activeTabId,
      cause,
    })
    return { nativeResult, snapshot: this.pending }
  }

  /** Create a tab and split it with an existing anchor in one native commit. */
  splitWithNewTab(
    anchorTabId: number,
    url: string,
    options: {
      direction?: BrowserShellElectronWebContentsTabSplitDirection
      activeTab?: 'anchor' | 'created'
      cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
      expectedRevision?: number
      metadata?: unknown
      size?: number
    } = {},
  ): WorkspaceSplitCreateOutcome | null {
    const splitWithNewTab = this.native?.splitWithNewTab
    if (!splitWithNewTab || !this.pending.orderedTabIds.includes(anchorTabId)) return null
    const cause = options.cause ?? { source: 'radius', label: 'workspace.split-with-new-tab' }
    const nativeResult = splitWithNewTab(anchorTabId, url, {
      direction: options.direction ?? 'right',
      activeTab: options.activeTab ?? 'created',
      ...(options.expectedRevision !== undefined
        ? { expectedRevision: options.expectedRevision }
        : {}),
      ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
      ...(options.size !== undefined ? { size: options.size } : {}),
    })
    const activeTabId = options.activeTab === 'anchor' ? anchorTabId : nativeResult.tabId
    this.foldCommittedSplitSnapshot(nativeResult.snapshot, {
      acceptedRevision: nativeResult.acceptedRevision,
      acceptedLayoutRevision: nativeResult.acceptedLayoutRevision,
      activeTabId,
      cause,
    })
    return { nativeResult, snapshot: this.pending, tabId: nativeResult.tabId }
  }

  /**
   * Remove one tab from its split while keeping the tab alive as its own slot,
   * then activate it. `unsplitTabIds` replaces the tabs to remove, in order, so
   * a split of three or more panes can dissolve in one commit.
   */
  unsplitTab(
    tabId: number,
    options: {
      unsplitTabIds?: readonly number[]
      closeEmptyWindow?: boolean
      cause?: BrowserShellElectronWebContentsCurrentWindowOperationCause
      expectedRevision?: number
    } = {},
  ): WorkspaceSplitOutcome | null {
    if (!this.native || !this.pending.orderedTabIds.includes(tabId)) return null
    const cause = options.cause ?? { source: 'radius', label: 'workspace.unsplit-tab' }
    const unsplitTabIds = [...new Set(options.unsplitTabIds ?? [tabId])]
      .filter((candidate) => this.pending.orderedTabIds.includes(candidate))
    if (unsplitTabIds.length === 0) return null
    const nativeResult = this.native.applyTransaction({
      label: cause.label ?? 'workspace.unsplit-tab',
      cause,
      ...(options.expectedRevision !== undefined
        ? { expectedRevision: options.expectedRevision }
        : {}),
      operations: [
        ...unsplitTabIds.map((tab) => ({
          type: 'unsplitTab' as const,
          tab,
          options: { closeEmptyWindow: options.closeEmptyWindow },
        })),
        { type: 'activateTab', tab: tabId },
      ],
    })
    this.foldCommittedSplitSnapshot(nativeResult.snapshot, {
      acceptedRevision: nativeResult.acceptedRevision,
      acceptedLayoutRevision: nativeResult.acceptedLayoutRevision,
      activeTabId: tabId,
      cause,
    })
    return { nativeResult, snapshot: this.pending }
  }

  /** Move a leaf inside its native split and commit the resulting recursive geometry. */
  moveSplitTab(
    tabId: number,
    direction: BrowserShellElectronWebContentsSplitTabMoveDirection,
    options: WorkspaceMoveSplitTabOptions = {},
  ): WorkspaceSplitOutcome | null {
    if (!this.native || !this.pending.orderedTabIds.includes(tabId)) return null
    const cause = options.cause ?? {
      source: 'radius',
      label: 'workspace.move-split-tab',
    }
    const nativeResult = this.native.applyTransaction({
      label: cause.label ?? 'workspace.move-split-tab',
      cause,
      ...(options.expectedRevision !== undefined
        ? { expectedRevision: options.expectedRevision }
        : {}),
      operations: [
        { type: 'moveSplitTab', tab: tabId, options: { direction } },
        { type: 'activateTab', tab: tabId },
      ],
    })
    this.foldCommittedSplitSnapshot(nativeResult.snapshot, {
      acceptedRevision: nativeResult.acceptedRevision,
      acceptedLayoutRevision: nativeResult.acceptedLayoutRevision,
      activeTabId: tabId,
      cause,
    })
    return { nativeResult, snapshot: this.pending }
  }

  /** Persist the final drag-resize weights once; preview frames remain presentation-only. */
  setSplitSizes(
    splitId: string,
    sizes: readonly number[],
    options: WorkspaceSetSplitSizesOptions = {},
  ): WorkspaceSplitOutcome | null {
    if (!this.native || sizes.length === 0) return null
    const cause = { source: 'radius' as const, label: 'workspace.set-split-sizes' }
    const nativeResult = this.native.applyTransaction({
      label: cause.label,
      cause,
      ...(options.expectedRevision !== undefined
        ? { expectedRevision: options.expectedRevision }
        : {}),
      operations: [{
        type: 'setSplitSizes',
        splitId,
        sizes,
        ...(typeof options.anchorTabId === 'number' ? { anchor: options.anchorTabId } : {}),
      }],
    })
    this.foldCommittedSplitSnapshot(nativeResult.snapshot, {
      acceptedRevision: nativeResult.acceptedRevision,
      acceptedLayoutRevision: nativeResult.acceptedLayoutRevision,
      activeTabId: nativeResult.snapshot.activeTabId ?? this.pending.activeTabId,
      cause,
    })
    return { nativeResult, snapshot: this.pending }
  }

  private foldCommittedSplitSnapshot(
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
    options: {
      acceptedRevision: number
      acceptedLayoutRevision: number
      activeTabId: number | null
      cause: BrowserShellElectronWebContentsCurrentWindowOperationCause
    },
  ): void {
    const before = this.pending
    this.foldNativeCommit({
      revision: Math.max(options.acceptedRevision, snapshot.revision),
      layoutRevision: Math.max(options.acceptedLayoutRevision, snapshot.layoutRevision),
      ids: snapshot.ids,
      statesById: new Map(snapshot.states.map((state) => [state.id, state])),
      activeTabId: options.activeTabId,
      cause: options.cause,
    }, {
      groups: projectGroupsFromCommittedSnapshot(snapshot, before.groups),
      splits: cloneTabSlotsState(snapshot.layout as TabSlotsState),
    })
  }

  /**
   * Stage-B write-through pathfinder: rename a workspace group. Issues the
   * native `updateTabGroup` for live-bound groups. Detached product records
   * remain workspace-owned, but a rejected live native rename aborts without
   * changing the workspace model.
   */
  renameGroup(
    groupId: string,
    name: string,
    options: { expectedRevision?: number; project?: Pick<TabGroup, 'projectId' | 'workspaceKind'>; automatic?: boolean } = {},
  ): readonly TabGroup[] | null {
    if (options.automatic && !this.canAutomaticallyNameGroup(groupId)) return null
    // Manual intent cancels a suggestion even on native failure. Automatic
    // failure must remain eligible for retry after the next native update.
    if (!options.automatic) {
      this.stopAutomaticallyNamingGroup(groupId)
    }
    const groups = this.pending.groups
    const target = groups.find((candidate) => candidate.id === groupId) ?? null
    if (!target) return null
    const nextGroups = renameTabGroupModel(groups, groupId, name).map((group) =>
      group.id === groupId && options.project
        ? { ...group, ...options.project, savedGroupId: group.projectId === options.project.projectId ? group.savedGroupId : undefined }
        : group,
    ).map(group => options.automatic && group.id === groupId
      ? { ...group, nameGeneration: (target.nameGeneration ?? 0) + 1 }
      : group)
    const renamed = nextGroups.find((candidate) => candidate.id === groupId) ?? target
    const nativeGroupId = this.native?.resolveLiveNativeGroupId(target ?? groupId) ?? null
    if (options.automatic && (nativeGroupId === null || nativeGroupId <= 0 || !this.native)) return null
    if (nativeGroupId !== null && this.native) {
      try {
        this.native.applyTransaction({
          label: 'workspace.rename-group',
          ...(options.expectedRevision !== undefined
            ? { expectedRevision: options.expectedRevision }
            : {}),
          operations: [{
            type: 'updateTabGroup',
            groupId: nativeGroupId,
            properties: renamed
              ? nativeTabGroupTitleProperties(renamed, nextGroups)
              : { title: name.trim() },
          }],
        })
      } catch (error) {
        console.warn('[workspace-model] failed to rename native tab group', error)
        return null
      }
    }
    if (options.automatic) this.automaticGroupNames.set(groupId, { name: renamed.name, tabIds: [...target.tabIds] })
    this.foldWorkspaceChange(
      { groups: nextGroups },
      { source: 'radius', label: 'workspace.rename-group' },
    )
    return nextGroups
  }

  /**
   * Commits a live group rename and every affected tab's durable workspace
   * metadata as one asynchronous, revision-fenced Electron transaction.
   * Callers must complete any authoritative product-side rename first, then
   * invoke this method with the stable workspace group id.
   */
  async commitGroupRename(input: {
    expectedRevision?: number
    groupId: string
    name: string
    operationId: string
    project?: Pick<TabGroup, 'projectId' | 'workspaceKind'>
    tabMetadata: readonly { tabId: number; metadata: unknown }[]
  }): Promise<WorkspaceGroupRenameOutcome | null> {
    this.stopAutomaticallyNamingGroup(input.groupId)
    if (!this.native) return null
    const name = input.name.trim()
    if (!name) return null

    const commitBase = this.native.readNativeSnapshot()
    const target = this.pending.groups.find((candidate) => candidate.id === input.groupId) ?? null
    if (!target) return null
    const nativeGroupId = this.native.resolveLiveNativeGroupId(target)
    if (nativeGroupId === null || nativeGroupId <= 0) return null
    const nativeGroupExists = commitBase.groups.some((group) =>
      Number(group.groupId ?? group.id) === nativeGroupId
    )
    if (!nativeGroupExists) return null

    const renamedProjection = (groups: readonly TabGroup[]) =>
      renameTabGroupModel(groups, input.groupId, name).map((group) =>
        group.id === input.groupId && input.project
          ? { ...group, ...input.project,
              savedGroupId: group.projectId === input.project.projectId ? group.savedGroupId : undefined }
          : group)
    const renamedGroups = renamedProjection(this.pending.groups)
    const renamedGroup = renamedGroups.find((candidate) => candidate.id === input.groupId) ?? null
    if (!renamedGroup) return null
    const liveTabIds = new Set(commitBase.ids)
    const tabMetadata = input.tabMetadata.filter((entry) => liveTabIds.has(entry.tabId))

    let nativeResult: BrowserShellElectronWebContentsTabTransactionResult
    try {
      nativeResult = await this.native.applyTransactionAsync({
        expectedRevision: input.expectedRevision ?? commitBase.revision,
        label: 'workspace.commit-group-rename',
        operationId: input.operationId,
        operations: [
          {
            type: 'updateTabGroup',
            groupId: nativeGroupId,
            properties: nativeTabGroupTitleProperties(renamedGroup, renamedGroups),
          },
          ...tabMetadata.map((entry) => ({
            type: 'setTabMetadata' as const,
            tab: entry.tabId,
            metadata: entry.metadata,
          })),
        ],
      })
    } catch (error) {
      // Preserve the conflict for the domain owner, which can rebuild its
      // metadata from current state. Replaying this captured payload is unsafe.
      if (isNativeTabRevisionConflict(error)) throw error
      console.warn('[workspace-model] failed to commit native group rename', error)
      return null
    }

    const latestRenamedGroups = renamedProjection(this.pending.groups)
    const nextGroups = projectGroupsFromCommittedSnapshot(
      nativeResult.snapshot,
      latestRenamedGroups,
    )
    this.foldNativeCommit({
      revision: Math.max(nativeResult.acceptedRevision, nativeResult.snapshot.revision),
      layoutRevision: Math.max(
        nativeResult.acceptedLayoutRevision,
        nativeResult.snapshot.layoutRevision,
      ),
      ids: nativeResult.snapshot.ids,
      statesById: new Map(nativeResult.snapshot.states.map((state) => [state.id, state])),
      activeTabId: nativeResult.snapshot.activeTabId ?? this.pending.activeTabId,
      cause: {
        source: 'radius',
        label: 'workspace.commit-group-rename',
        operationId: input.operationId,
      },
    }, { groups: nextGroups })
    return { groupId: input.groupId, nativeResult, snapshot: this.pending }
  }

  /**
   * Pin, unpin, or reorder one native tab collection. Chromium expands a tab
   * in a split to the complete collection and returns the canonical order and
   * pinned state. The workspace model folds that snapshot with group removal
   * and split-slot order as one coherent generation; callers must not repair
   * either container independently.
   */
  setTabPinned(
    tabId: number,
    pinned: boolean,
    options: WorkspaceTabPinnedOptions = {},
  ): WorkspaceTabPinnedOutcome | null {
    if (!this.native) return null
    const before = this.pending
    if (!before.orderedTabIds.includes(tabId)) return null

    const currentPinnedTabIds = pinnedTabIdsFrom(before)
    const currentPinnedTabIdSet = new Set(currentPinnedTabIds)
    // Pinning or unpinning one side of a split applies to the whole split:
    // every leaf of the containing slot moves as one block. Chromium expands
    // the native request to the same collection; the workspace bookkeeping
    // below (no-op detection, remaining pinned order, placement indexes)
    // must treat the block the same way.
    const blockTabIds = expandTabIdsToContainingSplitSlots(
      before.splits,
      [tabId],
      before.orderedTabIds,
    ).filter((candidate) => before.orderedTabIds.includes(candidate))
    if (!blockTabIds.includes(tabId)) blockTabIds.push(tabId)
    const blockTabIdSet = new Set(blockTabIds)
    const isPinned = currentPinnedTabIdSet.has(tabId)
    const blockAlreadyInPinnedState = blockTabIds.every((candidate) =>
      currentPinnedTabIdSet.has(candidate) === pinned)
    const shouldReorderPinned = isPinned && pinned && (
      (options.index !== null && options.index !== undefined) || options.order !== undefined
    )
    const remainingPinnedTabIds = before.orderedTabIds.filter((candidate) =>
      !blockTabIdSet.has(candidate) && currentPinnedTabIdSet.has(candidate))
    const targetPinnedIndex = Math.max(
      0,
      Math.min(
        remainingPinnedTabIds.length,
        Math.floor(options.index ?? remainingPinnedTabIds.length),
      ),
    )
    const pinnedGroupTabIds = new Set(
      before.groups
        .filter((group) => group.pinned === true)
        .flatMap((group) => group.tabIds),
    )
    const remainingPinnedAreaTabCount = before.orderedTabIds.filter((candidate) =>
      !blockTabIdSet.has(candidate) && (
        currentPinnedTabIdSet.has(candidate) || pinnedGroupTabIds.has(candidate)
      )).length
    const targetNormalIndex = Math.max(
      remainingPinnedAreaTabCount,
      Math.min(
        Math.max(0, before.orderedTabIds.length - 1),
        remainingPinnedAreaTabCount + Math.floor(options.index ?? 0),
      ),
    )
    const hasLiveAnchor = typeof options.anchorTabId === 'number' &&
      before.orderedTabIds.includes(options.anchorTabId)
    const targetNormalPlacement: BrowserShellElectronWebContentsPlacement =
      !pinned && hasLiveAnchor && options.anchorPosition === 'before'
        ? { before: options.anchorTabId as number }
        : !pinned && hasLiveAnchor && options.anchorPosition === 'after'
          ? { after: options.anchorTabId as number }
          : { index: targetNormalIndex }
    const requestedPinnedTabIds = (() => {
      if (!pinned) return remainingPinnedTabIds
      if (!options.order) {
        return [
          ...remainingPinnedTabIds.slice(0, targetPinnedIndex),
          tabId,
          ...remainingPinnedTabIds.slice(targetPinnedIndex),
        ]
      }

      const liveTabIds = new Set(before.orderedTabIds)
      const nextIds: number[] = []
      const seen = new Set<number>()
      for (const orderedTabId of options.order) {
        if (seen.has(orderedTabId) || !liveTabIds.has(orderedTabId)) continue
        if (orderedTabId !== tabId && !currentPinnedTabIdSet.has(orderedTabId)) continue
        nextIds.push(orderedTabId)
        seen.add(orderedTabId)
      }
      if (!seen.has(tabId)) {
        const fallbackIndex = Math.max(0, Math.min(nextIds.length, targetPinnedIndex))
        nextIds.splice(fallbackIndex, 0, tabId)
        seen.add(tabId)
      }
      for (const pinnedTabId of remainingPinnedTabIds) {
        if (seen.has(pinnedTabId)) continue
        nextIds.push(pinnedTabId)
        seen.add(pinnedTabId)
      }
      return nextIds
    })()
    const requestedPinnedBlockOrder = requestedPinnedTabIds.flatMap((candidate) =>
      candidate === tabId ? blockTabIds : blockTabIdSet.has(candidate) ? [] : [candidate])
    const pinnedOrderUnchanged = pinned &&
      requestedPinnedBlockOrder.length === currentPinnedTabIds.length &&
      requestedPinnedBlockOrder.every((candidate, index) => candidate === currentPinnedTabIds[index])
    if (blockAlreadyInPinnedState && (!shouldReorderPinned || pinnedOrderUnchanged)) {
      return { changed: false, nativeResult: null, snapshot: before }
    }

    const nativePinnedOrder = pinned ? requestedPinnedTabIds : options.order
    let nativeResult: BrowserShellElectronWebContentsTabTransactionResult
    try {
      nativeResult = this.native.applyTransaction({
        expectedRevision: options.expectedRevision ?? before.nativeRevision,
        label: 'workspace.set-tab-pinned',
        operations: [{
          type: 'setPinned',
          tab: tabId,
          pinned,
          options: {
            placement: !options.preserveOrder && !nativePinnedOrder
              ? pinned
                ? { index: targetPinnedIndex }
                : targetNormalPlacement
              : undefined,
            preserveOrder: options.preserveOrder || Boolean(nativePinnedOrder),
            order: nativePinnedOrder,
          },
        }],
      })
    } catch (error) {
      console.warn('[workspace-model] failed to update native pinned tab state', error)
      return null
    }

    const movedTabIds = blockTabIds
    let productGroups = before.groups
    if (pinned) {
      for (const movedTabId of movedTabIds) {
        productGroups = ungroupTabModel(productGroups, movedTabId)
      }
      productGroups = preserveEmptyProjectFolderOrderAfterRemovingTabs(
        before.groups,
        productGroups,
        before.orderedTabIds,
        movedTabIds,
      )
    }
    const groups = projectGroupsFromCommittedSnapshot(nativeResult.snapshot, productGroups)
    const splits = orderTabSlotsByTabIds(before.splits, nativeResult.snapshot.ids)
    this.foldNativeCommit({
      revision: Math.max(nativeResult.acceptedRevision, nativeResult.snapshot.revision),
      layoutRevision: Math.max(
        nativeResult.acceptedLayoutRevision,
        nativeResult.snapshot.layoutRevision,
      ),
      ids: nativeResult.snapshot.ids,
      statesById: new Map(nativeResult.snapshot.states.map((state) => [state.id, state])),
      activeTabId: nativeResult.snapshot.activeTabId ?? before.activeTabId,
      cause: { source: 'radius', label: 'workspace.set-tab-pinned' },
    }, { groups, splits })
    return { changed: true, nativeResult, snapshot: this.pending }
  }

  /**
   * Stage-B write-through: pin or unpin a workspace group. Live-bound groups
   * get one native transaction carrying the canonical pinned-band metadata
   * refresh, the target's unpin metadata when unpinning, and the
   * section-policy block move; the committed snapshot re-projects the
   * groups. Returns null when the native transaction is rejected (the
   * command aborts with no workspace change. Chromium's grouped-tab
   * invariant remains authoritative for member pin state, so callers do not
   * receive or maintain a second pinned-member projection.
   */
  setGroupPinned(
    groupId: string,
    pinned: boolean,
  ): { groups: readonly TabGroup[] } | null {
    const groups = this.pending.groups
    const target = groups.find((candidate) => candidate.id === groupId) ?? null
    if (!target) return null

    let nextGroups: readonly TabGroup[] = setTabGroupPinnedModel(groups, groupId, pinned)
    if (pinned) nextGroups = orderPinnedTabGroupsBySection(nextGroups)
    const nextGroup = nextGroups.find((candidate) => candidate.id === groupId) ?? target
    const nativeGroupId = this.native?.resolveLiveNativeGroupId(target) ?? null
    let committedOrderedTabIds: readonly number[] | null = null
    if (nativeGroupId !== null && this.native) {
      const operations = pinnedGroupMetadataUpdateOperations(
        nextGroups,
        liveNativeGroupIdsFrom(this.pending),
      )
      if (nextGroup.pinned !== true) {
        operations.unshift({
          type: 'updateTabGroup',
          groupId: nativeGroupId,
          properties: {
            metadata: nativeMetadataForGroup(nextGroup, nextGroups),
          },
        })
      }
      const desiredIndex = placementIndexForGroup(this.pending, nextGroup, nextGroups)
      const currentIndex = this.pending.orderedTabIds.findIndex((tabId) => {
        const state = this.pending.statesById.get(tabId) as { groupId?: number } | undefined
        return state?.groupId === nativeGroupId
      })
      if (desiredIndex !== undefined && desiredIndex !== currentIndex) {
        operations.push({
          type: 'moveTabGroup',
          groupId: nativeGroupId,
          index: desiredIndex,
        })
      }
      try {
        const result = this.native.applyTransaction({
          label: 'workspace.set-group-pinned',
          operations: operations as BrowserShellElectronWebContentsTabTransactionOperation[],
        })
        committedOrderedTabIds = result.snapshot.ids
        nextGroups = projectGroupsFromCommittedSnapshot(result.snapshot, nextGroups)
      } catch (error) {
        console.warn('[workspace-model] failed to update native tab group pinned state', error)
        return null
      }
    }
    this.foldWorkspaceChange(
      {
        groups: nextGroups,
        ...(committedOrderedTabIds
          ? { splits: orderTabSlotsByTabIds(this.pending.splits, committedOrderedTabIds) }
          : {}),
      },
      { source: 'radius', label: 'workspace.set-group-pinned' },
    )
    return { groups: nextGroups }
  }

  /**
   * Stage-B write-through: remove one tab from its group. Live membership is
   * native-authoritative, so a rejected native operation aborts without a
   * workspace-only removal. An emptied project folder keeps its detached
   * record at the slot the tab vacated.
   */
  ungroupTab(
    tabId: number,
    options: { expectedRevision?: number } = {},
  ): { groups: readonly TabGroup[]; clearedEditingGroupId: string | null } | null {
    const groups = this.pending.groups
    const sourceGroup = groups.find((candidate) => candidate.tabIds.includes(tabId)) ?? null
    if (!sourceGroup) return null
    const orderedTabIdsBeforeRemoval = [...this.pending.orderedTabIds]
    const tabIds = expandTabIdsToContainingSplitSlots(this.pending.splits, [tabId], orderedTabIdsBeforeRemoval)
    let committedSnapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot | null = null
    if (this.native) {
      try {
        const result = this.native.applyTransaction({
          label: 'workspace.ungroup-tab',
          ...(options.expectedRevision !== undefined ? { expectedRevision: options.expectedRevision } : {}),
          operations: [{ type: 'ungroupTabs', tabs: tabIds }],
        })
        committedSnapshot = result.snapshot
      } catch (error) {
        console.warn('[workspace-model] failed to ungroup native tab', error)
        return null
      }
    } else {
      return null
    }
    const removed = tabIds.reduce((current, id) => ungroupTabModel(current, id), [...groups])
    const preserved = preserveEmptyProjectFolderOrderAfterRemovingTabs(
      groups,
      removed,
      orderedTabIdsBeforeRemoval,
      tabIds,
    )
    const nextGroups = committedSnapshot
      ? projectGroupsFromCommittedSnapshot(committedSnapshot, preserved)
      : preserved
    this.foldWorkspaceChange(
      { groups: nextGroups },
      { source: 'radius', label: 'workspace.ungroup-tab' },
    )
    return {
      groups: nextGroups,
      clearedEditingGroupId: sourceGroup.tabIds.every(id => tabIds.includes(id)) ? sourceGroup.id : null,
    }
  }

  /**
   * Stage-B write-through: add a tab (and its split-slot partners — split
   * blocks join groups whole) to a workspace group, lazily materializing the
   * native group for a detached record. A rejected native op aborts with no
   * workspace change. The committed native order and split-slot projection
   * are folded with membership as one coherent workspace generation.
   */
  addTabToGroup(
    tabId: number,
    groupId: string,
    tabIndex: number | undefined,
    options: { pinned?: boolean; expectedRevision?: number } = {},
  ): {
    groups: readonly TabGroup[]
    committedOrderedTabIds: readonly number[]
    committedSnapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot | null
    groupTabIds: readonly number[]
  } | false {
    const liveTabIds = this.pending.orderedTabIds
    const liveTabIdSet = new Set(liveTabIds)
    const groupTabIds = expandTabIdsToContainingSplitSlots(this.pending.splits, [tabId], liveTabIds)
      .filter((candidate) => liveTabIdSet.has(candidate))
    if (groupTabIds.length === 0) groupTabIds.push(tabId)
    const currentGroups = this.pending.groups
    const targetGroups = options.pinned === undefined
      ? currentGroups
      : setTabGroupPinnedModel(currentGroups, groupId, options.pinned)
    const existing = targetGroups.find((candidate) => candidate.id === groupId) ?? null
    let nativeGroupId = this.native?.resolveLiveNativeGroupId(existing ?? groupId) ?? null
    if ((nativeGroupId === null || nativeGroupId <= 0) && this.native?.readNativeSnapshot) {
      nativeGroupId = nativeGroupIdForRecordIdentity(this.native.readNativeSnapshot(), groupId)
    }
    let committedSnapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot | null = null
    let groupedWhileCreating = false
    let transactionExpectedRevision = options.expectedRevision
    if ((nativeGroupId === null || nativeGroupId <= 0) && existing) {
      const seedTabIds = existing.tabIds.length > 0 ? existing.tabIds : groupTabIds
      const created = this.createNativeGroupForRecord(
        existing,
        seedTabIds,
        targetGroups,
        transactionExpectedRevision,
      )
      if (created) {
        nativeGroupId = created.nativeGroupId
        committedSnapshot = created.snapshot
        transactionExpectedRevision = created.acceptedRevision
      }
      groupedWhileCreating = existing.tabIds.length === 0 && nativeGroupId !== null
    }
    if (nativeGroupId === null || nativeGroupId <= 0) {
      console.warn('[workspace-model] cannot add tab to group without a native tab group', {
        tabId,
        groupId,
      })
      return false
    }
    if (!groupedWhileCreating && this.native) {
      const operations: Array<Record<string, unknown>> = [{
        type: 'groupTabs',
        tabs: groupTabIds,
        options: { groupId: nativeGroupId, index: tabIndex },
        ref: 'group',
      }]
      if (existing) {
        const projectedMemberTabIds = liveTabIds.filter((candidate) => {
          const state = this.pending.statesById.get(candidate) as { groupId?: number } | undefined
          return state?.groupId === nativeGroupId
        })
        operations.push({
          type: 'updateTabGroup',
          groupId: nativeGroupId,
          properties: {
            ...nativeTabGroupTitleProperties(
              groupRecordWithMemberTabIds(
                { ...existing, nativeGroupId },
                projectedMemberTabIds.length > 0
                  ? projectedMemberTabIds
                  : [...existing.tabIds, ...groupTabIds],
              ),
              targetGroups,
            ),
          },
        })
      }
      try {
        const result = this.native.applyTransaction({
          ...(transactionExpectedRevision !== undefined ? { expectedRevision: transactionExpectedRevision } : {}),
          label: 'workspace.add-tab-to-group',
          operations: operations as BrowserShellElectronWebContentsTabTransactionOperation[],
        })
        committedSnapshot = result.snapshot
      } catch (error) {
        console.warn('[workspace-model] failed to add tab to native group', error)
        return false
      }
    }
    let nextGroups: readonly TabGroup[] = targetGroups
    groupTabIds.forEach((memberTabId, memberIndex) => {
      nextGroups = addTabToGroupModel(
        nextGroups,
        memberTabId,
        groupId,
        tabIndex === undefined ? undefined : tabIndex + memberIndex,
      )
    })
    const boundNativeId = nativeGroupId
    nextGroups = nextGroups.map((candidate) =>
      candidate.id === groupId ? { ...candidate, nativeGroupId: boundNativeId } : candidate)
    if (committedSnapshot) {
      nextGroups = projectGroupsFromCommittedSnapshot(committedSnapshot, nextGroups)
      // The committed snapshot is authoritative, but the generic
      // native/product merge normalizes empty project records by dropping
      // their ephemeral native binding. An adopt-by-identity join has already
      // proven that this exact native group represents the durable record, so
      // retain the binding when the commit still carries that identity. Never
      // restore it from the pre-commit intent alone: a contradictory native
      // commit must still win.
      if (nativeGroupIdForRecordIdentity(committedSnapshot, groupId) === boundNativeId) {
        nextGroups = nextGroups.map((candidate) =>
          candidate.id === groupId ? { ...candidate, nativeGroupId: boundNativeId } : candidate)
      }
    }
    const committedOrderedTabIds = committedSnapshot?.ids ?? this.pending.orderedTabIds
    this.foldWorkspaceChange(
      {
        groups: nextGroups,
        splits: orderTabSlotsByTabIds(this.pending.splits, committedOrderedTabIds),
      },
      { source: 'radius', label: 'workspace.add-tab-to-group' },
    )
    return {
      groups: nextGroups,
      committedOrderedTabIds,
      committedSnapshot,
      groupTabIds,
    }
  }

  /**
   * Stage-B write-through: reorder a workspace group. Empty (detached or
   * preserved-empty) groups adjust their slot/pinned-band position and
   * refresh native metadata when a live binding exists; member-backed groups
   * lazily materialize when needed, then move as one native block with the
   * canonical pinned-band metadata refresh. Member-backed moves fold group
   * metadata and split-slot order from the same committed native snapshot.
   */
  reorderGroup(
    groupId: string,
    newIndex: number,
    options: ReorderTabGroupOptions = {},
  ):
    | { kind: 'empty'; groups: readonly TabGroup[] }
    | {
        kind: 'moved'
        groups: readonly TabGroup[]
        committedOrderedTabIds: readonly number[]
        committedSnapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot | null
      }
    | null {
    const currentGroups = this.pending.groups
    const group = currentGroups.find((candidate) => candidate.id === groupId)
    if (!group) return null
    const targetPinned = options.pinned ?? group.pinned === true
    const targetGroupModel = options.pinned === undefined
      ? group
      : setTabGroupPinnedModel([group], groupId, options.pinned)[0] ?? group
    const liveTabIds = this.pending.orderedTabIds
    const groupTabIds = liveTabIds.filter((tabId) => group.tabIds.includes(tabId))

    if (groupTabIds.length === 0) {
      const nativeGroupId = this.native?.resolveLiveNativeGroupId(group) ?? null
      const moveEmptyNativeGroup = (
        label: string,
        record: TabGroup,
        groupsForMetadata: readonly TabGroup[],
      ): BrowserShellElectronWebContentsTabTransactionResult | null => {
        if (nativeGroupId === null || !this.native) return null
        try {
          return this.native.applyTransaction({
            label,
            operations: [
              { type: 'moveTabGroup', groupId: nativeGroupId, index: newIndex },
              {
                type: 'updateTabGroup',
                groupId: nativeGroupId,
                properties: nativeTabGroupTitleProperties(record, groupsForMetadata),
              },
            ] as BrowserShellElectronWebContentsTabTransactionOperation[],
          })
        } catch (error) {
          console.warn('[workspace-model] failed to move empty native tab group', error)
          return null
        }
      }
      if (
        !targetPinned &&
        isProjectFolderTabGroup(group) &&
        typeof options.normalGroupOrderIndex === 'number'
      ) {
        const nextOrderIndex = Math.max(0, Math.floor(options.normalGroupOrderIndex))
        const record: TabGroup = {
          ...group,
          emptyGroupOrderIndex: nextOrderIndex,
          ...(nativeGroupId !== null ? { nativeGroupId } : {}),
        }
        delete record.pinned
        const nextGroups = currentGroups.map((candidate) =>
          candidate.id === groupId ? record : candidate)
        moveEmptyNativeGroup('workspace.reorder-empty-project-group', record, nextGroups)
        this.foldWorkspaceChange(
          { groups: nextGroups },
          { source: 'radius', label: 'workspace.reorder-group' },
        )
        return { kind: 'empty', groups: nextGroups }
      }
      if (
        targetPinned &&
        isProjectFolderTabGroup(group) &&
        typeof options.pinnedGroupIndex === 'number'
      ) {
        const pinnedGroups = setTabGroupPinnedModel(currentGroups, groupId, true)
        const nextGroups = reorderPinnedTabGroupOrder(
          pinnedGroups,
          groupId,
          options.pinnedGroupIndex ?? 0,
        )
        moveEmptyNativeGroup(
          'workspace.reorder-empty-pinned-project-group',
          { ...targetGroupModel, ...(nativeGroupId !== null ? { nativeGroupId } : {}) },
          nextGroups,
        )
        this.foldWorkspaceChange(
          { groups: nextGroups },
          { source: 'radius', label: 'workspace.reorder-group' },
        )
        return { kind: 'empty', groups: nextGroups }
      }
      if (!targetPinned && nativeGroupId !== null) {
        const fallbackOrderIndex = Math.max(
          0,
          Math.floor(options.normalGroupOrderIndex ?? newIndex),
        )
        const record: TabGroup = {
          ...group,
          emptyGroupOrderIndex: fallbackOrderIndex,
          nativeGroupId,
        }
        delete record.pinned
        const groupsForMetadata = currentGroups.map((candidate) =>
          candidate.id === groupId ? record : candidate)
        const result = moveEmptyNativeGroup(
          'workspace.reorder-empty-native-group',
          record,
          groupsForMetadata,
        )
        if (!result) return null
        const nextOrderIndex = nativeGroupIndexFromTransaction(
          result,
          nativeGroupId,
          fallbackOrderIndex,
        )
        const nextGroups = groupsForMetadata.map((candidate) => {
          if (candidate.id !== groupId) return candidate
          const nextGroup: TabGroup = {
            ...candidate,
            emptyGroupOrderIndex: nextOrderIndex,
            nativeGroupId,
          }
          delete nextGroup.pinned
          return nextGroup
        })
        this.foldWorkspaceChange(
          { groups: nextGroups },
          { source: 'radius', label: 'workspace.reorder-group' },
        )
        return { kind: 'empty', groups: nextGroups }
      }
      return null
    }

    const nextOrder = moveTabIdBlockInOrder(liveTabIds, groupTabIds, newIndex)
    let nativeGroupId = this.native?.resolveLiveNativeGroupId(group) ?? null
    if ((nativeGroupId === null || nativeGroupId <= 0) && this.native?.readNativeSnapshot) {
      nativeGroupId = nativeGroupIdForRecordIdentity(this.native.readNativeSnapshot(), groupId)
    }
    if (nativeGroupId === null || nativeGroupId <= 0) {
      const created = this.createNativeGroupForRecord(targetGroupModel, groupTabIds, currentGroups)
      if (created) nativeGroupId = created.nativeGroupId
    }
    if (nativeGroupId === null || nativeGroupId <= 0 || !this.native) {
      console.warn('[workspace-model] cannot reorder tab group without a native tab group', {
        groupId,
      })
      return null
    }
    const prunedGroups = pruneTabGroups([...currentGroups], nextOrder)
    const targetPinnedGroups = options.pinned === undefined
      ? prunedGroups
      : setTabGroupPinnedModel(prunedGroups, groupId, options.pinned)
    const reorderedGroups = targetPinned && typeof options.pinnedGroupIndex === 'number'
      ? reorderPinnedTabGroupOrder(targetPinnedGroups, groupId, options.pinnedGroupIndex)
      : targetPinnedGroups
    const groupsForMove = targetPinned
      ? orderPinnedTabGroupsBySection(reorderedGroups)
      : reorderedGroups
    const groupForMove = groupsForMove.find((candidate) => candidate.id === groupId)
      ?? targetGroupModel
    const boundNativeId = nativeGroupId
    let committedSnapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot | null = null
    let nextNativeOrderIndex: number | undefined
    try {
      const metadataOperations = pinnedGroupMetadataUpdateOperations(
        groupsForMove,
        liveNativeGroupIdsFrom(this.pending),
      )
      if (groupForMove.pinned !== true) {
        metadataOperations.unshift({
          type: 'updateTabGroup',
          groupId: boundNativeId,
          properties: nativeTabGroupTitleProperties(
            groupRecordWithMemberTabIds({ ...groupForMove, nativeGroupId: boundNativeId }, groupTabIds),
            groupsForMove,
          ),
        })
      }
      const result = this.native.applyTransaction({
        label: 'workspace.reorder-group.move',
        operations: [
          { type: 'moveTabGroup', groupId: boundNativeId, index: newIndex },
          ...metadataOperations,
        ] as BrowserShellElectronWebContentsTabTransactionOperation[],
      })
      committedSnapshot = result.snapshot
      nextNativeOrderIndex = nativeGroupIndexFromTransaction(result, boundNativeId, newIndex)
    } catch (error) {
      console.warn('[workspace-model] failed to move native tab group', error)
      return null
    }
    let nextGroups: readonly TabGroup[] = groupsForMove.map((candidate) => {
      if (candidate.id !== groupId) return candidate
      const nextGroup: TabGroup = {
        ...candidate,
        nativeGroupId: boundNativeId,
        ...(typeof nextNativeOrderIndex === 'number'
          ? { nativeOrderIndex: nextNativeOrderIndex }
          : {}),
      }
      if (nextGroup.tabIds.length > 0) delete nextGroup.emptyGroupOrderIndex
      return nextGroup
    })
    if (committedSnapshot) {
      nextGroups = projectGroupsFromCommittedSnapshot(committedSnapshot, nextGroups)
    }
    const committedOrderedTabIds = committedSnapshot?.ids ?? this.pending.orderedTabIds
    this.foldWorkspaceChange(
      {
        groups: nextGroups,
        splits: orderTabSlotsByTabIds(this.pending.splits, committedOrderedTabIds),
      },
      { source: 'radius', label: 'workspace.reorder-group' },
    )
    return {
      kind: 'moved',
      groups: nextGroups,
      committedOrderedTabIds,
      committedSnapshot,
    }
  }

  /** Create a tab and its workspace/native group as one compact native commit. */
  createTabInNewGroup(options: {
    createTab: BrowserShellElectronWebContentsCreateTabOptions
    name: string
    kind?: TabGroup['kind']
    managed?: boolean
    collapsed?: boolean
    pinned?: boolean
    pinnedGroupIndex?: number
    projectId?: string
    workspaceKind?: TabGroup['workspaceKind']
    expectedRevision?: number
    operationId?: string
  }): {
    tabId: number
    groupId: string
    groups: readonly TabGroup[]
    nativeResult: WorkspaceNativeGroupedCreateResult
    snapshot: WorkspaceSnapshot
  } | null {
    const native = this.native
    const createGroupedTab = native?.createGroupedTab
    if (!native || !createGroupedTab) return null
    const before = this.pending
    const createdGroupId = createTabGroupId()
    const createdAt = Date.now()
    const proposedGroup: TabGroup = {
      id: createdGroupId,
      name: options.name,
      tabIds: [],
      collapsed: options.collapsed ?? false,
      createdAt,
      ...(options.pinned === true ? { pinned: true } : {}),
      ...(options.kind ? { kind: options.kind } : {}),
      ...(options.managed === true ? { managed: true } : {}),
      ...(options.projectId ? { projectId: options.projectId } : {}),
      ...(options.workspaceKind ? { workspaceKind: options.workspaceKind } : {}),
    }
    let proposedGroups = [...before.groups, proposedGroup]
    if (options.pinned === true) {
      proposedGroups = orderPinnedTabGroupsBySection(proposedGroups)
      if (typeof options.pinnedGroupIndex === 'number') {
        proposedGroups = orderPinnedTabGroupsBySection(reorderPinnedTabGroupOrder(
          proposedGroups,
          createdGroupId,
          options.pinnedGroupIndex,
        ))
      }
    }

    const groupPlacement = nativeGroupBlockPlacementForNewGroup(
      before,
      proposedGroups,
      createdGroupId,
      native.resolveLiveNativeGroupId,
    )
    const cause = {
      source: 'radius' as const,
      label: 'workspace.create-tab-in-new-group',
      ...(options.operationId ? { operationId: options.operationId } : {}),
    }

    let result: WorkspaceNativeGroupedCreateResult
    try {
      result = createGroupedTab({
        ...options.createTab,
        expectedRevision: options.expectedRevision ?? before.nativeRevision,
        cause,
        reusePrewarmed: false,
        group: {
          title: options.name,
          ...(options.collapsed !== undefined ? { collapsed: options.collapsed } : {}),
          metadata: nativeMetadataForGroup(proposedGroup, proposedGroups),
          groupPlacement,
        },
      })
    } catch (error) {
      console.warn('[workspace-model] failed to create tab and native group compactly', error)
      return null
    }

    const tabId = result.tabId
    const nativeGroupId = result.groupId
    if (!Number.isInteger(tabId) || tabId <= 0 || !Number.isInteger(nativeGroupId) || nativeGroupId <= 0) {
      return null
    }
    const committedIds = insertTabIdAtNativeIndex(before.orderedTabIds, tabId, result.index)
    const statesById = new Map(before.statesById)
    if (result.activeTabId !== null) {
      for (const [existingTabId, state] of statesById) {
        if (!state || typeof state !== 'object') continue
        statesById.set(existingTabId, {
          ...(state as Record<string, unknown>),
          highlighted: existingTabId === result.activeTabId,
        })
      }
    }
    const createdState = result.state && typeof result.state === 'object'
      ? result.state as Record<string, unknown>
      : {}
    statesById.set(tabId, {
      ...createdState,
      highlighted: result.activeTabId === tabId,
      pinned: false,
      groupId: nativeGroupId,
    })
    const groupsWithCommittedIdentity = proposedGroups.map((group) => group.id === createdGroupId
      ? { ...group, tabIds: [tabId], nativeGroupId, nativeOrderIndex: result.index }
      : group)
    const splits = tabSlotsFromTabIds(committedIds, result.activeTabId, before.splits)
    this.foldNativeCommit({
      revision: result.acceptedRevision,
      layoutRevision: result.acceptedLayoutRevision,
      ids: committedIds,
      statesById,
      activeTabId: result.activeTabId,
      cause,
    }, {
      groups: groupsWithCommittedIdentity,
      splits,
    })
    return {
      tabId,
      groupId: createdGroupId,
      groups: groupsWithCommittedIdentity,
      nativeResult: result,
      snapshot: this.pending,
    }
  }

  /** Add a tab to an existing workspace group without exposing an ungrouped intermediate state. */
  createTabInExistingGroup(options: {
    createTab: BrowserShellElectronWebContentsCreateTabOptions
    groupId: string
    expectedRevision?: number
    operationId?: string
  }): {
    tabId: number
    groupId: string
    groups: readonly TabGroup[]
    nativeResult: WorkspaceNativeGroupedCreateResult
    snapshot: WorkspaceSnapshot
  } | null {
    const native = this.native
    const createGroupedTab = native?.createGroupedTab
    if (!native || !createGroupedTab) return null
    const before = this.pending
    const target = before.groups.find((group) => group.id === options.groupId)
    if (!target) return null
    const nativeGroupId = native.resolveLiveNativeGroupId(target)
    // A preserved empty group carries its old zero-width strip slot so the
    // native sidecar can materialize it in place. Once a real member is being
    // created, do not stamp that empty-only coordinate back onto the live
    // group's durable metadata.
    const materializedTarget = groupRecordWithMemberTabIds(target, [-1])
    const materializedGroups = before.groups.map((group) => (
      group.id === target.id ? materializedTarget : group
    ))
    const groupPlacement = nativeGroupId === null
      ? nativeGroupBlockPlacementForNewGroup(
          before,
          before.groups,
          target.id,
          native.resolveLiveNativeGroupId,
        )
      : undefined
    const cause = {
      source: 'radius' as const,
      label: 'workspace.create-tab-in-existing-group',
      ...(options.operationId ? { operationId: options.operationId } : {}),
    }

    let result: WorkspaceNativeGroupedCreateResult
    try {
      result = createGroupedTab({
        ...options.createTab,
        expectedRevision: options.expectedRevision ?? before.nativeRevision,
        cause,
        reusePrewarmed: false,
        group: {
          ...(nativeGroupId !== null ? { groupId: nativeGroupId, index: target.tabIds.length } : {}),
          ...(groupPlacement !== undefined ? { groupPlacement } : {}),
          title: target.name,
          collapsed: target.collapsed,
          ...(target.color && target.color !== 'grey' ? { color: target.color } : {}),
          metadata: nativeMetadataForGroup(materializedTarget, materializedGroups),
        },
      })
    } catch (error) {
      console.warn('[workspace-model] failed to create tab in workspace group compactly', error)
      return null
    }

    const committedIds = insertTabIdAtNativeIndex(before.orderedTabIds, result.tabId, result.index)
    const statesById = new Map(before.statesById)
    if (result.activeTabId !== null) {
      for (const [existingTabId, state] of statesById) {
        if (!state || typeof state !== 'object') continue
        statesById.set(existingTabId, {
          ...(state as Record<string, unknown>),
          highlighted: existingTabId === result.activeTabId,
        })
      }
    }
    const createdState = result.state && typeof result.state === 'object'
      ? result.state as Record<string, unknown>
      : {}
    statesById.set(result.tabId, {
      ...createdState,
      highlighted: result.activeTabId === result.tabId,
      pinned: false,
      groupId: result.groupId,
    })
    const nextGroups = addTabToGroupModel(before.groups, result.tabId, target.id).map((group) => {
      if (group.id !== target.id) return group
      const nextGroup = {
        ...group,
        nativeGroupId: result.groupId,
        ...(target.tabIds.length === 0 ? { nativeOrderIndex: result.index } : {}),
      }
      delete nextGroup.emptyGroupOrderIndex
      return nextGroup
    })
    const splits = tabSlotsFromTabIds(committedIds, result.activeTabId, before.splits)
    this.foldNativeCommit({
      revision: result.acceptedRevision,
      layoutRevision: result.acceptedLayoutRevision,
      ids: committedIds,
      statesById,
      activeTabId: result.activeTabId,
      cause,
    }, {
      groups: nextGroups,
      splits,
    })
    return {
      tabId: result.tabId,
      groupId: target.id,
      groups: nextGroups,
      nativeResult: result,
      snapshot: this.pending,
    }
  }

  createGroup(tabId: number, options?: {
    name?: string
    kind?: TabGroup['kind']
    managed?: boolean
    collapsed?: boolean
    pinned?: boolean
    pinnedGroupIndex?: number
    projectId?: string
    workspaceKind?: TabGroup['workspaceKind']
    expectedRevision?: number
    operationId?: string
  }): { groupId: string; groups: readonly TabGroup[] } | null {
    if (!this.native) return null
    const createdGroupId = createTabGroupId()
    const groupName = options?.name ?? defaultTabGroupName(this.pending.groups)
    const createdAt = Date.now()
    const liveTabIds = this.pending.orderedTabIds
    const liveTabIdSet = new Set(liveTabIds)
    const groupTabIds = expandTabIdsToContainingSplitSlots(this.pending.splits, [tabId], liveTabIds)
      .filter((candidate) => liveTabIdSet.has(candidate))
    if (groupTabIds.length === 0) groupTabIds.push(tabId)
    let proposedGroups = createGroupWithTabModel(
      this.pending.groups,
      groupTabIds[0] ?? tabId,
      groupName,
      createdGroupId,
      {
        kind: options?.kind,
        managed: options?.managed,
        collapsed: options?.collapsed,
        createdAt,
        pinned: options?.pinned,
        projectId: options?.projectId,
        workspaceKind: options?.workspaceKind,
      },
    )
    for (const memberTabId of groupTabIds.slice(1)) {
      proposedGroups = addTabToGroupModel(proposedGroups, memberTabId, createdGroupId)
    }
    if (options?.pinned === true) {
      proposedGroups = orderPinnedTabGroupsBySection(proposedGroups)
      if (typeof options.pinnedGroupIndex === 'number') {
        proposedGroups = orderPinnedTabGroupsBySection(reorderPinnedTabGroupOrder(
          proposedGroups,
          createdGroupId,
          options.pinnedGroupIndex,
        ))
      }
    }
    const proposedGroup = proposedGroups.find((entry) => entry.id === createdGroupId)
    if (!proposedGroup) return null
    const desiredOrder = orderTabIdsWithPinnedGroups(
      liveTabIds,
      pinnedTabIdsFrom(this.pending),
      proposedGroups,
    )
    const groupTabIdSet = new Set(groupTabIds)
    const desiredIndex = desiredOrder.findIndex((candidate) => groupTabIdSet.has(candidate))
    logProjectGroupOrderDebug(options?.operationId, 'workspace-model', 'create-group:planned', {
      desiredIndex,
      desiredOrder,
      groupTabIds,
      groupsBefore: summarizeProjectGroupOrder(this.pending.groups, liveTabIds),
      proposedGroups: summarizeProjectGroupOrder(proposedGroups, desiredOrder),
      requestedPinnedGroupIndex: options?.pinnedGroupIndex ?? null,
      tabId,
    })
    let committedSnapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
    let nativeGroupId: number
    try {
      const result = this.native.applyTransaction({
        ...(options?.expectedRevision !== undefined ? { expectedRevision: options.expectedRevision } : {}),
        ...(options?.operationId
          ? {
              cause: {
                source: 'radius',
                label: 'workspace.create-group-with-tab',
                operationId: options.operationId,
              },
            }
          : {}),
        label: 'workspace.create-group-with-tab',
        operations: [{
          type: 'groupTabs',
          tabs: groupTabIds,
          options: {
            title: groupName,
            ...(options?.collapsed !== undefined ? { collapsed: options.collapsed } : {}),
            metadata: nativeMetadataForGroup(proposedGroup, proposedGroups),
            ...(options?.pinned === true && desiredIndex >= 0
              ? { groupPlacement: { index: desiredIndex } }
              : {}),
          },
          ref: 'group',
        }, ...pinnedGroupMetadataUpdateOperations(
          proposedGroups,
          liveNativeGroupIdsFrom(this.pending),
          new Set([createdGroupId]),
        )] as BrowserShellElectronWebContentsTabTransactionOperation[],
      })
      const createdNativeGroupId = result.groupIds.group ?? -1
      if (createdNativeGroupId <= 0) return null
      nativeGroupId = createdNativeGroupId
      committedSnapshot = result.snapshot
      logProjectGroupOrderDebug(options?.operationId, 'workspace-model', 'create-group:native-commit', {
        createdNativeGroupId,
        nativeSnapshot: summarizeProjectGroupNativeSnapshot(committedSnapshot),
      })
    } catch (error) {
      console.warn('[workspace-model] failed to create native tab group', error)
      return null
    }
    const withNativeGroup = proposedGroups.map((entry) => entry.id === createdGroupId
      ? { ...entry, nativeGroupId }
      : entry)
    const nextGroups = projectGroupsFromCommittedSnapshot(committedSnapshot, withNativeGroup)
    logProjectGroupOrderDebug(options?.operationId, 'workspace-model', 'create-group:projected', {
      groupsWithNativeBinding: summarizeProjectGroupOrder(withNativeGroup, committedSnapshot.ids),
      projectedGroups: summarizeProjectGroupOrder(nextGroups, committedSnapshot.ids),
    })
    this.foldWorkspaceChange(
      {
        groups: nextGroups,
        splits: orderTabSlotsByTabIds(this.pending.splits, committedSnapshot.ids),
      },
      { source: 'radius', label: 'workspace.create-group-with-tab' },
    )
    if (options?.name === undefined && !options?.managed && !options?.projectId &&
        (!options?.kind || options.kind === 'user')) {
      this.automaticGroupNames.set(createdGroupId, { name: groupName })
    }
    return { groupId: createdGroupId, groups: nextGroups }
  }

  /**
   * Attach project metadata and native group membership in one revision-fenced
   * Electron transaction. Product/chat stores are updated only after this
   * committed snapshot has been accepted by the caller.
   */
  commitProjectAttachment(input: {
    expectedRevision?: number
    group: {
      name: string
      pinned: boolean
      pinnedGroupIndex?: number
      projectId: string
      workspaceKind?: TabGroup['workspaceKind']
    }
    tabId: number
    tabMetadata: unknown
  }): WorkspaceProjectAttachmentOutcome | null {
    if (!this.native) return null
    const commitBase = this.native.readNativeSnapshot()
    if (!commitBase.ids.includes(input.tabId)) return null

    const liveTabIds = commitBase.ids
    const liveTabIdSet = new Set(liveTabIds)
    const memberTabIds = expandTabIdsToContainingSplitSlots(
      this.pending.splits,
      [input.tabId],
      liveTabIds,
    ).filter((tabId) => liveTabIdSet.has(tabId))
    if (memberTabIds.length === 0) memberTabIds.push(input.tabId)

    const currentGroups = this.pending.groups
    const existing = currentGroups.find((group) =>
      group.kind === 'project-chat' && group.projectId === input.group.projectId
    ) ?? null
    const groupId = existing?.id ?? createTabGroupId()
    const createdAt = existing?.createdAt ?? Date.now()
    let proposedGroups = existing
      ? setTabGroupPinnedModel(currentGroups, groupId, input.group.pinned)
      : createGroupWithTabModel(
          currentGroups,
          memberTabIds[0] ?? input.tabId,
          input.group.name,
          groupId,
          {
            kind: 'project-chat',
            managed: false,
            createdAt,
            pinned: input.group.pinned,
            projectId: input.group.projectId,
            workspaceKind: input.group.workspaceKind,
          },
        )
    for (const memberTabId of memberTabIds) {
      proposedGroups = addTabToGroupModel(proposedGroups, memberTabId, groupId)
    }
    if (input.group.pinned) {
      proposedGroups = orderPinnedTabGroupsBySection(proposedGroups)
      if (typeof input.group.pinnedGroupIndex === 'number') {
        proposedGroups = orderPinnedTabGroupsBySection(reorderPinnedTabGroupOrder(
          proposedGroups,
          groupId,
          input.group.pinnedGroupIndex,
        ))
      }
    }
    const proposedGroup = proposedGroups.find((group) => group.id === groupId) ?? null
    if (!proposedGroup) return null

    let nativeGroupId = this.native.resolveLiveNativeGroupId(existing ?? groupId)
    if (nativeGroupId === null || nativeGroupId <= 0) {
      nativeGroupId = nativeGroupIdForRecordIdentity(commitBase, groupId)
    }
    const operations: BrowserShellElectronWebContentsTabTransactionOperation[] = []
    if (nativeGroupId === null || nativeGroupId <= 0) {
      const desiredOrder = orderTabIdsWithPinnedGroups(
        liveTabIds,
        pinnedTabIdsFrom(this.pending),
        proposedGroups,
      )
      const memberSet = new Set(memberTabIds)
      const desiredIndex = desiredOrder.findIndex((tabId) => memberSet.has(tabId))
      operations.push({
        type: 'groupTabs',
        tabs: memberTabIds,
        options: {
          title: input.group.name.trim(),
          metadata: nativeMetadataForGroup(proposedGroup, proposedGroups),
          ...(input.group.pinned && desiredIndex >= 0
            ? { groupPlacement: { index: desiredIndex } }
            : {}),
        },
        ref: 'projectGroup',
      })
    } else {
      const currentMembers = commitBase.states
        .filter((state) => state.groupId === nativeGroupId)
        .map((state) => state.id)
      if (!memberTabIds.every((tabId) => currentMembers.includes(tabId))) {
        operations.push({
          type: 'groupTabs',
          tabs: memberTabIds,
          options: {
            groupId: nativeGroupId,
            index: existing?.tabIds.length ?? currentMembers.length,
          },
        })
      }
      operations.push({
        type: 'updateTabGroup',
        groupId: nativeGroupId,
        properties: nativeTabGroupTitleProperties(proposedGroup, proposedGroups),
      })
    }
    operations.push({
      type: 'setTabMetadata',
      tab: input.tabId,
      metadata: input.tabMetadata,
    })
    operations.push(...pinnedGroupMetadataUpdateOperations(
      proposedGroups,
      liveNativeGroupIdsFrom(this.pending),
      new Set([groupId]),
    ) as BrowserShellElectronWebContentsTabTransactionOperation[])

    let nativeResult: BrowserShellElectronWebContentsTabTransactionResult
    try {
      nativeResult = this.native.applyTransaction({
        expectedRevision: input.expectedRevision ?? commitBase.revision,
        label: 'workspace.commit-project-attachment',
        operations,
      })
    } catch (error) {
      if (isNativeTabRevisionConflict(error)) throw error
      console.warn('[workspace-model] failed to commit project attachment', error)
      return null
    }
    const committedNativeGroupId = nativeGroupId && nativeGroupId > 0
      ? nativeGroupId
      : nativeResult.groupIds.projectGroup ?? -1
    if (committedNativeGroupId <= 0) return null

    const withNativeGroup = proposedGroups.map((group) => group.id === groupId
      ? { ...group, nativeGroupId: committedNativeGroupId }
      : group)
    const nextGroups = projectGroupsFromCommittedSnapshot(nativeResult.snapshot, withNativeGroup)
    const committedGroup = nextGroups.find((group) => group.id === groupId) ?? null
    if (!committedGroup || !memberTabIds.every((tabId) => committedGroup.tabIds.includes(tabId))) {
      return null
    }
    this.foldNativeCommit({
      revision: Math.max(nativeResult.acceptedRevision, nativeResult.snapshot.revision),
      layoutRevision: Math.max(
        nativeResult.acceptedLayoutRevision,
        nativeResult.snapshot.layoutRevision,
      ),
      ids: nativeResult.snapshot.ids,
      statesById: new Map(nativeResult.snapshot.states.map((state) => [state.id, state])),
      activeTabId: nativeResult.snapshot.activeTabId ?? this.pending.activeTabId,
      cause: { source: 'radius', label: 'workspace.commit-project-attachment' },
    }, {
      groups: nextGroups,
      splits: orderTabSlotsByTabIds(this.pending.splits, nativeResult.snapshot.ids),
    })
    return { groupId, nativeResult, snapshot: this.pending }
  }

  /**
   * Stage-B write-through: dissolve a workspace group. Detached empty product
   * records can be removed locally. Live-bound groups must first delete or
   * ungroup successfully in native state; otherwise the command aborts.
   */
  dissolveGroup(groupId: string): { groups: readonly TabGroup[] } | null {
    const groups = this.pending.groups
    const group = groups.find((candidate) => candidate.id === groupId) ?? null
    if (!group) return null
    if (group && this.native) {
      const nativeGroupId = this.native.resolveLiveNativeGroupId(group)
      const deleted = nativeGroupId !== null && nativeGroupId > 0
        ? this.native.deleteNativeGroup(nativeGroupId)
        : false
      if (!deleted && group.tabIds.length > 0) {
        try {
          this.native.applyTransaction({
            label: 'workspace.dissolve-group',
            operations: [{ type: 'ungroupTabs', tabs: group.tabIds }],
          })
        } catch (error) {
          console.warn('[workspace-model] failed to ungroup native tab group', error)
          return null
        }
      }
    } else if (group.tabIds.length > 0) {
      return null
    }
    const nextGroups = deleteTabGroupModel(groups, groupId)
    this.foldWorkspaceChange(
      { groups: nextGroups },
      { source: 'radius', label: 'workspace.dissolve-group' },
    )
    return { groups: nextGroups }
  }

  /**
   * Stage-B write-through: the sidebar drag commit's native phase. Reads one
   * fresh commit-base snapshot (the gesture fences on the live revision),
   * resolves the drop against the live order, and issues the semantic
   * transaction: JOIN into a live target (lazily materializing detached
   * targets, skipping the redundant JOIN when the creation already seeded
   * the block), or conditional-ungroup + block move for plain slots. Returns
   * null after logging when the native side rejects. The caller owns the
   * event-quarantine gate and the presentation commit
   * (composeGroupsAfterSlotMove inside its functional updater).
   */
  async moveTabsToSlot(
    tabIds: readonly number[],
    newIndex: number,
    targetGroup: TabGroupMembershipTarget,
    options: {
      operationId: string
      expectedRevision?: number
      anchorTabId?: number | null
      anchorPosition?: 'after' | 'before'
      targetPinned?: boolean
      targetPinnedIndex?: number | null
    },
  ): Promise<SlotMoveOutcome | null> {
    if (!this.native) return null
    const uniqueTabIds = Array.from(new Set(tabIds))
    const commitBaseSnapshot = this.native.readNativeSnapshot()
    const expectedRevision = options.expectedRevision ?? commitBaseSnapshot.revision
    const liveTabIds = [...commitBaseSnapshot.ids]
    const blockTabIds = liveTabIds.filter((tabId) => uniqueTabIds.includes(tabId))
    if (blockTabIds.length === 0) return null

    const currentGroups = this.pending.groups
    const targetGroupRecord = targetGroup
      ? currentGroups.find((group) => group.id === targetGroup.groupId) ?? null
      : null
    // Re-resolve the drop position against the live order at commit time:
    // render-time absolute indexes go stale when native mutates the strip
    // mid-drag; the anchor tab captured at release survives those shifts.
    const blockTabIdSet = new Set(blockTabIds)
    const liveTabIdsWithoutBlock = liveTabIds.filter((tabId) => !blockTabIdSet.has(tabId))
    let resolvedIndex = newIndex
    if (typeof options.anchorTabId === 'number') {
      const anchorIndex = liveTabIdsWithoutBlock.indexOf(options.anchorTabId)
      if (anchorIndex >= 0) {
        resolvedIndex = options.anchorPosition === 'after' ? anchorIndex + 1 : anchorIndex
      }
    }

    let nativeJoinMemberTabIds: readonly number[] | null = null
    let committedSnapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot | null = null
    let committedResult: BrowserShellElectronWebContentsTabTransactionResult | null = null
    let committedTargetNativeGroupId: number | null = null
    let nextOrder: readonly number[] = liveTabIds
    try {
      let nativeGroupId = targetGroupRecord || targetGroup?.groupId
        ? this.native.resolveLiveNativeGroupId(targetGroupRecord ?? targetGroup?.groupId ?? '')
        : null
      if (targetGroup && (nativeGroupId === null || nativeGroupId <= 0)) {
        nativeGroupId = nativeGroupIdForRecordIdentity(
          commitBaseSnapshot,
          targetGroupRecord?.id ?? targetGroup.groupId,
        )
      }
      let createdEmptyTargetGroupResult:
        | BrowserShellElectronWebContentsTabTransactionResult
        | null = null
      let transactionExpectedRevision = expectedRevision
      if (targetGroup && (nativeGroupId === null || nativeGroupId <= 0) && targetGroupRecord) {
        const seedTabIds = targetGroupRecord.tabIds.length > 0
          ? targetGroupRecord.tabIds
          : blockTabIds
        const created = await this.createNativeGroupForRecordAsync(
          targetGroupRecord,
          seedTabIds,
          currentGroups,
          options.operationId,
          expectedRevision,
        )
        if (created) {
          nativeGroupId = created.nativeGroupId
          transactionExpectedRevision = created.result.acceptedRevision
          if (targetGroupRecord.tabIds.length === 0) {
            createdEmptyTargetGroupResult = created.result
          }
        }
      }
      if (targetGroup && nativeGroupId !== null && nativeGroupId > 0) {
        // Creating the live group with the dropped block already commits the
        // first-tab drop; a second JOIN for that complete one-block
        // membership would leave Chromium with no non-moving destination
        // child. Existing live groups use one atomic JOIN placement.
        const result = createdEmptyTargetGroupResult ?? await this.native.applyTransactionAsync({
          ...(transactionExpectedRevision !== undefined
            ? { expectedRevision: transactionExpectedRevision }
            : {}),
          label: 'workspace.sidebar-slot.join-group',
          operationId: options.operationId,
          operations: [{
            type: 'moveTabs',
            tabs: uniqueTabIds,
            placement: {
              group: {
                id: nativeGroupId,
                ...(typeof targetGroup.tabIndex === 'number'
                  ? { index: targetGroup.tabIndex }
                  : {}),
              },
            },
          }] as BrowserShellElectronWebContentsTabTransactionOperation[],
        })
        committedResult = result
        committedSnapshot = result.snapshot
        committedTargetNativeGroupId = nativeGroupId
        nextOrder = [...result.snapshot.ids]
        const nativeMemberTabIds = new Set(
          tabIdsForNativeGroupInSnapshot(result.snapshot, nativeGroupId, uniqueTabIds),
        )
        for (const tabId of uniqueTabIds) nativeMemberTabIds.add(tabId)
        const orderedMemberTabIds = nextOrder.filter((tabId) => nativeMemberTabIds.has(tabId))
        nativeJoinMemberTabIds = orderedMemberTabIds.length > 0 ? orderedMemberTabIds : null
      } else if (!targetGroup) {
        const nativeStateByTabId = new Map(
          commitBaseSnapshot.states.map((state) => [state.id, state]),
        )
        const nativeGroupIdByTabId = new Map(
          commitBaseSnapshot.states.map((state) => [state.id, state.groupId ?? -1]),
        )
        const shouldUngroupBlock = blockTabIds.some((tabId) => {
          const memberNativeGroupId = nativeGroupIdByTabId.get(tabId)
          return typeof memberNativeGroupId === 'number' && memberNativeGroupId > 0
        })
        const shouldSetPinnedBlock = options.targetPinned === true || (
          options.targetPinned === false &&
          blockTabIds.some((tabId) => nativeStateByTabId.get(tabId)?.pinned === true)
        )
        const transactionLabel = shouldSetPinnedBlock
          ? options.targetPinned
            ? 'workspace.sidebar-slot.pin-tabs'
            : 'workspace.sidebar-slot.unpin-tabs'
          : 'workspace.sidebar-slot.ungroup-tabs'
        const targetOrderIndex = options.targetPinned
          ? pinnedDropLeafIndex(
              liveTabIds.filter((id) => nativeStateByTabId.get(id)?.pinned === true),
              commitBaseSnapshot.layout as TabSlotsState,
              blockTabIdSet,
              options.targetPinnedIndex ?? 0,
            )
          : resolvedIndex
        const projectedOrder = moveTabIdBlockInOrder(
          liveTabIds,
          blockTabIds,
          targetOrderIndex,
        )
        const projectedLayout = orderTabSlotsByTabIds(
          commitBaseSnapshot.layout as TabSlotsState,
          projectedOrder,
        )
        const operations: BrowserShellElectronWebContentsTabTransactionOperation[] =
          shouldSetPinnedBlock
            ? [
                {
                  type: 'setPinned',
                  tabs: blockTabIds,
                  pinned: options.targetPinned === true,
                  options: { index: targetOrderIndex },
                },
                {
                  type: 'setLayout',
                  layout: projectedLayout,
                  anchor: blockTabIds[0],
                },
              ]
            : [
                ...(shouldUngroupBlock
                  ? [{ type: 'ungroupTabs' as const, tabs: blockTabIds }]
                  : []),
                {
                  type: 'moveTabs' as const,
                  tabs: blockTabIds,
                  placement: resolvedIndex,
                },
                {
                  type: 'setLayout' as const,
                  layout: projectedLayout,
                  anchor: blockTabIds[0],
                },
              ]
        const result = await this.native.applyTransactionAsync({
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
          label: transactionLabel,
          operationId: options.operationId,
          operations,
        })
        committedResult = result
        committedSnapshot = result.snapshot
        nextOrder = [...result.snapshot.ids]
      } else {
        console.warn('[workspace-model] cannot move tab into group without a native tab group', {
          groupId: targetGroup.groupId,
          tabIds: uniqueTabIds,
        })
        return null
      }
    } catch (error) {
      console.warn('[workspace-model] failed to sync native sidebar tab grouping', error)
      return null
    }
    if (!committedSnapshot || !committedResult) return null
    const commit: SlotMoveCommit = {
      committedResult,
      committedSnapshot,
      nextOrder,
      liveTabIds,
      uniqueTabIds,
      nativeJoinMemberTabIds,
      committedTargetNativeGroupId,
    }
    const groups = projectGroupsFromCommittedSnapshot(
      committedSnapshot,
      composeGroupsAfterSlotMove(currentGroups, targetGroup, commit),
    )
    const splits = orderTabSlotsByTabIds(this.pending.splits, [...nextOrder])
    this.foldNativeCommit({
      revision: Math.max(committedResult.acceptedRevision, committedSnapshot.revision),
      layoutRevision: Math.max(
        committedResult.acceptedLayoutRevision,
        committedSnapshot.layoutRevision,
      ),
      ids: committedSnapshot.ids,
      statesById: new Map(committedSnapshot.states.map((state) => [state.id, state])),
      activeTabId: committedSnapshot.activeTabId ?? this.pending.activeTabId,
      cause: { source: 'radius', label: 'workspace.move-tabs-to-slot' },
    }, { groups, splits })
    return {
      ...commit,
      groups,
      snapshot: this.pending,
    }
  }

  private async createNativeGroupForRecordAsync(
    group: TabGroup,
    tabIds: readonly number[],
    groups: readonly TabGroup[],
    operationId: string,
    expectedRevision: number | undefined,
  ): Promise<{
    nativeGroupId: number
    result: BrowserShellElectronWebContentsTabTransactionResult
  } | null> {
    if (tabIds.length === 0 || !this.native) return null
    const color = group.color && group.color !== 'grey' ? group.color : undefined
    const memberRecord = groupRecordWithMemberTabIds(group, tabIds)
    const groupPlacementIndex = placementIndexForGroup(
      this.pending,
      memberRecord,
      groups,
    )
    try {
      const result = await this.native.applyTransactionAsync({
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        label: 'workspace.create-native-group-for-record',
        operationId,
        operations: [{
          type: 'groupTabs',
          tabs: tabIds,
          options: {
            collapsed: group.collapsed,
            ...nativeTabGroupTitleProperties(memberRecord, groups),
            ...(color ? { color } : {}),
            // Identity must land in the same commit that creates the group:
            // an identity-less native group is up for grabs by any stale
            // binding (the persistent-tab reconciler resolves group identity
            // from member markers when metadata carries none).
            metadata: nativeMetadataForGroup(memberRecord, groups),
            ...(groupPlacementIndex !== undefined
              ? { groupPlacement: { index: groupPlacementIndex } }
              : {}),
          },
          ref: 'group',
        }, ...pinnedGroupMetadataUpdateOperations(
          groups,
          liveNativeGroupIdsFrom(this.pending),
          new Set([group.id]),
        )] as BrowserShellElectronWebContentsTabTransactionOperation[],
      })
      const nativeGroupId = result.groupIds.group ?? -1
      return nativeGroupId > 0 ? { nativeGroupId, result } : null
    } catch (error) {
      console.warn('[workspace-model] failed to create native tab group', error)
      return null
    }
  }

  private createNativeGroupForRecord(
    group: TabGroup,
    tabIds: readonly number[],
    groups: readonly TabGroup[],
    expectedRevision?: number,
  ): {
    acceptedRevision: number
    nativeGroupId: number
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
  } | null {
    if (tabIds.length === 0 || !this.native) return null
    const color = group.color && group.color !== 'grey' ? group.color : undefined
    const memberRecord = groupRecordWithMemberTabIds(group, tabIds)
    const groupPlacementIndex = placementIndexForGroup(
      this.pending,
      memberRecord,
      groups,
    )
    try {
      const result = this.native.applyTransaction({
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        label: 'workspace.create-native-group-for-record',
        operations: [{
          type: 'groupTabs',
          tabs: tabIds,
          options: {
            collapsed: group.collapsed,
            ...nativeTabGroupTitleProperties(memberRecord, groups),
            ...(color ? { color } : {}),
            // Same-commit identity stamp — see createNativeGroupForRecordAsync.
            metadata: nativeMetadataForGroup(memberRecord, groups),
            ...(groupPlacementIndex !== undefined
              ? { groupPlacement: { index: groupPlacementIndex } }
              : {}),
          },
          ref: 'group',
        }, ...pinnedGroupMetadataUpdateOperations(
          groups,
          liveNativeGroupIdsFrom(this.pending),
          new Set([group.id]),
        )] as BrowserShellElectronWebContentsTabTransactionOperation[],
      })
      const nativeGroupId = result.groupIds.group ?? -1
      return nativeGroupId > 0
        ? { acceptedRevision: result.acceptedRevision, nativeGroupId, snapshot: result.snapshot }
        : null
    } catch (error) {
      console.warn('[workspace-model] failed to create native tab group', error)
      return null
    }
  }

  /**
   * Render path (useSyncExternalStore contract): the last coherent publish.
   * Stable reference until the next `publishCoherent()`.
   */
  getSnapshot = (): WorkspaceSnapshot => this.published

  /** Latest folded truth, including staged folds not yet published. */
  getLatest = (): WorkspaceSnapshot => this.pending

  /** True while a compact mutation burst owns the next visual publication. */
  isCoherentPublishDeferred = (): boolean => this.coherentPublishDeferred
  /** Diagnostic only: distinguish a staged frame from a queued publication. */
  isCoherentPublishScheduled = (): boolean => this.coherentPublishScheduled

  subscribe = (listener: WorkspaceModelListener): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Stage an accepted native commit, optionally joined with the workspace
   * containers derived from the same commit. Consumers see the coalesced
   * operation at the next window-task publication (or an eager before-paint
   * flush). Returns false when the commit is dropped as stale.
   */
  foldNativeCommit(
    commit: WorkspaceNativeCommit,
    containers: WorkspaceContainers = {},
    options: WorkspaceFoldOptions = {},
  ): boolean {
    const previous = this.pending
    if (commit.revision < previous.nativeRevision) return false
    if (
      commit.revision === previous.nativeRevision &&
      commit.layoutRevision < previous.nativeLayoutRevision
    ) {
      return false
    }
    const liveIds = new Set(commit.ids)
    const activeTabId = commit.activeTabId !== null
      ? commit.activeTabId
      : previous.activeTabId !== null && liveIds.has(previous.activeTabId)
        ? previous.activeTabId
        : null
    const next: WorkspaceSnapshot = {
      ...previous,
      workspaceRevision: previous.workspaceRevision + 1,
      nativeRevision: commit.revision,
      nativeLayoutRevision: commit.layoutRevision,
      orderedTabIds: [...commit.ids],
      statesById: commit.statesById ?? previous.statesById,
      activeTabId,
      ...this.joinContainers(previous, containers),
      cause: commit.cause ?? null,
    }
    next.displayTabIds = composeDisplayTabIds(next)
    this.pending = next
    if (options.publication === 'manual') {
      this.coherentPublishDeferred = true
    } else {
      this.scheduleCoherentPublish()
    }
    return true
  }

  /**
   * Stage a workspace-only change (e.g. renaming a detached project, empty
   * project reorder). Mints a workspace revision; the native tuple is
   * unchanged because Chromium state did not move.
   */
  foldWorkspaceChange(containers: WorkspaceContainers, cause: unknown = null): void {
    const previous = this.pending
    const next: WorkspaceSnapshot = {
      ...previous,
      workspaceRevision: previous.workspaceRevision + 1,
      ...this.joinContainers(previous, containers),
      cause,
    }
    next.displayTabIds = containers.groups !== undefined
      ? composeDisplayTabIds(next)
      : previous.displayTabIds
    this.pending = next
    this.scheduleCoherentPublish()
  }

  /**
   * Fold any changed containers, then promote the pending snapshot to the
   * published one and notify subscribers. Normally invoked by the scheduled
   * window task; the runtime may also invoke it in a layout effect to publish
   * before paint.
   */
  publishCoherent(containers: WorkspaceContainers = {}): void {
    this.coherentPublishDeferred = false
    const changedContainers: WorkspaceContainers = {}
    if (containers.groups !== undefined && containers.groups !== this.pending.groups) {
      changedContainers.groups = containers.groups
    }
    if (containers.splits !== undefined && containers.splits !== this.pending.splits) {
      changedContainers.splits = containers.splits
    }
    if (changedContainers.groups !== undefined || changedContainers.splits !== undefined) {
      this.foldWorkspaceChange(changedContainers)
    }
    if (this.published === this.pending) return
    const liveGroupIds = new Set(this.pending.groups.map((group) => group.id))
    for (const groupId of this.automaticGroupNames.keys()) {
      if (!liveGroupIds.has(groupId) || !this.canAutomaticallyNameGroup(groupId)) this.automaticGroupNames.delete(groupId)
    }
    this.published = this.pending
    for (const listener of [...this.listeners]) {
      listener(this.published)
    }
  }

  private scheduleCoherentPublish(): void {
    if (this.coherentPublishScheduled) return
    this.coherentPublishScheduled = true
    enqueueWindowProjection(() => {
      this.coherentPublishScheduled = false
      if (this.coherentPublishDeferred) return
      this.publishCoherent()
    })
  }

  private joinContainers(
    previous: WorkspaceSnapshot,
    containers: WorkspaceContainers,
  ): Pick<WorkspaceSnapshot, 'groups' | 'sections' | 'splits'> {
    const groups = containers.groups ?? previous.groups
    return {
      groups,
      sections: containers.groups ? orderPinnedTabGroupsBySection(groups) : previous.sections,
      splits: containers.splits ?? previous.splits,
    }
  }
}

let rendererTabWorkspaceModel: TabWorkspaceModel | null = null

/**
 * One workspace authority for this renderer window. Electron gives each
 * BrowserWindow an isolated renderer world, so module lifetime is window
 * lifetime rather than React provider lifetime.
 */
export function getRendererTabWorkspaceModel(): TabWorkspaceModel {
  rendererTabWorkspaceModel ??= new TabWorkspaceModel()
  return rendererTabWorkspaceModel
}
