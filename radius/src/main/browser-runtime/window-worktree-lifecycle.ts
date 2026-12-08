import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { BrowserShellWorkspaceRecord, BrowserShellWorktreeStatus } from '@shared/worktrees/contracts'
import { browserShellMetadataWithTabExtras, browserShellTabExtrasFromMetadata } from '@shared/tabs/tab-extras'
import { workspaceTabExtras, workspaceGroupLabelForStatus } from '@shared/tabs/workspace-tab-descriptor'
import { projectIdForRootPath } from '@shared/workspaces/project-record'
import { nativeProductGroups } from './tab-creation-policy'

export interface NativeWorktreeOwner { tabId: number; groupId: string; workspaceId: string }
export interface WindowWorktreeLifecyclePort {
  read(): BrowserWindowModel
  excludedTabIds(): ReadonlySet<number>
  transaction(plan: { expectedRevision: number; operations: Record<string, unknown>[] }): { success: boolean; error: string }
}

/** A worktree attempt holds an identity fence, not a renderer snapshot. Native
 * metadata/group identity changes retire it instead of rebinding another tab. */
export class WindowWorktreeLifecycle {
  constructor(private readonly port: WindowWorktreeLifecyclePort) {}

  target(owner: NativeWorktreeOwner) {
    const model = this.port.read(), tab = model.states.find(tab => tab.id === owner.tabId)
    const extras = browserShellTabExtrasFromMetadata(tab?.metadata)
    const groups = nativeProductGroups(model).filter(group => group.id === owner.groupId)
    const group = groups[0]
    if (!tab || !model.ids.includes(tab.id) || groups.length !== 1 || !group?.nativeGroupId
      || group.kind !== 'project-chat' || !group.tabIds.includes(tab.id)
      || extras?.workspaceKind !== 'worktree' || extras.workspaceId !== owner.workspaceId
      || !extras.projectPath || group.projectId !== projectIdForRootPath(extras.projectPath)
      || group.tabIds.some(id => this.port.excludedTabIds().has(id))) return null
    return { model, tab, group, extras }
  }

  publish(owner: NativeWorktreeOwner, workspace: BrowserShellWorkspaceRecord | null,
    status: BrowserShellWorktreeStatus, error?: string): boolean {
    const target = this.target(owner)
    if (!target) return false
    const { model, group, extras } = target
    const patch = { ...(workspace ? workspaceTabExtras(workspace) : {}),
      worktreeStatus: status, worktreeError: error, worktreeRetrying: status === 'creating' && !workspace }
    const name = workspaceGroupLabelForStatus(workspace?.label ?? extras.projectLabel ?? group.name, status)
    const root = JSON.parse(model.groups.find(native => native.id === group.nativeGroupId)?.metadataJson ?? '{}')
    const metadata = { ...root, radius: { ...root.radius, group: { ...root.radius?.group,
      name, ...(workspace ? { projectId: projectIdForRootPath(workspace.rootPath), workspaceKind: workspace.kind } : {}),
    } } }
    const operations: Record<string, unknown>[] = [{ type: 'updateTabGroup', groupId: group.nativeGroupId,
      anchorWcId: owner.tabId, title: name, metadata }]
    for (const tab of model.states) {
      const prior = browserShellTabExtrasFromMetadata(tab.metadata)
      if (group.tabIds.includes(tab.id) && prior?.workspaceId === owner.workspaceId) operations.push({
        type: 'setTabMetadata', wcId: tab.id,
        metadata: browserShellMetadataWithTabExtras(tab.metadata, { ...prior, ...patch }, tab.pinned === true, group.id),
      })
    }
    const result = this.port.transaction({ expectedRevision: model.revision, operations })
    if (!result.success) throw Error(result.error || 'Native worktree lifecycle rejected')
    if (workspace) owner.workspaceId = workspace.id
    return true
  }
}
