import type { BrowserTabLayoutNode, BrowserWindowModel } from '@inspector/browser-runtime'
import type { TabPinOptions } from '@shared/tabs/tab-pin-command'
import { nativeProductGroups } from './tab-creation-policy'
import { isProjectFolderTabGroup } from '@shared/tabs/tab-group-observation'

const leaves = (node: BrowserTabLayoutNode): number[] => node.kind === 'leaf' ? [node.tabId] : node.children.flatMap(leaves)

/** Translate Radius pinned-section placement once, from a fenced native model.
 * This is a command plan, never an alternate tab store or a committed projection.
 * Chromium validates/expands the collection and commits order, pin and grouping. */
export function nativeTabPinPlan(model: BrowserWindowModel, tabId: number, pinned: boolean,
  raw: unknown, excluded: ReadonlySet<number>): Record<string, unknown> | null {
  if (!Number.isSafeInteger(tabId) || !model.ids.includes(tabId) || typeof pinned !== 'boolean') throw Error('Invalid native pin target')
  if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw))) throw Error('Invalid pin placement')
  const options = (raw ?? {}) as TabPinOptions
  if (Object.keys(options).some(key => !['anchorPosition', 'anchorTabId', 'index', 'order', 'preserveOrder', 'targetGroup'].includes(key))
    || options.preserveOrder !== undefined && typeof options.preserveOrder !== 'boolean'
    || options.index != null && (!Number.isSafeInteger(options.index) || options.index < 0)
    || options.anchorPosition !== undefined && !['before', 'after'].includes(options.anchorPosition)
    || options.anchorTabId != null && !Number.isSafeInteger(options.anchorTabId)
    || options.order !== undefined && (!Array.isArray(options.order) || options.order.length > model.ids.length
      || new Set(options.order).size !== options.order.length)) throw Error('Invalid pin placement')
  const group = options.targetGroup
  if (group !== undefined && (pinned || !group || typeof group !== 'object' || Array.isArray(group)
    || typeof group.groupId !== 'string' || !group.groupId || group.groupId.length > 1024
    || Object.keys(group).some(key => !['groupId', 'tabIndex'].includes(key))
    || group.tabIndex !== undefined && (!Number.isSafeInteger(group.tabIndex) || group.tabIndex < 0))) throw Error('Invalid unpin group target')
  const nativeIndexes = new Map(model.ids.map((id, index) => [id, index]))
  const collectionById = new Map<number, number[]>()
  for (const slot of model.layout.slots) {
    const members = leaves(slot.root).sort((a, b) => (nativeIndexes.get(a) ?? -1) - (nativeIndexes.get(b) ?? -1))
    for (const id of members) {
      if (!nativeIndexes.has(id) || collectionById.has(id)) throw Error('Native pin layout is incomplete')
      collectionById.set(id, members)
    }
  }
  const collection = new Set(collectionById.get(tabId) ?? [tabId])
  const ids = model.ids.filter(id => collection.has(id))
  if (ids.length !== collection.size || ids.some(id => excluded.has(id))) throw Error('Pin collection is unavailable or agent-owned')
  const groups = nativeProductGroups(model)
  if (groups.some(group => group.managed && !isProjectFolderTabGroup(group) && group.tabIds.some(id => collection.has(id)))) {
    throw Error('Managed collections cannot be pinned by a UI adapter')
  }
  const states = new Map(model.states.map(tab => [tab.id, tab]))
  if (model.ids.some(id => !states.has(id))) throw Error('Native pin observations are incomplete')
  const pinnedIds = model.ids.filter(id => states.get(id)?.pinned === true)
  const remainingPinned = pinnedIds.filter(id => !collection.has(id))
  const remaining = model.ids.filter(id => !collection.has(id))
  if (options.anchorTabId != null && (!remaining.includes(options.anchorTabId) || !options.anchorPosition)) {
    throw Error('Native pin anchor is stale')
  }
  if (options.anchorPosition && options.anchorTabId == null) throw Error('Native pin anchor is missing')
  if (options.order?.some(id => !Number.isSafeInteger(id) || !model.ids.includes(id)
    || !collection.has(id) && states.get(id)?.pinned !== true)) throw Error('Requested pin order contains an ineligible tab')

  const alreadyPinned = ids.every(id => (states.get(id)?.pinned === true) === pinned)
  if (alreadyPinned && (!pinned || options.index == null && options.order === undefined)) return null
  const index = Math.min(remainingPinned.length, options.index ?? remainingPinned.length)
  let desired = pinned ? [...remainingPinned.slice(0, index), ...ids, ...remainingPinned.slice(index)] : remainingPinned
  if (options.order !== undefined) {
    desired = []
    const seen = new Set<number>()
    const requested = [...options.order]
    if (pinned && !requested.some(id => collection.has(id))) requested.splice(Math.min(requested.length, index), 0, tabId)
    for (const id of [...requested, ...remainingPinned]) {
      for (const member of collection.has(id) ? pinned ? ids : [] : [id]) {
        if (!seen.has(member)) { desired.push(member); seen.add(member) }
      }
    }
  }
  // A dragged order describes collection placement, not permission to split
  // other pinned collections. Expand every native slot in its existing order.
  const desiredSet = new Set(desired), emitted = new Set<number>()
  desired = desired.flatMap(id => {
    if (emitted.has(id)) return []
    const members = collectionById.get(id) ?? [id]
    if (members.some(member => !desiredSet.has(member))) throw Error('Pinned order contains an incomplete native collection')
    return members.filter(member => {
      if (emitted.has(member)) return false
      emitted.add(member); return true
    })
  })
  if (alreadyPinned && desired.length === pinnedIds.length && desired.every((id, index) => id === pinnedIds[index])) return null
  let targetIndex: number | undefined
  if (!pinned && !options.preserveOrder && options.order === undefined && group === undefined) {
    const band = new Set([...remainingPinned, ...groups.filter(group => group.pinned).flatMap(group => group.tabIds)])
    const bandLength = remaining.filter(id => band.has(id)).length
    targetIndex = options.anchorTabId != null
      ? remaining.indexOf(options.anchorTabId) + (options.anchorPosition === 'after' ? 1 : 0)
      : Math.min(remaining.length, bandLength + (options.index ?? 0))
    if (targetIndex > 0 && targetIndex < remaining.length
      && collectionById.get(remaining[targetIndex - 1])?.includes(remaining[targetIndex])) throw Error('Pin placement bisects a native split collection')
  }
  return { type: 'setPinnedStateAndOrder', wcIds: ids, pinned, pinnedWcIds: desired,
    ...(targetIndex === undefined ? {} : { targetIndex }) }
}
