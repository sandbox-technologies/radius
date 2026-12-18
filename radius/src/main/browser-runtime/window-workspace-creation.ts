import { randomUUID } from 'node:crypto'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { NativeSessionWindow, WindowSessionPolicy } from './electron-window-driver'
import { requestedWorkspace } from './window-workspace-attachment'
import { nativeProductGroups } from './tab-creation-policy'
import { nativeTabMoveStructure } from './tab-move-fence'
import { prepareWindowCreationUrl } from './split-url-policy'
import { projectIdForRootPath } from '@shared/workspaces/project-record'
import { isProjectFolderTabGroup } from '@shared/tabs/tab-group-observation'
import { workspaceTabExtras, buildAttachedWorkspaceNewtabUrl, type WorkspaceTabDescriptor } from '@shared/tabs/workspace-tab-descriptor'
import { browserShellMetadataWithTabExtras, browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { withInitialChatComposerFocus } from '@shared/chat/chat-url'
import type { NewtabSeedResolver } from './split-url-policy'

export interface WindowWorkspaceCreationPort {
  window: NativeSessionWindow
  policy: WindowSessionPolicy
  authorize(): () => boolean
  profileId(): string
  seed: NewtabSeedResolver
  excludedTabIds(): ReadonlySet<number>
  workspace(request: WorkspaceTabDescriptor): Promise<WorkspaceTabDescriptor>
  focus(tabId: number): Promise<void>
  record(workspace: WorkspaceTabDescriptor): void
}

/** Application folder policy over one native create/group transaction. The
 * host document never stages a tab or repairs membership after first paint. */
export class WindowWorkspaceCreationService {
  private disposed = false
  constructor(private readonly port: WindowWorkspaceCreationPort) {}
  dispose(): void { this.disposed = true }

  async execute(command: string, argument: unknown) {
    if (command !== 'open' || !argument || typeof argument !== 'object' || Array.isArray(argument)) throw Error('Invalid workspace creation')
    const value = argument as Record<string, unknown>
    if (Object.keys(value).some(key => !['workspace', 'active', 'afterGroupIds', 'expectedRevision', 'groupId', 'pinned', 'collapsed'].includes(key))
      || value.active !== undefined && typeof value.active !== 'boolean'
      || value.groupId !== undefined && (typeof value.groupId !== 'string' || !value.groupId.trim() || value.groupId.length > 1024)
      || value.pinned !== undefined && typeof value.pinned !== 'boolean'
      || value.collapsed !== undefined && typeof value.collapsed !== 'boolean'
      || value.afterGroupIds !== undefined && (!Array.isArray(value.afterGroupIds) || value.afterGroupIds.length > 1000
        || value.afterGroupIds.some(id => typeof id !== 'string' || !id || id.length > 1024)
        || new Set(value.afterGroupIds).size !== value.afterGroupIds.length)) throw Error('Invalid workspace creation')
    const request = requestedWorkspace(value.workspace)
    const authorized = this.port.authorize(), profile = this.port.profileId()
    const current = () => !this.disposed && !this.port.window.isDestroyed() && authorized() && this.port.profileId() === profile
    if (!current()) throw Error('Workspace creation is not authorized')
    const read = (): BrowserWindowModel => {
      const model = this.port.window.getBrowserTabModelSnapshot()
      if (value.expectedRevision !== undefined && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision !== model.revision)) {
        throw Error('The workspace creation is stale')
      }
      return model
    }
    const before = read(), structure = nativeTabMoveStructure(before)
    const workspace = await this.port.workspace(request)
    if (!current()) throw Error('Workspace creation is no longer authorized')
    const model = read()
    if (workspace.rootPath !== request.rootPath || workspace.worktreeStatus === 'deleting') throw Error('The requested workspace is unavailable')
    if (nativeTabMoveStructure(model) !== structure) throw Error('The original workspace placement changed')
    const groups = nativeProductGroups(model), excluded = this.port.excludedTabIds()
    const projectId = projectIdForRootPath(workspace.rootPath)
    const matches = groups.filter(group => isProjectFolderTabGroup(group) && group.projectId === projectId)
    if (matches.length > 1) throw Error('The workspace group is not uniquely owned')
    const existing = matches[0]
    if (existing && groups.filter(group => group.id === existing.id).length !== 1) throw Error('The workspace group alias is ambiguous')
    const peers = (value.afterGroupIds as string[] | undefined ?? []).map(id => {
      const matches = groups.filter(group => group.id === id)
      if (matches.length !== 1 || !isProjectFolderTabGroup(matches[0])) throw Error('The workspace placement peer changed')
      return matches[0]
    })
    if ([...peers, ...(existing ? [existing] : [])].some(group =>
      !Number.isSafeInteger(group.nativeGroupId) || Number(group.nativeGroupId) <= 0
      || group.tabIds.some(id => excluded.has(id)))) throw Error('The workspace collection is protected')
    const id = existing?.id ?? (typeof value.groupId === 'string' ? value.groupId.trim() : `group-${randomUUID()}`)
    const pinned = value.pinned !== undefined ? value.pinned : peers[0]?.pinned !== false
    const collapsed = value.collapsed === true
    if (peers.some(group => Boolean(group.pinned) !== pinned)) throw Error('Workspace placement crosses sections')
    const scoped = groups.filter(group => Boolean(group.pinned) === pinned)
    const pinnedProjects = groups.filter(group => group.pinned && isProjectFolderTabGroup(group))
    const targetIndex = peers.length ? Math.max(...peers.map(group => scoped.indexOf(group))) + 1
      : pinned ? pinnedProjects.length : scoped.length
    const preceding = scoped.slice(0, targetIndex)
    const index = pinned
      ? model.states.filter(tab => tab.pinned).length + preceding.reduce((count, group) => count + group.tabIds.length, 0)
      : peers.length ? Math.max(...peers.flatMap(group => group.tabIds.map(tabId => model.ids.indexOf(tabId) + 1)),
        ...peers.map(group => group.nativeOrderIndex ?? 0)) : model.ids.length
    const metadata = { radius: { group: { id, name: workspace.label, createdAt: Date.now(), pinned,
      ...(collapsed ? { collapsed: true } : {}),
      kind: 'project-chat', managed: true, projectId, workspaceKind: workspace.kind ?? 'project' } },
      ...(pinned ? { electronPersistentTabGroupPlacement: { sectionRank: 0, sectionOrder: targetIndex } } : {}) }
    const peerMetadata = pinnedProjects.slice(targetIndex).map((group, offset) => {
      const root = JSON.parse(model.groups.find(native => native.id === group.nativeGroupId)?.metadataJson ?? '{}')
      return { groupId: group.nativeGroupId, metadata: { ...root,
        electronPersistentTabGroupPlacement: { sectionRank: 0, sectionOrder: targetIndex + offset + 1 } } }
    })
    const placement = existing ? { groupId: existing.nativeGroupId } : {
      newGroup: { title: workspace.label, collapsed, index, metadata, peerMetadata: pinned ? peerMetadata : [] },
    }
    const policyPlacement = existing?.nativeGroupId ? { groupId: existing.nativeGroupId } : undefined
    const prepared = prepareWindowCreationUrl(model, policyPlacement, buildAttachedWorkspaceNewtabUrl(workspace),
      undefined, profile, this.port.seed, workspaceTabExtras(workspace))
    const active = value.active !== false
    const url = active ? withInitialChatComposerFocus(prepared.url) : prepared.url
    const options = this.port.policy.newTabOptions(url, policyPlacement)
    if (!current()) throw Error('Workspace creation is no longer authorized')
    const create = this.port.window.createPlacedBrowserTab
    if (!create) throw Error('Native atomic workspace creation is unavailable')
    const receipt = create.call(this.port.window, { ...options, url, active, highlighted: active, pinned: false,
      expectedRevision: model.revision, placement,
      metadata: browserShellMetadataWithTabExtras(options.metadata, browserShellTabExtrasFromMetadata(prepared.metadata), false, id),
    })
    if (!receipt || !Number.isSafeInteger(receipt.webContentsHandleId) || receipt.webContentsHandleId <= 0
      || !Number.isSafeInteger(receipt.acceptedRevision) || receipt.acceptedRevision < 0
      || !Number.isSafeInteger(receipt.acceptedLayoutRevision) || receipt.acceptedLayoutRevision < 0) throw Error('Invalid native workspace creation receipt')
    const warnings: string[] = []
    try { if (current()) this.port.record(workspace) }
    catch (error) { warnings.push(`Recent workspace publication failed: ${String(error)}`) }
    if (active && current() && this.port.window.getBrowserTabModelSnapshot().activeTabId === receipt.webContentsHandleId) {
      try { await this.port.focus(receipt.webContentsHandleId) }
      catch (error) { warnings.push(`Workspace created, but focus handoff failed: ${String(error)}`) }
    }
    return { tabId: receipt.webContentsHandleId, groupId: id, workspace,
      acceptedRevision: receipt.acceptedRevision, acceptedLayoutRevision: receipt.acceptedLayoutRevision,
      ...(warnings.length ? { warning: warnings.join('; ') } : {}) }
  }
}
