import { normalizeProjectRootPath, projectIdForRootPath, projectLabelForRootPath } from '@shared/workspaces/project-record'
export { normalizeProjectRootPath, projectIdForRootPath, projectLabelForRootPath } from '@shared/workspaces/project-record'
import { parseChatPageUrl } from '../../../../shared/chat/chat-url.ts'
import { isNewtabUrl } from '../../../../shared/internal-pages/urls.ts'
export { scratchPersistenceRootForConversation } from '@shared/chat/scratch-persistence-root'

import type {
  BrowserShellChatConversation,
  ChatConversationsState,
  ConversationWorkspace,
  ProjectRecord,
} from '../context/chat-conversations-state'
import type { BrowserShellTabExtras } from '@renderer/features/tabs/state/tab-extras-store'
import type { BrowserShellWorkspaceKind } from '@shared/worktrees/contracts'

export const PROJECT_SCOPE_PREFIX = 'scope:project:'

export type ProjectChatTabGroupInput = {
  name: string
  projectId: string
  tabIds: number[]
  workspaceKind?: BrowserShellWorkspaceKind
}

export type ProjectWorkspaceTabExtras = Pick<
  BrowserShellTabExtras,
  'projectPath' | 'projectLabel' | 'workspaceKind' | 'workspaceId' | 'sourceProjectPath'
>

type ChatTabLike = {
  active?: boolean
  tabId: number
  url: string
}

type ConversationBuckets = Pick<
  ChatConversationsState,
  'conversationHistoryByScopeId' | 'conversationsByScopeId' | 'projectsById'
> & {
  tabExtrasById?: Record<number, BrowserShellTabExtras>
}

type ScratchWorkspaceOptions = {
  cwdPath?: string | null
  persistenceRootPath?: string | null
}

function normalizeOptionalString(value: string | null | undefined): string | undefined {
  const normalized = value?.trim()
  return normalized ? normalized : undefined
}


export function projectPathFromScopeId(scopeId: string | null | undefined): string | null {
  if (!scopeId?.startsWith(PROJECT_SCOPE_PREFIX)) return null
  return normalizeProjectRootPath(scopeId.slice(PROJECT_SCOPE_PREFIX.length))
}

export function createProjectRecord(
  rootPath: string,
  label: string | null | undefined,
  now: number,
  existing?: ProjectRecord,
  options: {
    kind?: BrowserShellWorkspaceKind
    workspaceId?: string
    sourceProjectPath?: string
  } = {},
): ProjectRecord {
  const normalizedRootPath = normalizeProjectRootPath(rootPath)
  const kind = options.kind ?? existing?.kind
  const workspaceId = options.workspaceId ?? existing?.workspaceId
  const sourceProjectPath = options.sourceProjectPath ?? existing?.sourceProjectPath
  return {
    id: projectIdForRootPath(normalizedRootPath),
    rootPath: normalizedRootPath,
    label: label?.trim() || existing?.label || projectLabelForRootPath(normalizedRootPath),
    ...(kind ? { kind } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(sourceProjectPath ? { sourceProjectPath } : {}),
    createdAt: existing?.createdAt ?? now,
    lastUsedAt: Math.max(existing?.lastUsedAt ?? now, now),
  }
}

export function upsertProjectRecord(
  projectsById: Record<string, ProjectRecord>,
  rootPath: string,
  label: string | null | undefined,
  now: number,
): ProjectRecord {
  const projectId = projectIdForRootPath(rootPath)
  return createProjectRecord(rootPath, label, now, projectsById[projectId])
}

export function projectWorkspaceForProject(project: ProjectRecord): Extract<ConversationWorkspace, { kind: 'project' }> {
  return {
    kind: 'project',
    cwdPath: project.rootPath,
    projectId: project.id,
  }
}

export function projectWorkspaceTabExtras(
  project: ProjectRecord | null | undefined,
): ProjectWorkspaceTabExtras {
  return {
    projectPath: project?.rootPath,
    projectLabel: project?.label,
    workspaceKind: project?.kind,
    workspaceId: project?.workspaceId,
    sourceProjectPath: project?.sourceProjectPath,
  }
}

export function scratchWorkspaceForConversation(
  conversationId: string,
  options: ScratchWorkspaceOptions = {},
): Extract<ConversationWorkspace, { kind: 'scratch' }> {
  const cwdPath = normalizeOptionalString(options.cwdPath)
  const persistenceRootPath = normalizeOptionalString(options.persistenceRootPath)
  return {
    kind: 'scratch',
    scratchId: `scratch:${conversationId}`,
    ...(cwdPath ? { cwdPath } : {}),
    ...(persistenceRootPath ? { persistenceRootPath } : {}),
  }
}

export function withProjectWorkspace(
  conversation: BrowserShellChatConversation,
  project: ProjectRecord,
): BrowserShellChatConversation {
  return {
    ...conversation,
    projectId: project.id,
    workspace: projectWorkspaceForProject(project),
  }
}

export function withScratchWorkspace(
  conversation: BrowserShellChatConversation,
  options: ScratchWorkspaceOptions = {},
): BrowserShellChatConversation {
  const { projectId: _projectId, ...rest } = conversation
  const existingScratch = conversation.workspace?.kind === 'scratch'
    ? conversation.workspace
    : null
  return {
    ...rest,
    workspace: scratchWorkspaceForConversation(conversation.id, {
      cwdPath: options.cwdPath ?? existingScratch?.cwdPath,
      persistenceRootPath: options.persistenceRootPath ?? existingScratch?.persistenceRootPath,
    }),
  }
}

export function getProjectForConversation(
  conversation: BrowserShellChatConversation | null | undefined,
  projectsById: Record<string, ProjectRecord>,
): ProjectRecord | null {
  if (!conversation) return null
  if (conversation.projectId && projectsById[conversation.projectId]) {
    return projectsById[conversation.projectId]
  }
  if (conversation.workspace?.kind === 'project') {
    return projectsById[conversation.workspace.projectId] ?? createProjectRecord(
      conversation.workspace.cwdPath,
      null,
      conversation.lastUsedAt || conversation.createdAt || Date.now(),
    )
  }
  return null
}

export function migrateChatProjectsState(
  state: ChatConversationsState,
  now = Date.now(),
): ChatConversationsState {
  const projectsById: Record<string, ProjectRecord> = { ...state.projectsById }

  const migrateBucket = (
    scopeId: string,
    conversations: BrowserShellChatConversation[] | undefined,
  ): BrowserShellChatConversation[] => {
    const scopeProjectPath = projectPathFromScopeId(scopeId)
    return (conversations ?? []).map((conversation) => {
      const existingProject = getProjectForConversation(conversation, projectsById)
      const projectRootPath = scopeProjectPath ?? existingProject?.rootPath
      if (projectRootPath) {
        const project = upsertProjectRecord(
          projectsById,
          projectRootPath,
          existingProject?.label,
          conversation.lastUsedAt || conversation.createdAt || now,
        )
        projectsById[project.id] = project
        return withProjectWorkspace(conversation, project)
      }
      return withScratchWorkspace(conversation)
    })
  }

  const conversationsByScopeId = Object.fromEntries(
    Object.entries(state.conversationsByScopeId).map(([scopeId, conversations]) => [
      scopeId,
      migrateBucket(scopeId, conversations),
    ]),
  )
  const conversationHistoryByScopeId = Object.fromEntries(
    Object.entries(state.conversationHistoryByScopeId).map(([scopeId, conversations]) => [
      scopeId,
      migrateBucket(scopeId, conversations),
    ]),
  )

  return {
    ...state,
    projectsById,
    conversationsByScopeId,
    conversationHistoryByScopeId,
  }
}

function isProjectAttachedNewtabUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || !isNewtabUrl(rawUrl)) return false
  try {
    return new URL(rawUrl).searchParams.get('projectAttached') === '1'
  } catch {
    return false
  }
}

/**
 * Build the input list for `reconcileProjectChatTabGroups`.
 *
 * Concrete chat URLs are grouped from their conversation's project record. A
 * blank newtab can join a project group only after the page URL records an
 * explicit project attachment, so ordinary Ctrl+T tabs stay ungrouped even if
 * stale renderer extras still exist for their numeric tab id.
 */
export function deriveProjectChatTabGroupInputs(
  tabs: readonly ChatTabLike[],
  state: ConversationBuckets,
): ProjectChatTabGroupInput[] {
  const conversationsById = new Map<string, BrowserShellChatConversation>()
  for (const conversations of Object.values(state.conversationsByScopeId)) {
    for (const conversation of conversations) {
      conversationsById.set(conversation.id, { ...conversationsById.get(conversation.id), ...conversation })
    }
  }
  for (const conversations of Object.values(state.conversationHistoryByScopeId)) {
    for (const conversation of conversations) {
      conversationsById.set(conversation.id, { ...conversationsById.get(conversation.id), ...conversation })
    }
  }

  const tabIdsByProjectId = new Map<string, number[]>()
  const workspaceKindByProjectId = new Map<string, BrowserShellWorkspaceKind>()
  const projectLabelByProjectId = new Map<string, string>()

  const addProjectTab = (project: ProjectRecord, tabId: number) => {
    const tabIds = tabIdsByProjectId.get(project.id) ?? []
    tabIds.push(tabId)
    tabIdsByProjectId.set(project.id, tabIds)
    projectLabelByProjectId.set(project.id, project.label)
    if (project.kind) workspaceKindByProjectId.set(project.id, project.kind)
  }

  for (const tab of tabs) {
    const conversationId = parseChatPageUrl(tab.url)
    let project: ProjectRecord | null = null
    if (conversationId) {
      const conversation = conversationsById.get(conversationId)
      project = getProjectForConversation(conversation, state.projectsById)
    } else if (isProjectAttachedNewtabUrl(tab.url)) {
      const extras = state.tabExtrasById?.[tab.tabId]
      if (extras?.projectPath) {
        project = createProjectRecord(
          extras.projectPath,
          extras.projectLabel,
          Date.now(),
          state.projectsById[projectIdForRootPath(extras.projectPath)],
          {
            kind: extras.workspaceKind,
            workspaceId: extras.workspaceId,
            sourceProjectPath: extras.sourceProjectPath,
          },
        )
      }
    }
    if (project) addProjectTab(project, tab.tabId)
  }

  return Array.from(tabIdsByProjectId.entries())
    .map(([
      projectId,
      tabIds,
    ]): ProjectChatTabGroupInput | null => {
      const project = state.projectsById[projectId]
      const fallbackName = projectLabelByProjectId.get(projectId)
      if (!project && !fallbackName) return null
      const workspaceKind = workspaceKindByProjectId.get(projectId)
      return {
        name: project?.label ?? fallbackName ?? 'Project',
        projectId,
        tabIds,
        ...(workspaceKind ? { workspaceKind } : {}),
      }
    })
    .filter((group): group is ProjectChatTabGroupInput => group !== null)
}
