// Commit notifications carry no event payloads. A slow reader can skip straight
// to the latest durable revision, including changes from several write batches.
const listeners = new Set<(id: string) => void>()
export function observeConversationCommits(listener: (id: string) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const dirty = new Set<string>()
export function conversationCommitted(id: string) {
  if (!listeners.size || dirty.has(id)) return
  dirty.add(id)
  queueMicrotask(() => {
    dirty.delete(id)
    for (const listener of listeners) listener(id)
  })
}
