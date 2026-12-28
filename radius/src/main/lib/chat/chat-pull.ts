import { basename } from 'node:path'
import type { CloudHistoryChatPage, CloudHistoryChatSummary } from '@inspector/contracts/cloud-history'
import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import type { AgentChatDatabase } from './chat-sqlite'
import type { SqliteChatConversationIndexStore } from './chat-conversation-index'
import type { ChatTurnJournal } from './chat-turn-journal'

export type PulledChat = { chat: CloudHistoryChatSummary; turns: CloudHistoryChatPage['turns']; projectPath: string }

// Every agent's link from a chat to its own session. A pulled turn is missing
// from that session, so the next message starts a new one with the whole chat.
const NATIVE_SESSIONS = ['claude_code_sessions', 'codex_bridge_threads', 'codex_bridge_thread_recoveries',
  'antigravity_sessions', 'acp_sessions', 'cursor_agent_threads',
  // Where a session on another Mac runs. Its stores create these on first use.
  'claude_code_session_locations', 'codex_bridge_thread_locations']

/**
 * Adds the turns this Mac does not have. All or nothing: when both computers
 * continued the chat separately there is no right order, so nothing changes.
 */
export function importPulledChat(
  db: AgentChatDatabase, journal: ChatTurnJournal, index: SqliteChatConversationIndexStore, pulled: PulledChat,
): { added: number } {
  const { chat, turns, projectPath } = pulled
  const conversationId = chat.chatId
  const source = chat.agent === 'codex' ? 'codex-bridge' : chat.agent
  journal.flushAll()
  const local = db.prepare('SELECT id, active_turn_index, status FROM turns WHERE conversation_id = ?').all(conversationId) as
    Array<{ id: string; active_turn_index: number | null; status: string }>
  const known = new Set(local.map((turn) => turn.id))
  const missing = turns.filter((turn) => !known.has(turn.turnId))
  const newest = missing.at(-1)
  if (!newest) return { added: 0 }
  const last = local.reduce((max, turn) => Math.max(max, turn.active_turn_index ?? 0), -1)
  if (missing.some((turn) => turn.index <= last)) {
    throw Object.assign(new Error('This chat also continued on this Mac, so the two versions cannot be joined.'), { code: 'COMMAND_CONFLICT' })
  }

  db.transaction(() => {
    for (const turn of missing) {
      const requestId = `pulled-${turn.turnId}`
      const runId = `pulled-run-${turn.turnId}`
      journal.createTurn({
        id: turn.turnId, conversationId, requestId, status: 'completed', model: chat.agent,
        activeTurnIndex: turn.index, createdAt: turn.atMs, completedAt: turn.atMs,
      })
      const event = (seq: number, kind: CanonicalRadiusAgentEvent['kind'], payload: Record<string, unknown>) => ({
        protocol: 'radius.agent.event', version: 1, eventId: `${requestId}-${seq}`, conversationId, turnId: turn.turnId,
        seq, kind, source, runId, createdAt: turn.atMs, payload,
      }) as CanonicalRadiusAgentEvent
      journal.appendEvents([
        event(1, 'turn.started', {
          requestId, provider: source, model: chat.agent,
          ...(turn.user ? {
            userMessage: {
              id: `user-${requestId}`, role: 'user', parts: [{ type: 'text', text: turn.user }],
              metadata: { createdAt: turn.atMs, pulledFrom: chat.machineName },
            },
          } : { origin: 'agent' }),
        }),
        ...(turn.assistant ? [event(2, 'message.completed', { itemId: `reply-${requestId}`, text: turn.assistant })] : []),
        event(3, 'turn.completed', { exitCode: 0 }),
      ])
    }
    const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    for (const table of NATIVE_SESSIONS) {
      if (exists.get(table)) db.prepare(`DELETE FROM ${table} WHERE conversation_id = ?`).run(conversationId)
    }
    // Deleting the chat here must delete the synced copy too; see HistoryOutbox.
    db.prepare(`INSERT INTO chat_history_outbox (conversation_id, turn_id, status, changed_at)
      VALUES (?, '', 'synced', ?) ON CONFLICT DO NOTHING`).run(conversationId, Date.now())
  })()
  journal.flushAll()

  const at = newest.atMs
  const saved = index.getByConversationId(conversationId)
  index.upsertMany({ conversations: [{
    ...saved,
    conversationId, sessionId: conversationId,
    scopeId: saved?.scopeId ?? projectPath, persistenceRootPath: saved?.persistenceRootPath ?? projectPath,
    label: saved?.label || chat.title || 'Chat',
    createdAt: saved?.createdAt ?? missing[0].atMs, updatedAt: at, lastUsedAt: Date.now(), lastMessageAt: at,
    workspaceKind: saved?.workspaceKind ?? 'project',
    projectPath: saved?.projectPath ?? projectPath, projectLabel: saved?.projectLabel ?? basename(projectPath),
  }] })
  return { added: missing.length }
}
