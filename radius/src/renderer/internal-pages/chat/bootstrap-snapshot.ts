import type { ChatPageSnapshot, ChatPageVisibilityStatePayload } from '../../../shared/internal-pages/contracts/chat'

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
  // Visibility belongs to the document, so retain it across conversation changes.
  let visibility: ChatPageVisibilityStatePayload | null = null
  const visibilityListeners = new Set<(value: ChatPageVisibilityStatePayload) => void>()
  let connected = false
  let requestedChatId: string | null | undefined
  let acknowledged = false
  let cancelRetry: (() => void) | undefined
  const listeners = new Set<(snapshot: ChatPageSnapshot) => void>()
  return {
    connect(bridge: SnapshotBridge | undefined, chatId: string | null, presentationGeneration: string | null) {
      if (!bridge || (connected && chatId === requestedChatId)) return
      cancelRetry?.()
      cancelRetry = undefined
      acknowledged = false
      requestedChatId = chatId
      if (snapshot?.route.chatId !== chatId) snapshot = null
      if (!connected) {
        connected = true
        bridge.onMessage('chat:visibility-state', payload => {
          visibility = payload as ChatPageVisibilityStatePayload
          for (const listener of visibilityListeners) listener(visibility)
        })
        bridge.onMessage('chat:snapshot', (payload) => {
          const next = payload as ChatPageSnapshot
          if (!next?.route || (requestedChatId && next.route.chatId !== requestedChatId)) return
          if (next.route.chatId === requestedChatId) {
            acknowledged = true
            cancelRetry?.()
            cancelRetry = undefined
          }
          snapshot = next
          for (const listener of listeners) listener(next)
        })
      }
      // During document restore the page bridge can exist before its native
      // host listener accepts commands. Retry until the first matching snapshot
      // acknowledges ready; otherwise recovery waits for the heavy React chunk.
      const retryDelays = [50, 100, 200, 400]
      const requestSnapshot = (attempt: number) => {
        if (acknowledged || requestedChatId !== chatId) return
        bridge.postMessage('chat:command', {
          type: 'ready', chatId, presentationGeneration,
        })
        if (!acknowledged && attempt < retryDelays.length) {
          cancelRetry = scheduleRetry(() => requestSnapshot(attempt + 1), retryDelays[attempt])
        }
      }
      requestSnapshot(0)
    },
    readVisibility: () => visibility,
    subscribeVisibility(listener: (value: ChatPageVisibilityStatePayload) => void) {
      visibilityListeners.add(listener)
      if (visibility) listener(visibility)
      return () => { visibilityListeners.delete(listener) }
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
