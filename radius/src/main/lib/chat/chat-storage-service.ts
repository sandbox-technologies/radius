import { openAgentChatDatabase } from './chat-sqlite'
import { SqliteChatConversationIndexStore } from './chat-conversation-index'
import { SqliteChatHistoryStore } from './chat-history-store'
import { ChatVisualizationStore } from './chat-visualization-store'
import { InspectorAttachmentStore } from './inspector-attachments'
import type { ChatTurnJournal } from './chat-turn-journal'
import type { ChatStorage } from './chat-storage-contracts'

/** Runs in the storage worker, never on Electron's UI thread. */
export function createChatStorage(dbPath?: string): ChatStorage {
  const db = openAgentChatDatabase({ dbPath })
  const index = new SqliteChatConversationIndexStore(db)
  const history = new SqliteChatHistoryStore(db, index)
  const visualizations = new ChatVisualizationStore(db)
  const inspector = new InspectorAttachmentStore(db)
  let journal: ChatTurnJournal | undefined
  return {
    loadHistory: request => history.load(request),
    saveHistory: async request => { await history.save({ ...request, state: { ...request.state,
      messages: request.state.messages.map(message => ({ ...message })) } }) },
    upsertConversations: async request => { index.upsertMany(request) },
    lookupConversation: async id => index.getByConversationId(id),
    listRecent: async limit => index.listRecent(limit),
    loadVisualization: async identity => visualizations.load(identity),
    saveVisualization: async request => { visualizations.saveState(request) },
    readInspectorChanges: async (id, selection) => {
      const [{ openChatTurnJournal }, { readInspectorChanges }] = await Promise.all([
        import('./chat-turn-journal'), import('./inspector-changes'),
      ])
      journal ??= openChatTurnJournal({ db, dbPath })
      return readInspectorChanges(id, journal, inspector.list(id), undefined, selection)
    },
    readInspectorState: async id => inspector.readState(id),
    saveInspectorSnapshot: async (...args) => { inspector.saveSnapshot(...args) },
    setInspectorPreferences: async (...args) => { inspector.setPreferences(...args) },
    deleteInspectorAttachments: async id => { inspector.deleteConversation(id) },
  }
}
