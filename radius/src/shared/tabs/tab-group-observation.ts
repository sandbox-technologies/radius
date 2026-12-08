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

export function isProjectFolderTabGroup(group: Pick<
  TabGroup,
  'kind' | 'projectId'
>): group is Pick<TabGroup, 'kind' | 'projectId'> & { kind: 'project-chat'; projectId: string } {
  return (
    group.kind === 'project-chat' &&
    typeof group.projectId === 'string' &&
    group.projectId.length > 0
  )
}
