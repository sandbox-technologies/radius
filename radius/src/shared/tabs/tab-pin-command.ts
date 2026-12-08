/** Pointer adapters describe placement intent; only the native owner commits it. */
export interface TabPinOptions {
  anchorPosition?: 'after' | 'before'
  anchorTabId?: number | null
  index?: number | null
  order?: readonly number[]
  preserveOrder?: boolean
  /** An unpin-to-group drag is one native commit, never a follow-up UI join. */
  targetGroup?: { groupId: string; tabIndex?: number }
}
