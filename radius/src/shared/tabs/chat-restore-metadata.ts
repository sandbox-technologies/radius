import type { BrowserShellWorkspaceKind } from '@shared/worktrees/contracts'

export type PersistedTabChatRestoreMetadata = {
  conversationId: string
  scopeId?: string
  profileId?: string
  projectPath?: string
  projectLabel?: string
  workspaceKind?: BrowserShellWorkspaceKind
  workspaceId?: string
  sourceProjectPath?: string
  browsingSessionId?: string
  persistenceRootPath?: string
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function normalizePersistedTabChatRestoreMetadata(value: unknown): PersistedTabChatRestoreMetadata | undefined {
  const record = recordValue(value)
  if (!record || typeof record.conversationId !== 'string' || !record.conversationId.trim()) return undefined
  const result: PersistedTabChatRestoreMetadata = { conversationId: record.conversationId }
  for (const key of ['scopeId', 'profileId', 'projectPath', 'projectLabel', 'workspaceId', 'sourceProjectPath', 'browsingSessionId', 'persistenceRootPath'] as const) {
    if (typeof record[key] === 'string' && record[key].trim()) result[key] = record[key]
  }
  if (record.workspaceKind === 'project' || record.workspaceKind === 'worktree') result.workspaceKind = record.workspaceKind
  return result
}

export function chatRestoreMetadataFromNativeMetadata(metadata: unknown): PersistedTabChatRestoreMetadata | undefined {
  return normalizePersistedTabChatRestoreMetadata(recordValue(recordValue(metadata)?.radius)?.chat)
}

export function tabMetadataWithChatRestore(metadata: unknown, chat: PersistedTabChatRestoreMetadata | null | undefined): unknown | undefined {
  let cloned: unknown
  try { cloned = metadata === undefined ? undefined : JSON.parse(JSON.stringify(metadata)) } catch { cloned = undefined }
  const base = { ...(recordValue(cloned) ?? {}) }, radius = { ...(recordValue(base.radius) ?? {}) }
  const normalized = normalizePersistedTabChatRestoreMetadata(chat)
  if (normalized) radius.chat = normalized
  else delete radius.chat
  if (Object.keys(radius).length) base.radius = radius
  else delete base.radius
  return Object.keys(base).length ? base : undefined
}
