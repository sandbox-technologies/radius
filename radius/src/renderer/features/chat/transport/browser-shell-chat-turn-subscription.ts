import { debugChatSend, warnChatSend } from '../debug/chat-send-debug-log'

export type BrowserShellChatTurnSubscription = {
  release(): void
}

export type BrowserShellChatTurnSubscriptionSource =
  | 'transport'
  | 'host-api-surface'
  | 'unknown'

/** Observe a live turn without granting or refreshing browser-control authority. */
export function observeBrowserShellChatTurn(
  turnId: string,
  conversationId: string,
  source: BrowserShellChatTurnSubscriptionSource = 'unknown',
): BrowserShellChatTurnSubscription {
  let subscriptionId: string | null = null
  let disposed = false

  debugChatSend('chat-turn-observer:request', {
    turnId,
    conversationId,
    source,
  })

  void window.browserShell.chatTurnSubscribe({ turnId, conversationId })
    .then((response) => {
      debugChatSend('chat-turn-observer:ack', {
        turnId,
        conversationId,
        source,
        ok: response?.ok ?? false,
        active: response?.active ?? false,
        hasSubscriptionId: Boolean(response?.subscriptionId),
        disposed,
      })
      if (!response?.ok || response.active === false || !response.subscriptionId) {
        return
      }
      subscriptionId = response.subscriptionId
      if (disposed) {
        debugChatSend('chat-turn-observer:unsubscribe-after-late-ack', {
          turnId,
          conversationId,
          source,
          subscriptionId,
        })
        window.browserShell.chatTurnUnsubscribe({ turnId, conversationId, subscriptionId })
        subscriptionId = null
      }
    })
    .catch((error) => {
      warnChatSend('chat-turn-observer:subscribe-failed', {
        turnId,
        conversationId,
        source,
        message: error instanceof Error ? error.message : String(error),
      })
    })

  return {
    release() {
      disposed = true
      debugChatSend('chat-turn-observer:release', {
        turnId,
        conversationId,
        source,
        subscriptionId,
        awaitingAck: subscriptionId === null,
      })
      if (!subscriptionId) return
      window.browserShell.chatTurnUnsubscribe({ turnId, conversationId, subscriptionId })
      subscriptionId = null
    },
  }
}

/**
 * Attach browser-control authority to one mounted chat surface. This is kept
 * separate from event observation so a background transport can continue
 * receiving turn output after its visible surface closes without keeping the
 * browser-control lease active.
 */
export function attachBrowserShellChatTurnControl(
  turnId: string,
  conversationId: string,
  surfaceId: string,
  source: BrowserShellChatTurnSubscriptionSource = 'unknown',
): BrowserShellChatTurnSubscription {
  let attachmentId: string | null = null
  let disposed = false

  debugChatSend('chat-turn-control:attach-request', {
    turnId,
    conversationId,
    surfaceId,
    source,
  })

  void window.browserShell.chatTurnControlAttach({ turnId, conversationId, surfaceId })
    .then((response) => {
      debugChatSend('chat-turn-control:attach-ack', {
        turnId,
        conversationId,
        surfaceId,
        source,
        ok: response?.ok ?? false,
        active: response?.active ?? false,
        hasAttachmentId: Boolean(response?.attachmentId),
        disposed,
      })
      if (!response?.ok || response.active === false || !response.attachmentId) {
        return
      }
      attachmentId = response.attachmentId
      if (disposed) {
        debugChatSend('chat-turn-control:detach-after-late-ack', {
          turnId,
          conversationId,
          surfaceId,
          source,
          attachmentId,
        })
        window.browserShell.chatTurnControlDetach({
          turnId,
          conversationId,
          surfaceId,
          attachmentId,
        })
        attachmentId = null
      }
    })
    .catch((error) => {
      warnChatSend('chat-turn-control:attach-failed', {
        turnId,
        conversationId,
        surfaceId,
        source,
        message: error instanceof Error ? error.message : String(error),
      })
    })

  return {
    release() {
      disposed = true
      debugChatSend('chat-turn-control:release', {
        turnId,
        conversationId,
        surfaceId,
        source,
        attachmentId,
        awaitingAck: attachmentId === null,
      })
      if (!attachmentId) return
      window.browserShell.chatTurnControlDetach({
        turnId,
        conversationId,
        surfaceId,
        attachmentId,
      })
      attachmentId = null
    },
  }
}
