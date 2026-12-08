import {
  normalizeProjectRootPath,
  projectIdForRootPath,
} from '@renderer/features/chat/lib/chat-project-domain'
import type { TabGroup } from '@renderer/features/tabs/groups/tab-groups'
import type { BrowserTab } from '@renderer/features/tabs/runtime/browser-tab-model'
import type {
  WorkspaceProjectAttachmentOutcome,
} from '@renderer/features/tabs/workspace/tab-workspace-model'
import {
  browserShellMetadataWithTabExtras,
  browserShellTabExtrasStore,
  type BrowserShellTabExtras,
} from '@renderer/features/tabs/state/tab-extras-store'
import type { WorkspaceTabDescriptor } from '@renderer/features/tabs/lib/workspace-tab-descriptor'
import {
  workspaceIdForTabDescriptor,
  workspaceLabelForTabDescriptor,
  workspaceTabExtras,
} from '@renderer/features/tabs/lib/workspace-tab-descriptor'
import {
  projectCommandErrorMessage,
  type AttachedProjectTabCommandValue,
  type ProjectWorkspaceCommandResult,
} from './project-workspace-command'
import {
  rendererProjectTabBindingService,
  type ProjectTabBindingPublisher,
} from './project-tab-binding-service'
import { isNativeTabRevisionConflict } from '../workspace/native-tab-transaction-errors'
import { attachMainWindowWorkspace, isMainOwnedWindow } from '@renderer/browser-runtime/window-session'

export interface ProjectAttachmentPlacement {
  pinned: boolean
  pinnedGroupIndex?: number
}

export interface RendererProjectAttachmentContext {
  nativeRevision: number
  tabGroups: readonly TabGroup[]
  tabs: readonly BrowserTab[]
  commitNativeAttachment: (input: {
    expectedRevision: number
    group: {
      name: string
      pinned: boolean
      pinnedGroupIndex?: number
      projectId: string
      workspaceKind?: TabGroup['workspaceKind']
    }
    tabId: number
    tabMetadata: unknown
  }) => WorkspaceProjectAttachmentOutcome | null
}

/**
 * Commits native metadata and group membership before publishing Radius-only
 * project/chat state. Electron remains the authority for the structural step.
 */
export class RendererProjectTabAttachmentService {
  constructor(
    private readonly getContext: () => RendererProjectAttachmentContext,
    private readonly bindings: ProjectTabBindingPublisher = rendererProjectTabBindingService,
    private readonly main: { enabled(): boolean; attach: typeof attachMainWindowWorkspace } = {
      enabled: isMainOwnedWindow, attach: attachMainWindowWorkspace,
    },
  ) {}

  async attach(input: {
    placement?: ProjectAttachmentPlacement
    tabId: number
    workspace: WorkspaceTabDescriptor
  }): Promise<ProjectWorkspaceCommandResult<AttachedProjectTabCommandValue>> {
    if (this.main.enabled()) {
      // Native owns scope, membership and revision. An accepted receipt is
      // published into UI/chat state, never planned or repaired here.
      const { workspace, warning, ...value } = await this.main.attach(input)
      try { this.bindings.attach(input.tabId, workspace) }
      catch (error) {
        return { status: 'completed', value, warning: [warning,
          `The native workspace was attached, but UI binding publication failed: ${projectCommandErrorMessage(error)}`].filter(Boolean).join(' ') }
      }
      return { status: 'completed', value, ...(warning ? { warning } : {}) }
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.attachAttempt(input)
      } catch (error) {
        if (!isNativeTabRevisionConflict(error) || attempt >= 3) throw error
        // A rejected transaction publishes the newer native snapshot. Re-read
        // the tab and its metadata before retrying; never publish a rejected binding.
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
    }
  }

  private async attachAttempt(input: {
    placement?: ProjectAttachmentPlacement
    tabId: number
    workspace: WorkspaceTabDescriptor
  }): Promise<ProjectWorkspaceCommandResult<AttachedProjectTabCommandValue>> {
    const context = this.getContext()
    const tab = context.tabs.find((candidate) => candidate.tabId === input.tabId)
    if (!tab) return { status: 'rejected', message: 'The project tab no longer exists.' }

    const rootPath = normalizeProjectRootPath(input.workspace.rootPath)
    if (!rootPath) return { status: 'rejected', message: 'The project path is invalid.' }
    const label = workspaceLabelForTabDescriptor({ ...input.workspace, rootPath })
    const workspaceId = workspaceIdForTabDescriptor(input.workspace)
    const projectId = projectIdForRootPath(rootPath)
    const currentExtras = browserShellTabExtrasStore.getExtras(input.tabId) ?? {}
    const nextExtras: BrowserShellTabExtras = {
      ...currentExtras,
      ...workspaceTabExtras(input.workspace),
    }
    const existingGroup = context.tabGroups.find((group) =>
      group.kind === 'project-chat' && group.projectId === projectId
    ) ?? null
    const committed = context.commitNativeAttachment({
      expectedRevision: context.nativeRevision,
      group: {
        name: label,
        pinned: input.placement?.pinned ?? true,
        ...(typeof input.placement?.pinnedGroupIndex === 'number'
          ? { pinnedGroupIndex: input.placement.pinnedGroupIndex }
          : {}),
        projectId,
        workspaceKind: input.workspace.kind,
      },
      tabId: input.tabId,
      tabMetadata: browserShellMetadataWithTabExtras(
        tab.metadata,
        nextExtras,
        tab.pinned,
        existingGroup?.id,
      ),
    })
    if (!committed) {
      return { status: 'rejected', message: 'The project could not be attached to the native tab group.' }
    }

    try {
      this.bindings.attach(input.tabId, {
        ...input.workspace,
        rootPath,
        label,
        workspaceId,
      })
    } catch (error) {
      return {
        status: 'completed',
        value: {
          acceptedLayoutRevision: committed.nativeResult.acceptedLayoutRevision,
          acceptedRevision: committed.nativeResult.acceptedRevision,
          groupId: committed.groupId,
          tabId: input.tabId,
        },
        warning: `The native project group was committed, but Radius metadata could not be updated: ${projectCommandErrorMessage(error)}`,
      }
    }

    return {
      status: 'completed',
      value: {
        acceptedLayoutRevision: committed.nativeResult.acceptedLayoutRevision,
        acceptedRevision: committed.nativeResult.acceptedRevision,
        groupId: committed.groupId,
        tabId: input.tabId,
      },
    }
  }
}
