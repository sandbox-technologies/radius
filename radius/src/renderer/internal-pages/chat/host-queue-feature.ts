import type { ChatInputQueueFeature } from '@inspector/chat-ui'
import type { ChatPageQueuedMessageSnapshot } from '@shared/internal-pages/contracts/chat'
import type { ChatPageBridge } from './use-chat-page-bridge'

type HostQueueOptions = Pick<ChatPageBridge,
  'hostQueuedMessages' | 'pendingUserMessages' | 'setPendingUserMessages' | 'resolvedChatId' | 'mutateConversation'
> & {
  confirmedClientMessageIds: ReadonlySet<string>
  isStreaming: boolean
  canSteerActiveTurn: boolean
  activeTurnId?: string | null
  activeTurnIndex?: number | null
  restoreQueuedMessage: (message: ChatPageQueuedMessageSnapshot) => void
}

// Hold only display references until confirmation. The queue removal and the
// transcript update can reach this surface in either order.
function showQueuedSteer(
  queued: ChatPageQueuedMessageSnapshot,
  { setPendingUserMessages, activeTurnId, activeTurnIndex }: Pick<HostQueueOptions,
    'setPendingUserMessages' | 'activeTurnId' | 'activeTurnIndex'>,
) {
  const createdAt = Date.now()
  setPendingUserMessages(current => current.some(message => message.clientMessageId === queued.id)
    ? current
    : [...current, {
        clientMessageId: queued.id,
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
  confirmedClientMessageIds, isStreaming, canSteerActiveTurn, activeTurnId, activeTurnIndex, restoreQueuedMessage,
}: HostQueueOptions): ChatInputQueueFeature {
  // The daemon keeps the prepared request. Editing restores only the composer snapshot.
  const canSteer = resolvedChatId && isStreaming && canSteerActiveTurn &&
    !pendingUserMessages.some(message => message.delivery === 'steer')
  return {
    messages: (hostQueuedMessages ?? [])
      .filter(message => !confirmedClientMessageIds.has(message.id) &&
        !pendingUserMessages.some(pending => pending.clientMessageId === message.id))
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
    onSteer: !canSteer ? undefined : async (id: string) => {
      const queued = hostQueuedMessages?.find((message) => message.id === id)
      if (!queued || queued.steerBlockedReason || !resolvedChatId || confirmedClientMessageIds.has(id)) return
      showQueuedSteer(queued, { setPendingUserMessages, activeTurnId, activeTurnIndex })
      const result = await mutateConversation({
        type: 'queue-steer',
        conversationId: resolvedChatId,
        queuedMessageId: id,
      })
      if (!result.ok) setPendingUserMessages(current => current.filter(message => message.clientMessageId !== id))
    },
    onTurnOffQueueing: () => {
      if (!resolvedChatId) return
      mutateConversation({ type: 'queue-clear', conversationId: resolvedChatId })
    },
  }
}
