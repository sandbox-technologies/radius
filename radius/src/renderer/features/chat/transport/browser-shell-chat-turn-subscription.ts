import { debugChatSend, warnChatSend } from '../debug/chat-send-debug-log'

export type BrowserShellChatTurnSubscription = {
  release(): void
}

export type BrowserShellChatTurnSubscriptionSource =
  | 'transport'
  | 'host-api-surface'
  | 'unknown'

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
