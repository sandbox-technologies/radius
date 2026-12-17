import { openChatTurnJournal } from './chat-turn-journal.ts'
import type { AgentChatDatabase } from './chat-sqlite.ts'
import { CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION, ChatTurnViewportProjector } from './chat-turn-viewport-projection.ts'
import { loadChatTurnRestorationLayouts } from './chat-turn-restoration-layout.ts'

const pendingByDatabase = new WeakMap<AgentChatDatabase, Map<string, Promise<void>>>()

/** Upgrade disposable legacy projections before the first history snapshot.
 * Bound the entire restore, not each turn, and yield through the journal visitor.
 */
async function rebuildLegacyLayouts(db: AgentChatDatabase, conversationId: string): Promise<void> {
  const candidates = db.prepare(`
    WITH recent AS (SELECT t.id, t.active_turn_index
    FROM turns t
    WHERE t.conversation_id = ? AND t.status != 'running'
      AND NOT EXISTS (SELECT 1 FROM turns newer WHERE newer.conversation_id = t.conversation_id
        AND newer.active_turn_index = t.active_turn_index
        AND (newer.created_at > t.created_at OR (newer.created_at = t.created_at AND newer.id > t.id)))
    ORDER BY t.active_turn_index DESC LIMIT 24)
    SELECT t.* FROM recent t LEFT JOIN turn_viewport_projections p ON p.turn_id = t.id
    WHERE p.turn_id IS NULL OR p.schema_version != ?
    ORDER BY t.active_turn_index DESC
  `).all(conversationId, CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION) as Array<{
    id: string; active_turn_index: number
  }>
  if (!candidates.length) return
  const journal = openChatTurnJournal({ db })
  let remainingEvents = 20_000
  let remainingBytes = 64 * 1024 * 1024
  // Walk only the covering (turn_id, seq) index up to one past the budget.
  // The visitor already computes exact UTF-8 sizes before loading payloads.
  const identity = db.prepare(`
    SELECT COUNT(*) AS event_count, COALESCE(MAX(seq), 0) AS last_seq
    FROM (SELECT seq FROM events WHERE turn_id = ? LIMIT ?)
  `)
  for (const candidate of candidates) {
    const revision = identity.get(candidate.id, remainingEvents + 1) as { event_count: number; last_seq: number }
    if (revision.event_count > remainingEvents) continue
    const projector = new ChatTurnViewportProjector(candidate.active_turn_index)
    const visit = await journal.visitConversationTurnEventBatches(conversationId, candidate.active_turn_index, {
      maxEventCount: revision.event_count, maxPayloadBytes: remainingBytes, skipRejectedPayloadSize: true,
    }, batch => projector.applyBatch(batch))
    if (!visit?.admitted) continue
    remainingEvents -= visit.eventCount
    remainingBytes -= visit.payloadBytes
    if (visit.parseFailed || visit.turn.id !== candidate.id || visit.turn.status === 'running') continue
    if (visit.eventCount !== revision.event_count || visit.lastEventSeq !== revision.last_seq) continue
    journal.storeViewportProjection(
      candidate.id, CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION, JSON.stringify(projector.finish()), visit,
    )
  }
}

export async function prepareChatTurnRestorationLayouts(db: AgentChatDatabase, conversationId: string) {
  let pending = pendingByDatabase.get(db)
  if (!pending) {
    pending = new Map()
    pendingByDatabase.set(db, pending)
  }
  let preparation = pending.get(conversationId)
  if (!preparation) {
    preparation = rebuildLegacyLayouts(db, conversationId)
    pending.set(conversationId, preparation)
  }
  try {
    await preparation
  } finally {
    if (pending.get(conversationId) === preparation) pending.delete(conversationId)
  }
  return loadChatTurnRestorationLayouts(db, conversationId)
}
