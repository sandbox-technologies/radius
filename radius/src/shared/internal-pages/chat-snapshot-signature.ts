import type { ChatPageSnapshot } from './contracts/chat'

type Field = string | number | boolean | null | undefined
export type ChatSnapshotSignature = readonly Field[]

export function sameChatSnapshot(previous: ChatSnapshotSignature | undefined, next: ChatSnapshotSignature): boolean {
  return previous?.length === next.length && next.every((value, index) => value === previous[index])
}

// Keep scalar values, including references to immutable strings, instead of
// retaining mutable messages or serializing a second copy of the transcript.
// Counts delimit variable-length lists. Equal-sized replacements still differ.
function appendParts(fields: Field[], parts: readonly unknown[] | undefined): void {
  fields.push(parts?.length ?? 0)
  for (const part of parts ?? []) {
    const item = part as { type?: unknown; text?: unknown } | null
    fields.push(typeof item?.type === 'string' ? item.type : undefined,
      typeof item?.text === 'string' ? item.text : undefined)
  }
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
    s?.isStreaming ? 1 : 0,
    s?.faviconStatus ?? '',
    s?.errorMessage ?? '',
    s?.activeTurnId ?? '',
    s?.activeTurnIndex ?? '',
    s?.lastTurnEnd?.ok, s?.lastTurnEnd?.message,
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
  for (const tab of payload.context?.openBrowserTabs ?? []) {
    fields.push(tab.tabId, tab.browserTabId, tab.title, tab.url, tab.favicon)
  }
  fields.push(payload.composer?.queuedMessages?.length)
  for (const entry of payload.composer?.queuedMessages ?? []) {
    fields.push(entry.id, entry.text, entry.inputText, entry.html, entry.steerError,
      entry.steerBlockedReason, entry.imageAttachments?.length, entry.quoteAttachments?.length,
      entry.mentionContexts?.length, entry.runtime?.provider, entry.runtime?.model)
  }
  fields.push(s?.messages?.length ?? 0)
  for (const message of s?.messages ?? []) {
    const layout = message.metadata?.restoredTurnLayout as { revision?: string } | undefined
    const content = 'content' in message && typeof message.content === 'string' ? message.content : undefined
    fields.push(message.id, message.role, content, layout?.revision)
    appendParts(fields, message.parts)
  }
  fields.push(s?.agentRuns?.length ?? 0)
  for (const run of s?.agentRuns ?? []) {
    fields.push(run.runId, run.key, run.turnIndex)
    appendParts(fields, run.items)
  }
  return fields
}
