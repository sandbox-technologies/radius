import type { ChatInputQueueFeature } from '@inspector/chat-ui'
import type { ChatPageQueuedMessageSnapshot } from '@shared/internal-pages/contracts/chat'
import type { ChatPageBridge } from './use-chat-page-bridge'

type HostQueueOptions = Pick<ChatPageBridge,
  'hostQueuedMessages' | 'pendingUserMessages' | 'setPendingUserMessages' | 'resolvedChatId' | 'postChatCommand'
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
  hostQueuedMessages, pendingUserMessages, setPendingUserMessages, resolvedChatId, postChatCommand,
  confirmedClientMessageIds, isStreaming, canSteerActiveTurn, activeTurnId, activeTurnIndex, restoreQueuedMessage,
}: HostQueueOptions): ChatInputQueueFeature {
  // Host-owned queue: chips project the host store; every mutation is a
  // command. Edits restore the host's sanitized composer snapshot into
  // this surface's local draft and attachment state. The full prepared
  // send remains host-side for queue draining and steering.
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
      postChatCommand({ type: 'queue-remove', chatId: resolvedChatId, queuedMessageId: id })
    },
    onEdit: (id: string) => {
      const queued = hostQueuedMessages?.[hostQueuedMessages.length - 1]
      if (!queued || queued.id !== id || !resolvedChatId) return
      postChatCommand({ type: 'queue-remove', chatId: resolvedChatId, queuedMessageId: id })
      restoreQueuedMessage(queued)
    },
    onSteer: !canSteer ? undefined : (id: string) => {
      const queued = hostQueuedMessages?.find((message) => message.id === id)
      if (!queued || queued.steerBlockedReason || !resolvedChatId || confirmedClientMessageIds.has(id)) return
      showQueuedSteer(queued, { setPendingUserMessages, activeTurnId, activeTurnIndex })
      postChatCommand({
        type: 'queue-steer',
        chatId: resolvedChatId,
        queuedMessageId: id,
      })
    },
    onTurnOffQueueing: () => {
      if (!resolvedChatId) return
      postChatCommand({ type: 'queue-clear', chatId: resolvedChatId })
    },
  }
}
