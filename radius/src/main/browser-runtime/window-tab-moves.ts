import type { BrowserWindowModel, BrowserTabLayoutNode } from '@inspector/browser-runtime'
import type { TabMoveCommand } from '@shared/tabs/tab-move-command'
import { isProjectFolderTabGroup } from '@shared/tabs/tab-group-observation'
import { nativeProductGroups } from './tab-creation-policy'
import { nativeGroupMovePlan } from './window-group-moves'
import { validateNativeTabMoveFence } from './tab-move-fence'

export interface WindowTabMovePort {
  read(): BrowserWindowModel
  authorize(): boolean
  excludedTabIds(): ReadonlySet<number>
  transaction(plan: { expectedRevision: number; operations: Record<string, unknown>[] }): {
    success: boolean; error: string; revision: number; layoutRevision: number
  }
}

const leaves = (node: BrowserTabLayoutNode): number[] => node.kind === 'leaf' ? [node.tabId] : node.children.flatMap(leaves)
const natural = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0

/** Translate a release gesture from one native observation, then commit once.
 * This plan is not a tab store: Chromium owns collection moves, membership,
 * pinning, layout and selection, including all rejected-plan behavior. */
export function nativeTabMovePlan(model: BrowserWindowModel, raw: unknown, excluded: ReadonlySet<number>): Record<string, unknown>[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid native tab move')
  const request = raw as TabMoveCommand & { expectedStructure?: unknown }
  const nativeIndexes = new Map(model.ids.map((id, index) => [id, index]))
  if (Object.keys(request).some(key => !['tabIds', 'index', 'targetGroup', 'expectedRevision', 'anchorTabId',
    'anchorPosition', 'targetPinned', 'targetPinnedIndex', 'expectedStructure'].includes(key))
    || !Array.isArray(request.tabIds) || !request.tabIds.length || request.tabIds.length > 1000
    || request.tabIds.some(id => !Number.isSafeInteger(id) || !nativeIndexes.has(id))
    || new Set(request.tabIds).size !== request.tabIds.length || !natural(request.index)
    || request.targetPinned !== undefined && typeof request.targetPinned !== 'boolean'
    || request.targetPinnedIndex != null && !natural(request.targetPinnedIndex)
    || request.anchorPosition !== undefined && !['before', 'after'].includes(request.anchorPosition)
    || request.anchorTabId != null && (!Number.isSafeInteger(request.anchorTabId) || !nativeIndexes.has(request.anchorTabId))) {
    throw Error('Invalid native tab move')
  }
  validateNativeTabMoveFence(model, request)
  const target = request.targetGroup
  if (target !== null && (!target || typeof target !== 'object' || Array.isArray(target)
    || typeof target.groupId !== 'string' || !target.groupId || target.groupId.length > 1024
    || Object.keys(target).some(key => !['groupId', 'tabIndex'].includes(key))
    || target.tabIndex !== undefined && !natural(target.tabIndex))) throw Error('Invalid native drop group')
  const states = new Map(model.states.map(tab => [tab.id, tab]))
  const collections = new Map<number, number[]>()
  for (const slot of model.layout.slots) {
    const ids = leaves(slot.root)
    for (const id of ids) {
      if (!nativeIndexes.has(id) || collections.has(id)) throw Error('Invalid native move layout')
      collections.set(id, ids)
    }
  }
  const moving = new Set(request.tabIds.flatMap(id => collections.get(id) ?? [id]))
  const ids = model.ids.filter(id => moving.has(id)), remaining = model.ids.filter(id => !moving.has(id))
  if (model.ids.some(id => !states.has(id)) || ids.some(id => excluded.has(id))) throw Error('Move collection is unavailable or agent-owned')
  const groups = nativeProductGroups(model)
  if (groups.some(group => group.managed && !isProjectFolderTabGroup(group) && group.tabIds.some(id => moving.has(id)))) {
    throw Error('Managed collections cannot be moved by a UI adapter')
  }
  const boundary = (order: number[], index: number) => {
    if (index > 0 && index < order.length && collections.get(order[index - 1])?.includes(order[index])) {
      throw Error('Tab move bisects a native split collection')
    }
  }
  const pinnedIds = model.ids.filter(id => states.get(id)?.pinned === true)
  const remainingPinned = pinnedIds.filter(id => !moving.has(id))
  const remainingPinnedSet = new Set(remainingPinned)
  const operations: Record<string, unknown>[] = []
  if (target) {
    const matches = groups.filter(group => group.id === target.groupId || `native-${group.nativeGroupId}` === target.groupId)
    if (matches.length !== 1 || !matches[0].nativeGroupId) throw Error('The native drop group is no longer uniquely owned')
    const group = matches[0]
    if (group.tabIds.some(id => excluded.has(id)) || group.managed && !isProjectFolderTabGroup(group)) throw Error('The native drop group is protected')
    if (request.targetPinned === true) throw Error('Grouped tabs cannot target the pinned tab band')
    const members = group.tabIds.filter(id => !moving.has(id))
    if (ids.some(id => states.get(id)?.pinned)) operations.push({ type: 'setPinnedStateAndOrder', wcIds: ids, pinned: false, pinnedWcIds: remainingPinned })
    if (!members.length && ids.every(id => states.get(id)?.groupId === group.nativeGroupId)) return operations
    const index = Math.min(members.length, target.tabIndex ?? members.length)
    boundary(members, index)
    operations.push(members.length ? { type: 'moveTabs', wcIds: ids, hasGroupId: true, groupId: group.nativeGroupId,
      toIndex: index < members.length ? remaining.indexOf(members[index]) : remaining.indexOf(members[members.length - 1]) + 1 }
      : { type: 'groupTabs', wcIds: ids, groupId: group.nativeGroupId })
    return operations
  }
  const pinned = request.targetPinned ?? states.get(ids[0])?.pinned === true
  if (request.targetPinned === undefined && ids.some(id => (states.get(id)?.pinned === true) !== pinned)) {
    throw Error('A mixed pin selection requires an explicit target band')
  }
  let index = Math.min(request.index, remaining.length)
  if (request.anchorTabId != null && !moving.has(request.anchorTabId)) {
    const anchor = new Set(collections.get(request.anchorTabId) ?? [request.anchorTabId])
    const indexes = remaining.flatMap((id, index) => anchor.has(id) ? [index] : [])
    index = request.anchorPosition === 'after' ? indexes[indexes.length - 1] + 1 : indexes[0]
  }
  if (pinned) {
    // Native sidebar indices count tiles; a split tile has several leaves.
    const tiles: number[][] = [], emitted = new Set<number>()
    for (const id of remainingPinned) {
      if (emitted.has(id)) continue
      const collection = new Set(collections.get(id) ?? [id])
      const tile = [...collection].filter(id => remainingPinnedSet.has(id)).sort((a, b) => (nativeIndexes.get(a) ?? -1) - (nativeIndexes.get(b) ?? -1))
      if (tile.length !== collection.size) throw Error('Pinned drop contains an incomplete native collection')
      tile.forEach(id => emitted.add(id)); tiles.push(tile)
    }
    const tileIndex = request.targetPinnedIndex ?? tiles.length
    if (tileIndex > tiles.length) throw Error('The pinned drop target is no longer available')
    index = tiles.slice(0, tileIndex).reduce((count, tile) => count + tile.length, 0)
    const desired = [...remainingPinned.slice(0, index), ...ids, ...remainingPinned.slice(index)]
    if (desired.length === pinnedIds.length && desired.every((id, index) => id === pinnedIds[index])) return []
    return [{ type: 'setPinnedStateAndOrder', wcIds: ids, pinned: true, pinnedWcIds: desired }]
  }
  boundary(remaining, index)
  if (index < remainingPinned.length) throw Error('Normal tab drop targets the pinned band')
  if (ids.some(id => states.get(id)?.pinned)) operations.push({ type: 'setPinnedStateAndOrder', wcIds: ids, pinned: false, pinnedWcIds: remainingPinned })
  else if (ids.some(id => (states.get(id)?.groupId ?? -1) > 0)) operations.push({ type: 'ungroupTabs', wcIds: ids })
  const order = [...remaining.slice(0, index), ...ids, ...remaining.slice(index)]
  if (operations.length || order.some((id, index) => id !== model.ids[index])) operations.push({ type: 'moveTabs', wcIds: ids, toIndex: index })
  return operations
}

export class WindowTabMoveService {
  constructor(private readonly port: WindowTabMovePort) {}
  dispose(): void {}
  async execute(command: string, argument: unknown) {
    if (!['move', 'move-group'].includes(command) || !this.port.authorize()) throw Error('Tab move is not authorized')
    const model = this.port.read()
    const operations = (command === 'move-group' ? nativeGroupMovePlan : nativeTabMovePlan)(model, argument, this.port.excludedTabIds())
    if (process.env.RADIUS_NATIVE_SHELL_TRACE === '1') console.info('[main-tab-move]', {
      revision: model.revision, ids: model.ids, request: argument, operations,
    })
    if (!operations.length) return { acceptedRevision: model.revision, acceptedLayoutRevision: model.layoutRevision }
    const result = this.port.transaction({ expectedRevision: model.revision, operations })
    if (!result.success) throw Error(result.error)
    if (!natural(result.revision) || !natural(result.layoutRevision)) throw Error('Invalid native tab move receipt')
    return { acceptedRevision: result.revision, acceptedLayoutRevision: result.layoutRevision }
  }
}
