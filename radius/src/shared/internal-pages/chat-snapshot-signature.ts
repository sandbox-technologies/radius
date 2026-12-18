import type { ChatPageSnapshot } from './contracts/chat'

type Field = string | number | boolean | null | undefined | symbol
export type ChatSnapshotSignature = readonly Field[]

export function sameChatSnapshot(previous: ChatSnapshotSignature | undefined, next: ChatSnapshotSignature): boolean {
  return !!previous && previous.length === next.length && previous.every((value, index) => value === next[index])
}

export function computeChatSnapshotSignature(payload: ChatPageSnapshot): ChatSnapshotSignature {
  const s = payload.session
  const g = payload.surface?.git
  const seed = payload.composer?.pendingSeed
  const fields: Field[] = [
    payload.route?.chatId ?? '',
    payload.route?.exists ? 1 : 0,
    payload.route?.label ?? '',
    payload.presentation?.surfaceId, payload.presentation?.surfaceKind,
    payload.presentation?.browserTabId, payload.presentation?.browserViewId,
    s?.messageCount, s?.isStreaming ? 1 : 0,
    s?.faviconStatus ?? '',
    payload.composer?.draft, seed?.prompt, seed?.htmlContent,
    seed?.mentionContexts?.length, seed?.imageAttachments?.length,
    payload.surface?.project?.projectPath, g?.currentBranch, g?.status, g?.branches?.length,
    payload.context?.identity?.sessionId, payload.context?.currentBrowserTab?.tabId,
    payload.runtime?.provider, payload.runtime?.model, payload.runtime?.intelligenceLevel,
    payload.runtime?.speed, payload.runtime?.agentExecutionMode, payload.runtime?.chatMode,
    payload.runtime?.permissionMode, payload.runtime?.revision,
    payload.conversation?.label, payload.conversation?.createdAt, payload.conversation?.lastUsedAt,
    payload.conversation?.lastMessageAt,
    payload.context?.openBrowserTabs?.length ?? 0,
  ]
  // Preserve a detached ordered vector, not a list the host may mutate in place.
  // Only an exact match within the same tab, view and profile retains identity.
  const identity = payload.context?.identity
  const openTabs: Field[] = [
    payload.conversation?.browserTabId, payload.presentation?.browserTabId, payload.presentation?.browserViewId,
    identity?.browserTabId, identity?.profileId, identity?.browsingSessionId, identity?.conversationId,
    payload.context?.browserViewContext?.id,
  ]
  for (const tab of payload.context?.openBrowserTabs ?? []) {
    openTabs.push(tab.tabId, tab.browserTabId, tab.title, tab.url, tab.favicon)
  }
  fields.push(payload.composer?.queuedMessages?.length)
  for (const entry of payload.composer?.queuedMessages ?? []) {
    fields.push(entry.id, entry.text, entry.inputText, entry.html, entry.steerError,
      entry.steerBlockedReason, entry.imageAttachments?.length, entry.quoteAttachments?.length,
      entry.mentionContexts?.length, entry.runtime?.provider, entry.runtime?.model)
  }
  return fields.concat(openTabs)
}
