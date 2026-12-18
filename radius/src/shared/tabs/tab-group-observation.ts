import type { BrowserShellWorkspaceKind } from '@shared/worktrees/contracts'

export type TabGroup = {
  id: string
  savedGroupId?: string
  nativeGroupId?: number
  name: string
  /** Session-only presentation; excluded from persisted/native metadata. */
  nameLoading?: boolean
  /** Successful automatic naming revision; presentation only, never persisted. */
  nameGeneration?: number
  tabIds: number[]
  collapsed: boolean
  color?: string
  createdAt: number
  pinned?: boolean
  nativeOrderIndex?: number
  kind?: 'user' | 'project-chat' | 'agent'
  managed?: boolean
  projectId?: string
  workspaceKind?: BrowserShellWorkspaceKind
  emptyGroupOrderIndex?: number
}

export function isProjectFolderTabGroup<
  T extends { kind?: string | null; projectId?: string | null },
>(group: T): group is T & { kind: 'project-chat'; projectId: string } {
  return (
    group.kind === 'project-chat' &&
    typeof group.projectId === 'string' &&
    group.projectId.length > 0
  )
}

export function tabGroupFromNativeShellPresentation(group: {
  id: string
  name: string
  tabIds: number[]
  collapsed: boolean
  color?: string
  pinned?: boolean
  managed?: boolean
  kind?: string
  projectId?: string
  workspaceKind?: string
  nativeOrderIndex?: number
  emptyGroupOrderIndex?: number
}): TabGroup {
  return {
    id: group.id,
    name: group.name,
    tabIds: [...group.tabIds],
    collapsed: group.collapsed,
    ...(group.color ? { color: group.color } : {}),
    createdAt: 0,
    ...(group.pinned ? { pinned: true } : {}),
    ...(group.managed ? { managed: true } : {}),
    kind: group.kind === 'project-chat' || group.kind === 'agent' || group.kind === 'user' ? group.kind : undefined,
    ...(group.projectId ? { projectId: group.projectId } : {}),
    ...(group.workspaceKind === 'worktree' || group.workspaceKind === 'project'
      ? { workspaceKind: group.workspaceKind }
      : {}),
    ...(group.nativeOrderIndex !== undefined ? { nativeOrderIndex: group.nativeOrderIndex } : {}),
    ...(group.emptyGroupOrderIndex !== undefined ? { emptyGroupOrderIndex: group.emptyGroupOrderIndex } : {}),
  }
}
