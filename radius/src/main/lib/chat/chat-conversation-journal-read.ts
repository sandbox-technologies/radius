import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'

import type { ChatTurnJournal, ChatTurnRecord } from './chat-turn-journal.ts'

/** What a turn that never recorded its end is reported as failed with. */
export const STALE_RUNNING_TURN_ERROR = 'Chat turn ended before Radius recorded completion.'
/** The most stored event payload one read returns, whatever its event limit. */
export const JOURNAL_PAGE_MAX_BYTES = 4 * 1024 * 1024

export interface ConversationJournalRead {
  events: CanonicalRadiusAgentEvent[]
  /** True when more events exist past this page: read again from the last cursor. */
  truncated: boolean
  turns: ChatTurnRecord[]
}

/**
 * A conversation's turns and one bounded page of its journaled events after a
 * cursor, for readers that are not chat surfaces (the Radius CLI).
 *
 * - A turn the journal still calls running, with nothing running it (Radius
 *   quit or crashed mid-turn), is reported failed: the rule history reads apply.
 * - Only the page is read and parsed: `limit` events at most and about
 *   `maxBytes` of payload, however long the turns are. `limit` 0 reads no events.
 */
export function readConversationJournalPage(
  journal: Pick<ChatTurnJournal, 'listConversationTurns' | 'readEventsAfter'>,
  isActive: (turnId: string) => boolean,
  conversationId: string,
  after: { turnId: string; seq: number } | null,
  limit: number,
  maxBytes: number = JOURNAL_PAGE_MAX_BYTES,
): ConversationJournalRead | null {
  const stored = journal.listConversationTurns(conversationId)
  if (stored.length === 0) return null
  const turns = stored.map((turn): ChatTurnRecord => (turn.status === 'running' && !isActive(turn.id)
    ? { ...turn, status: 'failed', error: turn.error ?? STALE_RUNNING_TURN_ERROR }
    : turn))
  const cursorIndex = after ? turns.findIndex((turn) => turn.id === after.turnId) : -1
  // A cursor from a turn that was since replaced reads from the beginning.
  const startIndex = cursorIndex >= 0 ? cursorIndex : 0
  const events: CanonicalRadiusAgentEvent[] = []
  let truncated = false
  let bytes = 0
  for (let index = startIndex; limit > 0 && index < turns.length && !truncated; index += 1) {
    const afterSeq = index === cursorIndex && after ? after.seq : -1
    const page = journal.readEventsAfter(turns[index].id, afterSeq, {
      limit: limit - events.length,
      maxBytes: maxBytes - bytes,
      allowOversizedFirst: events.length === 0,
    })
    events.push(...page.events)
    bytes += page.bytes
    if (page.more) truncated = true
    // The page is full with turns still unread: whether they hold events is the next read's question.
    else if (index < turns.length - 1 && (events.length >= limit || bytes >= maxBytes)) truncated = true
  }
  return { events, truncated, turns }
}
