import { randomUUID } from 'node:crypto'
import type { BrowserWindowModel, BrowserTabLayoutNode } from '@inspector/browser-runtime'
import { nativeProductGroups } from './tab-creation-policy'
import { isProjectFolderTabGroup, type TabGroup } from '@shared/tabs/tab-group-observation'
import { orderPinnedTabGroupsBySection, orderTabIdsWithPinnedGroups, setTabGroupPinned } from '@shared/tabs/tab-group-policy'
import { browserShellMetadataWithTabExtras, browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import type { BrowserShellWorkspaceRecord } from '@shared/worktrees/contracts'
import { nativeTabPinPlan } from './window-tab-pin'
import type { TabPinOptions } from '@shared/tabs/tab-pin-command'
import { nativeGroupJoinPlan } from './window-group-join'
import type { WindowGroupTitles } from './window-group-titles'

export interface WindowGroupPort {
  read(): BrowserWindowModel
  transaction(plan: { expectedRevision: number; operations: Record<string, unknown>[] }): { success: boolean; error: string; groupIds?: Record<string, number> }
  closeTabs?(ids: readonly number[], authorized: () => boolean, revision: number): Promise<{ blockedTabIds: readonly number[] }>
  ungroup(groupId: number): boolean
  authorize(): () => boolean
  excludedTabIds(): ReadonlySet<number>
  renameWorktree(group: TabGroup, name: string, authorized: () => boolean): Promise<BrowserShellWorkspaceRecord>
  titles?: WindowGroupTitles
}

function leaves(node: BrowserTabLayoutNode): number[] {
  return node.kind === 'leaf' ? [node.tabId] : node.children.flatMap(leaves)
}

/** Native groups are mechanics; persistent aliases and project labels are
 * Radius policy. No caller-supplied membership or replacement layout is used. */
export class WindowGroupService {
  private disposed = false
  constructor(private readonly port: WindowGroupPort) {}
  dispose(): void { this.disposed = true; this.port.titles?.dispose() }

  async execute(command: string, argument: unknown): Promise<unknown> {
    if (!argument || typeof argument !== 'object' || Array.isArray(argument)) throw Error('Invalid group command')
    const value = argument as Record<string, unknown>
    const allowed = command === 'create' ? ['tabId', 'name', 'collapsed', 'pinned', 'pinnedGroupIndex', 'expectedRevision']
      : command === 'ungroup-tab' ? ['tabId', 'expectedRevision']
      : command === 'join' ? ['tabId', 'groupId', 'tabIndex', 'pinned', 'expectedRevision']
      : command === 'pin-tab' ? ['tabId', 'pinned', 'options', 'expectedRevision']
      : command === 'rename' ? ['groupId', 'name', 'expectedRevision']
      : command === 'set-pinned' ? ['groupId', 'pinned', 'expectedRevision']
      : (command === 'ungroup' || command === 'clear') ? ['groupId', 'expectedRevision'] : []
    if (!allowed.length || Object.keys(value).some(key => !allowed.includes(key))) throw Error('Invalid group command')
    const model = this.port.read()
    const authorized = this.port.authorize()
    if (this.disposed || !authorized()) throw Error('Group commands are not authorized')
    // A target-only edit resolves native state at execution. A UI-supplied
    // complete order is a captured gesture plan and must retain its fence.
    const requiresFence = !['pin-tab', 'ungroup-tab', 'join', 'create', 'rename'].includes(command)
      || command === 'create' && value.pinnedGroupIndex !== undefined
      || command === 'pin-tab' && (value.options as { order?: unknown } | undefined)?.order !== undefined
      || command === 'join' && value.tabIndex !== undefined
    if (requiresFence || value.expectedRevision !== undefined) {
      if (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision !== model.revision) throw Error('The native group command is stale')
    }
    const excluded = this.port.excludedTabIds()
    if (command === 'join') {
      const { operations, groupId, clearedEditingGroupId } = nativeGroupJoinPlan(model, value, excluded)
      if (operations.length) {
        const result = this.port.transaction({ expectedRevision: model.revision, operations })
        if (!result.success) throw Error(result.error)
      }
      return { tabId: value.tabId, groupId, accepted: true, clearedEditingGroupId }
    }
    if (command === 'pin-tab') {
      const operation = nativeTabPinPlan(model, value.tabId as number, value.pinned as boolean, value.options, excluded)
      const operations = operation ? [operation] : []
      const target = (value.options as TabPinOptions | undefined)?.targetGroup
      if (target) {
        const groups = nativeProductGroups(model).filter(group => group.id === target.groupId || `native-${group.nativeGroupId}` === target.groupId)
        if (groups.length !== 1 || !groups[0].nativeGroupId) throw Error('The native pin drop group is no longer uniquely owned')
        const group = groups[0]
        if (group.tabIds.some(id => excluded.has(id)) || group.managed && !isProjectFolderTabGroup(group)) throw Error('The pin drop group is protected')
        const slot = model.layout.slots.find(slot => leaves(slot.root).includes(Number(value.tabId)))
        const moved = new Set(slot ? leaves(slot.root) : [Number(value.tabId)])
        const ids = model.ids.filter(id => moved.has(id)), remaining = model.ids.filter(id => !moved.has(id))
        const members = group.tabIds.filter(id => !moved.has(id))
        if (!operation && members.length === 0 && ids.every(id => model.states.find(tab => tab.id === id)?.groupId === group.nativeGroupId)) {
          return { tabId: value.tabId, accepted: true }
        }
        const index = Math.min(members.length, target.tabIndex ?? members.length)
        if (index > 0 && index < members.length && model.layout.slots.some(slot => {
          const ids = leaves(slot.root)
          return ids.includes(members[index - 1]) && ids.includes(members[index])
        })) throw Error('Pin drop bisects a native split collection')
        operations.push(members.length
          ? { type: 'moveTabs', wcIds: ids, hasGroupId: true, groupId: group.nativeGroupId,
            toIndex: index < members.length ? remaining.indexOf(members[index]) : remaining.indexOf(members[members.length - 1]) + 1 }
          : { type: 'groupTabs', wcIds: ids, groupId: group.nativeGroupId })
      }
      if (!operations.length) return { tabId: value.tabId, accepted: true }
      const result = this.port.transaction({ expectedRevision: model.revision, operations })
      if (!result.success) throw Error(result.error)
      return { tabId: value.tabId, accepted: true }
    }
    if (command === 'create' || command === 'ungroup-tab') {
      if (!Number.isSafeInteger(value.tabId) || !model.ids.includes(Number(value.tabId))) throw Error('Invalid native group tab')
      const slot = model.layout.slots.find(slot => leaves(slot.root).includes(Number(value.tabId)))
      const ids = slot ? leaves(slot.root) : [Number(value.tabId)]
      const targetIds = new Set(ids)
      if (ids.some(id => excluded.has(id))) throw Error('Agent-owned tabs cannot be grouped by a UI adapter')
      if (command === 'create' && model.states.some(tab => targetIds.has(tab.id) && tab.pinned)) throw Error('Pinned tabs cannot be grouped')
      if (nativeProductGroups(model).some(group => (group.managed || group.kind === 'agent') && group.tabIds.some(id => targetIds.has(id))
        && !(command === 'ungroup-tab' && isProjectFolderTabGroup(group)))) {
        throw Error('Tabs in managed groups cannot be regrouped by a UI adapter')
      }
      if (command === 'ungroup-tab') {
        const source = nativeProductGroups(model).find(group => group.tabIds.includes(Number(value.tabId)))
        if (!source) return { clearedEditingGroupId: null }
        const result = this.port.transaction({ expectedRevision: model.revision,
          operations: [{ type: 'ungroupTabs', wcIds: ids }] })
        if (!result.success) throw Error(result.error)
        return { clearedEditingGroupId: source.tabIds.every(id => targetIds.has(id)) ? source.id : null }
      }
      if (value.name !== undefined && (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 1024)) throw Error('Invalid group name')
      if (['collapsed', 'pinned'].some(key => value[key] !== undefined && typeof value[key] !== 'boolean')
        || value.pinnedGroupIndex !== undefined && (!Number.isSafeInteger(value.pinnedGroupIndex)
          || Number(value.pinnedGroupIndex) < 0 || value.pinned !== true)) throw Error('Invalid group placement')
      const groups = nativeProductGroups(model)
      const name = typeof value.name === 'string' ? value.name.trim() : `Group ${groups.length + 1}`
      const id = `group-${randomUUID()}`
      const target: TabGroup = { id, name, createdAt: Date.now(), kind: 'user', tabIds: ids,
        collapsed: value.collapsed === true, pinned: value.pinned === true }
      const remaining = groups.map(group => ({ ...group, tabIds: group.tabIds.filter(id => !targetIds.has(id)) }))
      const pinned = remaining.filter(group => group.pinned)
      if (target.pinned) pinned.splice(Math.min(Number(value.pinnedGroupIndex ?? pinned.length), pinned.length), 0, target)
      const nextGroups = orderPinnedTabGroupsBySection([...pinned,
        ...remaining.filter(group => !group.pinned), ...(!target.pinned ? [target] : [])])
      const sections = nextGroups.filter(group => group.pinned)
      const metadataFor = (group: TabGroup) => {
        const root = JSON.parse(model.groups.find(native => native.id === group.nativeGroupId)?.metadataJson ?? '{}')
        if (group.pinned) root.electronPersistentTabGroupPlacement = {
          sectionRank: isProjectFolderTabGroup(group) ? 0 : 1,
          sectionOrder: sections.filter(peer => isProjectFolderTabGroup(peer) === isProjectFolderTabGroup(group))
            .findIndex(peer => peer.id === group.id),
        }
        return { ...root, radius: { ...root.radius, group: {
          ...root.radius?.group, ...(group.id === id ? { id, name, createdAt: target.createdAt, kind: 'user' } : {}),
          pinned: group.pinned === true,
        } } }
      }
      const operations: Record<string, unknown>[] = target.pinned ? sections
        .filter(group => group.id !== id)
        .map(group => ({ type: 'updateTabGroup', anchorWcId: model.ids[0], groupId: group.nativeGroupId,
          metadata: metadataFor(group) })) : []
      const desired = orderTabIdsWithPinnedGroups(model.ids, model.states.filter(tab => tab.pinned).map(tab => tab.id), nextGroups)
      operations.push({ type: 'groupTabs', wcIds: ids, title: name, collapsed: target.collapsed,
        metadata: metadataFor(target), ref: 'created', toIndex: desired.findIndex(id => targetIds.has(id)) })
      const result = this.port.transaction({ expectedRevision: model.revision, operations })
      if (!result.success) throw Error(result.error)
      const nativeGroupId = result.groupIds?.created
      if (!Number.isSafeInteger(nativeGroupId) || Number(nativeGroupId) <= 0) throw Error('Native group creation returned no identity')
      if (value.name === undefined) this.port.titles?.register(id, Number(nativeGroupId), name)
      return { groupId: id, nativeGroupId }
    }
    if (typeof value.groupId !== 'string') throw Error('Invalid native group alias')
    const groups = nativeProductGroups(model).filter(group => group.id === value.groupId || `native-${group.nativeGroupId}` === value.groupId)
    if (groups.length !== 1 || !groups[0].nativeGroupId) throw Error('The native group is no longer uniquely owned by this window')
    const group = groups[0], nativeId = group.nativeGroupId
    if (nativeId === undefined) throw Error('Native group identity is unavailable')
    const native = model.groups.find(item => item.id === nativeId)
    if (!native) throw Error('Native group identity is unavailable')
    const metadata = JSON.parse(native.metadataJson ?? '{}')
    if (group.tabIds.some(id => excluded.has(id))) throw Error('Agent-owned groups cannot be edited by a UI adapter')
    if (command === 'clear') {
      if (!group.tabIds.length) return { groupId: group.id }
      if (!this.port.closeTabs) throw Error('Group clearing is unavailable')
      // Mark the group as persistent before closing its last member. Never pass
      // closeGroupId, which explicitly deletes the group along with its tabs.
      const next = { ...metadata, preserveWhenEmpty: true, radius: { ...metadata.radius,
        group: { ...metadata.radius?.group, id: group.id, preserveWhenEmpty: true } } }
      const result = this.port.transaction({ expectedRevision: model.revision, operations: [
        { type: 'updateTabGroup', anchorWcId: group.tabIds[0], groupId: nativeId, metadata: next },
      ] })
      if (!result.success) throw Error(result.error)
      const current = this.port.read()
      const target = nativeProductGroups(current).find(item => item.nativeGroupId === nativeId && item.id === group.id)
      if (!target || target.tabIds.length !== group.tabIds.length ||
          target.tabIds.some((id, index) => id !== group.tabIds[index]) || !authorized()) {
        throw Error('The group changed before clearing')
      }
      const closed = await this.port.closeTabs(group.tabIds, authorized, current.revision)
      if (closed.blockedTabIds.length) throw Error('Some tabs could not be closed')
      return { groupId: group.id }
    }
    // Project groups are application-managed collections, not agent-owned
    // groups. Naming them is supported product policy; topology edits remain
    // protected. A worktree's durable rename still uses its canonical identity.
    if (metadata?.radius?.group?.managed === true && !(command === 'rename' && isProjectFolderTabGroup(group))) {
      throw Error('Managed groups cannot be edited by a UI adapter')
    }
    if (command === 'ungroup') {
      if (!this.port.ungroup(nativeId)) throw Error('Native ungroup was rejected')
      return { groupId: group.id }
    }
    if (command === 'rename') {
      if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 1024) throw Error('Invalid group name')
      this.port.titles?.manualRename(group.id)
      if (group.workspaceKind === 'worktree') {
        const workspace = await this.port.renameWorktree(group, value.name.trim(), authorized)
        const warning = (message: string) => ({ groupId: group.id, worktreeRenamed: true, nativeCommitted: false, warning: message })
        if (!authorized()) return warning('The workspace was renamed, but the window authorization changed before metadata publication.')
        const current = this.port.read(), currentGroup = nativeProductGroups(current).find(item => item.nativeGroupId === nativeId && item.id === group.id)
        if (!currentGroup || currentGroup.projectId !== group.projectId) return warning('The workspace was renamed after its original group was removed or changed.')
        const currentExcluded = this.port.excludedTabIds()
        if (currentGroup.tabIds.some(id => currentExcluded.has(id))) return warning('The workspace was renamed, but its group became agent-owned before metadata publication.')
        const currentNative = current.groups.find(item => item.id === nativeId)
        const root = JSON.parse(currentNative?.metadataJson ?? '{}')
        const next = { ...root, radius: { ...root.radius, group: { ...root.radius?.group, id: group.id, name: workspace.label } } }
        const operations: Record<string, unknown>[] = current.states.flatMap(tab => {
          const extras = browserShellTabExtrasFromMetadata(tab.metadata)
          if (tab.groupId !== nativeId && extras?.workspaceId !== workspace.id && extras?.projectPath !== workspace.rootPath) return []
          return [{ type: 'setTabMetadata', wcId: tab.id, metadata: browserShellMetadataWithTabExtras(tab.metadata, {
            ...extras, projectPath: workspace.rootPath, projectLabel: workspace.label,
            persistenceRootPath: workspace.rootPath, workspaceKind: workspace.kind,
            workspaceId: workspace.id, sourceProjectPath: workspace.sourceProjectPath,
          }, tab.pinned === true, tab.groupId === nativeId ? group.id : undefined) }]
        })
        operations.push({ type: 'updateTabGroup', ...(current.ids.length ? { anchorWcId: current.ids[0] } : {}),
          groupId: nativeId, title: workspace.label, metadata: next })
        const result = this.port.transaction({ expectedRevision: current.revision, operations })
        if (!result.success) return warning(`The workspace was renamed, but native metadata was rejected: ${result.error}`)
        return { groupId: group.id, worktreeRenamed: true, nativeCommitted: true }
      }
      const title = value.name.trim()
      const next = { ...metadata, radius: { ...metadata.radius,
        group: { ...metadata.radius?.group, id: group.id, name: title } } }
      const result = this.port.transaction({ expectedRevision: model.revision, operations: [
        { type: 'updateTabGroup', ...(model.ids.length ? { anchorWcId: model.ids[0] } : {}), groupId: nativeId, title, metadata: next },
      ] })
      if (!result.success) throw Error(result.error)
      return { groupId: group.id }
    }
    if (typeof value.pinned !== 'boolean') throw Error('Invalid group pin state')
    const nextGroups = orderPinnedTabGroupsBySection(setTabGroupPinned(nativeProductGroups(model), group.id, value.pinned))
    const pinned = nextGroups.filter(item => item.pinned)
    const operations: Record<string, unknown>[] = []
    for (const item of nextGroups.filter(item => item.pinned || item.id === group.id)) {
      const root = JSON.parse(model.groups.find(native => native.id === item.nativeGroupId)?.metadataJson ?? '{}')
      delete root.electronPersistentTabGroupPlacement
      if (item.pinned) {
        const project = isProjectFolderTabGroup(item)
        root.electronPersistentTabGroupPlacement = { sectionRank: project ? 0 : 1,
          sectionOrder: pinned.filter(peer => isProjectFolderTabGroup(peer) === project).findIndex(peer => peer.id === item.id) }
      }
      const next = { ...root, radius: { ...root.radius, group: { ...root.radius?.group, id: item.id, pinned: item.pinned === true } } }
      operations.push({ type: 'updateTabGroup', ...(model.ids.length ? { anchorWcId: model.ids[0] } : {}),
        groupId: item.nativeGroupId, metadata: next })
    }
    if (group.tabIds.length) {
      const desired = orderTabIdsWithPinnedGroups(model.ids, model.states.filter(tab => tab.pinned).map(tab => tab.id), nextGroups)
      const toIndex = desired.findIndex(id => group.tabIds.includes(id))
      if (toIndex !== model.ids.findIndex(id => group.tabIds.includes(id))) {
        operations.push({ type: 'moveTabGroup', anchorWcId: group.tabIds[0], groupId: nativeId, toIndex })
      }
    }
    if (operations.length) {
      const result = this.port.transaction({ expectedRevision: model.revision, operations })
      if (!result.success) throw Error(result.error)
    }
    return { groupId: group.id }
  }
}
