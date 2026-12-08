import type { RadiusAutomationErrorCode } from '@sandbox-technologies/radius-cli/protocol'
import { NEWTAB_URL } from '@shared/internal-pages/urls'
import type { BrowserShellTabExtras } from '@renderer/features/tabs/state/tab-extras-store'
import type { NewtabStartChatResult } from '@shared/internal-pages/newtab-commands'

import { normalizeProjectRootPath, projectIdForRootPath } from '@renderer/features/chat/lib/chat-project-domain'
import { isProjectFolderTabGroup, type TabGroup } from '@renderer/features/tabs/groups/tab-groups'

import type {
  AutomationChatSendRequest,
  AutomationChatSendResult,
  AutomationProjectChatOpenRequest,
} from './tab-automation-adapter'

type ProjectAttachResult = { status: 'completed' | 'rejected' | 'cancelled'; message?: string }

/**
 * The production services a CLI-started chat goes through. They are the same
 * ones the new-tab composer and the sidebar use, so a chat started from the
 * CLI (or from another Mac) is an ordinary Radius chat: same project group,
 * same queue handoff, same journal.
 */
export interface ChatAutomationServices {
  attachProject: (
    browserTabId: number,
    projectPath: string,
    projectLabel: string,
    options: { workspaceKind: 'project' },
  ) => Promise<ProjectAttachResult>
  createMessageId: () => string
  /**
   * Queues a message for a conversation that is open in a tab, and returns that
   * tab. Null when no tab in this window shows the conversation.
   */
  continueConversation: (conversationId: string, prompt: string, clientMessageId: string) => Promise<number | null>
  openTab: (url: string, options: { active: boolean }) => Promise<number | null>
  submitInitialMessage: (options: {
    browserTabId: number
    forceNewConversation: true
    initialMessage: { clientMessageId: string; displayText: string; text: string }
    runtime?: { model: string; provider: string }
    transitionInPlace: true
  }) => Promise<NewtabStartChatResult>
}

function failure(code: RadiusAutomationErrorCode, message: string): Error {
  return Object.assign(new Error(message), { code })
}

function projectLabel(projectPath: string): string {
  const normalized = projectPath.replace(/[\\/]+$/u, '')
  return normalized.split(/[\\/]/u).pop() || projectPath
}

export async function sendAutomationChat(
  request: AutomationChatSendRequest,
  services: ChatAutomationServices,
): Promise<AutomationChatSendResult> {
  if (request.conversationId) {
    const tabId = await services.continueConversation(
      request.conversationId,
      request.prompt,
      services.createMessageId(),
    )
    if (tabId === null) {
      throw failure('CHAT_NOT_FOUND', `Conversation ${request.conversationId} is not open in a tab of this window`)
    }
    return { conversationId: request.conversationId, projectPath: request.projectPath ?? null, tabId }
  }

  const projectPath = request.projectPath?.replace(/[\\/]+$/u, '')
  if (!projectPath) throw failure('INVALID_REQUEST', 'A new chat needs a project path')

  // In the background: starting work on this Mac must not take over its screen.
  const tabId = await services.openTab(NEWTAB_URL, { active: false })
  if (tabId === null) throw failure('COMMAND_CONFLICT', 'A tab for the chat could not be created')

  const attachment = await services.attachProject(tabId, projectPath, projectLabel(projectPath), {
    workspaceKind: 'project',
  })
  if (attachment.status !== 'completed') {
    throw failure('COMMAND_CONFLICT', attachment.message ?? `The project at ${projectPath} could not be attached`)
  }

  const started = await services.submitInitialMessage({
    browserTabId: tabId,
    forceNewConversation: true,
    initialMessage: {
      clientMessageId: services.createMessageId(),
      displayText: request.prompt,
      text: request.prompt,
    },
    ...(request.runtime ? { runtime: request.runtime } : {}),
    transitionInPlace: true,
  })
  if (!started.ok) throw failure('COMMAND_CONFLICT', started.error)
  return { conversationId: started.chatId, projectPath, tabId: started.browserTabId }
}

/**
 * The services `radius tab open radius://chat/ --project-path` goes through:
 * the project attachment `chat send` uses, plus the workspace model's group
 * placement, split and activation, so the chat is created in its project
 * group (or split beside an anchor there) and shown only once attached.
 */
export interface ProjectChatOpenServices {
  activateTab: (tabId: number) => void | Promise<void>
  attachProject: ChatAutomationServices['attachProject']
  groups: () => readonly TabGroup[]
  /** The live native group id of a workspace group, or null when it has none yet. */
  nativeGroupId: (groupId: string) => number | null
  openTab: (url: string, options: {
    active: false
    expectedRevision?: number
    group?: number
    /** The project the tab is born in, so its first frame is already that project's chat. */
    tabExtras?: BrowserShellTabExtras
  }) => Promise<number | null>
  /** The tab extras that carry a project from the first frame. */
  projectTabExtras: (projectPath: string) => BrowserShellTabExtras
  splitWithNewTab: (anchorTabId: number, url: string, options: {
    activeTab: 'anchor' | 'created'
    direction?: AutomationProjectChatOpenRequest['direction']
    expectedRevision: number
    metadata: unknown
    size?: number
  }) => number | null | Promise<number | null>
  /** Tab metadata that carries the project and its group from the first frame. */
  tabMetadata: (projectPath: string, groupId: string) => unknown
}

/** Opens a new chat tab in a project's group; null when the tab could not be created. */
export async function openAutomationProjectChat(
  request: AutomationProjectChatOpenRequest,
  services: ProjectChatOpenServices,
): Promise<number | null> {
  const projectPath = normalizeProjectRootPath(request.projectPath)
  if (!projectPath) throw failure('INVALID_REQUEST', 'A project chat needs a project path')
  const projectId = projectIdForRootPath(projectPath)
  const groups = services.groups()
  const inProject = (group: TabGroup | null | undefined): boolean => (
    group != null && isProjectFolderTabGroup(group) && group.projectId === projectId
  )

  const requestedGroup = request.requestedGroupId
    ? groups.find((group) => group.id === request.requestedGroupId) ?? null
    : null
  if (request.requestedGroupId && !requestedGroup) {
    throw failure('GROUP_NOT_FOUND', `Group ${request.requestedGroupId} was not found`)
  }
  if (requestedGroup && !inProject(requestedGroup)) {
    throw failure('INVALID_REQUEST', 'A project-aware chat can only be opened in the matching project group.')
  }

  let tabId: number | null
  const anchorTabId = request.anchorTabId
  if (anchorTabId !== undefined) {
    if (request.expectedRevision === undefined) throw failure('INVALID_SPLIT', 'Project split creation requires a native revision')
    const anchorGroup = groups.find((group) => group.tabIds.includes(anchorTabId)) ?? null
    if (!anchorGroup || !inProject(anchorGroup) || (requestedGroup && requestedGroup.id !== anchorGroup.id)) {
      throw failure('INVALID_SPLIT', 'A project-aware chat split requires an anchor in the matching project group.')
    }
    tabId = await services.splitWithNewTab(anchorTabId, NEWTAB_URL, {
      activeTab: request.active && !request.keepAnchorActive ? 'created' : 'anchor',
      expectedRevision: request.expectedRevision,
      // The pane can be shown as it is created, so it must already carry its
      // project rather than start as a scratch chat until attached.
      metadata: services.tabMetadata(projectPath, anchorGroup.id),
      ...(request.direction ? { direction: request.direction } : {}),
      ...(request.size !== undefined ? { size: request.size } : {}),
    })
  } else {
    // Born in the project's existing group when it has one, so it never shows
    // up loose in the sidebar; otherwise attaching creates the group.
    const targetGroup = requestedGroup ?? groups.find((group) => inProject(group)) ?? null
    const group = targetGroup ? services.nativeGroupId(targetGroup.id) : null
    tabId = await services.openTab(NEWTAB_URL, {
      active: false,
      expectedRevision: request.expectedRevision,
      ...(group !== null ? { group } : {}),
      // Born in its project, like the split above. A tab created as a plain
      // chat and attached afterwards paints the shared default model first
      // and switches to the project's own when the attachment lands.
      tabExtras: services.projectTabExtras(projectPath),
    })
  }
  if (tabId === null) return null

  const attachment = await services.attachProject(tabId, projectPath, projectLabel(projectPath), {
    workspaceKind: 'project',
  })
  if (attachment.status !== 'completed') {
    throw failure('COMMAND_CONFLICT', attachment.message ?? `The project at ${projectPath} could not be attached`)
  }
  // Activate only once the tab is in its project group, so it never shows as a scratch chat.
  if (anchorTabId === undefined && request.active) await services.activateTab(tabId)
  return tabId
}

/** Binds the window's own services. Imported lazily so automation stays cheap to load. */
export async function windowChatAutomationServices(
  openTab: ChatAutomationServices['openTab'],
): Promise<ChatAutomationServices> {
  const [
    { rendererChatTabRoutingService },
    { rendererProjectCommandService },
    { rendererChatConversationService },
    { rendererChatContextService },
    { enqueuePageChatMessage },
    { rendererNativeBrowserShellTabsBridgeStore },
    { codexBridgeRuntimeModelId },
  ] = await Promise.all([
    import('@renderer/features/tabs/runtime/renderer-chat-tab-routing-service'),
    import('@renderer/features/tabs/runtime/renderer-project-command-service'),
    import('@renderer/features/chat/host/renderer-chat-conversation-service'),
    import('@renderer/features/chat/host/renderer-chat-context-service'),
    import('@renderer/features/chat/host/browser-shell-queued-messages-store'),
    import('@renderer/features/native-shell/native-browser-shell-tabs-bridge'),
    import('@shared/codex/codex-bridge-runtime'),
  ])
  return {
    attachProject: (browserTabId, projectPath, label, options) => (
      rendererProjectCommandService.attachProjectToBrowserTabAndGroup(browserTabId, projectPath, label, options)
    ),
    continueConversation: async (conversationId, prompt, clientMessageId) => {
      // The message goes through the same queue the composer uses, so it
      // starts a turn when the conversation is idle and waits its turn when not.
      const tabs = rendererNativeBrowserShellTabsBridgeStore.getSnapshot()?.source.getSnapshot()?.tabs ?? []
      for (const tab of tabs) {
        const identity = rendererChatConversationService.getSelectedConversationForTab({ browserTabId: tab.tabId })
        if (identity?.conversation.id !== conversationId) continue
        const context = rendererChatContextService.resolveChatContext(identity)
        if (!context) continue
        enqueuePageChatMessage(context, { clientMessageId, displayText: prompt, text: prompt })
        return tab.tabId
      }
      return null
    },
    createMessageId: () => crypto.randomUUID(),
    openTab,
    submitInitialMessage: ({ runtime, ...options }) => rendererChatTabRoutingService.submitInitialMessage({
      ...options,
      // Runtime selections use provider-qualified model ids; a bare Codex model
      // id would otherwise fall back to the catalog default.
      ...(runtime ? {
        runtime: runtime.provider === 'codex-bridge'
          ? { ...runtime, model: codexBridgeRuntimeModelId(runtime.model) }
          : runtime,
      } : {}),
    }),
  }
}
