import type { BrowserShellWorkspaceKind } from '@shared/worktrees/contracts'

export type ProjectRecord = {
  id: string
  rootPath: string
  label: string
  kind?: BrowserShellWorkspaceKind
  workspaceId?: string
  sourceProjectPath?: string
  createdAt: number
  lastUsedAt: number
}

export function normalizeProjectRootPath(projectPath: string): string {
  const raw = projectPath.trim().replace(/\\/g, '/')
  const withoutTrailingSlash = raw.replace(/\/+$/, '')
  return withoutTrailingSlash || raw
}

export function projectIdForRootPath(projectPath: string): string {
  return `project:${encodeURIComponent(normalizeProjectRootPath(projectPath))}`
}

export function projectLabelForRootPath(projectPath: string, label?: string | null): string {
  const explicitLabel = label?.trim()
  if (explicitLabel) return explicitLabel
  const normalized = normalizeProjectRootPath(projectPath)
  return normalized.split('/').filter(Boolean).pop() || normalized
}
