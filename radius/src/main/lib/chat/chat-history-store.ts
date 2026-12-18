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

  estimateSessionJsonChars(request: SqliteChatHistoryLoadRequest): number {
    return Buffer.byteLength(JSON.stringify(providerHistory(this.db, request.sessionId)))
  }

  async load(request: SqliteChatHistoryLoadRequest): Promise<SqlitePersistedChatSession> {
    const key = historyKey(request)
    const session = this.selectSession.get(key.scopeHash, key.sessionHash) as { updated_at: number } | undefined
    if (!session) return emptyChatHistory()

    const messages = providerHistory(this.db, request.sessionId)
    return {
      messages: messages.map(message => ({ ...message })),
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
