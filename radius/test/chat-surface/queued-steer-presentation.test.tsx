// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createHostQueueFeature } from '../../src/renderer/internal-pages/chat/host-queue-feature'
import { expect, it, vi } from 'vitest'
import type { ChatMessage } from '@inspector/contracts'
import { ChatScrollableTranscript } from '../../../packages/chat-ui/src/shells/ChatScrollableTranscript'
import { QueuedMessagesPanel } from '../../../packages/chat-ui/src/composer/QueuedMessagesPanel'
import { buildUserMessageEntryRecords } from '../../src/renderer/features/chat/components/chat-surface.helpers'
import { getConfirmedUserMessageIds, isPendingUserMessageConfirmed, pendingMessageToEntry, type PendingUserMessage } from '../../src/renderer/internal-pages/chat/pending-user-message-reconciliation'
import type { ChatPageQueuedMessageSnapshot } from '../../src/shared/internal-pages/contracts/chat'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))

it.each(['queue clears first', 'confirmation arrives first', 'rejected'])('clicking Steer immediately replaces the queue chip and reconciles when %s', async result => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  let reply!: (result: { ok: boolean }) => void
  const mutateConversation = vi.fn(() => new Promise<{ ok: boolean }>(resolve => { reply = resolve }))
  const queued: ChatPageQueuedMessageSnapshot = { id: 'queued', text: 'Use the new approach', inputText: 'Use the new approach', html: '', imageAttachments: [], quoteAttachments: [] }
  const initial: ChatMessage = { id: 'original', role: 'user', parts: [{ type: 'text', text: 'Initial message' }] }
  function Harness({ messages, queue }: { messages: ChatMessage[]; queue: ChatPageQueuedMessageSnapshot[] }) {
    const [pending, setPending] = React.useState<PendingUserMessage[]>([])
    const confirmedIds = getConfirmedUserMessageIds(messages)
    React.useEffect(() => {
      setPending(current => current.filter(message => !isPendingUserMessageConfirmed(message, confirmedIds)))
    }, [messages]) // Same host-snapshot reconciliation as the page.
    const entries = buildUserMessageEntryRecords(messages).map(record => record.entry)
    const visible = [...entries, ...pending.filter(message => !isPendingUserMessageConfirmed(message, confirmedIds))
      .map((message, index) => pendingMessageToEntry(message, messages.length + index, entries.length))]
    const queueFeature = createHostQueueFeature({
      confirmedClientMessageIds: confirmedIds, hostQueuedMessages: queue, pendingUserMessages: pending, setPendingUserMessages: setPending,
      isStreaming: true, canSteerActiveTurn: true, resolvedChatId: 'chat',
      restoreQueuedMessage: vi.fn(), mutateConversation,
    })
    return <>
      <ChatScrollableTranscript userMessageEntries={visible} agentRunEntries={[]}
        renderUserMessage={entry => <p data-user={entry.key}>{entry.text}</p>}
        renderAgentItem={() => null} isStreaming suppressEmptyState containOffscreenTurnGroups={false} />
      <QueuedMessagesPanel queueFeature={queueFeature} />
    </>
  }
  try {
    await act(async () => root.render(<Harness messages={[initial]} queue={[queued]} />))
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Steer with queued message"]')!.click())
    // No host reply or native turn ID exists yet.
    expect(mutateConversation).toHaveBeenCalledExactlyOnceWith({ type: 'queue-steer', conversationId: 'chat', queuedMessageId: 'queued' })
    expect(container.querySelector('[data-chat-queued-message]')).toBeNull()
    expect(container.querySelectorAll('[data-user="queued"]')).toHaveLength(1)
    expect(container.querySelector('[data-user="queued"]')?.textContent).toBe(queued.text)
    expect(container.textContent).not.toContain('Steer')
    // Identical content with a different ID stays queued while delivery is busy.
    const second = { ...queued, id: 'another' }
    await act(async () => root.render(<Harness messages={[initial]} queue={[queued, second]} />))
    const next = container.querySelector<HTMLButtonElement>('[aria-label="Steer with queued message"]')!
    expect(next.disabled).toBe(true)
    next.click()
    expect(mutateConversation).toHaveBeenCalledOnce()
    if (result !== 'rejected') {
      const steer: ChatMessage = { id: queued.id, role: 'user', parts: [{ type: 'text', text: queued.text }], metadata: { clientMessageId: queued.id, delivery: 'steer' } }
      const confirmed = [initial, steer]
      await act(async () => root.render(result === 'queue clears first'
        ? <Harness messages={[initial]} queue={[]} />
        : <Harness messages={confirmed} queue={[queued]} />))
      expect(container.querySelectorAll('[data-user]')).toHaveLength(2)
      expect(container.querySelector('[data-user="queued"]')?.textContent).toBe(queued.text)
      expect(container.querySelector('[data-chat-queued-message]')).toBeNull()
      await act(async () => root.render(<Harness messages={confirmed} queue={[]} />))
      expect(container.querySelectorAll('[data-user]')).toHaveLength(2)
      expect(container.querySelectorAll('[data-user="queued"]')).toHaveLength(1)
      expect(container.querySelector('[data-chat-queued-message]')).toBeNull()
    } else {
      await act(async () => root.render(<Harness messages={[initial]} queue={[queued]} />))
      await act(async () => reply({ ok: false }))
      expect(container.querySelector('[data-user="queued"]')).toBeNull()
      expect(container.querySelector('[data-chat-queued-message]')?.textContent).toContain(queued.text)
      await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Steer with queued message"]')!.click())
      expect(mutateConversation).toHaveBeenCalledTimes(2)
      expect(container.querySelectorAll('[data-user="queued"]')).toHaveLength(1)
    }
  } finally {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})

it('edits only the newest queued message and restores the original snapshot once', async () => {
  const mutateConversation = vi.fn().mockResolvedValue({ ok: true })
  const restoreQueuedMessage = vi.fn()
  const older: ChatPageQueuedMessageSnapshot = {
    id: 'first', text: 'Earlier', inputText: 'Earlier', html: '', imageAttachments: [], quoteAttachments: [],
  }
  const latest = { ...older, id: 'last', text: 'Later', inputText: 'Later', html: '<p>Later</p>' }
  const feature = createHostQueueFeature({
    confirmedClientMessageIds: new Set(), hostQueuedMessages: [older, latest], pendingUserMessages: [], setPendingUserMessages: vi.fn(),
    resolvedChatId: 'chat', mutateConversation, restoreQueuedMessage, isStreaming: true, canSteerActiveTurn: false,
  })
  feature.onEdit?.(older.id)
  expect(feature.onSteer).toBeUndefined()
  expect(mutateConversation).not.toHaveBeenCalled()
  expect(restoreQueuedMessage).not.toHaveBeenCalled()

  await feature.onEdit?.(latest.id)
  expect(mutateConversation).toHaveBeenCalledExactlyOnceWith({
    type: 'queue-remove', conversationId: 'chat', queuedMessageId: latest.id,
  })
  expect(restoreQueuedMessage).toHaveBeenCalledExactlyOnceWith(latest)
})
