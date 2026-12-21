import { parseConversationMutation } from './conversation-mutation'
import { rendererChatContextService } from '../host/renderer-chat-context-service'
import { rendererChatRuntimeService as selections } from '../host/renderer-chat-runtime-service'
import { rendererChatConversationService as conversations } from '../host/renderer-chat-conversation-service'
import { rendererChatHostStore } from '../host/renderer-chat-host-store'
import { findConversationById } from '../host/browser-shell-chat-host-selectors'
import { resolveBrowserShellRuntimeSelection } from '../runtime/browser-shell-runtime-selection'
import { capabilitiesForRuntimeProvider } from '../runtime/browser-shell-runtime-provider-data'
import type { BrowserTabAttachmentDescriptor, ChatAttachment, MentionContextDescriptor } from '@inspector/contracts'
import type {
  BrowserShellChatTurnStartRequest,
  BrowserShellChatContextPayload,
  BrowserShellChatQuoteAttachment,
  BrowserShellRuntimeSelection,
} from '@shared/chat/contracts'
import { startChatSubmissionTrace } from '@renderer/lib/observability/chat-submission-trace'
import { stripTransientAttachmentData } from '../input/browser-shell-image-attachments'
import { pageReferencesFromTabAttachments } from '../input/browser-shell-page-references'
import { runtimeSelectionForProviderExecution } from '../runtime/browser-shell-runtime-selection'
import { chatSteerBlockReason } from '../host/chat-steer-policy'

export interface PageChatMessageEnvelope {
  clientMessageId?: string
  text: string
  displayText: string
  inputText?: string
  htmlContent?: string
  mentionContexts?: MentionContextDescriptor[]
  imageAttachments?: ChatAttachment[]
  quoteAttachments?: BrowserShellChatQuoteAttachment[]
  tabAttachments?: BrowserTabAttachmentDescriptor[]
  /** Present only when this message carries an explicit per-message pick. */
  runtime?: BrowserShellRuntimeSelection
}

export function enqueuePageChatMessage(context: BrowserShellChatContextPayload, message: PageChatMessageEnvelope) {
  return submitPageMessage(context, message, { queue: true })
}

export async function submitPageMessage(
  context: BrowserShellChatContextPayload,
  message: PageChatMessageEnvelope,
  options: { steer?: { strict?: boolean; expectedTurnId?: string }; queue?: boolean; replacesMessageId?: string; codexContextRecovery?: 'image-limit' } = {},
) {
  const requestId = message.clientMessageId || crypto.randomUUID()
  const { scopeId, sessionId, conversationId, cwdPath } = context.identity
  const runtime = runtimeSelectionForProviderExecution(context.runtime)
  const { model, provider, credentialSource, intelligenceLevel, speed, agentExecutionMode } = runtime
  const { currentBrowserTab, visibleBrowserTabs, browserViewContext, openBrowserTabs, browserUrl, surfaceMode } =
    context
  const { mentionContexts, imageAttachments, tabAttachments, quoteAttachments, htmlContent } = message
  const metadata = {
    provider,
    model,
    clientMessageId: requestId,
    htmlContent,
    quoteAttachments,
    codexContextRecovery: options.codexContextRecovery,
    pageReferences: pageReferencesFromTabAttachments(tabAttachments ?? []),
    imageAttachments: stripTransientAttachmentData(imageAttachments ?? []),
  }
  const trace = startChatSubmissionTrace(requestId)
  try {
    const request: BrowserShellChatTurnStartRequest = {
      requestId,
      sessionId,
      conversationId,
      context: { ...context, runtime },
      ...(runtime.permissionMode !== context.runtime.permissionMode
        ? { selectedPermissionMode: context.runtime.permissionMode } : {}),
      trace: trace.trace,
      chatTitle: message.displayText.slice(0, 100),
      request: {
        id: sessionId,
        scopeId,
        cwdPath: cwdPath ?? undefined,
        model,
        provider,
        credentialSource,
        intelligenceLevel,
        speed,
        agentExecutionMode,
        currentBrowserTab,
        visibleBrowserTabs,
        browserViewContext,
        openBrowserTabs,
        browserUrl,
        surfaceMode,
        mentionContexts,
        attachments: imageAttachments,
        tabAttachments,
        ...(options.replacesMessageId
          ? { restartPolicy: 'replace-active', replacesMessageId: options.replacesMessageId }
          : {}),
        messages: [
          {
            id: requestId,
            role: 'user',
            parts: [{ type: 'text', text: message.text }],
            metadata,
            createdAt: Date.now(),
          },
        ],
      },
      ...(options.queue
        ? {
            queue: {
              id: requestId,
              text: message.displayText,
              inputText: message.inputText ?? message.displayText,
              html: htmlContent ?? '',
              quoteAttachments: quoteAttachments ?? [],
              imageAttachments: metadata.imageAttachments,
              steerBlockedReason: chatSteerBlockReason(message) ?? undefined,
              mentionContexts,
              runtime: message.runtime,
            },
          }
        : {}),
    }
    const result = await window.browserShell.chatWrite({ type: 'submit', steer: options.steer, request })
    if (!result.ok) throw Error(result.error ?? 'Could not start the conversation.')
    trace.finish(true)
    return result
  } catch (error) {
    trace.finish(false)
    throw error
  }
}

/** Only the trusted desktop supplies workspace, browser and execution context.
 * The native tab is optional context, never a delivery address. */
export async function admitConversationMutation(input: unknown, conversationId: string, tabId?: number) {
  const command = parseConversationMutation(input)
  if (!command || command.conversationId !== conversationId) throw Error('Invalid conversation command')
  const shell = window.browserShell
  switch (command.type) {
    case 'cancel': return shell.chatWrite(command)
    case 'queue-clear': return shell.chatWrite({ type: 'queue', command: { conversationId, action: 'clear' } })
    case 'queue-remove':
    case 'queue-steer':
      return shell.chatWrite({ type: 'queue', command: {
        conversationId, action: command.type === 'queue-remove' ? 'remove' : 'steer', id: command.queuedMessageId,
      } })
  }
  const state = rendererChatHostStore.getSnapshot()
  const browserTabId = tabId ?? Number(Object.keys(state.activeConversationIdByBrowserTabId)
    .find(key => state.activeConversationIdByBrowserTabId[Number(key)] === conversationId) ?? -1)
  const found = findConversationById(state, conversationId)
  const selected = found ? { ...found, browserTabId }
    : await conversations.recoverConversationForTab({ browserTabId, conversationId }, () => {
        const current = rendererChatHostStore.getSnapshot().activeConversationIdByBrowserTabId[browserTabId]
        return !current || current === conversationId
      })
  const context = rendererChatContextService.resolveChatContext(selected)
  if (!context) throw Error('This conversation is unavailable.')
  if (command.type === 'select-runtime') {
    selections.setRuntimeSelection(conversationId, command.runtime, false)
    const runtime = selections.getRuntimeSelection(conversationId)
    if (command.userPick) selections.recordRuntimePick({ conversationId, browserTabId }, runtime)
    return shell.chatWrite({ type: 'select-runtime', identity: context.identity, runtime: selections.getRuntimeChoice(conversationId) })
  }
  const patch = command.runtime
  if (patch && (patch.revision === undefined || patch.revision >= (context.runtime.revision ?? 0))) {
    context.runtime = resolveBrowserShellRuntimeSelection({ patch: { ...context.runtime, ...patch } })
    context.capabilities = capabilitiesForRuntimeProvider(context.runtime.provider)
  }
  const text = command.text.trim()
  const inputText = command.type === 'queue' ? (command.inputText ?? text).trim() : text
  const result = await submitPageMessage(context, {
    ...command, runtime: patch ? context.runtime : undefined, text, inputText, displayText: inputText || 'Attachment',
  }, command.type === 'send'
    ? { replacesMessageId: command.resubmit?.messageId, codexContextRecovery: command.codexContextRecovery }
    : { queue: true, steer: command.type === 'steer'
      ? { strict: command.preserveDraft, expectedTurnId: command.expectedTurnId } : undefined })
  if (command.type === 'send' && !command.preserveDraft && browserTabId >= 0 &&
      rendererChatHostStore.getSnapshot().activeConversationIdByBrowserTabId[browserTabId] === conversationId) {
    conversations.clearPendingSeedForBrowserTab(browserTabId)
  }
  return result
}
