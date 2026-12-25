import { stat } from 'node:fs/promises'
import { workspaceTabDescriptorForProjectPath, type WorkspaceTabDescriptor } from '@shared/tabs/workspace-tab-descriptor'
import { normalizeProjectRootPath } from '@shared/workspaces/project-record'
import type { BrowserShellRecentWorkspaceRecord } from '@shared/workspaces/recent-workspaces'
import type { BrowserShellWorkspaceRecord } from '@shared/worktrees/contracts'

export interface WindowWorkspacePolicyPort {
  recent(): readonly BrowserShellRecentWorkspaceRecord[]
  worktrees(): readonly BrowserShellWorkspaceRecord[]
  isDirectory(path: string): Promise<boolean>
}

/** Demand-loaded application policy shared by attachment and creation. A UI
 * describes a folder; durable worktree identity and status remain main-owned. */
export async function resolveWindowWorkspace(request: WorkspaceTabDescriptor, port?: WindowWorkspacePolicyPort): Promise<WorkspaceTabDescriptor> {
  if (!port) {
    const [recent, worktrees] = await Promise.all([
      import('../features/workspaces/recent-workspaces-service'), import('../features/worktrees/worktree-service'),
    ])
    port = { recent: () => recent.listRecentWorkspaces().recentWorkspaces,
      worktrees: () => worktrees.listRadiusWorktrees().worktrees, isDirectory: async path => (await stat(path)).isDirectory() }
  }
  const source = port
  const resolve = () => {
    const worktrees = source.worktrees().filter(record => record.kind === 'worktree'
      && [record.rootPath, record.worktree?.path].some(path => path && normalizeProjectRootPath(path) === request.rootPath))
    if (worktrees.length > 1) throw Error('The workspace has no unique durable identity')
    const workspace = workspaceTabDescriptorForProjectPath(request.rootPath, { recentWorkspaces: source.recent(), worktrees })
    if (workspace.kind === 'worktree' && worktrees.length !== 1) throw Error('The worktree is no longer in the durable registry')
    return workspace
  }
  let workspace = resolve()
  if (workspace.kind !== 'worktree') {
    // A folder that was moved or deleted makes the lookup throw (ENOENT) before
    // the check could answer: an unreadable folder is an unavailable one.
    if (!await source.isDirectory(request.rootPath).catch(() => false)) throw Error('The workspace folder is unavailable')
    workspace = resolve()
  }
  if (request.kind !== undefined && request.kind !== workspace.kind
    || request.workspaceId !== undefined && request.workspaceId !== workspace.workspaceId
    || request.sourceProjectPath !== undefined && request.sourceProjectPath !== workspace.sourceProjectPath) throw Error('The workspace identity changed')
  return workspace.kind === 'worktree' ? workspace : { ...workspace, label: request.label.trim() || workspace.label }
}
