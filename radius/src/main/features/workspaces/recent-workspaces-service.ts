import {
  existsSync,
  readFileSync,
} from 'node:fs'
import path from 'node:path'

import {
  archiveRadiusWorktreeForHistory,
  deleteRadiusWorktree,
  deleteRadiusWorktreeHistorySnapshot,
  listRadiusWorktrees,
  recoverRadiusWorktreeAfterFailedDeletion,
  restoreRadiusWorktreeFromHistory,
  touchRadiusWorktreeWorkspace,
} from '@main/features/worktrees/worktree-service'
import { writeUtf8Atomic } from '@main/lib/encoding/safe-utf8'
import { radiusBrowserStatePath } from '@main/lib/persistence/radius-browser-state'
import type { BrowserShellWorkspaceRecord } from '@shared/worktrees/contracts'
import {
  RECENT_WORKSPACES_CHANGED_EVENT,
  type BrowserShellArchivedWorkspaceRecord,
  type BrowserShellDeleteArchivedWorkspaceRequest,
  type BrowserShellForgetRecentWorkspaceRequest,
  type BrowserShellRecentWorkspaceRecord,
  type BrowserShellRecentWorkspacesResponse,
  type BrowserShellRecordRecentWorkspaceRequest,
  type BrowserShellRemoveRecentWorkspaceRequest,
  type BrowserShellRestoreArchivedWorkspaceRequest,
} from '@shared/workspaces/recent-workspaces'

const RECENT_WORKSPACES_STATE_FILE = 'recent-workspaces.json'
const RECENT_WORKSPACES_VERSION = 3
const MAX_RECENT_WORKSPACES = 8
let broadcastOverride: ((payload: BrowserShellRecentWorkspacesResponse) => void) | null = null
let stateWriteHookForTests: (() => void) | null = null
let archiveDeletionHookForTests: ((workspaceId: string) => ReturnType<typeof deleteRadiusWorktree>) | null = null

type ArchivedWorkspaceStateRecord = BrowserShellArchivedWorkspaceRecord & {
  archiveSnapshotId?: string
}

type RecentWorkspacesState = {
  version: typeof RECENT_WORKSPACES_VERSION
  recentWorkspaces: BrowserShellRecentWorkspaceRecord[]
  archivedWorkspaces: ArchivedWorkspaceStateRecord[]
}

function recentWorkspacesPath(): string {
  return radiusBrowserStatePath(RECENT_WORKSPACES_STATE_FILE)
}

function recentWorkspacesBackupPath(): string {
  return `${recentWorkspacesPath()}.bak`
}

function deriveNameFromPath(workspacePath: string): string {
  const normalized = workspacePath.replace(/[\\/]+$/, '')
  return normalized.split(/[\\/]/).pop() || workspacePath
}

function normalizeWorkspacePath(candidate: string | null | undefined): string | null {
  const trimmed = candidate?.trim()
  if (!trimmed) return null
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : null
}

function normalizeName(name: string | null | undefined, workspacePath: string): string {
  return name?.trim().replace(/\s+/g, ' ') || deriveNameFromPath(workspacePath)
}

function normalizeTimestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : Date.now()
}

function normalizeRecentWorkspaceRecord(candidate: unknown): BrowserShellRecentWorkspaceRecord | null {
  if (!candidate || typeof candidate !== 'object') return null
  const record = candidate as BrowserShellRecentWorkspaceRecord
  const workspacePath = normalizeWorkspacePath(record.path)
  if (!workspacePath) return null

  return {
    path: workspacePath,
    name: normalizeName(record.name, workspacePath),
    lastOpened: normalizeTimestamp(record.lastOpened),
    ...((record.kind === 'project' || record.kind === 'worktree') ? { kind: record.kind } : {}),
    ...(record.branch === null
      ? { branch: null }
      : typeof record.branch === 'string' && record.branch.trim()
        ? { branch: record.branch.trim() }
        : {}),
    ...(typeof record.workspaceId === 'string' && record.workspaceId.trim()
      ? { workspaceId: record.workspaceId.trim() }
      : {}),
    ...(typeof record.sourceProjectPath === 'string' && record.sourceProjectPath.trim()
      ? { sourceProjectPath: record.sourceProjectPath.trim() }
      : {}),
    ...((record.setupStatus === 'not-configured' ||
      record.setupStatus === 'pending' ||
      record.setupStatus === 'running' ||
      record.setupStatus === 'succeeded' ||
      record.setupStatus === 'failed' ||
      record.setupStatus === 'interrupted')
      ? { setupStatus: record.setupStatus }
      : {}),
    ...((record.worktreeStatus === 'ready' ||
      record.worktreeStatus === 'creating' ||
      record.worktreeStatus === 'failed' ||
      record.worktreeStatus === 'deleting')
      ? { worktreeStatus: record.worktreeStatus }
      : {}),
    ...((record.worktreeOrigin === 'user' || record.worktreeOrigin === 'session')
      ? { worktreeOrigin: record.worktreeOrigin }
      : {}),
  }
}

function normalizeArchivedWorkspaceRecord(candidate: unknown): ArchivedWorkspaceStateRecord | null {
  const recent = normalizeRecentWorkspaceRecord(candidate)
  if (!recent || !candidate || typeof candidate !== 'object') return null
  const record = candidate as Partial<ArchivedWorkspaceStateRecord>
  return {
    ...recent,
    archivedAt: normalizeTimestamp(record.archivedAt ?? recent.lastOpened),
    ...(typeof record.archiveSnapshotId === 'string' && record.archiveSnapshotId.trim()
      ? { archiveSnapshotId: record.archiveSnapshotId.trim() }
      : {}),
  }
}

function legacyArchivedWorkspaceRecords(candidate: unknown): ArchivedWorkspaceStateRecord[] {
  if (!Array.isArray(candidate)) return []
  return candidate
    .map((workspacePath) => typeof workspacePath === 'string'
      ? normalizeWorkspacePath(workspacePath)
      : null)
    .filter((workspacePath): workspacePath is string => Boolean(workspacePath))
    .map((workspacePath) => {
      const archivedAt = Date.now()
      return {
        path: workspacePath,
        name: deriveNameFromPath(workspacePath),
        lastOpened: archivedAt,
        archivedAt,
      }
    })
}

function normalizeState(candidate: unknown): RecentWorkspacesState | null {
  if (Array.isArray(candidate)) {
    return {
      version: RECENT_WORKSPACES_VERSION,
      recentWorkspaces: candidate
        .map(normalizeRecentWorkspaceRecord)
        .filter((record): record is BrowserShellRecentWorkspaceRecord => Boolean(record)),
      archivedWorkspaces: [],
    }
  }

  if (!candidate || typeof candidate !== 'object') return null
  const state = candidate as {
    recentWorkspaces?: unknown
    archivedWorkspaces?: unknown
    archivedWorkspacePaths?: unknown
  }
  if (!Array.isArray(state.recentWorkspaces)) return null
  const archivedCandidates = Array.isArray(state.archivedWorkspaces)
    ? state.archivedWorkspaces
    : legacyArchivedWorkspaceRecords(state.archivedWorkspacePaths)
  return {
    version: RECENT_WORKSPACES_VERSION,
    recentWorkspaces: state.recentWorkspaces
      .map(normalizeRecentWorkspaceRecord)
      .filter((record): record is BrowserShellRecentWorkspaceRecord => Boolean(record)),
    archivedWorkspaces: archivedCandidates
      .map(normalizeArchivedWorkspaceRecord)
      .filter((record): record is ArchivedWorkspaceStateRecord => Boolean(record)),
  }
}

function readStateFile(filePath: string): RecentWorkspacesState | null {
  if (!existsSync(filePath)) return null
  try {
    return normalizeState(JSON.parse(readFileSync(filePath, 'utf8')))
  } catch {
    return null
  }
}

function readRecentWorkspacesState(): RecentWorkspacesState {
  return readStateFile(recentWorkspacesPath())
    ?? readStateFile(recentWorkspacesBackupPath())
    ?? {
      version: RECENT_WORKSPACES_VERSION,
      recentWorkspaces: [],
      archivedWorkspaces: [],
    }
}

function writeRecentWorkspacesState(state: RecentWorkspacesState): void {
  stateWriteHookForTests?.()
  const contents = `${JSON.stringify(state, null, 2)}\n`
  writeUtf8Atomic(recentWorkspacesPath(), contents)
  writeUtf8Atomic(recentWorkspacesBackupPath(), contents)
}

export function _setRecentWorkspacesStateWriteHookForTests(hook: (() => void) | null): void {
  stateWriteHookForTests = hook
}

export function _setRecentWorkspacesArchiveDeletionHookForTests(
  hook: ((workspaceId: string) => ReturnType<typeof deleteRadiusWorktree>) | null,
): void {
  archiveDeletionHookForTests = hook
}

function deleteArchivedSessionWorktree(workspaceId: string): ReturnType<typeof deleteRadiusWorktree> {
  return archiveDeletionHookForTests?.(workspaceId) ?? deleteRadiusWorktree({ workspaceId })
}

function toRecentWorkspaceRecord(workspace: BrowserShellWorkspaceRecord): BrowserShellRecentWorkspaceRecord | null {
  const workspacePath = normalizeWorkspacePath(workspace.rootPath)
  if (!workspacePath) return null
  return {
    path: workspacePath,
    name: normalizeName(workspace.label, workspacePath),
    lastOpened: normalizeTimestamp(workspace.lastUsedAt || workspace.updatedAt || workspace.createdAt),
    kind: workspace.kind,
    workspaceId: workspace.id,
    ...(workspace.worktree && Object.hasOwn(workspace.worktree, 'branch')
      ? { branch: workspace.worktree.branch?.trim() || null }
      : {}),
    ...(workspace.sourceProjectPath ? { sourceProjectPath: workspace.sourceProjectPath } : {}),
    ...(workspace.worktree?.setup ? { setupStatus: workspace.worktree.setup.status } : {}),
    ...(workspace.worktree?.status ? { worktreeStatus: workspace.worktree.status } : {}),
    ...(workspace.worktree?.origin ? { worktreeOrigin: workspace.worktree.origin } : {}),
  }
}

function matchingWorktree(
  record: Pick<BrowserShellRecentWorkspaceRecord, 'path' | 'workspaceId'>,
  worktrees: readonly BrowserShellWorkspaceRecord[],
): BrowserShellWorkspaceRecord | null {
  return worktrees.find((workspace) =>
    (record.workspaceId && workspace.id === record.workspaceId) ||
    path.resolve(workspace.rootPath) === path.resolve(record.path)
  ) ?? null
}

function mergeRecentWorkspaces(
  persisted: readonly BrowserShellRecentWorkspaceRecord[],
  worktrees: readonly BrowserShellWorkspaceRecord[],
  archivedWorkspaces: readonly ArchivedWorkspaceStateRecord[],
): BrowserShellRecentWorkspaceRecord[] {
  const byPath = new Map<string, BrowserShellRecentWorkspaceRecord>()
  const archivedPaths = new Set(archivedWorkspaces.map((record) => record.path))
  const deletingWorktreePaths = new Set(
    worktrees
      .filter((workspace) => workspace.worktree?.status === 'deleting')
      .map((workspace) => normalizeWorkspacePath(workspace.rootPath))
      .filter((workspacePath): workspacePath is string => Boolean(workspacePath)),
  )

  for (const workspace of worktrees) {
    if (workspace.worktree?.status === 'deleting') continue
    const record = toRecentWorkspaceRecord(workspace)
    if (record && archivedPaths.has(record.path)) continue
    if (record) byPath.set(record.path, record)
  }

  for (const record of persisted) {
    if (archivedPaths.has(record.path)) continue
    if (deletingWorktreePaths.has(record.path)) continue
    const existing = byPath.get(record.path)
    // Recent history is not authority for a managed checkout's existence.
    // Once deletion removes its metadata, do not resurrect the saved entry.
    if (record.kind === 'worktree' && record.workspaceId && !existing) continue
    byPath.set(record.path, {
      ...existing,
      ...record,
      name: existing?.kind === 'worktree' ? existing.name : record.name,
      kind: record.kind ?? existing?.kind,
      ...(existing?.branch !== undefined
        ? { branch: existing.branch }
        : record.branch !== undefined
          ? { branch: record.branch }
          : {}),
      workspaceId: record.workspaceId ?? existing?.workspaceId,
      sourceProjectPath: record.sourceProjectPath ?? existing?.sourceProjectPath,
      setupStatus: existing?.setupStatus ?? record.setupStatus,
      worktreeStatus: existing?.worktreeStatus ?? record.worktreeStatus,
      worktreeOrigin: record.worktreeOrigin ?? existing?.worktreeOrigin,
      lastOpened: Math.max(record.lastOpened, existing?.lastOpened ?? 0),
    })
  }

  return [...byPath.values()]
    .sort((first, second) => second.lastOpened - first.lastOpened)
    .slice(0, MAX_RECENT_WORKSPACES)
}

function mergeArchivedWorkspaces(
  archived: readonly ArchivedWorkspaceStateRecord[],
  worktrees: readonly BrowserShellWorkspaceRecord[],
): BrowserShellArchivedWorkspaceRecord[] {
  return archived
    .map((record) => {
      const workspace = matchingWorktree(record, worktrees)
      const current = workspace ? toRecentWorkspaceRecord(workspace) : null
      return {
        ...record,
        ...current,
        archivedAt: record.archivedAt,
        lastOpened: Math.max(record.lastOpened, current?.lastOpened ?? 0),
      }
    })
    .map(({ archiveSnapshotId: _archiveSnapshotId, ...record }) => record)
    .sort((first, second) => second.archivedAt - first.archivedAt)
}

function response(): BrowserShellRecentWorkspacesResponse {
  const state = readRecentWorkspacesState()
  const worktrees = listRadiusWorktrees().worktrees
  return {
    success: true,
    recentWorkspaces: mergeRecentWorkspaces(
      state.recentWorkspaces,
      worktrees,
      state.archivedWorkspaces,
    ),
    archivedWorkspaces: mergeArchivedWorkspaces(state.archivedWorkspaces, worktrees),
  }
}

export function _setRecentWorkspacesBroadcasterForTests(
  broadcaster: ((payload: BrowserShellRecentWorkspacesResponse) => void) | null,
): void {
  broadcastOverride = broadcaster
}

export function broadcastRecentWorkspacesChanged(): void {
  const payload = response()
  if (broadcastOverride) {
    broadcastOverride(payload)
    return
  }

  void import('electron').then(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(RECENT_WORKSPACES_CHANGED_EVENT, payload)
      }
    }
  }).catch(() => {
    // Tests and non-Electron utilities can exercise the state service without
    // a live BrowserWindow implementation.
  })
}

export function listRecentWorkspaces(): BrowserShellRecentWorkspacesResponse {
  return response()
}

export function recordRecentWorkspaceOpen(
  request: BrowserShellRecordRecentWorkspaceRequest,
  options: { broadcast?: boolean } = {},
): BrowserShellRecentWorkspacesResponse {
  const workspacePath = normalizeWorkspacePath(request.path)
  if (!workspacePath) return response()

  const record: BrowserShellRecentWorkspaceRecord = {
    path: workspacePath,
    name: normalizeName(request.name, workspacePath),
    lastOpened: normalizeTimestamp(request.lastOpened),
    ...((request.kind === 'project' || request.kind === 'worktree') ? { kind: request.kind } : {}),
    ...(request.branch === null
      ? { branch: null }
      : request.branch?.trim()
        ? { branch: request.branch.trim() }
        : {}),
    ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
    ...(request.sourceProjectPath ? { sourceProjectPath: request.sourceProjectPath } : {}),
    ...(request.worktreeOrigin ? { worktreeOrigin: request.worktreeOrigin } : {}),
  }
  touchRadiusWorktreeWorkspace({ rootPath: record.path, workspaceId: record.workspaceId })

  const previous = readRecentWorkspacesState()
  writeRecentWorkspacesState({
    version: RECENT_WORKSPACES_VERSION,
    recentWorkspaces: [
      record,
      ...previous.recentWorkspaces.filter((entry) => entry.path !== record.path),
    ].slice(0, MAX_RECENT_WORKSPACES),
    archivedWorkspaces: previous.archivedWorkspaces.filter(
      (archived) => archived.path !== record.path,
    ),
  })
  const next = response()
  if (options.broadcast !== false) broadcastRecentWorkspacesChanged()
  return next
}

export async function removeRecentWorkspace(
  request: BrowserShellRemoveRecentWorkspaceRequest,
): Promise<BrowserShellRecentWorkspacesResponse> {
  const workspacePath = normalizeWorkspacePath(request.path)
  if (!workspacePath) return response()

  const previous = readRecentWorkspacesState()
  const worktrees = listRadiusWorktrees().worktrees
  const active = mergeRecentWorkspaces(
    previous.recentWorkspaces,
    worktrees,
    previous.archivedWorkspaces,
  ).find((record) => record.path === workspacePath)
  if (!active) return response()

  const workspace = matchingWorktree(active, worktrees)

  // Stabilize the archive snapshot before reading it. Physical removal below
  // still goes through the worktree deletion coordinator, which repeats these
  // stops and also owns agents and Git watchers.
  try {
    const { terminalWorkspaceActivityOwner } = await import('@main/lib/terminal/lazy-terminal-ipc')
    await terminalWorkspaceActivityOwner.stopProject(workspacePath)
  } catch {
    // Tests and non-Electron utilities can exercise this service without the terminal runtime.
  }
  if (workspace?.worktree?.setup?.status === 'running') {
    try {
      const { browserShellWorktreeSetupService } = await import('@main/features/worktrees/worktree-setup-service')
      await browserShellWorktreeSetupService.stop(
        { workspaceId: active.workspaceId, rootPath: workspacePath },
        'The worktree was archived before setup finished.',
      )
    } catch (error) {
      console.warn('[recent-workspaces] could not stop worktree setup before archive:', error)
      return response()
    }
  }

  let archiveSnapshotId: string | undefined
  let archiveRecord = active
  if (workspace?.kind === 'worktree') {
    const archiveResult = await archiveRadiusWorktreeForHistory({
      workspaceId: workspace.id,
      rootPath: workspace.rootPath,
    }, { removeWorktree: false })
    if (archiveResult.success) {
      archiveRecord = toRecentWorkspaceRecord(archiveResult.workspace) ?? active
      archiveSnapshotId = archiveResult.snapshotId
    } else {
      console.warn('[recent-workspaces] session worktree snapshot failed; preserving it on disk:', archiveResult.error)
    }
  }

  const archivedAt = Date.now()
  const archived: ArchivedWorkspaceStateRecord = {
    ...archiveRecord,
    archivedAt,
    ...(archiveSnapshotId ? { archiveSnapshotId } : {}),
  }
  const latest = readRecentWorkspacesState()
  try {
    writeRecentWorkspacesState({
      version: RECENT_WORKSPACES_VERSION,
      recentWorkspaces: latest.recentWorkspaces.filter((entry) => entry.path !== workspacePath),
      archivedWorkspaces: [
        archived,
        ...latest.archivedWorkspaces.filter((entry) => entry.path !== workspacePath),
      ],
    })
  } catch (error) {
    if (archiveSnapshotId) {
      await deleteRadiusWorktreeHistorySnapshot(archiveSnapshotId).catch((cleanupError) => {
        console.warn('[recent-workspaces] failed to discard uncommitted archive snapshot:', cleanupError)
      })
    }
    throw error
  }

  if (workspace?.kind === 'worktree' && archiveSnapshotId) {
    const deletion = await deleteArchivedSessionWorktree(workspace.id)
    if (!deletion.success) {
      await recoverRadiusWorktreeAfterFailedDeletion({ workspaceId: workspace.id }).catch(() => false)
      const rollbackState = readRecentWorkspacesState()
      try {
        writeRecentWorkspacesState({
          version: RECENT_WORKSPACES_VERSION,
          recentWorkspaces: [
            archiveRecord,
            ...rollbackState.recentWorkspaces.filter((entry) => entry.path !== workspacePath),
          ].slice(0, MAX_RECENT_WORKSPACES),
          archivedWorkspaces: rollbackState.archivedWorkspaces.filter(
            (entry) => entry.path !== workspacePath,
          ),
        })
        await deleteRadiusWorktreeHistorySnapshot(archiveSnapshotId).catch((cleanupError) => {
          console.warn('[recent-workspaces] failed to discard rolled-back archive snapshot:', cleanupError)
        })
      } catch (rollbackError) {
        console.error('[recent-workspaces] failed to roll back archive after worktree deletion failure:', rollbackError)
      }
      console.warn('[recent-workspaces] session worktree archive rolled back:', deletion.error)
    }
  }
  const next = response()
  broadcastRecentWorkspacesChanged()
  return next
}

export async function restoreArchivedWorkspace(
  request: BrowserShellRestoreArchivedWorkspaceRequest,
): Promise<BrowserShellRecentWorkspacesResponse> {
  const workspacePath = normalizeWorkspacePath(request.path)
  if (!workspacePath) return response()
  const previous = readRecentWorkspacesState()
  const archived = previous.archivedWorkspaces.find((entry) => entry.path === workspacePath)
  if (!archived) return response()

  const worktrees = listRadiusWorktrees().worktrees
  const liveWorkspace = matchingWorktree(archived, worktrees)
  let restoredRecord: BrowserShellRecentWorkspaceRecord | null = null
  let createdWorkspaceId: string | null = null
  let restoredSnapshotId: string | null = null
  if (archived.archiveSnapshotId) {
    if (liveWorkspace) {
      restoredRecord = toRecentWorkspaceRecord(liveWorkspace)
    } else {
      const restored = await restoreRadiusWorktreeFromHistory(archived.archiveSnapshotId, {
        consumeSnapshot: false,
      })
      if (!restored.success) return response()
      restoredRecord = toRecentWorkspaceRecord(restored.workspace)
      createdWorkspaceId = restored.workspace.id
    }
    restoredSnapshotId = archived.archiveSnapshotId
  } else {
    if (archived.kind === 'worktree' && !liveWorkspace) return response()
    restoredRecord = liveWorkspace ? toRecentWorkspaceRecord(liveWorkspace) : archived
  }
  if (!restoredRecord) return response()

  const latest = readRecentWorkspacesState()
  const openedRecord = { ...restoredRecord, lastOpened: Date.now() }
  try {
    writeRecentWorkspacesState({
      version: RECENT_WORKSPACES_VERSION,
      recentWorkspaces: [
        openedRecord,
        ...latest.recentWorkspaces.filter((entry) => entry.path !== openedRecord.path),
      ].slice(0, MAX_RECENT_WORKSPACES),
      archivedWorkspaces: latest.archivedWorkspaces.filter((entry) => entry.path !== workspacePath),
    })
  } catch (error) {
    if (createdWorkspaceId) {
      const rollback = await deleteRadiusWorktree({ workspaceId: createdWorkspaceId })
      if (!rollback.success) {
        console.warn('[recent-workspaces] failed to roll back restored worktree:', rollback.error)
      }
    }
    throw error
  }
  if (restoredSnapshotId) {
    await deleteRadiusWorktreeHistorySnapshot(restoredSnapshotId).catch((error) => {
      console.warn('[recent-workspaces] failed to clean up restored archive snapshot:', error)
    })
  }
  touchRadiusWorktreeWorkspace({ rootPath: openedRecord.path, workspaceId: openedRecord.workspaceId })
  const next = response()
  broadcastRecentWorkspacesChanged()
  return next
}

export async function deleteArchivedWorkspace(
  request: BrowserShellDeleteArchivedWorkspaceRequest,
): Promise<BrowserShellRecentWorkspacesResponse> {
  const workspacePath = normalizeWorkspacePath(request.path)
  if (!workspacePath) return response()
  const previous = readRecentWorkspacesState()
  const archived = previous.archivedWorkspaces.find((entry) => entry.path === workspacePath)
  if (!archived) return response()

  const latest = readRecentWorkspacesState()
  writeRecentWorkspacesState({
    version: RECENT_WORKSPACES_VERSION,
    recentWorkspaces: latest.recentWorkspaces.filter((entry) => entry.path !== workspacePath),
    archivedWorkspaces: latest.archivedWorkspaces.filter((entry) => entry.path !== workspacePath),
  })

  const workspace = archived.kind === 'worktree'
    ? matchingWorktree(archived, listRadiusWorktrees().worktrees)
    : null
  try {
    if (workspace) {
      const deletion = await deleteRadiusWorktree({ workspaceId: workspace.id })
      if (!deletion.success) throw new Error(deletion.error)
    }
    if (archived.archiveSnapshotId) {
      await deleteRadiusWorktreeHistorySnapshot(archived.archiveSnapshotId)
    }
  } catch (error) {
    const rollbackState = readRecentWorkspacesState()
    try {
      writeRecentWorkspacesState({
        version: RECENT_WORKSPACES_VERSION,
        recentWorkspaces: rollbackState.recentWorkspaces.filter(
          (entry) => entry.path !== workspacePath,
        ),
        archivedWorkspaces: [
          archived,
          ...rollbackState.archivedWorkspaces.filter((entry) => entry.path !== workspacePath),
        ],
      })
    } catch (rollbackError) {
      console.error('[recent-workspaces] failed to restore archived index after delete failure:', rollbackError)
    }
    console.warn('[recent-workspaces] failed to permanently delete archived worktree:', error)
    const rolledBack = response()
    broadcastRecentWorkspacesChanged()
    return rolledBack
  }
  const next = response()
  broadcastRecentWorkspacesChanged()
  return next
}

export function forgetRecentWorkspace(
  request: BrowserShellForgetRecentWorkspaceRequest,
): BrowserShellRecentWorkspacesResponse {
  const workspacePath = normalizeWorkspacePath(request.path)
  if (!workspacePath) return response()
  const previous = readRecentWorkspacesState()
  writeRecentWorkspacesState({
    version: RECENT_WORKSPACES_VERSION,
    recentWorkspaces: previous.recentWorkspaces.filter((entry) => entry.path !== workspacePath),
    archivedWorkspaces: previous.archivedWorkspaces.filter((entry) => entry.path !== workspacePath),
  })
  const next = response()
  broadcastRecentWorkspacesChanged()
  return next
}

export function renameRecentWorkspace(input: {
  previousPath: string
  nextPath: string
  nextName: string
}): BrowserShellRecentWorkspacesResponse {
  const previousPath = normalizeWorkspacePath(input.previousPath)
  const nextPath = normalizeWorkspacePath(input.nextPath)
  const nextName = input.nextName.trim()
  if (!previousPath || !nextPath || !nextName) return response()
  const state = readRecentWorkspacesState()
  let changed = false
  const updateEntry = <T extends BrowserShellRecentWorkspaceRecord>(entry: T): T => {
    if (entry.path === previousPath) {
      changed = true
      return { ...entry, path: nextPath, name: nextName }
    }
    if (entry.sourceProjectPath === previousPath) {
      changed = true
      return { ...entry, sourceProjectPath: nextPath }
    }
    return entry
  }
  const recentWorkspaces = state.recentWorkspaces.map(updateEntry)
  const archivedWorkspaces = state.archivedWorkspaces.map(updateEntry)
  if (!changed) return response()
  writeRecentWorkspacesState({
    version: RECENT_WORKSPACES_VERSION,
    recentWorkspaces,
    archivedWorkspaces,
  })
  const next = response()
  broadcastRecentWorkspacesChanged()
  return next
}

export function clearRecentWorkspaces(): BrowserShellRecentWorkspacesResponse {
  const previous = readRecentWorkspacesState()
  writeRecentWorkspacesState({
    version: RECENT_WORKSPACES_VERSION,
    recentWorkspaces: [],
    archivedWorkspaces: previous.archivedWorkspaces,
  })
  const next = response()
  broadcastRecentWorkspacesChanged()
  return next
}
