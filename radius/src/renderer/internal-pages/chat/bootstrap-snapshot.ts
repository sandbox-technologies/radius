import {
  CHAT_PAGE_SURFACE_OWNED_TURN_HYDRATION_VERSION,
  type ChatPageSnapshot,
} from '../../../shared/internal-pages/contracts/chat'

type SnapshotBridge = {
  onMessage(channel: string, listener: (payload: unknown) => void): () => void
  postMessage(channel: string, payload: unknown): void
}

type BootstrapSnapshotOptions = {
  scheduleRetry?: (callback: () => void, delayMs: number) => () => void
}

/** Subscribe before loading React so the first host snapshot cannot be lost. */
export function createChatBootstrapSnapshot({
  scheduleRetry = (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs)
    return () => clearTimeout(timer)
  },
}: BootstrapSnapshotOptions = {}) {
  let snapshot: ChatPageSnapshot | null = null
  let unsubscribe: (() => void) | undefined
  let requestedChatId: string | null | undefined
  let requestedGeneration: string | null = null
  let acknowledged = false
  let cancelRetry: (() => void) | undefined
  const listeners = new Set<(snapshot: ChatPageSnapshot) => void>()
  return {
    connect(bridge: SnapshotBridge | undefined, chatId: string | null, presentationGeneration: string | null) {
      requestedGeneration = presentationGeneration
      if (unsubscribe) {
        if (chatId !== requestedChatId) {
          requestedChatId = chatId
          acknowledged = true
          cancelRetry?.()
          cancelRetry = undefined
        }
        return
      }
      if (!bridge) return
      requestedChatId = chatId
      const capabilities = { surfaceOwnedTurnHydration: CHAT_PAGE_SURFACE_OWNED_TURN_HYDRATION_VERSION, messageReferences: true }
      unsubscribe = bridge.onMessage('chat:snapshot', (payload) => {
        let next = payload as ChatPageSnapshot
        if (!next?.route) return
        const session = next.session
        if (session?.messagePatch) {
          const { baseRevision, start, messages } = session.messagePatch
          const previous = snapshot?.session
          if (snapshot?.route.chatId !== next.route.chatId || !previous?.messages
            || !session.messageRevision || !baseRevision || previous.messageRevision !== baseRevision
            || !Number.isInteger(start) || start < 0 || start > previous.messages.length
            || !Array.isArray(messages) || start + messages.length !== session.messageCount
            || snapshot.conversation?.scopeId !== next.conversation?.scopeId
            || snapshot.context?.identity.scopeId !== next.context?.identity.scopeId
            || snapshot.context?.identity.sessionId !== next.context?.identity.sessionId
            || snapshot.presentation?.surfaceId !== next.presentation?.surfaceId) {
            // A dropped full delivery must never blank the page or borrow
            // another conversation's messages. Ask for the latest full state.
            if (!requestedChatId || requestedChatId === next.route.chatId) {
              bridge.postMessage('chat:command', {
                type: 'ready', chatId: next.route.chatId, presentationGeneration: requestedGeneration,
                capabilities, requireMessages: true,
              })
            }
            return
          }
          const complete = start === previous.messages.length && !messages.length
            ? previous.messages : previous.messages.slice(0, start).concat(messages)
          next = { ...next, session: { ...session, messagePatch: undefined, messages: complete } }
        }
        if (next.route.chatId === requestedChatId) {
          acknowledged = true
          cancelRetry?.()
          cancelRetry = undefined
        }
        snapshot = next
        for (const listener of listeners) listener(next)
      })
      // During document restore the page bridge can exist before its native
      // host listener accepts commands. Retry until the first matching snapshot
      // acknowledges ready; otherwise recovery waits for the heavy React chunk.
      const retryDelays = [50, 100, 200, 400]
      const requestSnapshot = (attempt: number) => {
        if (acknowledged) return
        bridge.postMessage('chat:command', {
          type: 'ready', chatId, presentationGeneration,
          capabilities,
        })
        if (!acknowledged && attempt < retryDelays.length) {
          cancelRetry = scheduleRetry(() => requestSnapshot(attempt + 1), retryDelays[attempt])
        }
      }
      requestSnapshot(0)
    },
    read(chatId: string | null) {
      return snapshot?.route.chatId === chatId ? snapshot : null
    },
    subscribe(listener: (snapshot: ChatPageSnapshot) => void) {
      listeners.add(listener)
      if (snapshot) listener(snapshot)
      return () => { listeners.delete(listener) }
    },
  }
}

export const chatBootstrapSnapshot = createChatBootstrapSnapshot()
