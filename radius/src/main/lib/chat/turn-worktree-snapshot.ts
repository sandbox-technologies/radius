import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

import * as chatCoreModule from '@inspector/chat-core'
import { findGitRoot, isBinaryPatchSection } from '../project-git/iso-git'

const { countDiffLines } =
  (Reflect.get(chatCoreModule, 'default') ?? chatCoreModule) as typeof chatCoreModule

const GIT_TIMEOUT_MS = 15_000
const GIT_OUTPUT_MAX_BYTES = 16 * 1024 * 1024
const MAX_TURN_CHANGED_FILES = 500

interface SnapshotWorktreeEntry {
  present: boolean
  snapshotPath?: string
}

export interface TurnWorktreeSnapshot {
  projectPath: string
  gitRoot: string
  scopePrefix: string | null
  tempDir: string
  indexPath: string | null
  headOid: string | null
  complete: boolean
  worktreeEntries: Map<string, SnapshotWorktreeEntry>
}

export interface TurnWorktreeFileChange {
  path: string
  kind: 'add' | 'modify' | 'delete'
  linesAdded: number
  linesRemoved: number
  patch: string
  isBinary: boolean
}

export interface TurnWorktreeSnapshotDiff {
  changes: TurnWorktreeFileChange[]
  complete: boolean
}

interface GitCommandResult {
  stdout: Buffer
  exitCode: number
}

interface GitCommandOptions {
  env?: NodeJS.ProcessEnv
  allowExitCodeOne?: boolean
}

function runGitBuffer(
  gitRoot: string,
  args: string[],
  options: GitCommandOptions = {},
): Promise<GitCommandResult> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', gitRoot, ...args], {
      encoding: 'buffer',
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_OUTPUT_MAX_BYTES,
      env: options.env ?? process.env,
    }, (error, stdout) => {
      const exitCode = typeof error?.code === 'number' ? error.code : error ? 1 : 0
      if (error && !(options.allowExitCodeOne && exitCode === 1)) {
        reject(error)
        return
      }
      resolve({ stdout: Buffer.from(stdout), exitCode })
    })
  })
}

async function runGitText(
  gitRoot: string,
  args: string[],
  options: GitCommandOptions = {},
): Promise<string> {
  return (await runGitBuffer(gitRoot, args, options)).stdout.toString('utf8')
}

function gitScopePrefix(gitRoot: string, projectPath: string): string | null | undefined {
  const rawRelative = relative(gitRoot, projectPath)
  if (rawRelative === '') return null
  if (isAbsolute(rawRelative) || rawRelative === '..' || rawRelative.startsWith(`..${sep}`)) return undefined
  return rawRelative.split(sep).join('/')
}

function toProjectRelativePath(path: string, scopePrefix: string | null): string | null {
  const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!normalized || normalized === scopePrefix) return null
  if (!scopePrefix) return normalized
  return normalized.startsWith(`${scopePrefix}/`)
    ? normalized.slice(scopePrefix.length + 1)
    : null
}

function toGitPath(path: string, scopePrefix: string | null): string {
  return scopePrefix ? `${scopePrefix}/${path}` : path
}

function parseStatusPaths(output: string, scopePrefix: string | null): string[] {
  const paths: string[] = []
  for (const record of output.split('\0')) {
    if (record.length < 4) continue
    const path = toProjectRelativePath(record.slice(3), scopePrefix)
    if (path) paths.push(path)
  }
  return Array.from(new Set(paths))
}

function parseDiffPaths(output: string, scopePrefix: string | null): string[] {
  return Array.from(new Set(output
    .split('\0')
    .flatMap((rawPath) => {
      if (!rawPath) return []
      const path = toProjectRelativePath(rawPath, scopePrefix)
      return path ? [path] : []
    })))
}

async function resolveHeadOid(gitRoot: string): Promise<string | null> {
  try {
    const oid = (await runGitText(gitRoot, ['rev-parse', '--verify', 'HEAD'])).trim()
    return oid || null
  } catch {
    return null
  }
}

async function committedPathsBetweenSnapshots(
  before: TurnWorktreeSnapshot,
  after: TurnWorktreeSnapshot,
): Promise<string[]> {
  if (!before.headOid || !after.headOid || before.headOid === after.headOid) return []
  const scopePath = before.scopePrefix ?? '.'
  const output = await runGitText(before.gitRoot, [
    '-c',
    'core.quotepath=false',
    'diff',
    '--name-only',
    '-z',
    '--no-renames',
    before.headOid,
    after.headOid,
    '--',
    scopePath,
  ])
  return parseDiffPaths(output, before.scopePrefix)
}

async function copyWorktreeEntry(
  projectPath: string,
  tempDir: string,
  path: string,
): Promise<SnapshotWorktreeEntry> {
  const sourcePath = join(projectPath, ...path.split('/'))
  try {
    const stat = await lstat(sourcePath)
    if (!stat.isFile() && !stat.isSymbolicLink()) return { present: false }
    const snapshotPath = join(tempDir, 'worktree', ...path.split('/'))
    await mkdir(dirname(snapshotPath), { recursive: true })
    const content = stat.isSymbolicLink()
      ? Buffer.from(await readlink(sourcePath), 'utf8')
      : await readFile(sourcePath)
    await writeFile(snapshotPath, content)
    return { present: true, snapshotPath }
  } catch {
    return { present: false }
  }
}

async function copyGitIndex(gitRoot: string, tempDir: string): Promise<string | null> {
  try {
    const rawIndexPath = (await runGitText(gitRoot, ['rev-parse', '--git-path', 'index'])).trim()
    if (!rawIndexPath) return null
    const sourcePath = isAbsolute(rawIndexPath) ? rawIndexPath : join(gitRoot, rawIndexPath)
    const indexPath = join(tempDir, 'index')
    await writeFile(indexPath, await readFile(sourcePath))
    return indexPath
  } catch {
    return null
  }
}

export async function captureTurnWorktreeSnapshot(
  rawProjectPath: string,
): Promise<TurnWorktreeSnapshot | null> {
  const projectPath = rawProjectPath.trim()
  if (!projectPath) return null
  const gitRoot = await findGitRoot(projectPath)
  if (!gitRoot) return null
  const scopePrefix = gitScopePrefix(gitRoot, projectPath)
  if (scopePrefix === undefined) return null

  const tempDir = await mkdtemp(join(tmpdir(), 'radius-turn-worktree-'))
  try {
    const scopePath = scopePrefix ?? '.'
    const status = await runGitText(gitRoot, [
      '-c',
      'status.renames=false',
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
      '--',
      scopePath,
    ])
    const worktreeEntries = new Map<string, SnapshotWorktreeEntry>()
    const paths = parseStatusPaths(status, scopePrefix)
    const complete = paths.length <= MAX_TURN_CHANGED_FILES
    for (const path of paths.slice(0, MAX_TURN_CHANGED_FILES)) {
      worktreeEntries.set(path, await copyWorktreeEntry(projectPath, tempDir, path))
    }
    const [indexPath, headOid] = await Promise.all([
      copyGitIndex(gitRoot, tempDir),
      resolveHeadOid(gitRoot),
    ])
    return {
      projectPath,
      gitRoot,
      scopePrefix,
      tempDir,
      indexPath,
      headOid,
      complete,
      worktreeEntries,
    }
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true })
    throw error
  }
}

async function snapshotFileContent(
  snapshot: TurnWorktreeSnapshot,
  path: string,
): Promise<Buffer | null | undefined> {
  const worktreeEntry = snapshot.worktreeEntries.get(path)
  if (worktreeEntry) {
    if (!worktreeEntry.present || !worktreeEntry.snapshotPath) return null
    return await readFile(worktreeEntry.snapshotPath)
  }
  if (!snapshot.indexPath) return null
  try {
    const result = await runGitBuffer(snapshot.gitRoot, ['show', `:${toGitPath(path, snapshot.scopePrefix)}`], {
      env: { ...process.env, GIT_INDEX_FILE: snapshot.indexPath, GIT_OPTIONAL_LOCKS: '0' },
    })
    return result.stdout
  } catch {
    return null
  }
}

function normalizeNoIndexPatch(patch: string, path: string): string {
  const escapedPath = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return patch
    .replace(new RegExp(`^diff --git a/[ab]/${escapedPath} b/[ab]/${escapedPath}$`, 'm'), `diff --git a/${path} b/${path}`)
    .replace(new RegExp(`^--- a/[ab]/${escapedPath}$`, 'm'), `--- a/${path}`)
    .replace(new RegExp(`^\\+\\+\\+ b/[ab]/${escapedPath}$`, 'm'), `+++ b/${path}`)
}

async function createPatch(
  tempDir: string,
  path: string,
  beforeContent: Buffer | null,
  afterContent: Buffer | null,
): Promise<string> {
  const beforePath = join(tempDir, 'a', ...path.split('/'))
  const afterPath = join(tempDir, 'b', ...path.split('/'))
  if (beforeContent !== null) {
    await mkdir(dirname(beforePath), { recursive: true })
    await writeFile(beforePath, beforeContent)
  }
  if (afterContent !== null) {
    await mkdir(dirname(afterPath), { recursive: true })
    await writeFile(afterPath, afterContent)
  }
  const beforeArg = beforeContent === null ? '/dev/null' : `a/${path}`
  const afterArg = afterContent === null ? '/dev/null' : `b/${path}`
  const result = await runGitBuffer(tempDir, [
    'diff',
    '--no-index',
    '--no-ext-diff',
    '--binary',
    '--full-index',
    '--unified=3',
    '--',
    beforeArg,
    afterArg,
  ], { allowExitCodeOne: true })
  return normalizeNoIndexPatch(result.stdout.toString('utf8'), path)
}

export async function diffTurnWorktreeSnapshots(
  before: TurnWorktreeSnapshot,
  after: TurnWorktreeSnapshot,
): Promise<TurnWorktreeSnapshotDiff> {
  if (
    before.gitRoot !== after.gitRoot ||
    before.projectPath !== after.projectPath ||
    before.scopePrefix !== after.scopePrefix
  ) {
    return { changes: [], complete: false }
  }

  if (!before.complete || !after.complete) return { changes: [], complete: false }
  const committedPaths = await committedPathsBetweenSnapshots(before, after)
  const paths = Array.from(new Set([
    ...before.worktreeEntries.keys(),
    ...after.worktreeEntries.keys(),
    ...committedPaths,
  ])).sort((left, right) => left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' }))
  if (paths.length > MAX_TURN_CHANGED_FILES) return { changes: [], complete: false }

  const compareDir = await mkdtemp(join(tmpdir(), 'radius-turn-worktree-diff-'))
  try {
    const changes: TurnWorktreeFileChange[] = []
    for (const path of paths) {
      const beforeContent = await snapshotFileContent(before, path)
      const afterContent = await snapshotFileContent(after, path)
      if (beforeContent === undefined || afterContent === undefined) continue
      if (beforeContent !== null && afterContent !== null && beforeContent.equals(afterContent)) continue
      if (beforeContent === null && afterContent === null) continue
      const patch = await createPatch(compareDir, path, beforeContent, afterContent)
      if (!patch) continue
      const lines = countDiffLines(patch)
      changes.push({
        path,
        kind: beforeContent === null ? 'add' : afterContent === null ? 'delete' : 'modify',
        linesAdded: lines.added,
        linesRemoved: lines.removed,
        patch,
        isBinary: isBinaryPatchSection(patch),
      })
    }
    return { changes, complete: true }
  } finally {
    await rm(compareDir, { recursive: true, force: true })
  }
}

export async function disposeTurnWorktreeSnapshot(snapshot: TurnWorktreeSnapshot | null): Promise<void> {
  if (!snapshot) return
  await rm(snapshot.tempDir, { recursive: true, force: true })
}
