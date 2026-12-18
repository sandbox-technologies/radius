// Commit notifications carry no event payloads. A slow reader can skip straight
// to the latest durable revision, including changes from several write batches.
const listeners = new Map<string, Set<() => void>>()
export function observeConversationCommits(id: string, listener: () => void) {
  const group = listeners.get(id) ?? new Set<() => void>()
  if (!group.size) listeners.set(id, group)
  group.add(listener)
  return () => {
    if (group.delete(listener) && !group.size) listeners.delete(id)
  }
}

const dirty = new Set<string>()
export function conversationCommitted(id: string) {
  if (!listeners.has(id) || dirty.has(id)) return
  dirty.add(id)
  queueMicrotask(() => {
    dirty.delete(id)
    const group = listeners.get(id)
    if (group) for (const listener of group) listener()
  })
}
