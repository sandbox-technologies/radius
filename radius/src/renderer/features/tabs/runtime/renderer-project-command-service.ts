import type { ProjectRecord } from '@renderer/features/chat/context/chat-conversations-state'
import { isMainOwnedWindow, renameMainWindowGroup, openMainWindowWorkspace } from '@renderer/browser-runtime/window-session'
import { rendererChatShellService } from '@renderer/features/chat/host/renderer-chat-shell-service'
import { projectIdForRootPath } from '@renderer/features/chat/lib/chat-project-domain'
import type { TabGroup } from '@renderer/features/tabs/groups/tab-groups'
import type { WebContentsHandle } from '@renderer/features/tabs/runtime/tab-manager'
import {
  RendererProjectTabAttachmentService,
  type ProjectAttachmentPlacement,
  type RendererProjectAttachmentContext,
} from '@renderer/features/tabs/runtime/project-tab-attachment-service'
import {
  createWindowRendererProjectWorkspaceHost,
  RendererProjectWorkspaceService,
  type CreateWorktreeOptions,
  type OpenedWorktreeWorkspaceTab,
  type RendererProjectWorkspaceContext,
  type RendererProjectWorkspaceHost,
  type RendererProjectWorkspaceSnapshot,
  type WorktreeCreationSource,
  type WorktreeWorkspaceOpenOptions,
} from '@renderer/features/tabs/runtime/project-workspace-service'
import type {
  AttachedProjectTabCommandValue,
  CreatedWorktreeCommandValue,
  ProjectWorkspaceCommandResult,
} from '@renderer/features/tabs/runtime/project-workspace-command'
import {
  rendererProjectTabBindingService,
  type ProjectTabBindingPublisher,
} from '@renderer/features/tabs/runtime/project-tab-binding-service'
import {
  browserShellTabExtrasStore,
  browserShellMetadataWithTabExtras,
  type BrowserShellTabExtras,
} from '@renderer/features/tabs/state/tab-extras-store'
import { recentProjectsStore } from '@renderer/features/tabs/state/recent-projects-store'
import {
  buildAttachedWorkspaceNewtabUrl,
  workspaceTabExtras,
  workspaceRecordToTabDescriptor,
  type WorkspaceTabDescriptor,
} from '@renderer/features/tabs/lib/workspace-tab-descriptor'
import { rendererTabProductService } from './renderer-tab-product-service'
import { RendererWorktreeLifecycleService } from './renderer-worktree-lifecycle-service'
import { subscribeToWorktreeFailureAction, type WorktreeFailureActionRequest } from '../internal-pages/newtab-events'
import type { BrowserShellWorkspaceRecord } from '@shared/worktrees/contracts'

export type RendererProjectCommandRuntimeContext =
  RendererProjectAttachmentContext &
  Pick<RendererProjectWorkspaceContext, 'commitNativeWorktreeRename'> & {
    createBackgroundTab: (
      rawValue: string,
      options?: { placement?: BrowserShellElectronWebContentsPlacement; metadata?: unknown },
    ) => Promise<number | null>
    deleteNativeTabGroup: (groupId: string) => Promise<void> | void
    closeTab?: (tabId: number) => Promise<unknown> | unknown
    getWebContentsById: (tabId: number | null | undefined) => WebContentsHandle | null
    renameNativeTabGroup: (groupId: string, name: string) => boolean
    setActiveTab: (tabId: number) => Promise<void>
  }

export type RendererProjectCommandState = {
  preserveActiveStreamingChat: boolean
  projectsById: Record<string, ProjectRecord>
  tabExtrasById: Record<number, BrowserShellTabExtras | undefined>
}

export type RendererProjectCommandContext =
  RendererProjectCommandRuntimeContext & RendererProjectCommandState

export interface RendererProjectCommandPort {
  attachProjectToBrowserTabAndGroup: (
    browserTabId: number,
    projectPath: string,
    projectLabel?: string,
    options?: {
      workspaceKind?: TabGroup['workspaceKind']
      workspaceId?: string
      sourceProjectPath?: string
    },
  ) => Promise<ProjectWorkspaceCommandResult<AttachedProjectTabCommandValue>>
  createWorktreeFromProjectGroup: (
    group: TabGroup,
  ) => Promise<ProjectWorkspaceCommandResult<CreatedWorktreeCommandValue>>
  createWorktreeFromProjectSection: (section: {
    groupIds: readonly string[]
    rootPath: string
    title?: string | null
  }) => Promise<ProjectWorkspaceCommandResult<CreatedWorktreeCommandValue>>
  deleteWorktreeFromProjectGroup: (
    group: TabGroup,
  ) => Promise<ProjectWorkspaceCommandResult>
  renameTabGroup: (
    groupId: string,
    name: string,
  ) => Promise<ProjectWorkspaceCommandResult<unknown>>
}

function getWindowRendererProjectCommandState(): RendererProjectCommandState {
  const chat = rendererChatShellService.getSnapshot()
  return {
    preserveActiveStreamingChat: chat.preserveActiveStreamingChat,
    projectsById: chat.projectsById,
    tabExtrasById: browserShellTabExtrasStore.getSnapshot(),
  }
}

type ProjectGroupPlacementResolution = {
  createTabPlacement?: BrowserShellElectronWebContentsPlacement
  pinned: boolean
  pinnedGroupIndex?: number
}

/**
 * Renderer-window command owner for Radius project and worktree operations.
 *
 * The renderer-window content runtime derives this service's context directly
 * from its stable tab source, TabManager, and TabWorkspaceModel. Callers depend
 * only on this stable service identity, and every structural mutation continues
 * through the Electron-backed workspace model before Radius-only project
 * bindings are published.
 */
export class RendererProjectCommandService implements RendererProjectCommandPort {
  private owner: object | null = null
  private getBoundContext: (() => RendererProjectCommandRuntimeContext | null) | null = null
  private readonly attachment: RendererProjectTabAttachmentService
  private readonly workspace: RendererProjectWorkspaceService
  private readonly lifecycle: RendererWorktreeLifecycleService
  private releaseFailureActions: (() => void) | null = null
  private readonly failureDialogs = new Set<number>()

  constructor(
    host: RendererProjectWorkspaceHost = createWindowRendererProjectWorkspaceHost(),
    bindings: ProjectTabBindingPublisher = rendererProjectTabBindingService,
    private readonly getState: () => RendererProjectCommandState =
      getWindowRendererProjectCommandState,
    private readonly prepareProjectTab: (tabId: number) => void =
      rendererTabProductService.prepareProjectTab,
  ) {
    this.lifecycle = new RendererWorktreeLifecycleService(() => this.getContext(), bindings)
    this.attachment = new RendererProjectTabAttachmentService(
      () => this.requireContext(),
      bindings,
    )
    this.workspace = new RendererProjectWorkspaceService(
      () => this.requireWorkspaceContext(),
      host,
      bindings,
    )
  }

  bind(owner: object, getContext: () => RendererProjectCommandRuntimeContext | null): () => void {
    if (this.owner !== owner) {
      this.releaseFailureActions?.()
      this.releaseFailureActions = typeof window === 'undefined' ? null : subscribeToWorktreeFailureAction((request) => {
        void this.handleWorktreeFailureAction(request).catch((error: unknown) => console.warn('[worktrees] failure action:', error))
      })
    }
    this.owner = owner
    this.getBoundContext = getContext
    return () => this.clear(owner)
  }

  clear(owner?: object): boolean {
    if (!this.getBoundContext) return false
    if (owner && this.owner !== owner) return false
    this.owner = null
    this.getBoundContext = null
    this.releaseFailureActions?.()
    this.releaseFailureActions = null
    return true
  }

  readonly getSnapshot = (): RendererProjectWorkspaceSnapshot => this.workspace.getSnapshot()

  readonly subscribe = (listener: () => void): (() => void) => (
    this.workspace.subscribe(listener)
  )

  readonly attachWorkspaceTab = async (input: {
    placement?: ProjectAttachmentPlacement
    tabId: number
    workspace: WorkspaceTabDescriptor
  }): Promise<ProjectWorkspaceCommandResult<AttachedProjectTabCommandValue>> => {
    if (!this.getContext()) return this.unavailable()
    return this.attachment.attach(input)
  }

  readonly attachProjectToBrowserTabAndGroup: RendererProjectCommandPort['attachProjectToBrowserTabAndGroup'] =
    async (browserTabId, projectPath, projectLabel, options) => this.attachWorkspaceTab({
      tabId: browserTabId,
      workspace: {
        rootPath: projectPath,
        label: projectLabel ?? '',
        kind: options?.workspaceKind,
        workspaceId: options?.workspaceId,
        sourceProjectPath: options?.sourceProjectPath,
      },
    })

  readonly createWorktreeFromProjectSource = async (
    source: WorktreeCreationSource,
    options?: CreateWorktreeOptions,
  ): Promise<ProjectWorkspaceCommandResult<CreatedWorktreeCommandValue>> => {
    if (!this.getContext()) return this.unavailable()
    return this.workspace.createFromSource(source, options)
  }

  readonly handleWorktreeFailureAction = async ({ browserTabId, workspaceId, action }: WorktreeFailureActionRequest): Promise<void> => {
    const target = this.lifecycle.resolveFailure(browserTabId, workspaceId)
    if (!target) return
    const { context, group, extras } = target
    if (action === 'show-error') {
      if (this.failureDialogs.has(browserTabId)) return
      this.failureDialogs.add(browserTabId)
      const owner = this.owner
      let decision
      try {
        decision = await window.browserShell.worktrees.showFailureDialog({ label: extras.projectLabel ?? 'Worktree',
          error: extras.worktreeError ?? 'Worktree creation failed without additional details.' })
      } finally { this.failureDialogs.delete(browserTabId) }
      if (decision !== 'dismiss' && owner === this.owner) await this.handleWorktreeFailureAction({ browserTabId, workspaceId, action: decision })
      return
    }
    if (action === 'close-group') {
      if (group) await context.deleteNativeTabGroup(group.id)
      else await context.closeTab?.(browserTabId)
      return
    }
    if (!extras.sourceProjectPath || !extras.projectPath) return
    await this.createWorktreeFromProjectSource({ rootPath: extras.sourceProjectPath,
      label: context.projectsById[projectIdForRootPath(extras.sourceProjectPath)]?.label }, {
      promptForName: false,
      retryWorkspace: { result: { tabId: browserTabId, groupId: group?.id ?? null }, workspace: {
        id: workspaceId, kind: 'worktree', rootPath: extras.projectPath, label: extras.projectLabel ?? 'Worktree',
        sourceProjectPath: extras.sourceProjectPath, createdAt: 0, updatedAt: 0, lastUsedAt: 0,
      } },
    })
  }

  readonly createWorktreeFromProjectGroup: RendererProjectCommandPort['createWorktreeFromProjectGroup'] =
    async (group) => {
      if (!this.getContext()) return this.unavailable()
      return this.workspace.createFromGroup(group)
    }

  readonly createWorktreeFromProjectSection: RendererProjectCommandPort['createWorktreeFromProjectSection'] =
    async (section) => {
      const context = this.getContext()
      if (!context) return this.unavailable()
      const rootProject = context.projectsById[projectIdForRootPath(section.rootPath)]
      return this.workspace.createFromSource({
        rootPath: section.rootPath,
        label: rootProject?.label ?? section.title,
      }, {
        promptForName: false,
        projectGroupPlacement: { groupIds: section.groupIds },
      })
    }

  readonly deleteWorktreeFromProjectGroup: RendererProjectCommandPort['deleteWorktreeFromProjectGroup'] =
    async (group) => {
      if (!this.getContext()) return this.unavailable()
      return this.workspace.deleteFromGroup(group)
    }

  readonly renameTabGroup: RendererProjectCommandPort['renameTabGroup'] = async (
    groupId,
    name,
  ) => {
    if (isMainOwnedWindow()) {
      try {
        const context = this.getContext()
        const tabIds = context?.tabGroups.find((candidate) => candidate.id === groupId)?.tabIds ?? []
        const result = await renameMainWindowGroup(groupId, name)
        if (result.projectRenamed && result.rootPath && result.label) {
          rendererProjectTabBindingService.rename(
            tabIds,
            {
              id: result.projectId,
              kind: 'project',
              label: result.label,
              rootPath: result.rootPath,
            },
            result.previousRootPath,
          )
        }
        return {
          status: 'completed',
          value: undefined,
          ...(result.warning ? { warning: result.warning } : {}),
        }
      } catch (error) {
        return { status: 'rejected', message: error instanceof Error ? error.message : String(error) }
      }
    }
    const context = this.getContext()
    if (!context) return this.unavailable()
    const group = context.tabGroups.find((candidate) => candidate.id === groupId)
    if (!group) return { status: 'rejected', message: 'The tab group no longer exists.' }
    const project = group.projectId ? context.projectsById[group.projectId] : null
    if (group.workspaceKind === 'worktree' && project?.kind === 'worktree') {
      return this.workspace.renameGroup(group, name)
    }
    return context.renameNativeTabGroup(groupId, name)
      ? { status: 'completed', value: undefined }
      : { status: 'rejected', message: 'The tab group could not be renamed.' }
  }

  readonly openWorkspaceTab: RendererProjectWorkspaceContext['openWorkspaceTab'] = async (
    workspace: BrowserShellWorkspaceRecord,
    options?: WorktreeWorkspaceOpenOptions,
  ): Promise<OpenedWorktreeWorkspaceTab | null> => {
    if (isMainOwnedWindow()) {
      const receipt = await openMainWindowWorkspace(workspaceRecordToTabDescriptor(workspace), {
        active: options?.activate ?? !this.getState().preserveActiveStreamingChat,
        afterGroupIds: options?.projectGroupPlacement?.groupIds,
      })
      this.prepareProjectTab(receipt.tabId)
      return { groupId: receipt.groupId, tabId: receipt.tabId }
    }
    const context = this.requireContext()
    const placement = this.resolveProjectGroupPlacement(
      context,
      options?.projectGroupPlacement,
    )
    const tabId = await context.createBackgroundTab(buildAttachedWorkspaceNewtabUrl(workspace), {
      placement: placement.createTabPlacement,
      // Page readiness can beat the later group-attachment transaction. Its
      // first host snapshot must already carry the workspace, or it clears
      // the URL's first-paint label while attachment is still in flight.
      metadata: browserShellMetadataWithTabExtras(undefined, workspaceTabExtras(workspace), false),
    })
    if (tabId === null) return null
    this.prepareProjectTab(tabId)
    const attachment = await this.attachment.attach({
      tabId,
      workspace,
      placement: {
        pinned: placement.pinned,
        pinnedGroupIndex: placement.pinnedGroupIndex,
      },
    })
    if (attachment.status !== 'completed') return null
    if (options?.activate ?? !this.getState().preserveActiveStreamingChat) {
      await context.setActiveTab(tabId)
    }
    return { groupId: attachment.value.groupId, tabId }
  }

  private readonly handleWorktreeDeleted: RendererProjectWorkspaceContext['onWorktreeDeleted'] =
    async (groupId, rootPath) => {
      await this.requireContext().deleteNativeTabGroup(groupId)
      recentProjectsStore.forget(rootPath)
    }

  private resolveProjectGroupPlacement(
    context: RendererProjectCommandContext,
    placement?: WorktreeWorkspaceOpenOptions['projectGroupPlacement'],
  ): ProjectGroupPlacementResolution {
    const groupIds = placement?.groupIds ?? []
    if (groupIds.length === 0) {
      return {
        pinned: true,
        pinnedGroupIndex: context.tabGroups.filter((group) =>
          group.pinned === true && group.kind === 'project-chat'
        ).length,
      }
    }

    const groupIdSet = new Set(groupIds)
    const groupsById = new Map(context.tabGroups.map((group) => [group.id, group]))
    const orderedTargetGroups = groupIds
      .map((groupId) => groupsById.get(groupId))
      .filter((group): group is TabGroup => Boolean(group))
    const pinned = orderedTargetGroups.length === 0
      ? true
      : orderedTargetGroups[0]?.pinned === true
    const scopedGroups = context.tabGroups.filter((group) => (group.pinned === true) === pinned)
    let lastPeerIndex = -1
    for (let index = 0; index < scopedGroups.length; index += 1) {
      if (groupIdSet.has(scopedGroups[index]?.id ?? '')) lastPeerIndex = index
    }
    const targetGroupIndex = lastPeerIndex >= 0 ? lastPeerIndex + 1 : scopedGroups.length

    const readLastGroupHandle = (group: TabGroup): WebContentsHandle | null => {
      for (let index = group.tabIds.length - 1; index >= 0; index -= 1) {
        const handle = context.getWebContentsById(group.tabIds[index])
        if (handle) return handle
      }
      return null
    }
    const readFirstGroupHandle = (group: TabGroup): WebContentsHandle | null => {
      for (const tabId of group.tabIds) {
        const handle = context.getWebContentsById(tabId)
        if (handle) return handle
      }
      return null
    }

    for (let index = groupIds.length - 1; index >= 0; index -= 1) {
      const group = groupsById.get(groupIds[index])
      if (!group) continue
      const handle = readLastGroupHandle(group)
      if (handle) {
        return {
          createTabPlacement: { after: handle },
          pinned,
          ...(pinned ? { pinnedGroupIndex: targetGroupIndex } : {}),
        }
      }
    }

    for (const group of scopedGroups.slice(targetGroupIndex)) {
      const handle = readFirstGroupHandle(group)
      if (handle) {
        return {
          createTabPlacement: { before: handle },
          pinned,
          ...(pinned ? { pinnedGroupIndex: targetGroupIndex } : {}),
        }
      }
    }

    return {
      pinned,
      ...(pinned ? { pinnedGroupIndex: targetGroupIndex } : {}),
    }
  }

  private getContext(): RendererProjectCommandContext | null {
    const runtime = this.getBoundContext?.()
    if (!runtime) return null
    return { ...runtime, ...this.getState() }
  }

  private requireContext(): RendererProjectCommandContext {
    const context = this.getContext()
    if (!context) throw new Error('The renderer project command service is not bound.')
    return context
  }

  private requireWorkspaceContext(): RendererProjectWorkspaceContext {
    return {
      ...this.requireContext(),
      openWorkspaceTab: this.openWorkspaceTab,
      onWorktreeDeleted: this.handleWorktreeDeleted,
      onWorktreePreparing: (result, workspace) => this.lifecycle.publish(result, workspace, 'creating'),
      onWorktreeReady: (result, workspace) => this.lifecycle.publish(result, workspace, 'ready'),
      onWorktreeCreationFailed: async (result, workspace, failure) => {
        if (failure.errorType === 'cancelled') {
          const context = this.getContext()
          if (!context?.getWebContentsById(result.tabId)) return
          if (result.groupId) await context.deleteNativeTabGroup(result.groupId)
          else await context.closeTab?.(result.tabId)
          return
        }
        await this.lifecycle.publish(result, workspace, 'failed', failure.error)
      },
    }
  }

  private unavailable<T>(): ProjectWorkspaceCommandResult<T> {
    return { status: 'rejected', message: 'Project commands are not available yet.' }
  }
}

export const rendererProjectCommandService = new RendererProjectCommandService()
