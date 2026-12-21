import path from 'node:path'

export type BlockedWorkspaceActivity = {
  workspaceId: string
  rootPath: string
}

const blockedRootsByWorkspaceId = new Map<string, readonly string[]>()

function normalizeWorkspacePath(candidate: string): string {
  const trimmed = candidate.trim()
  return trimmed ? path.resolve(trimmed) : ''
}

export function isPathWithinWorkspace(candidatePath: string, workspaceRoot: string): boolean {
  const candidate = normalizeWorkspacePath(candidatePath)
  const root = normalizeWorkspacePath(workspaceRoot)
  if (!candidate || !root) return false
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

export function blockWorkspaceActivity(workspaceId: string, rootPaths: readonly string[]): void {
  const normalizedRoots = Array.from(new Set(rootPaths
    .map(normalizeWorkspacePath)
    .filter(Boolean)))
  if (!workspaceId.trim() || normalizedRoots.length === 0) return
  blockedRootsByWorkspaceId.set(workspaceId, normalizedRoots)
}

export function unblockWorkspaceActivity(workspaceId: string): void {
  blockedRootsByWorkspaceId.delete(workspaceId)
}

export function blockedWorkspaceActivity(candidatePath: string): BlockedWorkspaceActivity | null {
  const candidate = normalizeWorkspacePath(candidatePath)
  if (!candidate) return null
  for (const [workspaceId, roots] of blockedRootsByWorkspaceId) {
    const rootPath = roots.find((root) => isPathWithinWorkspace(candidate, root))
    if (rootPath) return { workspaceId, rootPath }
  }
  return null
}

export function assertWorkspaceActivityAllowed(candidatePath: string): void {
  if (!blockedWorkspaceActivity(candidatePath)) return
  throw new Error('This workspace is being deleted and cannot start new activity.')
}

export function _clearWorkspaceActivityGuardsForTests(): void {
  blockedRootsByWorkspaceId.clear()
}
