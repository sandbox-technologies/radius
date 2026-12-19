// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useChatQueue } from '../../src/renderer/internal-pages/chat/use-chat-queue'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function message(text: string) {
  return { id: text, inputText: text, text, html: '', mentionContexts: [], quoteAttachments: [], imageAttachments: [] }
}

it('attaching two surfaces to the same queue never drains it from a page', async () => {
  const root = createRoot(document.createElement('div'))
  const mutateConversation = vi.fn().mockResolvedValue({ ok: true })
  function Page() {
    const { queueFeature } = useChatQueue({
      bridge: { resolvedChatId: 'chat', hostQueuedMessages: [message('Next')], surfaceTurns: {}, mutateConversation, pendingUserMessages: [] },
      composerState: { attachments: { attachments: [] } },
      selection: {}, attachmentState: {}, controls: {}, focus: {}, history: { isStreaming: false },
    } as unknown as Parameters<typeof useChatQueue>[0])
    return <div>{queueFeature.messages[0].text}</div>
  }
  try {
    await act(async () => root.render(<React.StrictMode><Page /><Page /></React.StrictMode>))
    expect(mutateConversation).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
  }
})

it('shows a local queued steer with the posted ID before the host replies', async () => {
  const root = createRoot(document.createElement('div'))
  const mutateConversation = vi.fn().mockResolvedValue({ ok: true })
  let queue!: ReturnType<typeof useChatQueue>['queueFeature']
  let pending: unknown[] = []
  function Page() {
    const [pendingUserMessages, setPendingUserMessages] = React.useState([])
    pending = pendingUserMessages
    queue = useChatQueue({
      bridge: { resolvedChatId: 'chat', hostQueuedMessages: [message('Next')], surfaceTurns: { activeTurnId: 'live', activeTurnIndex: 8 }, mutateConversation, pendingUserMessages, setPendingUserMessages },
      composerState: { attachments: { attachments: [] } },
      selection: { runtimeForModelSelection: () => ({ provider: 'codex-bridge', model: 'test' }) },
      attachmentState: {}, controls: {}, focus: {}, submission: {},
      history: { isStreaming: true, canSteerActiveTurn: true },
    } as unknown as Parameters<typeof useChatQueue>[0]).queueFeature
    return null
  }
  try {
    await act(async () => root.render(<Page />))
    await act(async () => queue.onSteer?.('Next'))
    expect(queue.messages).toHaveLength(0)
    expect(mutateConversation).toHaveBeenCalledOnce()
    expect(pending).toMatchObject([{
      clientMessageId: mutateConversation.mock.calls[0][0].queuedMessageId, displayText: 'Next', delivery: 'steer', turnId: 'live', turnIndex: 8,
    }])
  } finally {
    await act(async () => root.unmount())
  }
})

it('keeps edits made while queue admission is pending', async () => {
  const root = createRoot(document.createElement('div'))
  const receipt = Promise.withResolvers<{ ok: boolean }>()
  const mutateConversation = vi.fn(() => receipt.promise)
  const updateDraft = vi.fn()
  let version = 1
  let queue!: ReturnType<typeof useChatQueue>
  function Page() {
    queue = useChatQueue({
      bridge: { resolvedChatId: 'chat', surfaceTurns: {}, mutateConversation, pendingUserMessages: [] },
      composerState: { attachments: { attachments: [] }, quoteAttachments: [], agentConnectGateRef: { current: { draftVersion: () => version } } },
      attachmentState: { getMentionContexts: () => [], updateDraft },
      selection: {}, controls: {}, focus: {}, history: { isStreaming: true },
    } as unknown as Parameters<typeof useChatQueue>[0])
    return null
  }
  try {
    await act(async () => root.render(<Page />))
    const pending = queue.queueContent({ text: 'Original', html: '<p>Original</p>' })
    await vi.waitFor(() => expect(mutateConversation).toHaveBeenCalledOnce())
    version++
    receipt.resolve({ ok: true })
    await pending
    expect(updateDraft).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
  }
})
