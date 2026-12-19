import {
  expandTabIdsToContainingSplitSlots,
  findSlotContainingTab,
  visibleTabIds,
  type TabSlotsState,
} from './tab-slots'
import type { TabGroup } from '../groups/tab-groups'

export type ToggleTabGroupCollapsedDeps = {
  tabGroupsRef: { current: readonly TabGroup[] }
  tabSlots: TabSlotsState
  manager: { list: () => readonly { id: number }[] }
  isMainOwnedWindow: () => boolean
  resolveLiveNativeTabGroupId: (group: TabGroup) => number | null
  getMainWindowClient: () => {
    execute: (command: { type: 'toggle-group-collapsed'; groupId: number }) => Promise<unknown>
  }
  createNativeTabGroupForExistingGroup: (group: TabGroup) => number | null
  applyNativeTabTransactionAndSync: (transaction: BrowserShellElectronWebContentsTabTransaction) => unknown
  foldWorkspaceGroups: (groups: TabGroup[]) => void
}

/** Collapse or expand a tab group without closing, activating or regrouping anything. */
export function toggleTabGroupCollapsed(
  {
    tabGroupsRef,
    tabSlots,
    manager,
    isMainOwnedWindow,
    resolveLiveNativeTabGroupId,
    getMainWindowClient,
    createNativeTabGroupForExistingGroup,
    applyNativeTabTransactionAndSync,
    foldWorkspaceGroups,
  }: ToggleTabGroupCollapsedDeps,
  groupId: string,
): void {
  const currentTabGroups = tabGroupsRef.current
  const group = currentTabGroups.find((candidate) => candidate.id === groupId)
  if (!group) return
  if (isMainOwnedWindow()) {
    const nativeGroupId = resolveLiveNativeTabGroupId(group)
    if (nativeGroupId === null || nativeGroupId <= 0) {
      console.warn('[browser-shell] cannot collapse a group without native ownership')
      return
    }
    // Main reads the current native collapsed bit and performs one update.
    // Observation updates this projection; never predict state, regroup split
    // partners or manufacture a native group in the UI command path.
    void getMainWindowClient().execute({ type: 'toggle-group-collapsed', groupId: nativeGroupId })
      .catch(error => console.warn('[browser-shell] failed to toggle native tab group', error))
    return
  }
  const collapsed = !group.collapsed
  const orderedTabIds = manager.list().map((handle) => handle.id)
  const expandedGroupTabIds = expandTabIdsToContainingSplitSlots(tabSlots, group.tabIds, orderedTabIds)
  const missingSplitTabIds = expandedGroupTabIds.filter((tabId) => !group.tabIds.includes(tabId))
  // Collapse is presentation, not a close or an activation. Keep every
  // native split and the active page intact; the sidebar retains its active
  // row and hides only siblings. Never prune layout or steal input focus.
  let nativeGroupId = resolveLiveNativeTabGroupId(group)
  if (nativeGroupId === null || nativeGroupId <= 0) {
    nativeGroupId = createNativeTabGroupForExistingGroup({
      ...group,
      tabIds: expandedGroupTabIds.length > 0 ? expandedGroupTabIds : group.tabIds,
    })
  }
  const operations: BrowserShellElectronWebContentsTabTransactionOperation[] = []
  if (missingSplitTabIds.length > 0 && nativeGroupId !== null && nativeGroupId > 0) {
    // Place each adopted split partner immediately after its grouped anchor
    // (the member of its split slot that is already in the group) instead of
    // appending at the end of the group block, so split members stay
    // contiguous in the native strip order.
    const groupIndexByTabId = new Map(group.tabIds.map((groupTabId, index) => [groupTabId, index]))
    for (const missingTabId of missingSplitTabIds) {
      const missingTabSlot = findSlotContainingTab(tabSlots, missingTabId)
      const slotTabIds = missingTabSlot ? visibleTabIds(missingTabSlot.root) : []
      const anchorGroupIndex = slotTabIds
        .map((slotTabId) => groupIndexByTabId.get(slotTabId))
        .find((index): index is number => typeof index === 'number')
      operations.push({
        type: 'groupTabs',
        tabs: [missingTabId],
        options: {
          groupId: nativeGroupId,
          index: anchorGroupIndex !== undefined ? anchorGroupIndex + 1 : group.tabIds.length,
        },
      })
    }
  }
  if (nativeGroupId !== null) {
    operations.push({
      type: 'updateTabGroup',
      groupId: nativeGroupId,
      properties: {
        collapsed,
      },
    })
  }
  if (operations.length === 0) return
  try {
    applyNativeTabTransactionAndSync({
      label: 'runtime.toggle-tab-group-collapsed',
      operations,
    })
  } catch (error) {
    console.warn('[browser-shell] failed to toggle native tab group', error)
    return
  }
  const previousGroups = tabGroupsRef.current
  const normalized = missingSplitTabIds.length > 0
      ? previousGroups.map((candidate) =>
          candidate.id === groupId
            ? {
                ...candidate,
                tabIds: expandedGroupTabIds,
                ...(nativeGroupId !== null ? { nativeGroupId } : {}),
              }
            : candidate
        )
      : previousGroups
  // The native observer may already have folded the requested value. Assign
  // that value after success instead of toggling the newest snapshot again.
  const nextGroups = normalized.map((candidate) => candidate.id === groupId
    ? { ...candidate, collapsed }
    : candidate)
  tabGroupsRef.current = nextGroups
  foldWorkspaceGroups(nextGroups)
}
