import type { BrowserWindowModel, BrowserTabLayoutNode } from '@inspector/browser-runtime'
import type { GroupMoveCommand } from '@shared/tabs/tab-move-command'
import { isProjectFolderTabGroup } from '@shared/tabs/tab-group-observation'
import { orderPinnedTabGroupsBySection } from '@shared/tabs/tab-group-policy'
import { nativeProductGroups } from './tab-creation-policy'
import { validateNativeTabMoveFence } from './tab-move-fence'

const natural = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const leaves = (node: BrowserTabLayoutNode): number[] => node.kind === 'leaf' ? [node.tabId] : node.children.flatMap(leaves)

/** Empty folder/header placement is Radius policy stored on native groups.
 * Live membership, split topology and the actual leaf move remain native. */
export function nativeGroupMovePlan(model: BrowserWindowModel, raw: unknown, excluded: ReadonlySet<number>): Record<string, unknown>[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid native group move')
  const request = raw as GroupMoveCommand & { expectedStructure?: unknown }
  if (Object.keys(request).some(key => !['groupId', 'index', 'expectedRevision', 'options', 'expectedStructure'].includes(key))
    || typeof request.groupId !== 'string' || !request.groupId
    || !natural(request.index)) throw Error('Invalid or stale native group move')
  validateNativeTabMoveFence(model, request)
  const options = request.options === undefined ? {} : request.options
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || Object.keys(options).some(key => !['pinned', 'pinnedGroupIndex', 'normalGroupOrderIndex'].includes(key))
    || options.pinned !== undefined && typeof options.pinned !== 'boolean'
    || options.pinnedGroupIndex !== undefined && !natural(options.pinnedGroupIndex)
    || options.normalGroupOrderIndex !== undefined && !natural(options.normalGroupOrderIndex)) throw Error('Invalid group placement policy')
  const groups = nativeProductGroups(model)
  const matches = groups.filter(group => group.id === request.groupId || `native-${group.nativeGroupId}` === request.groupId)
  if (matches.length !== 1 || !matches[0].nativeGroupId) throw Error('The native move group is no longer uniquely owned')
  const group = matches[0], nativeId = group.nativeGroupId
  if (group.kind === 'agent' || group.tabIds.some(id => excluded.has(id)) || group.managed && !isProjectFolderTabGroup(group)) throw Error('The native move group is protected')
  const moving = new Set(group.tabIds), states = new Map(model.states.map(tab => [tab.id, tab]))
  if (model.ids.some(id => !states.has(id)) || group.tabIds.some(id => states.get(id)?.pinned)) throw Error('Invalid native group membership')
  for (const slot of model.layout.slots) {
    const ids = leaves(slot.root)
    if (ids.some(id => moving.has(id)) && ids.some(id => !moving.has(id))) throw Error('Group move bisects a native split collection')
  }
  const remaining = model.ids.filter(id => !moving.has(id))
  const targetPinned = options.pinned ?? group.pinned === true
  if (targetPinned && options.normalGroupOrderIndex !== undefined
    || !targetPinned && options.pinnedGroupIndex !== undefined) throw Error('Conflicting group placement section')
  const peers = groups.filter(item => item.id !== group.id && (item.pinned === true) === targetPinned)
  const boundary = (item: typeof group) => item.tabIds.length
    ? remaining.indexOf(item.tabIds[0])
    : model.ids.slice(0, item.nativeOrderIndex ?? model.ids.length).filter(id => !moving.has(id)).length
  const requestedSectionIndex = targetPinned ? options.pinnedGroupIndex : options.normalGroupOrderIndex
  const sectionIndex = requestedSectionIndex ?? peers.filter(item => boundary(item) < request.index).length
  if (sectionIndex > peers.length) throw Error('Group section target is no longer available')
  const section = [...peers.slice(0, sectionIndex), { ...group, pinned: targetPinned }, ...peers.slice(sectionIndex)]
  const orderedSection = targetPinned ? orderPinnedTabGroupsBySection(section) : section
  const placedIndex = orderedSection.findIndex(item => item.id === group.id)
  const pinnedCount = remaining.filter(id => states.get(id)?.pinned).length
  const pinnedGroupIds = new Set(groups.filter(item => item.pinned && item.id !== group.id).flatMap(item => item.tabIds))
  const minimumNormalIndex = pinnedCount + pinnedGroupIds.size
  const toIndex = targetPinned
    ? pinnedCount + orderedSection.slice(0, placedIndex).reduce((count, item) => count + item.tabIds.length, 0)
    : Math.min(request.index, remaining.length)
  if (!targetPinned && toIndex < minimumNormalIndex) throw Error('Normal group drop targets the pinned section')
  if (toIndex > 0 && toIndex < remaining.length) {
    const left = remaining[toIndex - 1], right = remaining[toIndex]
    if ((states.get(left)?.groupId ?? -1) > 0 && states.get(left)?.groupId === states.get(right)?.groupId
      || model.layout.slots.some(slot => { const ids = leaves(slot.root); return ids.includes(left) && ids.includes(right) })) {
      throw Error('Group drop bisects a native collection')
    }
  }
  if (!targetPinned && peers.some((item, index) => index < sectionIndex
    ? boundary(item) + item.tabIds.length > toIndex : boundary(item) < toIndex)) {
    throw Error('Group section target disagrees with the native boundary')
  }
  const positions = new Map(orderedSection.map((item, index) => [item.id, index]))
  const operations: Record<string, unknown>[] = []
  // One semantic transaction: section annotations and Chromium block movement.
  for (const item of orderedSection) {
    const root = JSON.parse(model.groups.find(native => native.id === item.nativeGroupId)?.metadataJson ?? '{}')
    const next = { ...root, radius: { ...root.radius, group: { ...root.radius?.group, id: item.id,
      pinned: targetPinned, sectionOrder: positions.get(item.id) } } }
    delete next.electronPersistentTabGroupPlacement
    if (targetPinned) next.electronPersistentTabGroupPlacement = {
      sectionRank: isProjectFolderTabGroup(item) ? 0 : 1,
      sectionOrder: orderedSection.filter(peer => isProjectFolderTabGroup(peer) === isProjectFolderTabGroup(item)).findIndex(peer => peer.id === item.id),
    }
    if (JSON.stringify(root) !== JSON.stringify(next)) operations.push({
      type: 'updateTabGroup', ...(model.ids.length ? { anchorWcId: model.ids[0] } : {}), groupId: item.nativeGroupId, metadata: next,
    })
  }
  operations.push({ type: 'moveTabGroup', groupId: nativeId, toIndex })
  // Empty semantic folders have no Chromium collection to shift with the
  // moved leaves. Update their native boundary within the same transaction.
  for (const item of groups.filter(item => item.id !== group.id && !item.tabIds.length)) {
    const baseIndex = boundary(item)
    const follows = baseIndex > toIndex || baseIndex === toIndex && (
      (item.pinned === true) === targetPinned ? (positions.get(item.id) ?? -1) > placedIndex : targetPinned)
    const nextIndex = baseIndex + (follows ? group.tabIds.length : 0)
    if (nextIndex !== item.nativeOrderIndex) operations.push({ type: 'moveTabGroup', groupId: item.nativeGroupId, toIndex: nextIndex })
  }
  return operations
}
