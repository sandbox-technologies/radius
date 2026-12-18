import { existsSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { slugify } from './chat-folder-name'

/** Default parent directory for Radius-created folders that have no user-picked repo. */
export function defaultRadiusProjectsRoot(homeDir = homedir()): string {
  return join(homeDir, 'Documents', 'Radius')
}

function sameLocalPath(left: string, right: string): boolean {
  const normalizedLeft = resolve(left)
  const normalizedRight = resolve(right)
  if (process.platform === 'darwin' || process.platform === 'win32') {
    return normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
  }
  return normalizedLeft === normalizedRight
}

/**
 * True only when `folderPath` is a direct child folder inside `~/Documents/Radius`
 * (created automatically when the user adds a project without picking a folder).
 * External repos and subdirectories (such as worktrees) return false so they are
 * never renamed or trashed automatically.
 */
export function isRadiusManagedProjectFolder(
  folderPath: string,
  root = defaultRadiusProjectsRoot(),
): boolean {
  const trimmed = folderPath.trim()
  if (!trimmed) return false
  const resolvedFolder = resolve(trimmed)
  const resolvedRoot = resolve(root)
  const name = basename(resolvedFolder)
  if (!name || name === '.' || name === '..') return false
  if (sameLocalPath(resolvedFolder, resolvedRoot)) return false
  return sameLocalPath(dirname(resolvedFolder), resolvedRoot)
}

export interface RenameRadiusProjectFolderResult {
  path: string
  renamed: boolean
}

/**
 * Renames a direct `~/Documents/Radius/<slug>` project folder to match a new
 * project name (with `-2`, `-3` collision suffixing). Returns the original path
 * unchanged when the folder is outside `~/Documents/Radius`, no longer exists on
 * disk, or already resolves to the same target folder.
 */
export function renameRadiusManagedProjectFolder(
  currentPath: string,
  nextName: string,
  options: { root?: string } = {},
): RenameRadiusProjectFolderResult {
  const root = options.root ?? defaultRadiusProjectsRoot()
  const resolvedCurrent = resolve(currentPath)
  if (!isRadiusManagedProjectFolder(resolvedCurrent, root)) {
    return { path: currentPath, renamed: false }
  }
  if (!existsSync(resolvedCurrent)) {
    return { path: resolvedCurrent, renamed: false }
  }

  const resolvedRoot = resolve(root)
  const baseSlug = slugify(nextName) || 'project'
  const directTarget = resolve(join(resolvedRoot, baseSlug))
  if (sameLocalPath(resolvedCurrent, directTarget)) {
    return { path: resolvedCurrent, renamed: false }
  }

  let candidate = directTarget
  let suffix = 2
  while (existsSync(candidate) && !sameLocalPath(resolvedCurrent, candidate)) {
    candidate = resolve(join(resolvedRoot, `${baseSlug}-${suffix}`))
    suffix += 1
  }
  if (sameLocalPath(resolvedCurrent, candidate)) {
    return { path: resolvedCurrent, renamed: false }
  }

  renameSync(resolvedCurrent, candidate)
  return { path: candidate, renamed: true }
}
