import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { nativeProductGroups } from './tab-creation-policy'
import { nativeTabMoveStructure } from './tab-move-fence'
import { nativeTabPinPlan } from './window-tab-pin'
import { isProjectFolderTabGroup, type TabGroup } from '@shared/tabs/tab-group-observation'
import { orderPinnedTabGroupsBySection } from '@shared/tabs/tab-group-policy'
import { browserShellMetadataWithTabExtras, browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { normalizeProjectRootPath, projectIdForRootPath } from '@shared/workspaces/project-record'
import { workspaceTabExtras, type WorkspaceTabDescriptor } from '@shared/tabs/workspace-tab-descriptor'

export interface WindowWorkspaceAttachmentPort {
  read(): BrowserWindowModel
  authorize(): () => boolean
  profileId(): string
  excludedTabIds(): ReadonlySet<number>
  workspace(request: WorkspaceTabDescriptor): Promise<WorkspaceTabDescriptor>
  transaction(plan: { expectedRevision: number; operations: Record<string, unknown>[] }): {
    success: boolean; error: string; revision: number; layoutRevision: number; groupIds?: Record<string, number>
  }
  record(workspace: WorkspaceTabDescriptor): void
}

/** Only semantic folder identity crosses the application boundary. The main
 * registry resolves worktree identity/status; a UI cannot supply native metadata. */
export function requestedWorkspace(value: unknown): WorkspaceTabDescriptor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid workspace attachment')
  const request = value as Record<string, unknown>
  if (Object.keys(request).some(key => !['rootPath', 'label', 'kind', 'id', 'workspaceId', 'sourceProjectPath', 'worktreeStatus', 'worktree'].includes(key))
    || typeof request.rootPath !== 'string' || request.rootPath.length > 32768 || !isAbsolute(request.rootPath)
    || typeof request.label !== 'string' || request.label.length > 1024
    || request.kind !== undefined && request.kind !== 'project' && request.kind !== 'worktree'
    || request.id !== undefined && request.workspaceId !== undefined && request.id !== request.workspaceId
    || ['id', 'workspaceId', 'sourceProjectPath'].some(key => request[key] !== undefined
      && (typeof request[key] !== 'string' || !request[key] || String(request[key]).length > 32768))) throw Error('Invalid workspace attachment')
  const rootPath = normalizeProjectRootPath(request.rootPath)
  if (rootPath.includes('\0')) throw Error('Invalid workspace path')
  // Status is not caller authority. The durable main registry supplies it.
  return { rootPath, label: request.label, kind: request.kind as WorkspaceTabDescriptor['kind'],
    ...(request.workspaceId ?? (request.kind !== 'project' ? request.id : undefined)
      ? { workspaceId: String(request.workspaceId ?? request.id) } : {}),
    ...(request.sourceProjectPath ? { sourceProjectPath: String(request.sourceProjectPath) } : {}) }
}

/** One native transaction attaches a complete split collection and publishes
 * workspace metadata. There is no renderer proposal or revision retry loop. */
export class WindowWorkspaceAttachmentService {
  private disposed = false
  constructor(private readonly port: WindowWorkspaceAttachmentPort) {}
  dispose(): void { this.disposed = true }

  async execute(command: string, argument: unknown) {
    if (command !== 'attach' || !argument || typeof argument !== 'object' || Array.isArray(argument)) throw Error('Invalid workspace command')
    const value = argument as Record<string, unknown>
    if (Object.keys(value).some(key => !['tabId', 'workspace', 'placement', 'expectedRevision'].includes(key))
      || !Number.isSafeInteger(value.tabId) || Number(value.tabId) <= 0) throw Error('Invalid workspace command')
    const request = requestedWorkspace(value.workspace)
    const placement = value.placement as { pinned?: unknown; pinnedGroupIndex?: unknown } | undefined
    if (placement !== undefined && (!placement || typeof placement !== 'object' || Array.isArray(placement)
      || Object.keys(placement).some(key => !['pinned', 'pinnedGroupIndex'].includes(key))
      || typeof placement.pinned !== 'boolean'
      || placement.pinnedGroupIndex !== undefined && (!Number.isSafeInteger(placement.pinnedGroupIndex) || Number(placement.pinnedGroupIndex) < 0))) {
      throw Error('Invalid workspace placement')
    }
    if (placement?.pinnedGroupIndex !== undefined && value.expectedRevision === undefined) throw Error('Indexed workspace placement requires a native revision')
    const authorized = this.port.authorize(), profile = this.port.profileId()
    const current = () => !this.disposed && authorized() && this.port.profileId() === profile
    if (!current()) throw Error('Workspace attachment is not authorized')
    const read = () => {
      const model = this.port.read()
      if (value.expectedRevision !== undefined && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision !== model.revision)) throw Error('The workspace attachment is stale')
      const tab = model.states.find(tab => tab.id === value.tabId)
      if (!tab || !model.ids.includes(tab.id)) throw Error('The workspace tab is no longer owned')
      return { model, tab }
    }
    const before = read(), structure = nativeTabMoveStructure(before.model)
    const tabContext = JSON.stringify({ url: before.tab.url, metadata: before.tab.metadata })
    const workspace = await this.port.workspace(request)
    if (!current()) throw Error('Workspace attachment is no longer authorized')
    const { model, tab } = read()
    if (nativeTabMoveStructure(model) !== structure || JSON.stringify({ url: tab.url, metadata: tab.metadata }) !== tabContext) {
      throw Error('The original workspace target changed')
    }
    if (workspace.rootPath !== request.rootPath || workspace.worktreeStatus === 'deleting') throw Error('The requested workspace is no longer available')
    const groups = nativeProductGroups(model), excluded = this.port.excludedTabIds()
    const leaves = (node: BrowserWindowModel['layout']['slots'][number]['root']): number[] => node.kind === 'leaf' ? [node.tabId] : node.children.flatMap(leaves)
    const members = model.layout.slots.map(slot => leaves(slot.root)).find(ids => ids.includes(tab.id)) ?? [tab.id]
    const moving = new Set(members)
    if (members.some(id => !model.ids.includes(id) || excluded.has(id)) || groups.some(group =>
      (group.kind === 'agent' || group.managed && !isProjectFolderTabGroup(group)) && group.tabIds.some(id => moving.has(id)))) {
      throw Error('The workspace collection is protected')
    }
    const projectId = projectIdForRootPath(workspace.rootPath)
    const matches = groups.filter(group => isProjectFolderTabGroup(group) && group.projectId === projectId)
    if (matches.length > 1) throw Error('The workspace group is not uniquely owned')
    const existing = matches[0]
    if (existing && groups.filter(group => group.id === existing.id).length !== 1) throw Error('The workspace group alias is ambiguous')
    if (existing && (!Number.isSafeInteger(existing.nativeGroupId) || Number(existing.nativeGroupId) <= 0)) throw Error('The workspace group has no native identity')
    if (existing?.tabIds.some(id => excluded.has(id))) throw Error('The workspace group is protected')
    const id = existing?.id ?? `group-${randomUUID()}`
    const pinned = placement?.pinned !== false
    const target: TabGroup = { ...(existing ?? { id, createdAt: Date.now(), collapsed: false }),
      name: existing?.name ?? workspace.label, kind: 'project-chat', managed: true, projectId, workspaceKind: workspace.kind ?? 'project', pinned,
      tabIds: [...(existing?.tabIds.filter(id => !moving.has(id)) ?? []), ...model.ids.filter(id => moving.has(id))] }
    let nextGroups = groups.map(group => group.id === id ? target : { ...group, tabIds: group.tabIds.filter(id => !moving.has(id)) })
    if (!existing) nextGroups.push(target)
    nextGroups = orderPinnedTabGroupsBySection(nextGroups)
    let pinnedGroups = nextGroups.filter(group => group.pinned)
    if (pinned && placement?.pinnedGroupIndex !== undefined) {
      pinnedGroups = pinnedGroups.filter(group => group.id !== id)
      pinnedGroups.splice(Math.min(pinnedGroups.length, Number(placement.pinnedGroupIndex)), 0, target)
      pinnedGroups = orderPinnedTabGroupsBySection(pinnedGroups)
    }
    const metadataFor = (group: TabGroup) => {
      const root = JSON.parse(model.groups.find(native => native.id === group.nativeGroupId)?.metadataJson ?? '{}')
      delete root.electronPersistentTabGroupPlacement
      if (group.pinned) root.electronPersistentTabGroupPlacement = {
        sectionRank: isProjectFolderTabGroup(group) ? 0 : 1,
        sectionOrder: pinnedGroups.filter(peer => isProjectFolderTabGroup(peer) === isProjectFolderTabGroup(group)).findIndex(peer => peer.id === group.id),
      }
      return { ...root, radius: { ...root.radius, group: { ...root.radius?.group,
        id: group.id, name: group.name, pinned: group.pinned === true, createdAt: group.createdAt,
        ...(group.id === id ? { kind: 'project-chat', managed: true, projectId, workspaceKind: target.workspaceKind } : {}),
      } } }
    }
    const operations: Record<string, unknown>[] = []
    // Annotate before membership can drain a peer's final native collection.
    for (const group of nextGroups.filter(group => group.nativeGroupId && (group.pinned || group.id === id))) {
      operations.push({ type: 'updateTabGroup', anchorWcId: tab.id, groupId: group.nativeGroupId,
        metadata: metadataFor(group), ...(group.id === id ? { title: group.name } : {}) })
    }
    const unpin = nativeTabPinPlan(model, tab.id, false, { preserveOrder: true }, excluded)
    if (unpin) operations.push(unpin)
    const preceding = pinned ? pinnedGroups.slice(0, pinnedGroups.findIndex(group => group.id === id)) : pinnedGroups
    const toIndex = model.states.filter(tab => tab.pinned && !moving.has(tab.id)).length
      + preceding.reduce((count, group) => count + group.tabIds.length, 0)
    if (!existing) {
      operations.push({ type: 'groupTabs', wcIds: model.ids.filter(id => moving.has(id)),
        title: target.name, collapsed: false, metadata: metadataFor(target), ref: 'workspace',
        ...(pinned ? { toIndex } : {}) })
    } else {
      if (!members.every(id => existing.tabIds.includes(id))) {
        const remainder = model.ids.filter(id => !moving.has(id)), peers = existing.tabIds.filter(id => !moving.has(id))
        operations.push(peers.length
          ? { type: 'moveTabs', wcIds: model.ids.filter(id => moving.has(id)), hasGroupId: true, groupId: existing.nativeGroupId,
            toIndex: remainder.indexOf(peers[peers.length - 1]) + 1 }
          : { type: 'groupTabs', wcIds: model.ids.filter(id => moving.has(id)), groupId: existing.nativeGroupId })
      }
      if (pinned || existing.pinned) operations.push({ type: 'moveTabGroup', groupId: existing.nativeGroupId, toIndex })
    }
    operations.push({ type: 'setTabMetadata', wcId: tab.id,
      metadata: browserShellMetadataWithTabExtras(tab.metadata, {
        ...browserShellTabExtrasFromMetadata(tab.metadata), ...workspaceTabExtras(workspace), profileId: profile,
      }, false, id) })
    if (!current()) throw Error('Workspace attachment is no longer authorized')
    const result = this.port.transaction({ expectedRevision: model.revision, operations })
    if (!result.success) throw Error(result.error)
    const nativeGroupId = existing?.nativeGroupId ?? result.groupIds?.workspace
    if (!Number.isSafeInteger(nativeGroupId) || Number(nativeGroupId) <= 0
      || !Number.isSafeInteger(result.revision) || result.revision < 0
      || !Number.isSafeInteger(result.layoutRevision) || result.layoutRevision < 0) throw Error('Native workspace attachment returned no committed identity')
    let warning: string | undefined
    try {
      if (current()) this.port.record(workspace)
      else warning = 'Native workspace attached before authorization changed; recent-workspace publication was skipped.'
    } catch (error) { warning = `Native workspace attached, but recent-workspace publication failed: ${String(error)}` }
    return { tabId: tab.id, groupId: id, acceptedRevision: result.revision, acceptedLayoutRevision: result.layoutRevision,
      workspace, ...(warning ? { warning } : {}) }
  }
}
