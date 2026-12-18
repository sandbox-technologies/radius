// Commit notifications carry no event payloads. A slow reader can skip straight
// to the latest durable revision, including changes from several write batches.
type Listener = (appendedTurn?: string) => void
const listeners = new Map<string, Set<Listener>>()
export function observeConversationCommits(id: string, listener: Listener) {
  const group = listeners.get(id) ?? new Set<Listener>()
  if (!group.size) listeners.set(id, group)
  group.add(listener)
  return () => {
    if (group.delete(listener) && !group.size) listeners.delete(id)
  }
}

// A structural change or a second turn invalidates the hint for this entire batch.
const dirty = new Map<string, string | undefined>()
export function conversationCommitted(id: string, appendedTurn?: string) {
  if (!listeners.has(id)) return
  if (dirty.has(id)) {
    if (dirty.get(id) !== appendedTurn) dirty.set(id, undefined)
    return
  }
  dirty.set(id, appendedTurn)
  queueMicrotask(() => {
    const turn = dirty.get(id)
    dirty.delete(id)
    const group = listeners.get(id)
    if (group) for (const listener of group) listener(turn)
  })
}
