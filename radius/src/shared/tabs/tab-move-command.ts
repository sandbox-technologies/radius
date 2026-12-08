/** A sidebar drop describes intent, never replacement order or layout. */
export interface TabMoveCommand {
  tabIds: readonly number[]
  index: number
  targetGroup: { groupId: string; tabIndex?: number } | null
  expectedRevision: number
  anchorTabId?: number | null
  anchorPosition?: 'before' | 'after'
  targetPinned?: boolean
  targetPinnedIndex?: number | null
}

export interface GroupMoveCommand {
  groupId: string
  index: number
  expectedRevision: number
  options?: { pinned?: boolean; pinnedGroupIndex?: number; normalGroupOrderIndex?: number }
}
