import type { BrowserShellChatConversationIndexEntry } from '@shared/chat/history-contracts'

/** Native menu reads stay synchronous; the database query does not. */
export function createRecentChatMenuCache(read: () => Promise<BrowserShellChatConversationIndexEntry[]>,
  changed: () => void, report: (error: unknown) => void) {
  let entries: BrowserShellChatConversationIndexEntry[] = []
  let pending: Promise<void> | undefined
  let dirty = false
  let stopped = false
  return {
    get: () => entries,
    refresh(): Promise<void> {
      if (stopped) return Promise.resolve()
      dirty = true
      if (!pending) pending = (async () => {
        while (dirty && !stopped) {
          dirty = false
          try {
            const next = await read()
            if (!stopped) { entries = next; changed() }
          } catch (error) { report(error) }
        }
      })().finally(() => { pending = undefined })
      return pending
    },
    stop() { stopped = true },
  }
}
