import type { ChatInputQueueFeature } from '@inspector/chat-ui'
import type { ChatPageQueuedMessageSnapshot } from '@shared/internal-pages/contracts/chat'
import type { ChatPageBridge } from './use-chat-page-bridge'

type HostQueueOptions = Pick<ChatPageBridge,
  'hostQueuedMessages' | 'pendingUserMessages' | 'setPendingUserMessages' | 'resolvedChatId' | 'mutateConversation'
> & {
  isStreaming: boolean
  canSteerActiveTurn: boolean
  activeTurnId?: string | null
  activeTurnIndex?: number | null
  restoreQueuedMessage: (message: ChatPageQueuedMessageSnapshot) => void
}

export function showQueuedSteer(
  queued: ChatPageQueuedMessageSnapshot,
  clientMessageId: string,
  { setPendingUserMessages, activeTurnId, activeTurnIndex }: Pick<HostQueueOptions,
    'setPendingUserMessages' | 'activeTurnId' | 'activeTurnIndex'>,
) {
  const createdAt = Date.now()
  setPendingUserMessages(current => current.some(message => message.clientMessageId === clientMessageId)
    ? current
    : [...current, {
        clientMessageId,
        queuedMessageId: queued.id,
        displayText: queued.text,
        htmlContent: queued.html.trim() ? queued.html : undefined,
        createdAt,
        imageAttachments: queued.imageAttachments,
        quoteAttachments: queued.quoteAttachments,
        providerId: queued.runtime?.provider,
        modelId: queued.runtime?.model,
        delivery: 'steer',
        turnId: activeTurnId ?? undefined,
        turnIndex: activeTurnIndex ?? undefined,
      }])
}

export function createHostQueueFeature({
  hostQueuedMessages, pendingUserMessages, setPendingUserMessages, resolvedChatId, mutateConversation,
  isStreaming, canSteerActiveTurn, activeTurnId, activeTurnIndex, restoreQueuedMessage,
}: HostQueueOptions): ChatInputQueueFeature {
  // The daemon keeps the prepared request. Editing restores only the composer snapshot.
  return {
    messages: (hostQueuedMessages ?? [])
      .filter(message => !pendingUserMessages.some(pending => pending.queuedMessageId === message.id))
      .map((message) => ({
        id: message.id,
        text: message.text,
        steerBlockedReason: message.steerBlockedReason,
        steerError: message.steerError,
      })),
    onDelete: (id: string) => {
      if (!resolvedChatId) return
      mutateConversation({ type: 'queue-remove', conversationId: resolvedChatId, queuedMessageId: id })
    },
    onEdit: async (id: string) => {
      const queued = hostQueuedMessages?.[hostQueuedMessages.length - 1]
      if (!queued || queued.id !== id || !resolvedChatId) return
      const result = await mutateConversation({ type: 'queue-remove', conversationId: resolvedChatId, queuedMessageId: id })
      if (result.ok) restoreQueuedMessage(queued)
    },
    onSteer: async (id: string) => {
      const queued = hostQueuedMessages?.find((message) => message.id === id)
      if (!queued || !resolvedChatId) return
      if (isStreaming && !canSteerActiveTurn) {
        // Turn is settling — leave it queued to drain as the next turn.
        return
      }
      const clientMessageId = queued.id
      if (isStreaming) showQueuedSteer(queued, clientMessageId, {
        setPendingUserMessages, activeTurnId, activeTurnIndex,
      })
      const result = await mutateConversation({
        type: 'queue-steer',
        conversationId: resolvedChatId,
        queuedMessageId: id,
      })
      if (!result.ok) setPendingUserMessages(current => current.filter(message => message.clientMessageId !== clientMessageId))
    },
    onTurnOffQueueing: () => {
      if (!resolvedChatId) return
      mutateConversation({ type: 'queue-clear', conversationId: resolvedChatId })
    },
  }
}
