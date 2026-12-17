import { activeChatTarget, observeConversation } from '../../src/renderer/features/chat/transport/active-chat-turns'
import type { ConversationUpdate } from '../../src/shared/chat/conversation'
import { expect, it, vi } from 'vitest'
import { BrowserShellQueuedMessagesStore } from '../../src/renderer/features/chat/host/browser-shell-queued-messages-store'

const service = vi.hoisted(() => ({
  getMessages: () => [{}],
  isStreaming: vi.fn(() => true),
  subscribe: vi.fn(() => () => {}),
  sendMessage: vi.fn(),
}))
vi.mock('../../src/renderer/features/chat/host/browser-shell-streaming-session', () => ({
  BrowserShellStreamingSessionService: service,
}))

it.each(['accepted', 'failed'])('delivers queued input once with its stable identity (%s)', async outcome => {
  const store = new BrowserShellQueuedMessagesStore()
  const session = outcome
  const send = Promise.withResolvers<void>()
  service.isStreaming.mockReturnValue(true)
  service.sendMessage.mockReturnValueOnce(send.promise)
  const queued = store.enqueue({
    scopeId: 'scope', sessionId: session, conversationId: 'chat',
    inputText: 'Next', text: 'Next', html: '', quoteAttachments: [],
    prepared: { text: 'Next', metadata: { clientMessageId: 'next' }, body: {} },
    chatContext: { identity: {}, runtime: { provider: 'codex-bridge', model: 'test' }, openBrowserTabs: [] },
  } as Parameters<typeof store.enqueue>[0])
  service.isStreaming.mockReturnValue(false)
  store.requestDrain('scope', 'chat')
  service.isStreaming.mockReturnValue(true)
  expect(store.getQueue('scope', 'chat')).toHaveLength(0)
  expect(service.sendMessage.mock.lastCall![2]).toMatchObject({ text: 'Next', metadata: { clientMessageId: 'next' } })
  if (outcome === 'accepted') send.resolve()
  else send.reject(new Error('send failed'))
  await new Promise(resolve => setImmediate(resolve))
  expect(store.getQueue('scope', 'chat').map(message => message.id)).toEqual(outcome === 'failed' ? [queued.id] : [])
})


it('waits for a turn owned by another window after the last page closes', async () => {
  const watchers = new Map<number, (update: ConversationUpdate) => void>()
  vi.stubGlobal('window', { browserShell: {
    onConversation(_id: string, limit: number, _known: unknown, receive: (update: ConversationUpdate) => void) {
      watchers.set(limit, receive)
      return () => watchers.delete(limit)
    },
  } })
  const id = 'another-window'
  const idle = { conversationId: id, changed: [], order: [], hasEarlier: false, active: null }
  const busy = { ...idle, active: { turnId: 'turn', requestId: 'request' } }
  try {
    const page = observeConversation(id, 8, [], () => {})
    watchers.get(8)!(busy)
    const queue = new BrowserShellQueuedMessagesStore()
    service.isStreaming.mockReturnValue(false)
    service.sendMessage.mockClear().mockResolvedValueOnce(undefined)
    queue.enqueue({
      scopeId: 'scope', sessionId: id, conversationId: id, inputText: 'Next', text: 'Next',
      prepared: { text: 'Next', metadata: { clientMessageId: 'next' }, body: {} },
      chatContext: { identity: { scopeId: 'scope', sessionId: id }, openBrowserTabs: [], runtime: { provider: 'codex-bridge', model: 'test' } },
    } as Parameters<typeof queue.enqueue>[0])
    page()
    watchers.get(0)!(busy)
    expect(activeChatTarget(id)?.activeRequestId).toBe('request')
    expect(service.sendMessage).not.toHaveBeenCalled()
    watchers.get(0)!(idle)
    expect(service.sendMessage).toHaveBeenCalledTimes(1)
    expect(watchers.size).toBe(0)
    expect(activeChatTarget(id)).toBeFalsy()
  } finally {
    vi.unstubAllGlobals()
  }
})
