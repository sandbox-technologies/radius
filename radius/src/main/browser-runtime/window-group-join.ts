import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { nativeTabMovePlan } from './window-tab-moves'
import { nativeProductGroups } from './tab-creation-policy'
import { isProjectFolderTabGroup } from '@shared/tabs/tab-group-observation'
import { orderPinnedTabGroupsBySection } from '@shared/tabs/tab-group-policy'

/** Resolve one semantic membership intent from native state. The only extra
 * ordering here is Radius's pinned-folder section policy, never a replacement
 * tab order or layout. Chromium performs collection membership and movement. */
export function nativeGroupJoinPlan(model: BrowserWindowModel, value: Record<string, unknown>, excluded: ReadonlySet<number>) {
  if (!Number.isSafeInteger(value.tabId) || !model.ids.includes(Number(value.tabId))
    || typeof value.groupId !== 'string' || !value.groupId
    || value.tabIndex !== undefined && (!Number.isSafeInteger(value.tabIndex) || Number(value.tabIndex) < 0)
    || value.pinned !== undefined && typeof value.pinned !== 'boolean') throw Error('Invalid group membership command')
  const groups = nativeProductGroups(model)
  const matches = groups.filter(group => group.id === value.groupId || `native-${group.nativeGroupId}` === value.groupId)
  if (matches.length !== 1 || !matches[0].nativeGroupId) throw Error('The native destination group is no longer uniquely owned')
  const group = matches[0]
  const operations = nativeTabMovePlan(model, { tabIds: [value.tabId], index: 0,
    expectedRevision: model.revision, targetGroup: { groupId: group.id,
      ...(value.tabIndex === undefined ? {} : { tabIndex: value.tabIndex }) } }, excluded)
  const leaves = (node: BrowserWindowModel['layout']['slots'][number]['root']): number[] =>
    node.kind === 'leaf' ? [node.tabId] : node.children.flatMap(leaves)
  const collection = model.layout.slots.map(slot => leaves(slot.root)).find(ids => ids.includes(Number(value.tabId))) ?? [Number(value.tabId)]
  const moving = new Set(collection)
  if (group.kind === 'agent' || groups.some(item => item.kind === 'agent' && item.tabIds.some(id => moving.has(id)))) {
    throw Error('Agent groups cannot be joined by a UI adapter')
  }
  const source = groups.find(item => item.id !== group.id && item.tabIds.some(id => moving.has(id)))
  if (value.pinned !== undefined && value.pinned !== (group.pinned === true)) {
    const annotations: Record<string, unknown>[] = []
    const nextGroups = orderPinnedTabGroupsBySection(groups.map(item => ({ ...item,
      ...(item.id === group.id ? { pinned: value.pinned === true,
        tabIds: [...item.tabIds.filter(id => !moving.has(id)), ...collection] }
        : { tabIds: item.tabIds.filter(id => !moving.has(id)) }),
    })))
    const pinnedGroups = nextGroups.filter(item => item.pinned)
    for (const item of nextGroups.filter(item => item.pinned || item.id === group.id)) {
      const root = JSON.parse(model.groups.find(native => native.id === item.nativeGroupId)?.metadataJson ?? '{}')
      delete root.electronPersistentTabGroupPlacement
      if (item.pinned) root.electronPersistentTabGroupPlacement = {
        sectionRank: isProjectFolderTabGroup(item) ? 0 : 1,
        sectionOrder: pinnedGroups.filter(peer => isProjectFolderTabGroup(peer) === isProjectFolderTabGroup(item)).findIndex(peer => peer.id === item.id),
      }
      annotations.push({ type: 'updateTabGroup', anchorWcId: model.ids[0], groupId: item.nativeGroupId,
        metadata: { ...root, radius: { ...root.radius, group: { ...root.radius?.group, id: item.id, pinned: item.pinned === true } } } })
    }
    const preceding = value.pinned === true ? pinnedGroups.slice(0, pinnedGroups.findIndex(item => item.id === group.id)) : pinnedGroups
    const toIndex = model.states.filter(tab => tab.pinned && !moving.has(tab.id)).length
      + preceding.reduce((count, item) => count + item.tabIds.length, 0)
    // Joining may remove the source's final collection. Annotate peers while
    // those native identities still exist, in the same rollback-safe batch.
    operations.unshift(...annotations)
    operations.push({ type: 'moveTabGroup', groupId: group.nativeGroupId, toIndex })
  }
  return { operations, groupId: group.id,
    clearedEditingGroupId: source?.tabIds.every(id => moving.has(id)) ? source.id : null }
}
