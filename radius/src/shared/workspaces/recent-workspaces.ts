import type {
  BrowserShellWorktreeOrigin,
  BrowserShellWorktreeSetupStatus,
  BrowserShellWorktreeStatus,
  BrowserShellWorkspaceKind,
} from '@shared/worktrees/contracts'

export const RECENT_WORKSPACES_LIST_CHANNEL = 'browser-shell:recent-workspaces:list'
export const RECENT_WORKSPACES_RECORD_CHANNEL = 'browser-shell:recent-workspaces:record'
export const RECENT_WORKSPACES_REMOVE_CHANNEL = 'browser-shell:recent-workspaces:remove'
export const RECENT_WORKSPACES_RESTORE_CHANNEL = 'browser-shell:recent-workspaces:restore'
export const RECENT_WORKSPACES_DELETE_ARCHIVED_CHANNEL = 'browser-shell:recent-workspaces:delete-archived'
export const RECENT_WORKSPACES_FORGET_CHANNEL = 'browser-shell:recent-workspaces:forget'
export const RECENT_WORKSPACES_CLEAR_CHANNEL = 'browser-shell:recent-workspaces:clear'
export const RECENT_WORKSPACES_CHANGED_EVENT = 'browser-shell:recent-workspaces:changed'

export interface BrowserShellRecentWorkspaceRecord {
  path: string
  name: string
  lastOpened: number
  kind?: BrowserShellWorkspaceKind
  branch?: string | null
  workspaceId?: string
  sourceProjectPath?: string
  setupStatus?: BrowserShellWorktreeSetupStatus
  worktreeStatus?: BrowserShellWorktreeStatus
  worktreeOrigin?: BrowserShellWorktreeOrigin
  /** Derived when listing: the folder is no longer on disk. The entry is kept. */
  missing?: boolean
}

export interface BrowserShellArchivedWorkspaceRecord extends BrowserShellRecentWorkspaceRecord {
  archivedAt: number
}

export interface BrowserShellRecordRecentWorkspaceRequest {
  path: string
  name: string
  lastOpened?: number
  kind?: BrowserShellWorkspaceKind
  branch?: string | null
  workspaceId?: string
  sourceProjectPath?: string
  worktreeOrigin?: BrowserShellWorktreeOrigin
}

export interface BrowserShellRemoveRecentWorkspaceRequest {
  path: string
}

export type BrowserShellRestoreArchivedWorkspaceRequest = BrowserShellRemoveRecentWorkspaceRequest
export type BrowserShellDeleteArchivedWorkspaceRequest = BrowserShellRemoveRecentWorkspaceRequest
export type BrowserShellForgetRecentWorkspaceRequest = BrowserShellRemoveRecentWorkspaceRequest

export type BrowserShellRecentWorkspacesResponse = {
  success: true
  recentWorkspaces: BrowserShellRecentWorkspaceRecord[]
  archivedWorkspaces: BrowserShellArchivedWorkspaceRecord[]
}
