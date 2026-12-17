import type { ConversationUpdate } from '@shared/chat/conversation'

type Target = Pick<ConversationUpdate, 'active' | 'queued'> & { count: number }
const targets = new Map<string, Target>()
const listeners = new Map<string, Set<() => void>>()

export function activeChatTarget(id: string) {
  return targets.get(id)
}

export function watchConversation(id: string, listener: () => void) {
  const set = listeners.get(id) ?? new Set()
  listeners.set(id, set)
  set.add(listener)
  return () => {
    set.delete(listener)
    if (!set.size) {
      listeners.delete(id)
      targets.delete(id)
    }
  }
}

/** The host only consumes routing metadata from the page's subscription. */
export function observeConversation(
  id: string,
  limit: number,
  known: [string, string][],
  receive: (update: ConversationUpdate) => void,
) {
  return window.browserShell.onConversation(id, limit, known, (update) => {
    if (update.conversationId !== id) return
    receive(update)
    const before = targets.get(id)
    const { active, queued, order } = update
    if (
      before &&
      before.active?.turnId === active?.turnId &&
      before.count === order.length &&
      JSON.stringify(before.queued) === JSON.stringify(queued)
    )
      return
    targets.set(id, { active, count: order.length, queued })
    listeners.get(id)?.forEach((listener) => listener())
  })
}
