export type ChatTabConversation = {
  id: string
  label: string
  lastMessageAt?: number
  projectId?: string
  workspace?: { kind: 'project'; cwdPath: string; projectId: string } | { kind: 'scratch'; scratchId: string; cwdPath?: string }
}

export type ChatTabConversationRecoveryEntry = {
  profileId: string | null
  conversationId: string
  status: 'pending' | 'not-found'
  label?: string | null
}

export type ChatTabConversationLookupState = {
  conversationsByScopeId: Record<string, readonly ChatTabConversation[]>
  conversationHistoryByScopeId: Record<string, readonly ChatTabConversation[]>
}

export type ChatTabConversationMatch = {
  scopeId: string
  conversation: ChatTabConversation
}

export function findChatTabConversationMatch(
  chatId: string | null | undefined,
  state: ChatTabConversationLookupState,
): ChatTabConversationMatch | null {
  if (!chatId) return null
  for (const [scopeId, conversations] of Object.entries(state.conversationsByScopeId)) {
    const match = conversations.find((conversation) => conversation.id === chatId)
    if (match) return { scopeId, conversation: match }
  }
  for (const [scopeId, conversations] of Object.entries(state.conversationHistoryByScopeId)) {
    const match = conversations.find((conversation) => conversation.id === chatId)
    if (match) return { scopeId, conversation: match }
  }
  return null
}
