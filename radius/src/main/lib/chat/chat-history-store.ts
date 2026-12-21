import type { BrowserShellChatConversationRuntime } from '@shared/chat/history-contracts'
import { createHash } from 'node:crypto'

import {
  ensureAgentChatSchema,
  openAgentChatDatabase,
  type AgentChatDatabase,
  type StatementLike,
} from './chat-sqlite.ts'
import { SqliteChatConversationIndexStore } from './chat-conversation-index.ts'
import { providerHistory } from './provider-history.ts'

export interface SqliteChatHistoryState {
  updatedAt: number
}

export interface SqliteChatHistoryMessage {
  id?: unknown
  role?: unknown
  [key: string]: unknown
}

export interface SqlitePersistedChatSession {
  messages: SqliteChatHistoryMessage[]
  persistence?: SqliteChatHistoryState
}

export interface SqliteChatHistoryLoadRequest {
  scopeId: string
  sessionId: string
  persistenceRootPath?: string
}

interface ChatHistoryKey {
  scopeId: string
  sessionId: string
  persistenceRootPath: string
  scopeHash: string
  sessionHash: string
}

function emptyChatHistory(): SqlitePersistedChatSession {
  return {
    messages: [],
    persistence: { updatedAt: 0 },
  }
}

function hashPart(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24)
}

function historyKey(request: SqliteChatHistoryLoadRequest): ChatHistoryKey {
  const persistenceRootPath = request.persistenceRootPath?.trim() || request.scopeId
  return {
    scopeId: request.scopeId,
    sessionId: request.sessionId,
    persistenceRootPath,
    scopeHash: hashPart(persistenceRootPath),
    sessionHash: hashPart(request.sessionId),
  }
}

export class SqliteChatHistoryStore {
  private readonly db: AgentChatDatabase
  private readonly conversationIndex: SqliteChatConversationIndexStore
  private readonly selectSession: StatementLike
  private readonly upsertSession: StatementLike
  private readonly estimateSessionBytes: StatementLike
  constructor(
    db: AgentChatDatabase = openAgentChatDatabase(),
    conversationIndex = new SqliteChatConversationIndexStore(db),
  ) {
    this.db = db
    this.conversationIndex = conversationIndex
    ensureAgentChatSchema(this.db)
    this.selectSession = this.db.prepare(`
      SELECT updated_at FROM chat_sessions
      WHERE scope_hash = ? AND session_hash = ?
    `)
    this.estimateSessionBytes = this.db.prepare(`
      SELECT COALESCE(SUM(
        CASE
          WHEN e.kind IN ('turn.started', 'system.notice', 'message.completed') THEN LENGTH(e.payload_json)
          WHEN e.kind = 'message.delta' AND NOT EXISTS (
            SELECT 1 FROM events mc WHERE mc.turn_id = e.turn_id AND mc.kind = 'message.completed'
          ) THEN LENGTH(e.payload_json)
          ELSE 0
        END
      ), 0) AS total_bytes
      FROM turns t
      JOIN events e ON e.turn_id = t.id
      WHERE t.conversation_id = ?
        AND e.kind IN ('turn.started', 'system.notice', 'message.completed', 'message.delta')
    `)
    this.upsertSession = this.db.prepare(`
      INSERT INTO chat_sessions (
        scope_hash,
        session_hash,
        scope_id,
        session_id,
        persistence_root_path,
        updated_at,
        created_at,
        memory_mode
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, 'enabled')
      ON CONFLICT(scope_hash, session_hash) DO UPDATE SET
        scope_id = excluded.scope_id,
        session_id = excluded.session_id,
        persistence_root_path = excluded.persistence_root_path,
        updated_at = excluded.updated_at
    `)
  }

  // New databases do not have chat_messages. Older ones may have sessions
  // that never wrote canonical turns. Read them in place, without adding a
  // second write path or reviving replies removed by canonical edits.
  private legacyOnly(key: ChatHistoryKey): boolean {
    return !!this.db.prepare(`
      SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'chat_messages'
      AND NOT EXISTS (SELECT 1 FROM turns WHERE conversation_id = ?)
    `).get(key.sessionId)
  }

  private legacyMessages(key: ChatHistoryKey): SqliteChatHistoryMessage[] {
    const statement = this.db.prepare(`
      SELECT message_json FROM chat_messages
      WHERE scope_hash = ? AND session_hash = ? ORDER BY ordinal
    `)
    const rows = statement.iterate?.(key.scopeHash, key.sessionHash) ?? statement.all(key.scopeHash, key.sessionHash)
    const messages: SqliteChatHistoryMessage[] = []
    for (const row of rows) {
      const message = JSON.parse((row as { message_json: string }).message_json) as SqliteChatHistoryMessage
      const metadata = message.metadata
      if (metadata && typeof metadata === 'object' && 'restoredTurnLayout' in metadata) {
        Reflect.deleteProperty(metadata, 'restoredTurnLayout')
      }
      messages.push(message)
    }
    return messages
  }

  estimateSessionJsonChars(request: SqliteChatHistoryLoadRequest): number {
    const key = historyKey(request)
    if (this.legacyOnly(key)) {
      const row = this.db.prepare(`
        SELECT COALESCE(SUM(octet_length(message_json)), 0) AS bytes FROM chat_messages
        WHERE scope_hash = ? AND session_hash = ?
      `).get(key.scopeHash, key.sessionHash) as { bytes: number }
      return row.bytes
    }
    const row = this.estimateSessionBytes.get(request.sessionId) as { total_bytes?: number } | undefined
    return Number(row?.total_bytes ?? 0)
  }

  async load(request: SqliteChatHistoryLoadRequest): Promise<SqlitePersistedChatSession> {
    const key = historyKey(request)
    const session = this.selectSession.get(key.scopeHash, key.sessionHash) as { updated_at: number } | undefined
    if (!session) return emptyChatHistory()

    const messages = this.legacyOnly(key)
      ? this.legacyMessages(key)
      : providerHistory(this.db, request.sessionId).map(message => ({ ...message }))
    return {
      messages,
      persistence: { updatedAt: session.updated_at },
    }
  }

  touch(request: SqliteChatHistoryLoadRequest, updatedAt: number, title?: string, runtime?: BrowserShellChatConversationRuntime): void {
    const key = historyKey(request)
    this.upsertSession.run(
      key.scopeHash,
      key.sessionHash,
      key.scopeId,
      key.sessionId,
      key.persistenceRootPath,
      updatedAt,
      Date.now(),
    )
    this.conversationIndex.touchFromHistorySave({
      scopeId: key.scopeId, sessionId: key.sessionId, persistenceRootPath: key.persistenceRootPath, updatedAt, title, runtime,
    })
  }
}
