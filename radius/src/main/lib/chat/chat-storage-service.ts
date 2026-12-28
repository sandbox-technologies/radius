import path from 'node:path'
import { openAgentChatDatabase } from './chat-sqlite'
import { SqliteChatConversationIndexStore } from './chat-conversation-index'
import { SqliteChatHistoryStore } from './chat-history-store'
import { ChatVisualizationStore } from './chat-visualization-store'
import { InspectorAttachmentStore } from './inspector-attachments'
import { HistoryOutbox } from './history-outbox'
import type { ChatTurnJournal } from './chat-turn-journal'
import type { ChatStorage } from './chat-storage-contracts'

/** Runs in radiusd, never on Electron's UI thread. */
export function createChatStorage(dbPath?: string): ChatStorage {
  const db = openAgentChatDatabase({ dbPath })
  const index = new SqliteChatConversationIndexStore(db)
  const history = new SqliteChatHistoryStore(db, index)
  const visualizations = new ChatVisualizationStore(db)
  const inspector = new InspectorAttachmentStore(db)
  const outbox = new HistoryOutbox(db)
  const workDirectories = db.prepare(`
    WITH activity AS (
      SELECT json_extract(e.payload_json, '$.payload.args.cwd') AS location, 0 AS isFile, e.created_at AS at
      FROM turns t JOIN events e ON t.id = e.turn_id
      WHERE t.conversation_id = ? AND t.remote_host IS NULL AND e.kind = 'tool.started'
        AND json_extract(e.payload_json, '$.payload.toolName') = 'CodexCommandExec'
        AND json_type(e.payload_json, '$.payload.args.cwd') = 'text'
      UNION ALL
      SELECT CASE WHEN f.path LIKE '/%' THEN f.path
        WHEN f.project_path LIKE '/%' THEN rtrim(f.project_path, '/') || '/' || f.path END,
        1 AS isFile, f.created_at
      FROM turns t JOIN turn_file_changes f ON t.id = f.turn_id
      WHERE t.conversation_id = ? AND t.remote_host IS NULL
    )
    SELECT location, isFile FROM activity WHERE location LIKE '/%'
    GROUP BY location, isFile ORDER BY MAX(at) DESC, location`)
  let journal: ChatTurnJournal | undefined
  async function getJournal(): Promise<ChatTurnJournal> {
    if (journal) return journal
    const { openChatTurnJournal } = await import('./chat-turn-journal')
    return journal ??= openChatTurnJournal({ db, dbPath })
  }
  return {
    estimateTranscriptChars: async request => history.estimateSessionJsonChars(request),
    loadHistory: request => history.load(request),
    upsertConversations: async request => { index.upsertMany(request) },
    lookupConversation: async id => index.getByConversationId(id),
    lookupConversations: async request => index.getByConversationIds(request),
    listRecent: async limit => index.listRecent(limit),
    loadVisualization: async identity => visualizations.load(identity),
    saveVisualization: async request => { visualizations.saveState(request) },
    inspectorWorkDirectories: async id => {
      const turns = await getJournal()
      await turns.prepareInspectorIndex(id)
      const rows = workDirectories.all(id, id) as { location: string; isFile: number }[]
      return [...new Set(rows.map(row => row.isFile ? path.dirname(row.location) : row.location))]
    },
    readInspectorChanges: async (id, selection) => {
      const [turns, { readInspectorChanges }] = await Promise.all([getJournal(), import('./inspector-changes')])
      return readInspectorChanges(id, turns, inspector.list(id), undefined, selection)
    },
    readInspectorState: async id => inspector.readState(id),
    saveInspectorSnapshot: async (...args) => { inspector.saveSnapshot(...args) },
    setInspectorPreferences: async (...args) => { inspector.setPreferences(...args) },
    deleteInspectorAttachments: async id => { inspector.deleteConversation(id) },
    pendingHistory: async limit => outbox.pending(limit),
    acknowledgeHistory: async receipt => { outbox.acknowledge(receipt) },
    discardHistory: async () => { outbox.discard() },
    deleteHistory: async id => { outbox.deleteChat(id) },
    importPulledChat: async pulled => {
      const [turns, { importPulledChat }] = await Promise.all([getJournal(), import('./chat-pull')])
      return importPulledChat(db, turns, index, pulled)
    },
  }
}
