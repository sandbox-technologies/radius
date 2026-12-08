import { buildRadiusCoreTerminalPopoutPageUrl } from '@shared/internal-pages/urls'
import type { NativeBrowserShellTabsSourceSnapshot } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import { rendererChatConversationService } from '@renderer/features/chat/host/renderer-chat-conversation-service'
import { rendererChatShellService } from '@renderer/features/chat/host/renderer-chat-shell-service'
import { rendererProjectTabBindingService } from '@renderer/features/tabs/runtime/project-tab-binding-service'
import { tabGroupProjectContext, type TabProject } from '@renderer/features/tabs/lib/tab-project-context'
import type { BrowserShellTabExtras } from '@renderer/features/tabs/state/tab-extras-store'
import type { ProjectRecord } from '@renderer/features/chat/context/chat-conversations-state'
import { createTerminalRuntimeId } from './terminal-runtime-id'
import { getMainWindowClient, isMainOwnedWindow } from '@renderer/browser-runtime/window-session'
import { buildTabGroupsFromNativeSnapshots } from '@renderer/features/tabs/groups/tab-groups'
import type { BrowserWindowModel } from '@inspector/browser-runtime'

type TerminalSplitTarget = Pick<NativeBrowserShellTabsSourceSnapshot,
  'activeTabId' | 'tabGroups' | 'splitTabWithUrl'> & { tabs: readonly { tabId: number }[] }

interface TerminalSplitProjects {
  readTabExtras: (tabId: number) => BrowserShellTabExtras | undefined
  readProject: (projectId: string) => ProjectRecord | undefined
  attachProject: (tabId: number, project: TabProject) => void
}

const defaultProjects: TerminalSplitProjects = {
  readTabExtras: tabId => rendererChatConversationService.getBrowserTabExtras(tabId),
  readProject: projectId => rendererChatShellService.getSnapshot().projectsById[projectId],
  attachProject: (tabId, project) => rendererProjectTabBindingService.attach(tabId, {
    rootPath: project.projectPath,
    label: project.projectLabel ?? '',
    kind: project.workspaceKind,
    workspaceId: project.workspaceId,
    sourceProjectPath: project.sourceProjectPath,
  }),
}

/** A terminal is a new native split member, never a local terminal dock or
 * a picker placeholder. Capture the active tab before handing off the command. */
export async function openTerminalSplitDown(
  target: TerminalSplitTarget,
  projects: Partial<TerminalSplitProjects> = {},
  uniqueId: () => string = createTerminalRuntimeId,
  nativeModel: BrowserWindowModel | null = isMainOwnedWindow() ? getMainWindowClient().getSnapshot().model : null,
): Promise<number | null> {
  // A native click/close can precede React's next render. Resolve the shortcut
  // and group scope from one current session projection, not the callback's
  // captured tab. Main still validates the explicit anchor and revision.
  if (nativeModel) {
    const tabs = nativeModel.states.map(tab => ({ tabId: tab.id, groupId: tab.groupId ?? -1 }))
    target = { ...target, activeTabId: nativeModel.activeTabId, tabs,
      tabGroups: buildTabGroupsFromNativeSnapshots(tabs, nativeModel.groups.map(group => ({ ...group,
        metadata: JSON.parse(group.metadataJson ?? '{}') as unknown }))) }
  }
  const anchorTabId = target.activeTabId
  if (anchorTabId === null || !target.tabs.some(tab => tab.tabId === anchorTabId)) return null
  const { readTabExtras, readProject, attachProject } = { ...defaultProjects, ...projects }
  const group = target.tabGroups.find(group => group.tabIds.includes(anchorTabId))
  const { groupProjectId, groupProject } = tabGroupProjectContext(group, readTabExtras(anchorTabId), readProject)
  if (groupProjectId && !groupProject) throw new Error('The original group project is no longer available.')
  const terminalId = uniqueId()
  const url = buildRadiusCoreTerminalPopoutPageUrl({
    scopeId: `shortcut:${terminalId}`,
    conversationId: `shortcut:${terminalId}`,
    terminalInstanceId: terminalId,
    projectPath: groupProject?.projectPath,
    projectLabel: groupProject?.projectLabel,
    allowHomeDirectory: !groupProject,
  })
  // The existing native operation activates the created pane and preserves
  // the anchor's split/group membership. Do not create then repair the layout.
  const tabId = await target.splitTabWithUrl(url, 'down', {
    anchorTabId,
    ...(groupProject ? {
      tabExtras: groupProject,
      onTabCreated: (tabId: number) => attachProject(tabId, groupProject),
    } : {}),
  })
  if (tabId === null) throw new Error('The terminal split could not be created.')
  return tabId
}
