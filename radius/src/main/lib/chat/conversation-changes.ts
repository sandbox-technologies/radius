// Commit notifications carry no event payloads. A slow reader can skip straight
// to the latest durable revision, including changes from several write batches.
interface Commit {
  /** Turns or the queue changed. Metadata alone never rereads a transcript. */
  transcript: boolean
  /** The only turn appended to. Absent after a structural change. */
  appendedTurn?: string
  metadata: boolean
}
type Listener = (commit: Commit) => void
const listeners = new Map<string, Set<Listener>>()
export function observeConversationCommits(id: string, listener: Listener) {
  const group = listeners.get(id) ?? new Set<Listener>()
  if (!group.size) listeners.set(id, group)
  group.add(listener)
  return () => {
    if (group.delete(listener) && !group.size) listeners.delete(id)
  }
}

const dirty = new Map<string, Commit>()
function pendingCommit(id: string): Commit | undefined {
  if (!listeners.has(id)) return
  const pending = dirty.get(id)
  if (pending) return pending
  const commit: Commit = { transcript: false, metadata: false }
  dirty.set(id, commit)
  queueMicrotask(() => {
    dirty.delete(id)
    const group = listeners.get(id)
    if (group) for (const listener of group) listener(commit)
  })
  return commit
}

export function conversationCommitted(id: string, appendedTurn?: string) {
  const commit = pendingCommit(id)
  if (!commit) return
  // A structural change or a second turn invalidates the hint for this entire batch.
  commit.appendedTurn = commit.transcript && commit.appendedTurn !== appendedTurn ? undefined : appendedTurn
  commit.transcript = true
}

/** Title, runtime or activity changed, but no transcript content did. */
export function conversationMetadataCommitted(id: string) {
  const commit = pendingCommit(id)
  if (commit) commit.metadata = true
}
