import type { BrowserShellTabExtras } from '@shared/tabs/tab-extras'
import type { WorkspaceTabDescriptor } from '@shared/tabs/workspace-tab-descriptor'
import { openMainWindowGroupTab, openMainWindowTab } from './window-session'

export interface AdapterTabCreationOptions {
  active: boolean
  afterTabId?: number
  groupId?: number
  expectedRevision?: number
  focus?: 'chat-composer' | 'page' | 'preserve'
  tabExtras?: BrowserShellTabExtras
}

/** Translate UI intent only. Main resolves workspace authority and Chromium
 * creates/publishes the tab; no holder adoption or optimistic state follows. */
export async function createMainWindowTab(url: string | undefined, options: AdapterTabCreationOptions,
  ports = { open: openMainWindowTab, group: openMainWindowGroupTab }): Promise<number> {
  const { active, afterTabId, groupId, expectedRevision, focus, tabExtras } = options
  if (groupId !== undefined) {
    if (afterTabId !== undefined || focus !== undefined) throw Error('Grouped creation requires one semantic destination')
    return ports.group(`native-${groupId}`, url, tabExtras, { active, expectedRevision })
  }
  let workspace: WorkspaceTabDescriptor | undefined
  const draft = tabExtras ? { ...tabExtras } : undefined
  if (draft?.projectPath) {
    workspace = { rootPath: draft.projectPath, label: draft.projectLabel ?? '', kind: draft.workspaceKind,
      workspaceId: draft.workspaceId, sourceProjectPath: draft.sourceProjectPath }
    // These are resolved from main's durable registry, not accepted as metadata.
    delete draft.projectPath; delete draft.projectLabel; delete draft.persistenceRootPath
    delete draft.workspaceKind; delete draft.workspaceId; delete draft.sourceProjectPath
    delete draft.worktreeStatus; delete draft.worktreeError; delete draft.worktreeRetrying
  }
  return ports.open(url, { active, afterTabId, expectedRevision, focus, workspace, tabExtras: draft })
}
