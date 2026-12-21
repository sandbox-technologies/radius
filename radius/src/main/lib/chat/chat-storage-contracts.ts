import type { BrowserShellChatConversationIndexEntry,
  ChatConversationsLookupRequest, ChatConversationsUpsertRequest, ChatHistoryLoadRequest } from '@shared/chat/history-contracts'
import type { VisualizationIdentity, VisualizationSnapshot } from '@inspector/chat-core/visualization'
import type { VisualizationStateRequest } from '@shared/chat/visualization-contracts'
import type { InspectorAttachment, InspectorChangeSelection, InspectorChangesPage } from '@shared/chat/inspector'
import type { SqlitePersistedChatSession } from './chat-history-store'
import type { InspectorAttachmentState, InspectorOwedChange } from './inspector-attachments'

/** radiusd owns history hydration, menu queries, and chat artifact storage. */
export interface ChatStorage {
  estimateTranscriptChars(request: ChatHistoryLoadRequest): Promise<number>
  loadHistory(request: ChatHistoryLoadRequest): Promise<SqlitePersistedChatSession>
  upsertConversations(request: ChatConversationsUpsertRequest): Promise<void>
  lookupConversation(id: string): Promise<BrowserShellChatConversationIndexEntry | null>
  lookupConversations(request: ChatConversationsLookupRequest): Promise<BrowserShellChatConversationIndexEntry[]>
  listRecent(limit: number): Promise<BrowserShellChatConversationIndexEntry[]>
  loadVisualization(identity: VisualizationIdentity): Promise<VisualizationSnapshot>
  saveVisualization(request: VisualizationStateRequest): Promise<void>
  inspectorWorkDirectories(id: string): Promise<string[]>
  readInspectorChanges(id: string, selection: InspectorChangeSelection): Promise<InspectorChangesPage>
  readInspectorState(conversationId: string): Promise<InspectorAttachmentState>
  saveInspectorSnapshot(conversationId: string, attachments: InspectorAttachment[], threadId: string | null, owed?: InspectorOwedChange): Promise<void>
  setInspectorPreferences(conversationId: string, primary: string | null, dismissed: string[]): Promise<void>
  deleteInspectorAttachments(conversationId: string): Promise<void>
}

export const CHAT_STORAGE_METHODS = ['estimateTranscriptChars', 'loadHistory', 'upsertConversations',
  'lookupConversation', 'lookupConversations', 'listRecent', 'loadVisualization', 'saveVisualization',
  'inspectorWorkDirectories', 'readInspectorChanges', 'readInspectorState', 'saveInspectorSnapshot', 'setInspectorPreferences', 'deleteInspectorAttachments'] as const satisfies readonly (keyof ChatStorage)[]
