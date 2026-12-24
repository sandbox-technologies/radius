import type { ChatPageQueuedMessageSnapshot } from '@shared/internal-pages/contracts/chat'
import { createHostQueueFeature } from './host-queue-feature'
import type { ChatAttachment } from '@inspector/contracts'
import type { ChatInputEditorContent } from '@inspector/chat-ui'
import React from 'react'
import { pageReferencesFromTabAttachments } from '@renderer/features/chat/input/browser-shell-page-references'
import { focusPageEditor } from '../shared/page-editor-focus'
import { pageFocus } from '../shared/page-focus'
import { chatSteerBlockReason } from '@renderer/features/chat/host/chat-steer-policy'
import { prepareChatMessage } from './chat-message-content'
import {
  materializeImageAttachmentsForSend, persistImageAttachmentDataUrls, stripTransientAttachmentData,
  type BrowserShellImageAttachment,
} from '@renderer/features/chat/input/browser-shell-image-attachments'
import { loadChatPageState, saveChatPageState } from './chat-page-state'
import { warnChatSend } from '@renderer/features/chat/debug/chat-send-debug-log'
import { type QueuedComposerMessage, type ChatComposerState } from './use-chat-composer-state'
import { buildTabAttachments, createClientMessageId, runtimeCommandSnapshot } from './chat-send-payload'
import {
  clearEditorContent, joinEditorHtmlFragments, editorHtmlFromContent,
  type BrowserShellRichEditorHandle,
} from './chat-editor-content'
import type { ChatPageBridge } from './use-chat-page-bridge'
import type { ChatRuntimeSelection } from './use-chat-runtime-selection'
import type { ChatAttachments } from './use-chat-attachments'
import type { ChatFocus } from './use-chat-focus'
import type { ChatHistory } from './use-chat-history'
import type { ChatModelControls } from './use-chat-model-controls'

export type ChatQueue = ReturnType<typeof useChatQueue>

export function useChatQueue({
  bridge, selection, attachmentState, composerState, focus, history, controls,
}: {
  bridge: ChatPageBridge
  selection: Pick<ChatRuntimeSelection, 'runtimeForModelSelection'>
  attachmentState: Pick<ChatAttachments, 'getMentionContexts' | 'consumePageContext' | 'updateDraft' | 'restoreQueuedPageContext'>
  composerState: ChatComposerState
  focus: Pick<ChatFocus, 'editorRef' | 'omnibarFocusLeaseRef'>
  history: Pick<ChatHistory, 'isStreaming' | 'canSteerActiveTurn' | 'confirmedClientMessageIds'>
  controls: Pick<ChatModelControls, 'handleModelChange'>
}) {
  const {
    resolvedChatId, surfaceId, mutateConversation, setPendingUserMessages, surfaceTurns: { activeTurnId, activeTurnIndex },
    hostQueuedMessages, pendingUserMessages, pageDraft,
  } = bridge
  const { runtimeForModelSelection } = selection
  const {
    getMentionContexts, consumePageContext, updateDraft, restoreQueuedPageContext,
  } = attachmentState
  const {
    attachments, quoteAttachments, clearQuoteAttachments, draftHtmlRef, setQuoteAttachments, setRecoveryRetryError,
  } = composerState
  const { editorRef, omnibarFocusLeaseRef } = focus
  const { isStreaming, canSteerActiveTurn, confirmedClientMessageIds } = history
  const { handleModelChange } = controls

  // Keep the original input alongside the prepared message for queue edits.
  const postQueueCommand = React.useCallback(async (
    queued: QueuedComposerMessage,
  ): Promise<boolean> => {
    if (!resolvedChatId) return false
    const { combinedMessage } = prepareChatMessage(
      queued.inputText, queued.imageAttachments, queued.quoteAttachments,
    )
    if (!combinedMessage) return false
    const tabAttachments = buildTabAttachments(queued.mentionContexts)
    const result = await mutateConversation({
      type: 'queue',
      conversationId: resolvedChatId,
      clientMessageId: createClientMessageId(),
      // Only stamp a runtime for an explicit per-message model pick. The host
      // snapshots its session runtime at enqueue anyway; presence here is the
      // marker that lets edit restore the pick and steer re-stamp it.
      ...(queued.modelSelection
        ? { runtime: runtimeCommandSnapshot(runtimeForModelSelection(queued.modelSelection)) }
        : {}),
      text: combinedMessage,
      inputText: queued.inputText,
      ...(queued.html.trim() ? { htmlContent: queued.html } : {}),
      ...(queued.mentionContexts.length ? { mentionContexts: queued.mentionContexts } : {}),
      ...(queued.imageAttachments.length ? { imageAttachments: queued.imageAttachments } : {}),
      ...(queued.quoteAttachments.length ? { quoteAttachments: queued.quoteAttachments } : {}),
      ...(tabAttachments.length ? { tabAttachments } : {}),
    })
    if (!result.ok) setRecoveryRetryError({ chatId: resolvedChatId, message: result.error ?? 'Could not queue message.' })
    return result.ok
  }, [mutateConversation, resolvedChatId, runtimeForModelSelection, setRecoveryRetryError])

  /** Put a message back in the composer, ahead of anything typed since. */
  const restoreQueuedMessage = React.useCallback((queued: Omit<ChatPageQueuedMessageSnapshot, 'id' | 'text'>) => {
    const draft = pageDraft.getSnapshot()
    const nextDraft = [queued.inputText, draft]
      .map(part => part.trim())
      .filter(Boolean)
      .join('\n\n')
    const restoredHtml = joinEditorHtmlFragments(
      editorHtmlFromContent(queued.html, queued.inputText),
      draft.trim() ? editorHtmlFromContent(draftHtmlRef.current, draft) : '',
    )
    updateDraft(nextDraft)
    restoreQueuedPageContext(queued.mentionContexts ?? [])
    if (queued.imageAttachments.length > 0) {
      void attachments.restoreAttachments(queued.imageAttachments)
    }
    setQuoteAttachments((current) => [...current, ...queued.quoteAttachments])
    if (queued.runtime) {
      // The message was queued with an explicit model pick — restore it
      // to the picker so the edited resend keeps the chosen model.
      handleModelChange(queued.runtime.model, {
        model: queued.runtime.model,
        provider: queued.runtime.provider,
        ...(queued.runtime.credentialSource
          ? { credentialSource: queued.runtime.credentialSource }
          : {}),
      })
    }
    const focusRevision = pageFocus.capture()
    window.requestAnimationFrame(() => {
      const editor = editorRef.current as BrowserShellRichEditorHandle | null
      editor?.commands?.setContent?.(restoredHtml || nextDraft, { emitUpdate: true })
      if (pageFocus.canFocus(focusRevision) && !omnibarFocusLeaseRef.current.isActive()) focusPageEditor(editor, 'end')
    })
  }, [
    attachments, draftHtmlRef, editorRef, handleModelChange, omnibarFocusLeaseRef,
    pageDraft, restoreQueuedPageContext, setQuoteAttachments, updateDraft,
  ])

  // The page can move to another chat, or close, while a write is pending.
  const shownChatIdRef = React.useRef<string | null>(null)
  React.useLayoutEffect(() => {
    shownChatIdRef.current = resolvedChatId
    return () => { shownChatIdRef.current = null }
  }, [resolvedChatId])

  /** Return an unsent draft to the chat it was written in. */
  const returnDraft = React.useCallback(async (
    draft: Parameters<typeof restoreQueuedMessage>[0],
    liveAttachments?: readonly BrowserShellImageAttachment[],
  ) => {
    const restore = () => {
      if (liveAttachments) attachments.returnAttachments(liveAttachments)
      restoreQueuedMessage(liveAttachments ? { ...draft, imageAttachments: [] } : draft)
    }
    if (shownChatIdRef.current === resolvedChatId) return restore()
    if (!resolvedChatId) return
    const persisted = await persistImageAttachmentDataUrls(draft.imageAttachments)
    // The user may have come back while the images were being saved.
    if (shownChatIdRef.current === resolvedChatId) return restore()
    const saved = loadChatPageState(resolvedChatId, surfaceId)?.composer
    const save = (imageAttachments: ChatAttachment[]) => saveChatPageState(resolvedChatId, { composer: {
      draft: [draft.inputText, saved?.draft ?? ''].map(part => part.trim()).filter(Boolean).join('\n\n'),
      imageAttachments: [...(saved?.imageAttachments ?? []), ...imageAttachments],
      quoteAttachments: [...(saved?.quoteAttachments ?? []), ...draft.quoteAttachments],
    } }, surfaceId)
    // An image that could not be stored comes back unchanged. Its bytes are then
    // the only copy, so keep them, unless they are too big to save with the text.
    const recoverable = persisted.map((attachment, index) => (
      attachment === draft.imageAttachments[index] ? attachment : stripTransientAttachmentData([attachment])[0]
    ))
    if (!save(recoverable)) save(stripTransientAttachmentData(persisted))
  }, [attachments, resolvedChatId, restoreQueuedMessage, surfaceId])

  /** Empty the composer as soon as its content is taken, before anything is
   * awaited: a second Enter must not send it again, and a later clear would
   * drop what the user typed in the meantime. */
  const clearComposer = React.useCallback(() => {
    updateDraft('')
    clearEditorContent(editorRef.current)
    attachments.clearAttachments()
    clearQuoteAttachments()
  }, [attachments, clearQuoteAttachments, editorRef, updateDraft])

  /** Take the composer's attachments for sending. If one cannot be read, nothing
   * is sent and the whole draft goes back. */
  const takeComposer = React.useCallback(async (
    content: ChatInputEditorContent,
    mentionContexts: QueuedComposerMessage['mentionContexts'],
  ): Promise<ChatAttachment[] | null> => {
    const taken = attachments.attachments
    clearComposer()
    const ready = await materializeImageAttachmentsForSend(taken).catch((error) => {
      warnChatSend('internal-page:queue-materialize-attachments-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      return []
    })
    if (ready.length === taken.length) return ready
    if (resolvedChatId) {
      setRecoveryRetryError({
        chatId: resolvedChatId,
        message: 'Could not read an attachment, so nothing was sent. Remove it or attach it again.',
      })
    }
    await returnDraft({
      inputText: content.text.trim(),
      html: content.html,
      mentionContexts,
      imageAttachments: taken.map(({ id, metadata }) => ready.find(attachment => attachment.id === id) ?? metadata),
      quoteAttachments: [...quoteAttachments],
      ...(content.modelSelection ? { runtime: runtimeForModelSelection(content.modelSelection) } : {}),
    }, taken)
    return null
  }, [
    attachments.attachments, clearComposer, quoteAttachments, resolvedChatId, returnDraft,
    runtimeForModelSelection, setRecoveryRetryError,
  ])

  const enqueueContent = React.useCallback(async (
    content: ChatInputEditorContent,
    mentionContexts: QueuedComposerMessage['mentionContexts'],
    imageAttachments: ChatAttachment[],
  ) => {
    const inputText = content.text.trim()
    if (!inputText && !imageAttachments.length && !quoteAttachments.length) return
    const queued = {
      inputText,
      html: content.html,
      ...(content.modelSelection ? { modelSelection: content.modelSelection } : {}),
      mentionContexts,
      imageAttachments,
      quoteAttachments: [...quoteAttachments],
    }
    const posted = postQueueCommand(queued)
    consumePageContext(mentionContexts)
    if (await posted) return
    await returnDraft({
      ...queued,
      ...(queued.modelSelection ? { runtime: runtimeForModelSelection(queued.modelSelection) } : {}),
    })
  }, [
    quoteAttachments,
    returnDraft,
    runtimeForModelSelection,
    postQueueCommand,
    consumePageContext,
  ])

  /** `before` runs once the composer is taken, so text typed while it waits stays. */
  const queueContent = React.useCallback(async (content: ChatInputEditorContent, before?: () => Promise<unknown>) => {
    const mentionContexts = getMentionContexts()
    const imageAttachments = await takeComposer(content, mentionContexts)
    if (!imageAttachments) return
    await before?.()
    await enqueueContent(content, mentionContexts, imageAttachments)
  }, [enqueueContent, getMentionContexts, takeComposer])

  const steerContent = React.useCallback(async (content: ChatInputEditorContent) => {
    const trimmed = content.text.trim()
    if (!resolvedChatId) return

    if (isStreaming && !canSteerActiveTurn) {
      // Turn is settling — queue instead of steering so it drains as the next turn.
      await queueContent(content)
      return
    }

    const mentionContexts = getMentionContexts()
    const liveAttachments = await takeComposer(content, mentionContexts)
    if (!liveAttachments) return
    const tabAttachments = buildTabAttachments(mentionContexts)
    if (chatSteerBlockReason({
      attachments: liveAttachments,
      mentionContexts,
      tabAttachments,
    })) {
      // Explicit context requires normal-turn preparation; files are prepared
      // by the steer service without changing the active turn's permissions.
      await enqueueContent(content, mentionContexts, liveAttachments)
      return
    }
    const { imageAttachmentMetadata, attachmentNote, combinedMessage } =
      prepareChatMessage(trimmed, liveAttachments, quoteAttachments)
    if (!combinedMessage) return
    const clientMessageId = createClientMessageId()
    const sendRuntime = runtimeForModelSelection(content.modelSelection)
    // Optimistically render the steer bubble inline in the active turn so it
    // shows the instant you steer — parity with the send path. Without this the
    // bubble only appears after the host injects it and streams the notice back,
    // by which time Pi's post-steer "Thinking" shimmer is already on screen
    // above where the bubble belongs (the reported initial flash). Reconciled
    // away by clientMessageId once the injected message arrives.
    setPendingUserMessages((current) => [
      ...current,
      {
        clientMessageId,
        displayText: trimmed || attachmentNote || 'Selected text',
        htmlContent: content.html.trim() ? content.html : undefined,
        createdAt: Date.now(),
        imageAttachments: imageAttachmentMetadata,
        quoteAttachments: [...quoteAttachments],
        pageReferences: pageReferencesFromTabAttachments(tabAttachments),
        providerId: sendRuntime.provider,
        modelId: sendRuntime.model,
        delivery: 'steer',
        turnId: activeTurnId ?? undefined,
        turnIndex: activeTurnIndex ?? undefined,
      },
    ])
    const result = await mutateConversation({
      type: 'steer',
      conversationId: resolvedChatId,
      clientMessageId,
      runtime: runtimeCommandSnapshot(sendRuntime),
      text: combinedMessage,
      ...(content.html.trim() ? { htmlContent: content.html } : {}),
      ...(mentionContexts.length ? { mentionContexts } : {}),
      ...(liveAttachments.length ? { imageAttachments: liveAttachments } : {}),
      ...(quoteAttachments.length ? { quoteAttachments: [...quoteAttachments] } : {}),
      ...(tabAttachments.length ? { tabAttachments } : {}),
    })
    if (result.queued || !result.ok) {
      setPendingUserMessages(current => current.filter(message => message.clientMessageId !== clientMessageId))
    }
    if (!result.ok) {
      setRecoveryRetryError({ chatId: resolvedChatId, message: result.error ?? 'Could not steer conversation.' })
      await returnDraft({
        inputText: trimmed,
        html: content.html,
        imageAttachments: liveAttachments,
        quoteAttachments: [...quoteAttachments],
        ...(content.modelSelection ? { runtime: sendRuntime } : {}),
      })
    }
  }, [
    takeComposer,
    returnDraft,
    setRecoveryRetryError,
    canSteerActiveTurn,
    getMentionContexts,
    isStreaming,
    mutateConversation,
    queueContent,
    enqueueContent,
    quoteAttachments,
    resolvedChatId,
    runtimeForModelSelection,
    setPendingUserMessages,
    activeTurnId,
    activeTurnIndex,
  ])

  const queueFeature = React.useMemo(() => createHostQueueFeature({
    hostQueuedMessages, pendingUserMessages, setPendingUserMessages, resolvedChatId, mutateConversation,
    isStreaming, canSteerActiveTurn, confirmedClientMessageIds, restoreQueuedMessage: returnDraft, activeTurnId, activeTurnIndex,
  }), [
    hostQueuedMessages, pendingUserMessages, setPendingUserMessages, resolvedChatId, mutateConversation,
    isStreaming, canSteerActiveTurn, confirmedClientMessageIds, returnDraft, activeTurnId, activeTurnIndex,
  ])

  return { postQueueCommand, queueContent, steerContent, queueFeature }
}
