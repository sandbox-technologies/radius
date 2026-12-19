import * as React from 'react'

import type {
  ChatPageCommand,
  ChatPageSnapshot,
} from '@shared/internal-pages/contracts/chat'

function isGenericChatLabel(label: string | null | undefined, userMessage: string, pendingSeed?: string | null): boolean {
  const trimmed = label?.trim()
  if (!trimmed) return true
  const genericLabels = new Set([
    'New Chat',
    'New chat',
    'Chat',
    userMessage.trim(),
    pendingSeed?.trim(),
  ].filter(Boolean))
  return genericLabels.has(trimmed)
}

function hasConfirmedMessages(snapshot: ChatPageSnapshot): boolean {
  return (snapshot.session?.messageCount ?? 0) > 0
}

export function shouldRequestChatTitle(snapshot: ChatPageSnapshot | null, userMessage: string): boolean {
  if (!snapshot) return true
  if (hasConfirmedMessages(snapshot)) return false

  const currentLabel = snapshot.conversation?.label ?? snapshot.route.label
  const pendingSeed = snapshot.composer?.pendingSeed?.prompt ?? null
  return isGenericChatLabel(currentLabel, userMessage, pendingSeed)
}

export function useChatTitleRequest({
  chatId,
  snapshot,
  postChatCommand,
}: {
  chatId: string | null
  snapshot: ChatPageSnapshot | null
  postChatCommand: (command: ChatPageCommand) => void
}): (userMessage: string) => void {
  const requestedChatIdsRef = React.useRef<Set<string>>(new Set())

  return React.useCallback((userMessage: string) => {
    const activeChatId = snapshot?.route.chatId ?? chatId
    const trimmed = userMessage.trim()
    if (!activeChatId || !trimmed) return
    if (requestedChatIdsRef.current.has(activeChatId)) return
    if (!shouldRequestChatTitle(snapshot, trimmed)) return

    requestedChatIdsRef.current.add(activeChatId)
    postChatCommand({
      type: 'generate-title',
      chatId: activeChatId,
      userMessage: trimmed,
    })
  }, [chatId, postChatCommand, snapshot])
}
