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
  const postChatCommand = vi.fn()
  function Page() {
    const { queueFeature } = useChatQueue({
      bridge: { resolvedChatId: 'chat', hostQueuedMessages: [message('Next')], surfaceTurns: {}, postChatCommand, pendingUserMessages: [] },
      composerState: { attachments: { attachments: [] } },
      selection: {}, attachmentState: {}, controls: {}, focus: {}, history: { confirmedClientMessageIds: new Set(), isStreaming: false },
    } as unknown as Parameters<typeof useChatQueue>[0])
    return <div>{queueFeature.messages[0].text}</div>
  }
  try {
    await act(async () => root.render(<React.StrictMode><Page /><Page /></React.StrictMode>))
    expect(postChatCommand).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
  }
})

it('shows a local queued steer with the posted ID before the host replies', async () => {
  const root = createRoot(document.createElement('div'))
  const postChatCommand = vi.fn()
  let queue!: ReturnType<typeof useChatQueue>['queueFeature']
  let pending: unknown[] = []
  function Page() {
    const [pendingUserMessages, setPendingUserMessages] = React.useState([])
    pending = pendingUserMessages
    queue = useChatQueue({
      bridge: { resolvedChatId: 'chat', hostQueuedMessages: [message('Next')], surfaceTurns: { activeTurnId: 'live', activeTurnIndex: 8 }, postChatCommand, pendingUserMessages, setPendingUserMessages },
      composerState: { attachments: { attachments: [] } },
      selection: { runtimeForModelSelection: () => ({ provider: 'codex-bridge', model: 'test' }) },
      attachmentState: {}, controls: {}, focus: {}, submission: {},
      history: { confirmedClientMessageIds: new Set(), isStreaming: true, canSteerActiveTurn: true },
    } as unknown as Parameters<typeof useChatQueue>[0]).queueFeature
    return null
  }
  try {
    await act(async () => root.render(<Page />))
    await act(async () => queue.onSteer?.('Next'))
    expect(queue.messages).toHaveLength(0)
    expect(queue.onSteer).toBeUndefined()
    expect(postChatCommand).toHaveBeenCalledOnce()
    expect(pending).toMatchObject([{
      clientMessageId: postChatCommand.mock.calls[0][0].queuedMessageId, displayText: 'Next', delivery: 'steer', turnId: 'live', turnIndex: 8,
    }])
  } finally {
    await act(async () => root.unmount())
  }
})
