import type { ProjectRecord } from '@shared/workspaces/project-record'
import type { BrowserShellTabExtras } from '@shared/tabs/tab-extras'
import { normalizeProjectRootPath } from '@shared/workspaces/project-record'
import { isNewtabUrl, NEWTAB_URL } from '@shared/internal-pages/urls'
import { isChatPageUrl } from '@shared/chat/chat-url'
import type { BrowserShellRecentWorkspaceRecord } from '@shared/workspaces/recent-workspaces'
import type {
  BrowserShellWorkspaceRecord,
  BrowserShellWorktreeStatus,
} from '@shared/worktrees/contracts'

export type WorkspaceTabDescriptor = {
  id?: string
  rootPath: string
  label: string
  kind?: ProjectRecord['kind']
  workspaceId?: string
  sourceProjectPath?: string
  worktree?: {
    status: BrowserShellWorktreeStatus
  }
  worktreeStatus?: BrowserShellWorktreeStatus
}

/** Cross the session boundary with identity, not a durable storage record or
 * caller-supplied lifecycle status. Main resolves the current registry entry. */
export function workspaceRecordToTabDescriptor(workspace: BrowserShellWorkspaceRecord): WorkspaceTabDescriptor {
  return {
    rootPath: workspace.rootPath, label: workspace.label, kind: workspace.kind,
    ...(workspace.kind === 'worktree' ? { id: workspace.id, sourceProjectPath: workspace.sourceProjectPath } : {}),
  }
}

export function worktreeStatusForTabDescriptor(
  workspace: WorkspaceTabDescriptor,
): BrowserShellWorktreeStatus | undefined {
  return workspace.worktreeStatus ?? workspace.worktree?.status
}

export function resolveSurfaceWorktreeStatus(
  attachmentStatus: BrowserShellWorktreeStatus | null | undefined,
  durableStatus: BrowserShellWorktreeStatus | null | undefined,
  retrying = false,
): BrowserShellWorktreeStatus | null {
  // During retry preflight the attachment still identifies the failed checkout.
  // Its durable status must not settle the new, live attempt.
  if (retrying && attachmentStatus === 'creating') return 'creating'
  if (attachmentStatus === 'creating' && durableStatus && durableStatus !== 'creating') {
    return durableStatus
  }
  return attachmentStatus ?? durableStatus ?? null
}

export function workspaceIdForTabDescriptor(workspace: WorkspaceTabDescriptor): string | undefined {
  return workspace.workspaceId ?? workspace.id
}

export function workspaceLabelForTabDescriptor(workspace: WorkspaceTabDescriptor): string {
  const explicit = workspace.label.trim()
  if (explicit) return explicit
  const normalized = workspace.rootPath.replace(/[\\/]+$/, '')
  return normalized.split(/[\\/]/).pop() || workspace.rootPath
}

export function workspaceTabExtras(workspace: WorkspaceTabDescriptor): BrowserShellTabExtras {
  const rootPath = normalizeProjectRootPath(workspace.rootPath)
  return {
    projectPath: rootPath,
    projectLabel: workspaceLabelForTabDescriptor({ ...workspace, rootPath }),
    persistenceRootPath: rootPath,
    workspaceKind: workspace.kind,
    workspaceId: workspaceIdForTabDescriptor(workspace),
    sourceProjectPath: workspace.sourceProjectPath,
    worktreeStatus: worktreeStatusForTabDescriptor(workspace),
    worktreeError: undefined,
    worktreeRetrying: undefined,
  }
}

export function workspaceGroupLabelForStatus(
  label: string,
  status: BrowserShellWorktreeStatus | null | undefined,
): string {
  if (status === 'failed') return `${label} · Failed`
  return label
}

export function buildAttachedWorkspaceNewtabUrl(workspace: WorkspaceTabDescriptor): string {
  return withWorkspaceTabPresentation(NEWTAB_URL, workspaceTabExtras(workspace))
}

/** Seed only first-paint presentation, never filesystem authority. Keep the
 * conversation/page-context route intact and leave external newtab overrides alone. */
export function withWorkspaceTabPresentation(rawUrl: string, extras?: BrowserShellTabExtras | null): string {
  if (!extras?.projectPath || (!isNewtabUrl(rawUrl) && !isChatPageUrl(rawUrl))) return rawUrl
  const url = new URL(rawUrl)
  url.searchParams.set('projectAttached', '1')
  url.searchParams.set('projectLabel', workspaceLabelForTabDescriptor({
    rootPath: extras.projectPath, label: extras.projectLabel ?? '',
  }))
  if (extras.worktreeStatus) url.searchParams.set('worktreeStatus', extras.worktreeStatus)
  else url.searchParams.delete('worktreeStatus')
  return url.toString()
}

export function projectToWorkspaceTabDescriptor(project: ProjectRecord): WorkspaceTabDescriptor {
  return {
    rootPath: project.rootPath,
    label: project.label,
    kind: project.kind,
    workspaceId: project.workspaceId,
    sourceProjectPath: project.sourceProjectPath,
  }
}

export function workspaceTabDescriptorForProjectPath(
  projectPath: string,
  options: {
    recentWorkspaces?: readonly BrowserShellRecentWorkspaceRecord[]
    worktrees?: readonly BrowserShellWorkspaceRecord[]
  } = {},
): WorkspaceTabDescriptor {
  const normalizedPath = normalizeProjectRootPath(projectPath)
  const matchesPath = (candidate: string | null | undefined) =>
    Boolean(candidate && normalizeProjectRootPath(candidate) === normalizedPath)
  const worktree = options.worktrees?.find((candidate) =>
    matchesPath(candidate.rootPath) || matchesPath(candidate.worktree?.path)
  )
  if (worktree) {
    return {
      id: worktree.id,
      rootPath: normalizeProjectRootPath(worktree.rootPath),
      label: worktree.label,
      kind: 'worktree',
      workspaceId: worktree.id,
      sourceProjectPath: worktree.sourceProjectPath,
      ...(worktree.worktree?.status ? { worktreeStatus: worktree.worktree.status } : {}),
    }
  }

  const recent = options.recentWorkspaces?.find((candidate) => matchesPath(candidate.path))
  if (recent) {
    return {
      rootPath: normalizedPath,
      label: recent.name,
      kind: recent.kind ?? 'project',
      workspaceId: recent.workspaceId,
      sourceProjectPath: recent.sourceProjectPath,
      ...(recent.worktreeStatus ? { worktreeStatus: recent.worktreeStatus } : {}),
    }
  }

  return {
    rootPath: normalizedPath,
    label: workspaceLabelForTabDescriptor({ rootPath: normalizedPath, label: '' }),
    kind: 'project',
  }
}
