import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import * as canonicalEventsModule from '@inspector/chat-core/agent/canonical-radius-events'
// Pre-radiusd reference for migration parity tests, not a second production reader.
import type { AgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import type { SqliteChatHistoryMessage } from '../../src/main/lib/chat/chat-history-store.ts'

const { isCanonicalRadiusAgentEvent, visibleCanonicalRadiusEvents } = (Reflect.get(canonicalEventsModule, 'default') ?? canonicalEventsModule) as typeof canonicalEventsModule
const MAX_RECOVERY_BYTES = 4 * 1024 * 1024
const MAX_RECOVERY_EVENTS = 4_096

function metadata(message: SqliteChatHistoryMessage): Record<string, unknown> {
  return message.metadata && typeof message.metadata === 'object'
    ? message.metadata as Record<string, unknown> : {}
}

function hasAnswer(message: SqliteChatHistoryMessage): boolean {
  return message.role === 'assistant' && Array.isArray(message.parts)
    && message.parts.some(part => part?.type === 'text' && typeof part.text === 'string' && part.text.trim())
}

/** Repair absent lightweight replies without ever selecting tool payloads.
 * This is a read-time projection: the canonical journal remains authoritative.
 */
export function recoverChatHistoryReplies(
  db: AgentChatDatabase,
  conversationId: string,
  messages: SqliteChatHistoryMessage[],
): SqliteChatHistoryMessage[] {
  const groups = new Map<number, { end: number; user: SqliteChatHistoryMessage; answered: boolean; placeholder?: number }>()
  let index = -1
  let nextIndex = 0
  messages.forEach((message, ordinal) => {
    const stamp = metadata(message)
    if (message.role === 'user' && stamp.delivery !== 'steer') {
      index = typeof stamp.activeTurnIndex === 'number' && Number.isInteger(stamp.activeTurnIndex) && stamp.activeTurnIndex >= 0
        ? stamp.activeTurnIndex : nextIndex
      nextIndex = Math.max(nextIndex, index + 1)
      groups.set(index, { end: ordinal + 1, user: message, answered: false })
    }
    const group = groups.get(index)
    if (group) {
      group.end = ordinal + 1
      group.answered ||= hasAnswer(message)
      if (message.role === 'assistant') group.placeholder = ordinal
    }
  })
  const missing = [...groups].filter(([, group]) => !group.answered)
  if (!missing.length) return messages
  const turnQuery = db.prepare(`SELECT id, request_id, status FROM turns
    WHERE conversation_id = ? AND active_turn_index = ?
    ORDER BY created_at DESC, id DESC LIMIT 1`)
  // Collect at most one excess header. Only admitted turns fetch JSON,
  // by rowid in the same snapshot, without scanning unrelated events twice.
  const events = db.prepare(`WITH candidates AS MATERIALIZED (
      SELECT rowid AS id, seq, octet_length(payload_json) AS bytes
      FROM events WHERE turn_id = ? AND kind IN ('message.completed', 'transcript.retracted')
      ORDER BY seq LIMIT ?
    ), admitted AS (
      SELECT SUM(bytes) AS total FROM candidates HAVING COUNT(*) <= ? AND SUM(bytes) <= ?
    )
    SELECT e.payload_json, a.total FROM admitted a CROSS JOIN candidates c
    JOIN events e ON e.rowid = c.id ORDER BY c.seq`)
  const insertions = new Map<number, SqliteChatHistoryMessage>()
  const replacedPlaceholders = new Set<number>()
  let remainingBytes = MAX_RECOVERY_BYTES
  let remainingEvents = MAX_RECOVERY_EVENTS
  // Prefer the most recent replies if a pathological transcript exhausts the budget.
  for (const [turnIndex, group] of missing.reverse()) {
    if (!remainingEvents || !remainingBytes) break
    const turn = turnQuery.get(conversationId, turnIndex) as { id: string; request_id: string; status: string } | undefined
    if (!turn || turn.status !== 'completed') continue
    const userTurnId = metadata(group.user).turnId
    if (typeof userTurnId === 'string' && userTurnId !== turn.id) continue
    let parsed: CanonicalRadiusAgentEvent[]
    try {
      const rows = events.all(turn.id, remainingEvents + 1, remainingEvents, remainingBytes) as
        Array<{ payload_json: string; total: number }>
      if (!rows.length) continue
      remainingEvents -= rows.length
      remainingBytes -= rows[0].total
      parsed = rows.map(row => JSON.parse(row.payload_json))
    } catch {
      continue // A damaged row must not replace an otherwise readable history.
    }
    if (!parsed.every(event => isCanonicalRadiusAgentEvent(event)
      && event.conversationId === conversationId && event.turnId === turn.id)) continue
    const final = visibleCanonicalRadiusEvents(parsed).findLast(event => event.kind === 'message.completed'
      && typeof event.payload.text === 'string' && event.payload.text.trim())
    if (!final) continue
    const placeholder = group.placeholder === undefined ? undefined : messages[group.placeholder]
    if (group.placeholder !== undefined) replacedPlaceholders.add(group.placeholder)
    insertions.set(group.end, {
      ...placeholder,
      id: placeholder?.id ?? `assistant-${turn.request_id}`,
      role: 'assistant',
      parts: [...(Array.isArray(placeholder?.parts) ? placeholder.parts : []), { type: 'text', text: String(final.payload.text).trim() }],
      metadata: { ...(placeholder ? metadata(placeholder) : {}), createdAt: final.createdAt, activeTurnIndex: turnIndex, turnId: turn.id, runId: final.runId },
    })
  }
  if (!insertions.size) return messages
  return messages.flatMap((message, ordinal) => {
    const reply = insertions.get(ordinal + 1)
    const retained = replacedPlaceholders.has(ordinal) ? [] : [message]
    return reply ? [...retained, reply] : retained
  })
}
