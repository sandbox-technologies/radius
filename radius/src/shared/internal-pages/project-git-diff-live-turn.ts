import type { ProjectGitDiffPageUrlPayload } from './urls'

const PROJECT_GIT_DIFF_LIVE_TURN_STORAGE_PREFIX = 'radius:project-git-diff-live-turn:v1:'

export interface ProjectGitDiffLiveTurnUpdate {
  version: 1
  conversationId: string
  projectPath: string
  turnId: string
  turnIndex: number
}

interface ProjectGitDiffLiveTurnStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function normalizedString(value: unknown): string | null {
  const normalized = typeof value === 'string' ? value.trim() : ''
  return normalized || null
}

export function projectGitDiffLiveTurnStorageKey(conversationId: string): string | null {
  const normalizedConversationId = conversationId.trim()
  if (!normalizedConversationId) return null
  return `${PROJECT_GIT_DIFF_LIVE_TURN_STORAGE_PREFIX}${encodeURIComponent(normalizedConversationId)}`
}

export function serializeProjectGitDiffLiveTurnUpdate(
  update: Omit<ProjectGitDiffLiveTurnUpdate, 'version'>,
): string | null {
  const conversationId = normalizedString(update.conversationId)
  const projectPath = normalizedString(update.projectPath)
  const turnId = normalizedString(update.turnId)
  if (!conversationId || !projectPath || !turnId) return null
  if (!Number.isSafeInteger(update.turnIndex) || update.turnIndex < 0) return null
  return JSON.stringify({
    version: 1,
    conversationId,
    projectPath,
    turnId,
    turnIndex: update.turnIndex,
  } satisfies ProjectGitDiffLiveTurnUpdate)
}

export function parseProjectGitDiffLiveTurnUpdate(
  value: string | null | undefined,
): ProjectGitDiffLiveTurnUpdate | null {
  if (!value) return null
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>
    const conversationId = normalizedString(parsed.conversationId)
    const projectPath = normalizedString(parsed.projectPath)
    const turnId = normalizedString(parsed.turnId)
    const turnIndex = parsed.turnIndex
    if (parsed.version !== 1 || !conversationId || !projectPath || !turnId) return null
    if (typeof turnIndex !== 'number' || !Number.isSafeInteger(turnIndex) || turnIndex < 0) return null
    return { version: 1, conversationId, projectPath, turnId, turnIndex }
  } catch {
    return null
  }
}

export function publishProjectGitDiffLiveTurnUpdate(
  storage: ProjectGitDiffLiveTurnStorage,
  update: Omit<ProjectGitDiffLiveTurnUpdate, 'version'>,
): 'written' | 'unchanged' | 'stale' | 'invalid' {
  const storageKey = projectGitDiffLiveTurnStorageKey(update.conversationId)
  const serializedUpdate = serializeProjectGitDiffLiveTurnUpdate(update)
  if (!storageKey || !serializedUpdate) return 'invalid'

  const currentValue = storage.getItem(storageKey)
  if (currentValue === serializedUpdate) return 'unchanged'
  const current = parseProjectGitDiffLiveTurnUpdate(currentValue)
  if (
    current &&
    current.conversationId === update.conversationId.trim() &&
    current.projectPath === update.projectPath.trim() &&
    current.turnIndex > update.turnIndex
  ) {
    return 'stale'
  }

  storage.setItem(storageKey, serializedUpdate)
  return 'written'
}

export interface ProjectGitDiffLiveTurnSelection {
  mode: ProjectGitDiffPageUrlPayload['mode']
  baseBranch: ProjectGitDiffPageUrlPayload['baseBranch']
}

export function applyProjectGitDiffLiveTurnUpdate(
  current: ProjectGitDiffPageUrlPayload,
  update: ProjectGitDiffLiveTurnUpdate,
  selection?: ProjectGitDiffLiveTurnSelection,
): ProjectGitDiffPageUrlPayload {
  if (current.conversationId?.trim() !== update.conversationId) return current
  if (current.projectPath.trim() !== update.projectPath) return current
  if (
    typeof current.turnIndex === 'number' &&
    Number.isSafeInteger(current.turnIndex) &&
    current.turnIndex > update.turnIndex
  ) return current
  if (current.turnId?.trim() === update.turnId) return current
  return {
    ...current,
    ...(selection
      ? {
          mode: selection.mode ?? null,
          baseBranch: selection.mode === 'branch' ? selection.baseBranch ?? null : null,
        }
      : {}),
    turnId: update.turnId,
    turnIndex: update.turnIndex,
    turnFiles: [],
  }
}
