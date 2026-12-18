import type {
  BrowserShellWorkspaceKind,
  BrowserShellWorkspaceRecord,
} from '@shared/worktrees/contracts'
import {
  browserShellTabExtrasStore,
  type BrowserShellTabExtras,
} from '@renderer/features/tabs/state/tab-extras-store'
import { recentProjectsStore } from '@renderer/features/tabs/state/recent-projects-store'
import type { WorkspaceTabDescriptor } from '@renderer/features/tabs/lib/workspace-tab-descriptor'
import {
  workspaceIdForTabDescriptor,
  workspaceLabelForTabDescriptor,
  worktreeStatusForTabDescriptor,
} from '@renderer/features/tabs/lib/workspace-tab-descriptor'
import { normalizeProjectRootPath } from '@renderer/features/chat/lib/chat-project-domain'

export type ProjectTabBindingWorkspace = Pick<
  BrowserShellWorkspaceRecord,
  'label' | 'rootPath' | 'sourceProjectPath'
> & {
  id?: string
  kind: BrowserShellWorkspaceKind
}

export type ProjectTabBindingEvent =
  | {
      kind: 'attached'
      previousExtrasByTabId: Readonly<Record<number, BrowserShellTabExtras | undefined>>
      tabIds: readonly [number]
      workspace: ProjectTabBindingWorkspace
    }
  | {
      kind: 'renamed'
      previousExtrasByTabId: Readonly<Record<number, BrowserShellTabExtras | undefined>>
      previousRootPath?: string
      tabIds: readonly number[]
      workspace: ProjectTabBindingWorkspace
    }

export interface ProjectTabBindingPublisher {
  attach(tabId: number, workspace: WorkspaceTabDescriptor): void
  rename(tabIds: readonly number[], workspace: ProjectTabBindingWorkspace, previousRootPath?: string): void
}

function workspaceExtras(workspace: ProjectTabBindingWorkspace): Partial<BrowserShellTabExtras> {
  return {
    projectPath: workspace.rootPath,
    projectLabel: workspace.label,
    persistenceRootPath: workspace.rootPath,
    workspaceKind: workspace.kind,
    workspaceId: workspace.id,
    sourceProjectPath: workspace.sourceProjectPath,
  }
}

/**
 * Framework-independent publication boundary for committed project/worktree
 * tab bindings. Electron commits first; this service then updates the shared
 * product projection and emits a semantic event for temporary React chat
 * consumers. The event stream is not browser-state authority.
 */
export class RendererProjectTabBindingService implements ProjectTabBindingPublisher {
  private readonly listeners = new Set<(event: ProjectTabBindingEvent) => void>()

  subscribe(listener: (event: ProjectTabBindingEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  attach(tabId: number, descriptor: WorkspaceTabDescriptor): void {
    const rootPath = normalizeProjectRootPath(descriptor.rootPath)
    const workspace: ProjectTabBindingWorkspace = {
      id: workspaceIdForTabDescriptor(descriptor),
      kind: descriptor.kind ?? 'project',
      label: workspaceLabelForTabDescriptor({ ...descriptor, rootPath }),
      rootPath,
      sourceProjectPath: descriptor.sourceProjectPath,
    }
    const previousExtrasByTabId = {
      [tabId]: browserShellTabExtrasStore.getExtras(tabId),
    }
    browserShellTabExtrasStore.updateExtras(tabId, {
      ...workspaceExtras(workspace), worktreeStatus: worktreeStatusForTabDescriptor(descriptor),
      worktreeError: undefined, worktreeRetrying: undefined,
    })
    this.recordRecent(workspace)
    this.emit({ kind: 'attached', previousExtrasByTabId, tabIds: [tabId], workspace })
  }

  rename(
    tabIds: readonly number[],
    workspace: ProjectTabBindingWorkspace,
    previousRootPath?: string,
  ): void {
    const uniqueTabIds = [...new Set(tabIds)]
    const normalizedWorkspace = {
      ...workspace,
      rootPath: normalizeProjectRootPath(workspace.rootPath),
    }
    const normalizedPreviousRootPath = previousRootPath ? normalizeProjectRootPath(previousRootPath) : undefined
    const previousExtrasByTabId = Object.fromEntries(
      uniqueTabIds.map((tabId) => [tabId, browserShellTabExtrasStore.getExtras(tabId)]),
    )
    browserShellTabExtrasStore.updateMany(uniqueTabIds.map((tabId) => ({
      tabId,
      patch: workspaceExtras(normalizedWorkspace),
    })))
    if (normalizedPreviousRootPath && normalizedPreviousRootPath !== normalizedWorkspace.rootPath) {
      recentProjectsStore.forget(normalizedPreviousRootPath)
    }
    this.recordRecent(normalizedWorkspace)
    this.emit({
      kind: 'renamed',
      previousExtrasByTabId,
      ...(normalizedPreviousRootPath ? { previousRootPath: normalizedPreviousRootPath } : {}),
      tabIds: uniqueTabIds,
      workspace: normalizedWorkspace,
    })
  }

  private emit(event: ProjectTabBindingEvent): void {
    for (const listener of this.listeners) listener(event)
  }

  private recordRecent(workspace: ProjectTabBindingWorkspace): void {
    recentProjectsStore.recordProjectOpen(workspace.rootPath, workspace.label, {
      kind: workspace.kind,
      workspaceId: workspace.id,
      sourceProjectPath: workspace.sourceProjectPath,
    })
  }
}

export const rendererProjectTabBindingService = new RendererProjectTabBindingService()
