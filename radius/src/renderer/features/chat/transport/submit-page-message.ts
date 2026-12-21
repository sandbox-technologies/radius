import type { BrowserTabAttachmentDescriptor, ChatAttachment, MentionContextDescriptor } from '@inspector/contracts'
import type {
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
  steerError?: string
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
  options: { queue?: boolean; replacesMessageId?: string; codexContextRecovery?: 'image-limit' } = {},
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
    const result = await window.browserShell.chatTurnStart({
      requestId,
      sessionId,
      conversationId,
      context: { ...context, runtime },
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
              steerError: message.steerError,
              mentionContexts,
              runtime: message.runtime,
            },
          }
        : {}),
    })
    if (!result.ok) throw Error(result.error ?? 'Could not start the conversation.')
    trace.finish(true)
    return result
  } catch (error) {
    trace.finish(false)
    throw error
  }
}
