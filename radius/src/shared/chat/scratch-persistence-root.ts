export function scratchPersistenceRootForConversation(conversationId: string,
  options: { profileId?: string | null; browsingSessionId?: string | null } = {}): string {
  const profile = options.profileId?.trim() || 'default-profile'
  const browsing = options.browsingSessionId?.trim() || 'conversation'
  return `browser-shell:scratch:${profile}:${browsing}:${conversationId}`
}
