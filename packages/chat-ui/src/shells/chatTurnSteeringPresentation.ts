import type { AgentRunEntry } from '@inspector/chat-core'
import type { ChatTranscriptUserEntry } from '../contexts/ChatTranscriptUserEntry'

type SteeringEntry = Pick<ChatTranscriptUserEntry, 'questionReplies'>

/** Explicit event metadata wins; older journals need the matching answer bubble. */
export function isQuestionAnswerSteering(source: unknown, entry?: SteeringEntry | null): boolean {
  return source === 'question-answer' || (source === undefined && Boolean(entry?.questionReplies?.length))
}

export function resolveChatTurnSteeringPresentation(
  run: AgentRunEntry,
  entries: readonly SteeringEntry[],
): AgentRunEntry {
  let steerOrdinal = 0
  let changed = false
  const items = run.items.map((item) => {
    if (item.kind !== 'system') return item
    if (item.display !== 'status'
      || (item.presentation !== 'steering' && item.message.trim() !== 'Steered conversation')) return item
    const entry = entries[steerOrdinal++]
    if (item.details?.steeringSource !== undefined || !isQuestionAnswerSteering(undefined, entry)) return item
    changed = true
    return { ...item, details: { ...item.details, steeringSource: 'question-answer' } }
  })
  return changed ? { ...run, items } : run
}
