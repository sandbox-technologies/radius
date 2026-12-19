// Commit notifications carry no event payloads. A slow reader can skip straight
// to the latest durable revision, including changes from several write batches.
const listeners = new Set<(id: string, metadata: boolean) => void>()
export function observeConversationCommits(listener: (id: string, metadata: boolean) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const dirty = new Map<string, boolean>()
export function conversationCommitted(id: string, metadata = false) {
  if (!listeners.size) return
  const pending = dirty.get(id)
  dirty.set(id, metadata || !!pending)
  if (pending !== undefined) return
  queueMicrotask(() => {
    const refreshMetadata = dirty.get(id) === true
    dirty.delete(id)
    for (const listener of listeners) listener(id, refreshMetadata)
  })
}
