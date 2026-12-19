import type { ChatMessage } from '@inspector/contracts'
import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import * as canonical from '@inspector/chat-core/agent/canonical-radius-events'
import type { AgentChatDatabase } from './chat-sqlite'
import { unwrapModuleNamespace } from '../module-interop'

const { visibleCanonicalRadiusEvents } = unwrapModuleNamespace(canonical)

function eventSegmentId(event: CanonicalRadiusAgentEvent): string {
  return typeof event.payload.itemId === 'string' ? event.payload.itemId : (event.parentId ?? event.eventId)
}

function finalAssistantSegmentFromEvents(events: CanonicalRadiusAgentEvent[]): { text: string; runId: string } | null {
  const order: string[] = []
  const seen = new Set<string>()
  const finalText = new Map<string, string>()
  const deltaText = new Map<string, string[]>()
  const runIds = new Map<string, string>()

  for (const event of visibleCanonicalRadiusEvents(events)) {
    if (event.kind !== 'message.delta' && event.kind !== 'message.completed') continue
    const key = eventSegmentId(event)
    if (!seen.has(key)) {
      seen.add(key)
      order.push(key)
    }
    const text = typeof event.payload.text === 'string' ? event.payload.text : ''
    if (!text) continue
    runIds.set(key, event.runId)
    if (event.kind === 'message.completed') {
      finalText.set(key, text)
      continue
    }
    const chunks = deltaText.get(key) ?? []
    chunks.push(text)
    deltaText.set(key, chunks)
  }

  // Only the final visible assistant segment belongs in provider history.
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const key = order[index]
    const text = (finalText.get(key) ?? (deltaText.get(key) ?? []).join('')).trim()
    const runId = runIds.get(key)
    if (text && runId !== undefined) return { text, runId }
  }
  return null
}

// Context uses the same ordered, retractable source as the transcript. Do
// not fetch tool output, raw reasoning, or turns removed by an edit.
export function providerHistory(db: AgentChatDatabase, id: string, before = Number.MAX_SAFE_INTEGER): ChatMessage[] {
  const rows = db
    .prepare(
      `
    SELECT t.id, t.request_id, t.active_turn_index, e.payload_json
    FROM turns t JOIN events e ON e.turn_id = t.id
    WHERE t.conversation_id = ? AND t.active_turn_index < ?
      AND e.kind IN ('turn.started','system.notice','message.delta','message.completed','transcript.retracted')
    ORDER BY t.active_turn_index, t.created_at, t.id, e.seq
  `,
    )
    .all(id, before) as Array<{ id: string; request_id: string; active_turn_index: number; payload_json: string }>
  const messages: ChatMessage[] = []
  for (let i = 0; i < rows.length;) {
    const row = rows[i]
    const stamp = { turnId: row.id, activeTurnIndex: row.active_turn_index }
    const events: CanonicalRadiusAgentEvent[] = []
    while (rows[i]?.id === row.id) {
      const event = JSON.parse(rows[i++].payload_json) as CanonicalRadiusAgentEvent
      const user = event.payload.userMessage as ChatMessage | undefined
      if (user?.role === 'user' && Array.isArray(user.parts)) {
        messages.push({ ...user, metadata: { ...user.metadata, ...stamp } })
      }
      events.push(event)
    }
    const final = finalAssistantSegmentFromEvents(events)
    if (final)
      messages.push({
        id: 'assistant-' + row.request_id,
        role: 'assistant',
        parts: [{ type: 'text', text: final.text }],
        metadata: { ...stamp, runId: final.runId, createdAt: events.at(-1)?.createdAt },
      })
  }
  return messages
}
