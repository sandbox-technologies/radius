import type { ConversationUpdate } from '@shared/chat/conversation'

type Target = NonNullable<ConversationUpdate['active']>
const targets = new Map<string, { refs: number; active: Target | null }>()

export function activeChatTarget(id: string) {
  const active = targets.get(id)?.active
  return active && { isStreaming: true, activeTurnId: active.turnId, activeRequestId: active.requestId }
}

/** Share the command address from the transcript subscription. No transcript
 * or browser-control authority lives here. A queue may observe zero rows. */
export function observeConversation(id: string, limit: number, known: [string, string][],
  receive: (update: ConversationUpdate) => void) {
  const target = targets.get(id) ?? { refs: 0, active: null }
  targets.set(id, target)
  target.refs++
  let disposed = false
  const off = window.browserShell.onConversation(id, limit, known, update => {
    if (disposed || update.conversationId !== id) return
    target.active = update.active ?? null
    receive(update)
  })
  return () => {
    if (disposed) return
    disposed = true
    off()
    target.refs--
    if (target.refs === 0) targets.delete(id)
  }
}
