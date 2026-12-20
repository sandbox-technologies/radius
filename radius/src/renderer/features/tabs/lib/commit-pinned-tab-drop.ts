export type PinnedTabDropSession = {
  tabId: number
  draggedTabIds: readonly number[]
  previewSessionId: string | null
}

export type PinnedTabDropGroupTarget = {
  targetGroupId: string | null
  targetGroupTabIndex?: number | null
}

type PinnedDropEntry = { leaves: readonly { tabId: number }[] }

export type CommitPinnedTabDropDeps<Entry extends PinnedDropEntry = PinnedDropEntry> = {
  shouldPinTab: boolean
  shouldReorderPinnedTab: boolean
  shouldUnpinTab: boolean
  shouldCommitReleasedGroupDrop: boolean
  releasedPendingGroupDrop: PinnedTabDropGroupTarget | null
  current: PinnedTabDropSession
  finalPinnedDropIndex: number | null
  unpinnedDropIndex: number | null
  pinnedTabSlotEntries: readonly Entry[]
  sourceHoverActiveRef: { current: boolean }
  isMainOwnedWindow: () => boolean
  buildHorizontalPinnedDropOrder: (
    pinnedEntries: readonly Entry[],
    draggedTabIds: readonly number[],
    insertionIndex: number,
  ) => number[]
  updatePendingGroupDrop: (drop: null) => void
  setTabPinned: (
    tabId: number,
    pinned: boolean,
    options?: {
      index?: number | null
      order?: readonly number[]
      targetGroup?: { groupId: string; tabIndex?: number }
    },
  ) => boolean | void | Promise<boolean | void>
  commitPendingGroupDrop: (tabId: number) => void
  reorderHorizontalUnpinnedBlock: (tabIds: readonly number[], index: number) => void
  setPinnedDropPreviewIndex: (index: number | null) => void
  setPinnedDropTargetActive: (active: boolean) => void
  setTornOutTabId: (tabId: number | null) => void
  setReorderingTabId: (tabId: number | null) => void
  cancelTabTearOutPreview: (previewSessionId: string, options?: { mode: 'discard' }) => void
  settleHorizontalDragGhostToSlot: (tabId: number) => Promise<void>
  clearHorizontalDragGhost: () => void
  clearHorizontalPinnedDragGhost: () => void
}

/** Pin, unpin or reorder a tab released over the pinned section. */
export async function commitPinnedTabDrop<Entry extends PinnedDropEntry>({
  shouldPinTab,
  shouldReorderPinnedTab,
  shouldUnpinTab,
  shouldCommitReleasedGroupDrop,
  releasedPendingGroupDrop,
  current,
  finalPinnedDropIndex,
  unpinnedDropIndex,
  pinnedTabSlotEntries,
  sourceHoverActiveRef,
  isMainOwnedWindow,
  buildHorizontalPinnedDropOrder,
  updatePendingGroupDrop,
  setTabPinned,
  commitPendingGroupDrop,
  reorderHorizontalUnpinnedBlock,
  setPinnedDropPreviewIndex,
  setPinnedDropTargetActive,
  setTornOutTabId,
  setReorderingTabId,
  cancelTabTearOutPreview,
  settleHorizontalDragGhostToSlot,
  clearHorizontalDragGhost,
  clearHorizontalPinnedDragGhost,
}: CommitPinnedTabDropDeps<Entry>): Promise<void> {
  if (!shouldCommitReleasedGroupDrop) {
    updatePendingGroupDrop(null)
  }
  const pinnedDropOrder =
    shouldPinTab || shouldReorderPinnedTab
      ? buildHorizontalPinnedDropOrder(
          pinnedTabSlotEntries,
          current.draggedTabIds,
          finalPinnedDropIndex ?? Number.MAX_SAFE_INTEGER,
        )
      : undefined
  const managedPin = isMainOwnedWindow()
  const targetGroup = managedPin && shouldCommitReleasedGroupDrop && releasedPendingGroupDrop?.targetGroupId
    ? { groupId: releasedPendingGroupDrop.targetGroupId,
        ...(releasedPendingGroupDrop.targetGroupTabIndex == null ? {} : { tabIndex: releasedPendingGroupDrop.targetGroupTabIndex }) }
    : undefined
  if (targetGroup) updatePendingGroupDrop(null)
  const accepted = await setTabPinned(current.tabId, shouldPinTab || shouldReorderPinnedTab, {
    index: shouldPinTab || shouldReorderPinnedTab ? finalPinnedDropIndex : managedPin ? unpinnedDropIndex : null,
    order: pinnedDropOrder,
    ...(targetGroup ? { targetGroup } : {}),
  })
  // Main owns pin + final placement/group membership as one commit.
  // Never race its asynchronous acknowledgement with a renderer repair.
  if (!managedPin && accepted !== false && shouldCommitReleasedGroupDrop) {
    commitPendingGroupDrop(current.tabId)
  } else if (!managedPin && accepted !== false && shouldUnpinTab && unpinnedDropIndex !== null) {
    reorderHorizontalUnpinnedBlock(current.draggedTabIds, unpinnedDropIndex)
  }
  setPinnedDropPreviewIndex(null)
  setPinnedDropTargetActive(false)
  setTornOutTabId(null)
  setReorderingTabId(null)
  sourceHoverActiveRef.current = false
  if (current.previewSessionId) {
    void cancelTabTearOutPreview(current.previewSessionId, { mode: 'discard' })
  }
  if (shouldUnpinTab) {
    await settleHorizontalDragGhostToSlot(current.tabId)
  } else {
    clearHorizontalDragGhost()
  }
  clearHorizontalPinnedDragGhost()
}
