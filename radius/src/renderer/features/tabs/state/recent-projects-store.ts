/**
 * UI cache for active and archived agent workspaces. Main owns the durable
 * state in `~/.radius/state/recent-workspaces.json`; localStorage is read only as
 * a one-time migration source for older builds.
 */

import { createExternalStore } from '@renderer/shared/state/create-external-store'
import type {
  BrowserShellWorktreeOrigin,
  BrowserShellWorktreeSetupStatus,
  BrowserShellWorktreeStatus,
  BrowserShellWorkspaceKind,
} from '@shared/worktrees/contracts'
import type {
  BrowserShellArchivedWorkspaceRecord,
  BrowserShellRecentWorkspaceRecord,
  BrowserShellRecentWorkspacesResponse,
} from '@shared/workspaces/recent-workspaces'

export type RecentProject = BrowserShellRecentWorkspaceRecord
export type ArchivedProject = BrowserShellArchivedWorkspaceRecord

type ProjectsSnapshot = {
  recentProjects: readonly RecentProject[]
  archivedProjects: readonly ArchivedProject[]
}

const LEGACY_STORAGE_KEY = 'browser-shell.recent-projects.v1'
const MAX_RECENT_PROJECTS = 8
let hasHydratedDurableState = false

function canUseLegacyStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
}

function canUseRecentWorkspacesApi(): boolean {
  return typeof window !== 'undefined' && Boolean(window.browserShell?.recentWorkspaces)
}

function normalizeRecentProjects(entries: readonly RecentProject[]): readonly RecentProject[] {
  return entries
    .filter(
      (entry): entry is RecentProject =>
        !!entry &&
        typeof entry.path === 'string' &&
        typeof entry.name === 'string' &&
        typeof entry.lastOpened === 'number',
    )
    .map((entry) => ({
      path: entry.path,
      name: entry.name,
      lastOpened: entry.lastOpened,
      ...((entry.kind === 'worktree' || entry.kind === 'project') ? { kind: entry.kind } : {}),
      ...(entry.branch === null
        ? { branch: null }
        : typeof entry.branch === 'string' && entry.branch.trim()
          ? { branch: entry.branch.trim() }
          : {}),
      ...(typeof entry.workspaceId === 'string' ? { workspaceId: entry.workspaceId } : {}),
      ...(typeof entry.sourceProjectPath === 'string' ? { sourceProjectPath: entry.sourceProjectPath } : {}),
      ...((entry.setupStatus === 'not-configured' ||
        entry.setupStatus === 'pending' ||
        entry.setupStatus === 'running' ||
        entry.setupStatus === 'succeeded' ||
        entry.setupStatus === 'failed' ||
        entry.setupStatus === 'interrupted')
        ? { setupStatus: entry.setupStatus }
        : {}),
      ...((entry.worktreeStatus === 'ready' ||
        entry.worktreeStatus === 'creating' ||
        entry.worktreeStatus === 'failed' ||
        entry.worktreeStatus === 'deleting')
        ? { worktreeStatus: entry.worktreeStatus }
        : {}),
      ...((entry.worktreeOrigin === 'user' || entry.worktreeOrigin === 'session')
        ? { worktreeOrigin: entry.worktreeOrigin }
        : {}),
    }))
    .sort((a, b) => b.lastOpened - a.lastOpened)
    .slice(0, MAX_RECENT_PROJECTS)
}

function normalizeArchivedProjects(entries: readonly ArchivedProject[]): readonly ArchivedProject[] {
  return entries
    .filter((entry): entry is ArchivedProject =>
      !!entry && typeof entry.archivedAt === 'number')
    .flatMap((entry) => {
      const recent = normalizeRecentProjects([entry])[0]
      return recent ? [{ ...recent, archivedAt: entry.archivedAt }] : []
    })
    .sort((a, b) => b.archivedAt - a.archivedAt)
}

function readLegacyPersisted(): readonly RecentProject[] {
  if (!canUseLegacyStorage()) return []
  try {
    const raw = window.localStorage.getItem(LEGACY_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return normalizeRecentProjects(parsed as RecentProject[])
  } catch {
    return []
  }
}

function clearLegacyPersisted(): void {
  if (!canUseLegacyStorage()) return
  try {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY)
  } catch {
    // Legacy cleanup is best-effort.
  }
}

function deriveNameFromPath(path: string): string {
  const normalized = path.replace(/[\\/]+$/, '')
  return normalized.split(/[\\/]/).pop() || path
}

function applyDurableSnapshot(response: BrowserShellRecentWorkspacesResponse): void {
  base.setState({
    recentProjects: normalizeRecentProjects(response.recentWorkspaces),
    archivedProjects: normalizeArchivedProjects(response.archivedWorkspaces),
  })
}

function reconcileDurableSnapshot(): void {
  if (!canUseRecentWorkspacesApi()) return
  void window.browserShell.recentWorkspaces.list().then((response) => {
    if (response.success) applyDurableSnapshot(response)
  }).catch(() => {
    // Keep the optimistic snapshot until IPC is available again.
  })
}

async function migrateLegacyProjects(
  legacyProjects: readonly RecentProject[],
  currentProjects: readonly RecentProject[],
): Promise<void> {
  if (!canUseRecentWorkspacesApi()) return
  const existingPaths = new Set(currentProjects.map((entry) => entry.path))
  const missing = legacyProjects.filter((entry) => !existingPaths.has(entry.path))
  if (missing.length === 0) {
    clearLegacyPersisted()
    return
  }

  for (const entry of [...missing].reverse()) {
    await window.browserShell.recentWorkspaces.record({
      path: entry.path,
      name: entry.name,
      lastOpened: entry.lastOpened,
      ...(entry.kind ? { kind: entry.kind } : {}),
      ...(entry.branch !== undefined ? { branch: entry.branch } : {}),
      ...(entry.workspaceId ? { workspaceId: entry.workspaceId } : {}),
      ...(entry.sourceProjectPath ? { sourceProjectPath: entry.sourceProjectPath } : {}),
      ...(entry.worktreeOrigin ? { worktreeOrigin: entry.worktreeOrigin } : {}),
    })
  }
  clearLegacyPersisted()
}

function activateDurableRecentProjects(): () => void {
  if (!canUseRecentWorkspacesApi()) return () => {}
  let cancelled = false
  const unsubscribe = window.browserShell.recentWorkspaces.onChanged((response) => {
    if (!cancelled && response.success) applyDurableSnapshot(response)
  })

  void (async () => {
    const legacyProjects = hasHydratedDurableState ? [] : readLegacyPersisted()
    const response = await window.browserShell.recentWorkspaces.list()
    if (cancelled || !response.success) return
    hasHydratedDurableState = true
    applyDurableSnapshot(response)
    await migrateLegacyProjects(legacyProjects, response.recentWorkspaces)
    if (cancelled) return
    const migrated = await window.browserShell.recentWorkspaces.list()
    if (!cancelled && migrated.success) applyDurableSnapshot(migrated)
  })().catch(() => {
    // Keep the best-known in-memory snapshot if IPC is unavailable.
  })

  return () => {
    cancelled = true
    unsubscribe()
  }
}

const base = createExternalStore<ProjectsSnapshot>({
  initial: () => ({
    recentProjects: readLegacyPersisted(),
    archivedProjects: [],
  }),
  onActivate: activateDurableRecentProjects,
})

function getRecentProjects(): readonly RecentProject[] {
  return base.getSnapshot().recentProjects
}

function getArchivedProjects(): readonly ArchivedProject[] {
  return base.getSnapshot().archivedProjects
}

export const recentProjectsStore = {
  getSnapshot: getRecentProjects,
  subscribe: base.subscribe,

  recordProjectOpen(
    path: string,
    name: string,
    options: {
      kind?: BrowserShellWorkspaceKind
      branch?: string | null
      workspaceId?: string
      sourceProjectPath?: string
      setupStatus?: BrowserShellWorktreeSetupStatus
      worktreeStatus?: BrowserShellWorktreeStatus
      worktreeOrigin?: BrowserShellWorktreeOrigin
    } = {},
  ): readonly RecentProject[] {
    if (!path) return getRecentProjects()
    const trimmedName = name.trim() || deriveNameFromPath(path)
    const lastOpened = Date.now()
    base.setState((previous) => {
      const previousProject = previous.recentProjects.find((entry) => entry.path === path)
      const next: RecentProject = {
        ...previousProject,
        path,
        name: trimmedName,
        lastOpened,
        ...options,
      }
      return {
        recentProjects: [
          next,
          ...previous.recentProjects.filter((entry) => entry.path !== path),
        ].slice(0, MAX_RECENT_PROJECTS),
        archivedProjects: previous.archivedProjects.filter((entry) => entry.path !== path),
      }
    })
    if (canUseRecentWorkspacesApi()) {
      void window.browserShell.recentWorkspaces.record({
        path,
        name: trimmedName,
        lastOpened,
        ...options,
      }).then((response) => {
        if (response.success) applyDurableSnapshot(response)
      }).catch(reconcileDurableSnapshot)
    }
    return getRecentProjects()
  },

  remove(path: string): readonly RecentProject[] {
    base.setState((previous) => {
      const project = previous.recentProjects.find((entry) => entry.path === path)
      if (!project) return previous
      return {
        recentProjects: previous.recentProjects.filter((entry) => entry.path !== path),
        archivedProjects: [
          { ...project, archivedAt: Date.now() },
          ...previous.archivedProjects.filter((entry) => entry.path !== path),
        ],
      }
    })
    if (canUseRecentWorkspacesApi()) {
      void window.browserShell.recentWorkspaces.remove({ path }).then((response) => {
        if (response.success) applyDurableSnapshot(response)
      }).catch(reconcileDurableSnapshot)
    }
    return getRecentProjects()
  },

  forget(path: string): readonly RecentProject[] {
    base.setState((previous) => ({
      recentProjects: previous.recentProjects.filter((entry) => entry.path !== path),
      archivedProjects: previous.archivedProjects.filter((entry) => entry.path !== path),
    }))
    if (canUseRecentWorkspacesApi()) {
      void window.browserShell.recentWorkspaces.forget({ path }).then((response) => {
        if (response.success) applyDurableSnapshot(response)
      }).catch(reconcileDurableSnapshot)
    }
    return getRecentProjects()
  },

  clear(): void {
    base.setState((previous) => ({ ...previous, recentProjects: [] }))
    if (canUseRecentWorkspacesApi()) {
      void window.browserShell.recentWorkspaces.clear().then((response) => {
        if (response.success) applyDurableSnapshot(response)
      }).catch(reconcileDurableSnapshot)
    }
  },
}

export const archivedProjectsStore = {
  getSnapshot: getArchivedProjects,
  subscribe: base.subscribe,

  restore(path: string): readonly ArchivedProject[] {
    base.setState((previous) => {
      const project = previous.archivedProjects.find((entry) => entry.path === path)
      if (!project) return previous
      const { archivedAt: _archivedAt, ...recent } = project
      return {
        recentProjects: [
          { ...recent, lastOpened: Date.now() },
          ...previous.recentProjects.filter((entry) => entry.path !== path),
        ].slice(0, MAX_RECENT_PROJECTS),
        archivedProjects: previous.archivedProjects.filter((entry) => entry.path !== path),
      }
    })
    if (canUseRecentWorkspacesApi()) {
      void window.browserShell.recentWorkspaces.restore({ path }).then((response) => {
        if (response.success) applyDurableSnapshot(response)
      }).catch(reconcileDurableSnapshot)
    }
    return getArchivedProjects()
  },

  deleteArchived(path: string): readonly ArchivedProject[] {
    base.setState((previous) => ({
      ...previous,
      archivedProjects: previous.archivedProjects.filter((entry) => entry.path !== path),
    }))
    if (canUseRecentWorkspacesApi()) {
      void window.browserShell.recentWorkspaces.deleteArchived({ path }).then((response) => {
        if (response.success) applyDurableSnapshot(response)
      }).catch(reconcileDurableSnapshot)
    }
    return getArchivedProjects()
  },
}

/**
 * Prompts for keep/trash disposition when closing a Radius-created project
 * folder under `~/Documents/Radius` and removes trashed entries from recent
 * projects. Returns `false` if the user cancelled closing.
 */
export async function confirmProjectClose(
  rootPath: string | null | undefined,
  label?: string | null,
): Promise<boolean> {
  if (!rootPath || typeof window === 'undefined' || !window.browserShell?.closeProject) {
    return true
  }
  const outcome = await window.browserShell.closeProject({
    rootPath,
    ...(label ? { label } : {}),
  })
  if (outcome.decision === 'cancelled') return false
  if (outcome.decision === 'trash') recentProjectsStore.forget(rootPath)
  return true
}
