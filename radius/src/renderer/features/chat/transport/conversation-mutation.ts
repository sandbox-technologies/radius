import type {
  BrowserTabAttachmentDescriptor,
  ChatAttachment,
  MentionContextDescriptor,
} from '@inspector/contracts'
import type { ConversationMutation } from '@shared/internal-pages/contracts/chat'
import type { BrowserShellChatQuoteAttachment, BrowserShellRuntimeSelection } from '@shared/chat/contracts'
import { isBrowserShellPermissionMode } from '@shared/chat/agent-permission-settings'
import { isRuntimeIntelligenceLevel, isRuntimeSpeed } from '@shared/agent-runtime/model-controls'

type InternalPageMessagePayload = Record<string, unknown>

function toMessagePayload(payload: unknown): InternalPageMessagePayload {
  return payload !== null && typeof payload === 'object' ? payload as InternalPageMessagePayload : {}
}

function toChatAttachments(value: unknown): ChatAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined
  const attachments = value.filter((item): item is ChatAttachment => (
    item !== null &&
    typeof item === 'object' &&
    typeof (item as Partial<ChatAttachment>).originalName === 'string'
  ))
  return attachments.length > 0 ? attachments : undefined
}

function toQuoteAttachments(value: unknown): BrowserShellChatQuoteAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined
  const attachments = value.flatMap((item) => {
    const record = toMessagePayload(item)
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    const text = typeof record.text === 'string' ? record.text.trim().slice(0, 20_000) : ''
    return id && text ? [{ id, text }] : []
  }).slice(0, 10)
  return attachments.length > 0 ? attachments : undefined
}

function toTabAttachments(value: unknown): BrowserTabAttachmentDescriptor[] | undefined {
  if (!Array.isArray(value)) return undefined
  const attachments = value.filter((item): item is BrowserTabAttachmentDescriptor => (
    item !== null &&
    typeof item === 'object' &&
    Array.isArray((item as Partial<BrowserTabAttachmentDescriptor>).tabIds)
  ))
  return attachments.length > 0 ? attachments : undefined
}

function toRuntimeSelectionPatch(value: unknown): Partial<BrowserShellRuntimeSelection> | undefined {
  const record = toMessagePayload(value)
  const patch: Partial<BrowserShellRuntimeSelection> = {}
  if (typeof record.provider === 'string' && record.provider.trim()) {
    patch.provider = record.provider.trim() as BrowserShellRuntimeSelection['provider']
  }
  if (typeof record.model === 'string' && record.model.trim()) {
    patch.model = record.model.trim()
  }
  if (typeof record.credentialSource === 'string' && record.credentialSource.trim()) {
    patch.credentialSource = record.credentialSource.trim()
  }
  if (typeof record.intelligenceLevel === 'string' && isRuntimeIntelligenceLevel(record.intelligenceLevel)) {
    patch.intelligenceLevel = record.intelligenceLevel
  }
  if (typeof record.speed === 'string' && isRuntimeSpeed(record.speed)) {
    patch.speed = record.speed
  }
  if (record.agentExecutionMode === 'project' || record.agentExecutionMode === 'no-project-browsing') {
    patch.agentExecutionMode = record.agentExecutionMode
  }
  if (record.chatMode === 'agent' || record.chatMode === 'plan') {
    patch.chatMode = record.chatMode
  }
  if (isBrowserShellPermissionMode(record.permissionMode)) {
    patch.permissionMode = record.permissionMode
  }
  if (typeof record.revision === 'number' && Number.isFinite(record.revision)) {
    patch.revision = record.revision
  }
  return Object.keys(patch).length > 0 ? patch : undefined
}

export function parseConversationMutation(payload: unknown): ConversationMutation | null {
  const message = toMessagePayload(payload)
  const { type } = message
  if ((type === 'send' || type === 'steer' || type === 'queue') && typeof message.conversationId === 'string') {
    const text = typeof message.text === 'string' ? message.text : ''
    if (!text.trim()) return null
    const runtime = toRuntimeSelectionPatch(message.runtime)
    const imageAttachments = toChatAttachments(message.imageAttachments)
    const quoteAttachments = toQuoteAttachments(message.quoteAttachments)
    const tabAttachments = toTabAttachments(message.tabAttachments)
    const content = {
      conversationId: message.conversationId,
      text,
      ...(typeof message.clientMessageId === 'string' ? { clientMessageId: message.clientMessageId } : {}),
      ...(runtime ? { runtime } : {}),
      ...(typeof message.htmlContent === 'string' ? { htmlContent: message.htmlContent } : {}),
      ...(Array.isArray(message.mentionContexts)
        ? { mentionContexts: message.mentionContexts as MentionContextDescriptor[] }
        : {}),
      ...(imageAttachments ? { imageAttachments } : {}),
      ...(quoteAttachments ? { quoteAttachments } : {}),
      ...(tabAttachments ? { tabAttachments } : {}),
    }
    if (type === 'queue') {
      return { type, ...content, ...(typeof message.inputText === 'string' ? { inputText: message.inputText } : {}) }
    }
    const preserveDraft = message.preserveDraft === true ? { preserveDraft: true } : {}
    if (type === 'steer') {
      return {
        type, ...content, ...preserveDraft,
        ...(typeof message.expectedTurnId === 'string' ? { expectedTurnId: message.expectedTurnId } : {}),
      }
    }
    const { messageIndex, messageId } = toMessagePayload(message.resubmit)
    return {
      type, ...content, ...preserveDraft,
      ...(message.codexContextRecovery === 'image-limit' ? { codexContextRecovery: 'image-limit' as const } : {}),
      ...(typeof messageIndex === 'number'
        ? { resubmit: { messageId: typeof messageId === 'string' ? messageId : '', messageIndex: Math.max(0, Math.floor(messageIndex)) } }
        : {}),
    }
  }
  if (
    (type === 'queue-steer' || type === 'queue-remove')
    && typeof message.conversationId === 'string'
    && typeof message.queuedMessageId === 'string'
  ) {
    return { type, conversationId: message.conversationId, queuedMessageId: message.queuedMessageId }
  }
  if ((type === 'queue-clear' || type === 'cancel') && typeof message.conversationId === 'string') {
    return { type, conversationId: message.conversationId }
  }
  if (type === 'select-runtime' && typeof message.conversationId === 'string') {
    const runtime = toRuntimeSelectionPatch(message.runtime)
    if (runtime) return { type, conversationId: message.conversationId, runtime, userPick: message.userPick === true }
  }
  return null
}
