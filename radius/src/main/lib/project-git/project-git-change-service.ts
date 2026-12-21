import { readdirSync, readFileSync, statSync, watch as watchFileTree, type FSWatcher as NodeFsWatcher, type Stats } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

import chokidar from 'chokidar'

import type {
  ProjectGitChangedEvent,
  ProjectGitChangeSource,
  ProjectGitWatchChangesResponse,
  ProjectGitUnwatchChangesResponse,
} from '@shared/project-git/contracts'
import {
  blockedWorkspaceActivity,
  isPathWithinWorkspace,
} from '../workspace-activity-guard.ts'
import { findGitRoot, listGitIgnoredPaths } from './iso-git.ts'

const WATCH_DEBOUNCE_MS = 250
const WATCH_MAX_WAIT_MS = 1000

type ChangeListener = (payload: ProjectGitChangedEvent) => void
type VersionListener = (payload: { projectPath: string; changeVersion: number }) => void
type ProjectWatcherOptions = { recursive: true }
type ProjectTreeWatcher = Pick<NodeFsWatcher, 'on' | 'close'>
type GitMetadataWatchOptions = {
  ignoreInitial: boolean
  ignored: (candidatePath: string) => boolean
}

interface WatcherFactories {
  createProjectWatcher: (projectPath: string, options: ProjectWatcherOptions) => ProjectTreeWatcher
  createGitMetadataWatcher: (targets: string[], options: GitMetadataWatchOptions) => chokidar.FSWatcher
}

interface PendingChange {
  source: ProjectGitChangeSource
  reason: string
  paths: Set<string>
}

interface ProjectWatchRecord {
  projectPath: string
  gitRoot: string
  gitDir: string
  startedAtMs: number
  readyAtMs: number | null
  gitMetadataBaseline: Map<string, FileSnapshot>
  watchIds: Set<string>
  projectWatcher: ProjectTreeWatcher
  gitWatcher: chokidar.FSWatcher
  pending: PendingChange | null
  debounceTimer: ReturnType<typeof setTimeout> | null
  maxWaitTimer: ReturnType<typeof setTimeout> | null
}

export interface ProjectGitAgentChangeHint {
  projectPath: string
  source: 'agent'
  reason?: string
  paths?: string[]
}

interface FileSnapshot {
  mtimeMs: number
  size: number
  content: Buffer
}

const recordsByProject = new Map<string, ProjectWatchRecord>()
const projectForWatchId = new Map<string, string>()
const versionsByProject = new Map<string, number>()
const changeListeners = new Set<ChangeListener>()
const versionListeners = new Set<VersionListener>()

let nextWatchNumber = 1
let watcherFactories: WatcherFactories = createDefaultWatcherFactories()

export async function watchProjectGitChanges(
  rawProjectPath: string,
): Promise<ProjectGitWatchChangesResponse> {
  const projectPath = normalizeProjectPath(rawProjectPath)
  const changeVersion = getProjectGitChangeVersion(projectPath)

  if (blockedWorkspaceActivity(projectPath)) {
    return {
      success: false,
      watchId: null,
      projectPath,
      changeVersion,
      error: 'This workspace is being deleted and cannot start new activity.',
      errorType: 'git-command-failed',
    }
  }

  if (!projectPath || !isDirectory(projectPath)) {
    return {
      success: false,
      watchId: null,
      projectPath,
      changeVersion,
      error: 'Project folder was not found.',
      errorType: 'not-git-repository',
    }
  }

  const gitRoot = await findGitRoot(projectPath)
  if (!gitRoot) {
    return {
      success: false,
      watchId: null,
      projectPath,
      changeVersion,
      error: 'Folder is not inside a git repository.',
      errorType: 'not-git-repository',
    }
  }

  let record = recordsByProject.get(projectPath)

  if (!record) {
    const gitDir = resolveGitDir(gitRoot)
    let projectWatcher: ProjectTreeWatcher | null = null
    let gitWatcher: chokidar.FSWatcher | null = null

    try {
      // Git-ignored subtrees (node_modules and friends) cannot affect the
      // diff; drop their events. Computed once per watcher; ignored dirs
      // created later only cost harmless bumps until the watcher restarts.
      const ignoredPrefixes = (await listGitIgnoredPaths(gitRoot, projectPath))
        .map((entry) => resolve(gitRoot, entry.replace(/\/+$/, '')))
      // One native recursive watch (FSEvents on macOS) covers the whole tree
      // with a single descriptor and no initial scan. Per-directory watchers
      // (chokidar v4) opened one fd per directory, which both delayed readiness
      // by tens of seconds and exhausted the process fd table on real repos.
      projectWatcher = watcherFactories.createProjectWatcher(projectPath, { recursive: true })
      gitWatcher = watcherFactories.createGitMetadataWatcher(getGitMetadataWatchTargets(gitDir), {
        ignoreInitial: true,
        ignored: (candidatePath) => isIgnoredGitMetadataPath(gitDir, candidatePath),
      })

      record = {
        projectPath,
        gitRoot,
        gitDir,
        startedAtMs: Date.now(),
        readyAtMs: null,
        gitMetadataBaseline: collectGitMetadataBaseline(gitDir),
        watchIds: new Set(),
        projectWatcher,
        gitWatcher,
        pending: null,
        debounceTimer: null,
        maxWaitTimer: null,
      }

      recordsByProject.set(projectPath, record)
      wireProjectWatcher(record, ignoredPrefixes)
      wireGitMetadataWatcher(record)
      await waitForWatcherReady(gitWatcher)
      record.readyAtMs = Date.now()
    } catch (error) {
      if (record) {
        recordsByProject.delete(projectPath)
        await closeRecord(record)
      } else {
        closeProjectWatcher(projectWatcher)
        await closeGitMetadataWatcher(gitWatcher)
      }
      return {
        success: false,
        watchId: null,
        projectPath,
        changeVersion,
        error: error instanceof Error ? error.message : 'Unable to watch project changes.',
        errorType: 'git-command-failed',
      }
    }
  }

  const watchId = `project-git-watch-${nextWatchNumber++}`
  record.watchIds.add(watchId)
  projectForWatchId.set(watchId, projectPath)

  return {
    success: true,
    watchId,
    projectPath,
    changeVersion: getProjectGitChangeVersion(projectPath),
  }
}

export async function unwatchProjectGitChanges(
  watchId: string,
): Promise<ProjectGitUnwatchChangesResponse> {
  const projectPath = projectForWatchId.get(watchId)
  if (!projectPath) {
    return {
      success: false,
      watchId,
      error: 'Unknown project git watch id.',
    }
  }

  projectForWatchId.delete(watchId)
  const record = recordsByProject.get(projectPath)
  if (!record) return { success: true, watchId }

  record.watchIds.delete(watchId)
  if (record.watchIds.size === 0) {
    recordsByProject.delete(projectPath)
    await closeRecord(record)
  }

  return { success: true, watchId }
}

export function notifyProjectGitChanged(hint: ProjectGitAgentChangeHint): number {
  const projectPath = normalizeProjectPath(hint.projectPath)
  if (!projectPath) return 0

  const record = recordsByProject.get(projectPath)
  const paths = normalizeProjectChangePaths(projectPath, hint.paths ?? [])

  if (record) {
    scheduleInvalidation(record, hint.source, hint.reason ?? 'agent-write', paths)
    return getProjectGitChangeVersion(projectPath)
  }

  return incrementProjectVersion(projectPath)
}

export function getProjectGitChangeVersion(rawProjectPath: string): number {
  const projectPath = normalizeProjectPath(rawProjectPath)
  if (!projectPath) return 0
  return versionsByProject.get(projectPath) ?? 0
}

export function hasActiveProjectGitChangeWatch(rawProjectPath: string): boolean {
  const projectPath = normalizeProjectPath(rawProjectPath)
  return Boolean(projectPath && recordsByProject.has(projectPath))
}

export async function closeAllProjectGitChangeWatches(): Promise<void> {
  const records = Array.from(recordsByProject.values())
  recordsByProject.clear()
  projectForWatchId.clear()
  await Promise.allSettled(records.map((record) => closeRecord(record)))
}

export async function closeProjectGitChangeWatches(rawProjectPath: string): Promise<number> {
  const projectPath = normalizeProjectPath(rawProjectPath)
  if (!projectPath) return 0
  const records = [...recordsByProject.values()].filter(
    (record) => isPathWithinWorkspace(record.projectPath, projectPath),
  )
  for (const record of records) {
    recordsByProject.delete(record.projectPath)
    for (const watchId of record.watchIds) projectForWatchId.delete(watchId)
  }
  await Promise.all(records.map((record) => closeRecord(record)))
  return records.length
}

export function onProjectGitChanged(listener: ChangeListener): () => void {
  changeListeners.add(listener)
  return () => {
    changeListeners.delete(listener)
  }
}

export function onProjectGitChangeVersion(listener: VersionListener): () => void {
  versionListeners.add(listener)
  return () => {
    versionListeners.delete(listener)
  }
}

function wireProjectWatcher(record: ProjectWatchRecord, ignoredPrefixes: string[]): void {
  record.projectWatcher.on('change', (eventType, filename) => {
    const relFilename = typeof filename === 'string' && filename.length > 0 ? filename : null
    const absolutePath = relFilename ? join(record.projectPath, relFilename) : record.projectPath
    if (isProjectGitInternalPath(record.projectPath, absolutePath)) return
    if (isGitIgnoredWatchPath(record.projectPath, ignoredPrefixes, absolutePath)) return
    const relPath = toProjectRelativeChangePath(record.projectPath, absolutePath)
    scheduleInvalidation(record, 'watcher', String(eventType), relPath ? [relPath] : [])
  })
  record.projectWatcher.on('error', () => {
    // A dead project watcher only loses live updates; never crash main.
  })
}

function createDefaultWatcherFactories(): WatcherFactories {
  return {
    createProjectWatcher: (projectPath, options) => watchFileTree(projectPath, options),
    createGitMetadataWatcher: (targets, options) => chokidar.watch(targets, options),
  }
}

function wireGitMetadataWatcher(record: ProjectWatchRecord): void {
  record.gitWatcher.on('all', (eventName, changedPath, stats) => {
    if (isPreExistingWatchEvent(record, eventName, changedPath, stats)) return
    const reasonPath = toGitMetadataReason(record.gitDir, changedPath)
    if (isUnchangedFromGitMetadataBaseline(record, reasonPath)) return
    updateGitMetadataBaseline(record, reasonPath, eventName)
    scheduleInvalidation(record, 'git-metadata', `${eventName}:${reasonPath}`, [])
  })
}

function isPreExistingWatchEvent(
  record: ProjectWatchRecord,
  eventName: string,
  changedPath: string,
  stats: Stats | undefined,
): boolean {
  if (eventName !== 'add' && eventName !== 'addDir' && eventName !== 'change') return false
  const settledAtMs = record.readyAtMs ?? record.startedAtMs
  if (stats) return stats.mtimeMs <= settledAtMs
  try {
    return statSync(changedPath).mtimeMs <= settledAtMs
  } catch {
    return false
  }
}

function scheduleInvalidation(
  record: ProjectWatchRecord,
  source: ProjectGitChangeSource,
  reason: string,
  paths: string[],
): void {
  if (!recordsByProject.has(record.projectPath) || record.watchIds.size === 0) return

  if (!record.pending) {
    record.pending = { source, reason, paths: new Set(paths) }
  } else {
    record.pending.source = source
    record.pending.reason = appendReason(record.pending.reason, reason)
    for (const path of paths) record.pending.paths.add(path)
  }

  if (record.debounceTimer) clearTimeout(record.debounceTimer)
  record.debounceTimer = setTimeout(() => {
    flushPendingInvalidation(record)
  }, WATCH_DEBOUNCE_MS)

  if (!record.maxWaitTimer) {
    record.maxWaitTimer = setTimeout(() => {
      flushPendingInvalidation(record)
    }, WATCH_MAX_WAIT_MS)
  }
}

function flushPendingInvalidation(record: ProjectWatchRecord): void {
  const pending = record.pending
  clearRecordTimers(record)
  record.pending = null

  if (!pending || !recordsByProject.has(record.projectPath) || record.watchIds.size === 0) return

  const changeVersion = incrementProjectVersion(record.projectPath)
  const paths = [...pending.paths].sort()
  const currentBranch = pending.reason.split(',').some((reason) => {
    const separatorIndex = reason.indexOf(':')
    return (separatorIndex >= 0 ? reason.slice(separatorIndex + 1) : reason) === 'HEAD'
  })
    ? readCurrentBranchFromGitHead(record.gitDir)
    : undefined

  for (const watchId of record.watchIds) {
    emitChanged({
      watchId,
      projectPath: record.projectPath,
      gitRoot: record.gitRoot,
      changeVersion,
      source: pending.source,
      reason: pending.reason,
      ...(currentBranch !== undefined ? { currentBranch } : {}),
      ...(paths.length > 0 ? { paths } : {}),
    })
  }
}

function readCurrentBranchFromGitHead(gitDir: string): string | null | undefined {
  try {
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim()
    const symbolicRef = /^ref:\s+refs\/heads\/(.+)$/.exec(head)
    return symbolicRef?.[1]?.trim() || null
  } catch {
    return undefined
  }
}

function incrementProjectVersion(projectPath: string): number {
  const current = versionsByProject.get(projectPath) ?? 0
  const next = current + 1
  versionsByProject.set(projectPath, next)
  for (const listener of versionListeners) {
    listener({ projectPath, changeVersion: next })
  }
  return next
}

function emitChanged(payload: ProjectGitChangedEvent): void {
  for (const listener of changeListeners) {
    listener(payload)
  }
}

function appendReason(current: string, next: string): string {
  if (!next || current === next) return current
  if (current.split(',').includes(next)) return current
  return `${current},${next}`
}

async function closeRecord(record: ProjectWatchRecord): Promise<void> {
  clearRecordTimers(record)
  record.pending = null
  closeProjectWatcher(record.projectWatcher)
  await closeGitMetadataWatcher(record.gitWatcher)
}

function closeProjectWatcher(watcher: ProjectTreeWatcher | null | undefined): void {
  try {
    watcher?.close()
  } catch {
    // Watch cleanup is best effort; setup failure paths still need to return.
  }
}

async function closeGitMetadataWatcher(watcher: chokidar.FSWatcher | null | undefined): Promise<void> {
  await Promise.allSettled(watcher ? [watcher.close()] : [])
}

function clearRecordTimers(record: ProjectWatchRecord): void {
  if (record.debounceTimer) clearTimeout(record.debounceTimer)
  if (record.maxWaitTimer) clearTimeout(record.maxWaitTimer)
  record.debounceTimer = null
  record.maxWaitTimer = null
}

function waitForWatcherReady(watcher: chokidar.FSWatcher): Promise<void> {
  return new Promise((resolveReady, rejectReady) => {
    const cleanup = () => {
      watcher.off('ready', onReady)
      watcher.off('error', onError)
    }
    const onReady = () => {
      cleanup()
      resolveReady()
    }
    const onError = (error: unknown) => {
      cleanup()
      rejectReady(error instanceof Error ? error : new Error(String(error)))
    }
    watcher.once('ready', onReady)
    watcher.once('error', onError)
  })
}

function normalizeProjectPath(rawProjectPath: string): string {
  const trimmed = rawProjectPath.trim()
  return trimmed ? resolve(trimmed) : ''
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function resolveGitDir(gitRoot: string): string {
  const dotGit = join(gitRoot, '.git')
  try {
    if (statSync(dotGit).isDirectory()) return dotGit
  } catch {
    return dotGit
  }

  try {
    const contents = readFileSync(dotGit, 'utf8').trim()
    const match = /^gitdir:\s*(.+)$/i.exec(contents)
    if (!match) return dotGit
    const gitDir = match[1].trim()
    return isAbsolute(gitDir) ? gitDir : resolve(dirname(dotGit), gitDir)
  } catch {
    return dotGit
  }
}

function getGitMetadataWatchTargets(gitDir: string): string[] {
  return [
    join(gitDir, 'HEAD'),
    join(gitDir, 'index'),
    join(gitDir, 'refs'),
    join(gitDir, 'packed-refs'),
  ]
}

function isProjectGitInternalPath(projectPath: string, candidatePath: string): boolean {
  const relPath = relative(projectPath, resolveMaybe(projectPath, candidatePath)).replace(/\\/g, '/')
  return relPath === '.git' || relPath.startsWith('.git/')
}

function isGitIgnoredWatchPath(
  projectPath: string,
  ignoredPrefixes: string[],
  candidatePath: string,
): boolean {
  if (ignoredPrefixes.length === 0) return false
  const absolutePath = resolveMaybe(projectPath, candidatePath)
  return ignoredPrefixes.some(
    (prefix) => absolutePath === prefix || absolutePath.startsWith(`${prefix}/`),
  )
}

function isIgnoredGitMetadataPath(gitDir: string, candidatePath: string): boolean {
  const relPath = relative(gitDir, resolveMaybe(gitDir, candidatePath)).replace(/\\/g, '/')
  return relPath === 'objects'
    || relPath.startsWith('objects/')
    || relPath === 'logs'
    || relPath.startsWith('logs/')
}

function toGitMetadataReason(gitDir: string, changedPath: string): string {
  const relPath = relative(gitDir, resolveMaybe(gitDir, changedPath)).replace(/\\/g, '/')
  return relPath && !relPath.startsWith('../') ? relPath : 'metadata'
}

function collectGitMetadataBaseline(gitDir: string): Map<string, FileSnapshot> {
  const baseline = new Map<string, FileSnapshot>()
  for (const relPath of ['HEAD', 'index', 'packed-refs']) {
    snapshotGitMetadataPath(gitDir, relPath, baseline)
  }
  collectGitMetadataDirectory(gitDir, 'refs', baseline)
  return baseline
}

function collectGitMetadataDirectory(
  gitDir: string,
  relDir: string,
  baseline: Map<string, FileSnapshot>,
): void {
  try {
    for (const entry of readdirSync(join(gitDir, relDir), { withFileTypes: true })) {
      const relPath = `${relDir}/${entry.name}`
      if (entry.isDirectory()) {
        collectGitMetadataDirectory(gitDir, relPath, baseline)
      } else if (entry.isFile()) {
        snapshotGitMetadataPath(gitDir, relPath, baseline)
      }
    }
  } catch {
    // Missing refs directories are fine in newly initialized or packed repos.
  }
}

function snapshotGitMetadataPath(
  gitDir: string,
  relPath: string,
  baseline: Map<string, FileSnapshot>,
): void {
  try {
    const stat = statSync(join(gitDir, relPath))
    if (stat.isFile()) {
      baseline.set(relPath, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        content: readFileSync(join(gitDir, relPath)),
      })
    }
  } catch {
    baseline.delete(relPath)
  }
}

function isUnchangedFromGitMetadataBaseline(
  record: ProjectWatchRecord,
  relPath: string,
): boolean {
  const baseline = record.gitMetadataBaseline.get(relPath)
  if (!baseline) return false
  try {
    const stat = statSync(join(record.gitDir, relPath))
    return stat.isFile()
      && stat.size === baseline.size
      && readFileSync(join(record.gitDir, relPath)).equals(baseline.content)
  } catch {
    return false
  }
}

function updateGitMetadataBaseline(
  record: ProjectWatchRecord,
  relPath: string,
  eventName: string,
): void {
  if (eventName === 'unlink') {
    record.gitMetadataBaseline.delete(relPath)
    return
  }
  snapshotGitMetadataPath(record.gitDir, relPath, record.gitMetadataBaseline)
}

function toProjectRelativeChangePath(projectPath: string, changedPath: string): string | null {
  const absolutePath = resolveMaybe(projectPath, changedPath)
  const relPath = relative(projectPath, absolutePath).replace(/\\/g, '/')
  if (!relPath || relPath === '.' || relPath === '..' || relPath.startsWith('../')) return null
  if (relPath === '.git' || relPath.startsWith('.git/')) return null
  return relPath
}

function normalizeProjectChangePaths(projectPath: string, paths: string[]): string[] {
  const normalized = new Set<string>()
  for (const path of paths) {
    const relPath = isAbsolute(path)
      ? toProjectRelativeChangePath(projectPath, path)
      : normalizeRelativeChangePath(path)
    if (relPath) normalized.add(relPath)
  }
  return [...normalized]
}

function normalizeRelativeChangePath(rawPath: string): string | null {
  const normalized = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) return null
  if (normalized === '.git' || normalized.startsWith('.git/')) return null
  return normalized
}

function resolveMaybe(basePath: string, candidatePath: string): string {
  return isAbsolute(candidatePath) ? candidatePath : resolve(basePath, candidatePath)
}

export function _getProjectGitChangeServiceSnapshotForTests(): {
  activeProjects: Array<{ projectPath: string; watchCount: number; gitRoot: string }>
  watchCount: number
  versions: Array<{ projectPath: string; changeVersion: number }>
} {
  return {
    activeProjects: [...recordsByProject.values()].map((record) => ({
      projectPath: record.projectPath,
      watchCount: record.watchIds.size,
      gitRoot: record.gitRoot,
    })),
    watchCount: projectForWatchId.size,
    versions: [...versionsByProject.entries()].map(([projectPath, changeVersion]) => ({
      projectPath,
      changeVersion,
    })),
  }
}

export async function _resetProjectGitChangeServiceForTests(): Promise<void> {
  const records = [...recordsByProject.values()]
  recordsByProject.clear()
  projectForWatchId.clear()
  versionsByProject.clear()
  changeListeners.clear()
  nextWatchNumber = 1
  watcherFactories = createDefaultWatcherFactories()
  await Promise.allSettled(records.map((record) => closeRecord(record)))
}

export function _setProjectGitChangeWatcherFactoriesForTests(
  factories: Partial<WatcherFactories> | null,
): void {
  watcherFactories = {
    ...createDefaultWatcherFactories(),
    ...(factories ?? {}),
  }
}
