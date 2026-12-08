import type { BrowserShellChatConversationIndexEntry,
  ChatConversationsUpsertRequest, ChatHistoryLoadRequest, ChatHistorySaveRequest } from '@shared/chat/history-contracts'
import type { VisualizationIdentity, VisualizationSnapshot } from '@inspector/chat-core/visualization'
import type { VisualizationStateRequest } from '@shared/chat/visualization-contracts'
import type { SqlitePersistedChatSession } from './chat-history-store'

/** One worker owns history hydration, menu queries, and visualization storage. */
export interface ChatStorage {
  loadHistory(request: ChatHistoryLoadRequest): Promise<SqlitePersistedChatSession>
  saveHistory(request: ChatHistorySaveRequest): Promise<void>
  upsertConversations(request: ChatConversationsUpsertRequest): Promise<void>
  lookupConversation(id: string): Promise<BrowserShellChatConversationIndexEntry | null>
  listRecent(limit: number): Promise<BrowserShellChatConversationIndexEntry[]>
  loadVisualization(identity: VisualizationIdentity): Promise<VisualizationSnapshot>
  saveVisualization(request: VisualizationStateRequest): Promise<void>
}

export const CHAT_STORAGE_METHODS = ['loadHistory', 'saveHistory', 'upsertConversations',
  'lookupConversation', 'listRecent', 'loadVisualization', 'saveVisualization'] as const satisfies readonly (keyof ChatStorage)[]
export type ChatStorageRequest = { id: number; method: keyof ChatStorage | 'close'; args: unknown[] }
export type ChatStorageReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string }
