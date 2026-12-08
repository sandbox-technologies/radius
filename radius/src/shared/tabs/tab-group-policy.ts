import { isProjectFolderTabGroup, type TabGroup } from './tab-group-observation'

/** Radius section policy. These pure projections never commit browser order. */
export function setTabGroupPinned(groups: readonly TabGroup[], groupId: string, pinned: boolean): TabGroup[] {
  return groups.map(group => {
    if (group.id !== groupId) return group
    const result = { ...group }
    if (pinned) {
      result.pinned = true
      if (result.tabIds.length) delete result.emptyGroupOrderIndex
    } else delete result.pinned
    return result
  })
}

export function orderPinnedTabGroupsBySection(groups: readonly TabGroup[]): TabGroup[] {
  const pinned = groups.filter(group => group.pinned)
  const ordered = [...pinned.filter(isProjectFolderTabGroup), ...pinned.filter(group => !isProjectFolderTabGroup(group))]
  let index = 0
  return groups.map(group => group.pinned ? ordered[index++] ?? group : group)
}

export function orderTabIdsWithPinnedGroups(ids: readonly number[], pinnedIds: readonly number[], groups: readonly TabGroup[]): number[] {
  const live = new Set(ids), seen = new Set<number>(), result: number[] = []
  for (const id of [...pinnedIds, ...orderPinnedTabGroupsBySection(groups).filter(group => group.pinned).flatMap(group => group.tabIds), ...ids]) {
    if (!live.has(id) || seen.has(id)) continue
    seen.add(id); result.push(id)
  }
  return result
}
