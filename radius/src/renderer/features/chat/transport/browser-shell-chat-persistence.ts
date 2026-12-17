import type { BrowserShellChatContextPayload } from '@shared/chat/contracts'
import { BrowserShellStreamingSessionService as sessions } from '../host/browser-shell-streaming-session'

const pending = new Map<string, Promise<void>>()

/** Only a command needs provider context. Views never load or save it. */
export function prepareProviderHistory({ scopeId, sessionId, persistenceRootPath }: BrowserShellChatContextPayload['identity']) {
  const busy = () => sessions.getMessages(scopeId, sessionId).length > 0 || sessions.isStreaming(scopeId, sessionId)
  if (busy()) return
  const key = JSON.stringify([scopeId, sessionId])
  const existing = pending.get(key)
  if (existing) return existing
  const load = window.browserShell.loadChatHistory({ scopeId, sessionId, persistenceRootPath })
    .then(({ messages }) => {
      if (messages?.length && !busy()) sessions.setMessages(scopeId, sessionId, messages)
    })
    .finally(() => pending.delete(key))
  pending.set(key, load)
  return load
}
