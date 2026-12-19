import type {
  BrowserShellPickFilesResponse,
  BrowserShellPickProjectDirectoryResponse,
} from '@shared/chat/contracts'
import { isMainOwnedWindow } from '@renderer/browser-runtime/window-session'
import type {
  ProjectGitStatusRequest,
  ProjectGitStatusResponse,
} from '@shared/project-git/contracts'
import type { BrowserShellWorkspaceKind } from '@shared/worktrees/contracts'
import { rendererChatConversationService } from '@renderer/features/chat/host/renderer-chat-conversation-service'
import { isProjectFolderTabGroup } from '@renderer/features/tabs/groups/tab-groups'
import {
  applyFileAttachmentToNewtabPage,
  postProjectBranchesToNewtabPage,
  type NewtabHostWebContents,
} from '@renderer/features/tabs/internal-pages/newtab-host-bridge'
import {
  subscribeToNewtabAttachFiles,
  subscribeToNewtabAttachProject,
  subscribeToNewtabRemoveProject,
  subscribeToNewtabSelectRecentProject,
  type NewtabAttachFilesRequest,
  type NewtabAttachProjectRequest,
  type NewtabRemoveProjectRequest,
  type NewtabSelectRecentProjectRequest,
} from '@renderer/features/tabs/internal-pages/newtab-events'
import { cacheProjectGitSurfaceStatus } from '@renderer/features/tabs/internal-pages/project-git-surface-state'
import { recentProjectsStore } from '@renderer/features/tabs/state/recent-projects-store'
import { toAttachProjectWorkspaceOptions } from '@renderer/features/workspaces/lib/workspace-metadata'
import type { NativeBrowserShellTabsSource } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import {
  rendererProjectCommandService,
  type RendererProjectCommandPort,
} from './renderer-project-command-service'

interface RendererNewtabAttachmentEvents {
  available: () => boolean
  subscribeAttachFiles: (handler: (request: NewtabAttachFilesRequest) => void) => () => void
  subscribeAttachProject: (handler: (request: NewtabAttachProjectRequest) => void) => () => void
  subscribeRemoveProject: (handler: (request: NewtabRemoveProjectRequest) => void) => () => void
  subscribeSelectRecentProject: (
    handler: (request: NewtabSelectRecentProjectRequest) => void,
  ) => () => void
}

export interface RendererNewtabAttachmentHost {
  pickFiles: () => Promise<BrowserShellPickFilesResponse>
  pickProjectDirectory: () => Promise<BrowserShellPickProjectDirectoryResponse>
  projectGitStatus: (request: ProjectGitStatusRequest) => Promise<ProjectGitStatusResponse>
}

export interface RendererNewtabAttachmentConversationService {
  detachProjectFromBrowserTab: (browserTabId: number) => void
}

function getProjectLabel(projectPath: string): string {
  const normalized = projectPath.replace(/[\\/]+$/, '')
  return normalized.split(/[\\/]/).pop() || projectPath
}

/**
 * Window-lifetime owner of new-tab attachment commands.
 *
 * The internal page remains Chromium-backed, but choosing files/projects and
 * committing project membership no longer depends on a React effect. The
 * current native source is consulted for every event so group membership and
 * WebContents identity stay authoritative.
 */
export class RendererNewtabAttachmentService {
  private owner: object | null = null
  private source: Pick<NativeBrowserShellTabsSource, 'getSnapshot'> | null = null
  private releases: Array<() => void> = []

  constructor(
    private readonly projects: Pick<
      RendererProjectCommandPort,
      'attachProjectToBrowserTabAndGroup'
    >,
    private readonly conversations: RendererNewtabAttachmentConversationService,
    private readonly host: RendererNewtabAttachmentHost,
    private readonly events: RendererNewtabAttachmentEvents,
  ) {}

  bind(owner: object, source: Pick<NativeBrowserShellTabsSource, 'getSnapshot'>): void {
    if (this.owner !== owner) this.stopSubscriptions()
    this.owner = owner
    this.source = source
    if (this.releases.length > 0 || !this.events.available()) return
    this.releases = [
      this.events.subscribeAttachFiles(this.handleAttachFiles),
      this.events.subscribeAttachProject(this.handleAttachProject),
      this.events.subscribeRemoveProject(this.handleRemoveProject),
      this.events.subscribeSelectRecentProject(this.handleSelectRecentProject),
    ]
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.owner = null
    this.source = null
    this.stopSubscriptions()
    return true
  }

  private readonly handleAttachFiles = ({ browserTabId }: NewtabAttachFilesRequest): void => {
    const binding = this.captureBinding()
    if (!binding) return
    void this.host.pickFiles().then(async (result) => {
      if (!this.bindingMatches(binding)) return
      const fileNames = result.success
        ? result.paths.map((filePath) => filePath.split(/[\\/]/).pop() || filePath)
        : []
      const webContents = this.resolveWebContents(browserTabId)
      if (!webContents) return
      const attachments = result.success
        ? result.attachments ?? result.imageAttachments ?? []
        : []
      await applyFileAttachmentToNewtabPage(webContents, {
        fileNames,
        imageAttachments: attachments,
      })
    }).catch((error) => {
      console.error('[newtab-attachments] failed to attach files', error)
    })
  }

  private readonly handleAttachProject = ({ browserTabId }: NewtabAttachProjectRequest): void => {
    const binding = this.captureBinding()
    if (!binding) return
    void this.host.pickProjectDirectory().then(async (result) => {
      if (!this.bindingMatches(binding) || !result.success || !result.path) return
      const projectLabel = getProjectLabel(result.path)
      void this.projects.attachProjectToBrowserTabAndGroup(
        browserTabId,
        result.path,
        projectLabel,
      )
      const webContents = this.resolveWebContents(browserTabId)
      if (!webContents) return
      const branchStatus = await this.host.projectGitStatus({ projectPath: result.path })
      if (!this.bindingMatches(binding)) return
      cacheProjectGitSurfaceStatus(branchStatus)
      postProjectBranchesToNewtabPage(webContents, branchStatus)
    }).catch((error) => {
      console.error('[newtab-attachments] failed to attach project', error)
    })
  }

  private readonly handleRemoveProject = ({ browserTabId }: NewtabRemoveProjectRequest): void => {
    const snapshot = this.source?.getSnapshot()
    if (!snapshot) return
    if (isMainOwnedWindow()) {
      this.conversations.detachProjectFromBrowserTab(browserTabId)
      return
    }
    const projectGroup = snapshot.tabGroups.find((group) => (
      isProjectFolderTabGroup(group) && group.tabIds.includes(browserTabId)
    )) ?? null
    this.conversations.detachProjectFromBrowserTab(browserTabId)
    if (projectGroup) snapshot.ungroupTab(browserTabId)
  }

  private readonly handleSelectRecentProject = ({
    browserTabId,
    kind,
    label,
    path,
    sourceProjectPath,
    workspaceId,
  }: NewtabSelectRecentProjectRequest): void => {
    const options: {
      workspaceKind?: BrowserShellWorkspaceKind
      workspaceId?: string
      sourceProjectPath?: string
    } = toAttachProjectWorkspaceOptions({ kind, sourceProjectPath, workspaceId })
    void this.projects.attachProjectToBrowserTabAndGroup(
      browserTabId,
      path,
      label,
      options,
    ).catch(() => {
      // The folder vanished after the list was read: re-read it so the entry
      // shows as missing instead of the attach failing with nobody listening.
      recentProjectsStore.refresh()
    })
  }

  private captureBinding(): {
    owner: object
    source: Pick<NativeBrowserShellTabsSource, 'getSnapshot'>
  } | null {
    return this.owner && this.source
      ? { owner: this.owner, source: this.source }
      : null
  }

  private bindingMatches(binding: {
    owner: object
    source: Pick<NativeBrowserShellTabsSource, 'getSnapshot'>
  }): boolean {
    return this.owner === binding.owner && this.source === binding.source
  }

  private resolveWebContents(browserTabId: number): NewtabHostWebContents | null {
    const webContents = this.source?.getSnapshot().getWebContentsById(browserTabId)
    return (webContents as NewtabHostWebContents | null | undefined) ?? null
  }

  private stopSubscriptions(): void {
    for (const release of this.releases.splice(0)) release()
  }
}

export const rendererNewtabAttachmentService = new RendererNewtabAttachmentService(
  rendererProjectCommandService,
  rendererChatConversationService,
  {
    pickFiles: () => window.browserShell.pickAgentFiles(),
    pickProjectDirectory: () => window.browserShell.pickAgentProjectDirectory(),
    projectGitStatus: (request) => window.browserShell.projectGit.status(request),
  },
  {
    available: () => typeof window !== 'undefined',
    subscribeAttachFiles: subscribeToNewtabAttachFiles,
    subscribeAttachProject: subscribeToNewtabAttachProject,
    subscribeRemoveProject: subscribeToNewtabRemoveProject,
    subscribeSelectRecentProject: subscribeToNewtabSelectRecentProject,
  },
)
