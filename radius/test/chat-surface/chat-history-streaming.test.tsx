// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { PendingUserMessage } from '../../src/renderer/internal-pages/chat/pending-user-message-reconciliation'
import type { ChatMessage } from '@inspector/contracts'
import type { AgentRunEntry } from '@inspector/chat-core'
import { useChatHistory, type ChatHistory } from '../../src/renderer/internal-pages/chat/use-chat-history'
import { ChatScrollableTranscript } from '@inspector/chat-ui'
import { ConversationStore } from '../../src/renderer/internal-pages/chat/conversation-store'
import type { ConversationUpdate, ConversationTurn } from '../../src/shared/chat/conversation'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
vi.mock('../../src/renderer/features/chat/components/use-conversation-sources', () => ({
  useConversationSources: () => [],
}))
vi.mock('../../src/renderer/features/chat/input/browser-shell-image-attachments', () => ({
  useBrowserShellMessageAttachmentPreviews: () => new Map(),
}))

const turns = {
  attached: true, loadEarlier: vi.fn(), isStreaming: true, agentRuns: [] as AgentRunEntry[], planProgress: [],
  messages: [] as ChatMessage[], activeTurnId: 'live', activeTurnIndex: 1,
}

function run(turnIndex: number, text: string, turnId: string): AgentRunEntry {
  return {
    turnIndex, turnId, key: turnId, runId: turnId,
    items: [{ kind: 'assistant', key: turnId, runId: turnId, segmentId: turnId, text, isFinal: false }],
  }
}

it('renders a delayed legacy answer once and refreshes same-length edits alongside a live turn', async () => {
  let receive!: (update: ConversationUpdate) => void
  const store = new ConversationStore('chat', (_, next) => { receive = next; return () => {} })
  const container = document.createElement('div')
  const root = createRoot(container)
  const saved = (seq: number, text: string): ConversationTurn => ({
    legacyMessages: true, id: 'old', index: 0, seq, status: 'completed', plans: [], runs: [],
    messages: [
      { id: 'user', role: 'user', parts: [{ type: 'text', text: 'Question' }], metadata: { turnId: 'old', activeTurnIndex: 0 } },
      { id: 'reply', role: 'assistant', parts: [{ type: 'text', text }] },
    ],
  })
  function Probe() {
    const value = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
    return <ChatScrollableTranscript
      userMessageEntries={value.messages.filter(m => m.role === 'user').map((m, i) => ({
        key: m.id, messageIndex: i, turnIndex: i, text: String(m.parts[0].text),
      }))}
      agentRunEntries={value.agentRuns}
      renderUserMessage={entry => <p>{entry.text}</p>}
      renderAgentItem={item => item.kind === 'assistant' ? <p>{item.text}</p> : null}
      suppressEmptyState />
  }
  try {
    await act(async () => root.render(<Probe />))
    const update = (changed: ConversationTurn[], order = ['old']) => act(async () => {
      receive({ conversationId: 'chat', changed, order, hasEarlier: false })
    })
    await update([saved(1, 'First reply')])
    expect(container.textContent).toContain('First reply')
    const prior = store.getSnapshot().agentRuns[0]
    await update([{ id: 'next', index: 1, seq: 1, status: 'running', plans: [],
      messages: [{ id: 'new', role: 'user', parts: [{ type: 'text', text: 'Next' }] }],
      runs: [run(1, 'Live reply', 'next')] }], ['old', 'next'])
    expect(store.getSnapshot().agentRuns[0]).toBe(prior)
    expect(container.textContent?.match(/First reply/g)).toHaveLength(1)
    expect(container.textContent).toContain('Live reply')
    await update([saved(2, 'Other reply')], ['old', 'next'])
    expect(container.textContent).not.toContain('First reply')
    expect(container.textContent).toContain('Other reply')
  } finally {
    await act(async () => root.unmount())
  }
})

it('retains settled rows through live updates, retries, child turns and steers', async () => {
  const root = createRoot(document.createElement('div'))
  const readParts = vi.fn(() => [{ type: 'text' as const, text: 'First' }])
  const confirmedMessages: ChatMessage[] = [
    { id: 'first', role: 'user', get parts() { return readParts() } },
    { id: 'reply', role: 'assistant', parts: [{ type: 'text', text: 'Durable' }] },
    { id: 'second', role: 'user', parts: [{ type: 'text', text: 'Second' }] },
  ]
  turns.messages = confirmedMessages
  const session = { activeTurnIndex: 1, activeTurnId: 'live' }
  const bridge = {
    surfaceTurns: turns, resolvedChatId: 'chat', snapshot: { session },
    firstChatSubmit: { finishStarting: vi.fn(), reconcile: vi.fn() }, chatCommandResultWaiter: { reconcile: vi.fn() },
    setPendingUserMessages: vi.fn(), pendingUserMessages: [] as PendingUserMessage[], isInternalChatPageVisible: true,
    pageContextBootstrap: {},
  }
  const composerState = { firstMessageSourceTopRef: { current: null }, setRecoveryRetryError: vi.fn() }
  let result: ChatHistory
  function Probe() {
    result = useChatHistory({ bridge, composerState } as unknown as Parameters<typeof useChatHistory>[0])
    return null
  }
  async function render(...runs: AgentRunEntry[]) {
    turns.agentRuns = runs
    await act(async () => root.render(<Probe />))
    return result
  }
  try {
    const settled = run(0, 'Answer', 'prior')
    const first = await render(settled, run(1, 'A', 'live'))
    expect(first.surfaceAgentRuns[0]).toBe(settled)
    expect(readParts).toHaveBeenCalled()
    const delta = await render(settled, run(1, 'AB', 'live'))
    expect(delta.userMessageEntries).toBe(first.userMessageEntries)
    expect(delta.visibleTranscriptAgentRuns[0]).toBe(first.visibleTranscriptAgentRuns[0])
    expect(delta.visibleTranscriptAgentRuns[1].items[0]).toMatchObject({ text: 'AB' })

    const child = { ...run(0, 'Task', 'child'), origin: 'agent' as const, parentTurnIndex: 0 }
    const background = await render(settled, child, run(1, 'AB', 'live'))
    expect(background.surfaceAgentRuns[1].items[0]).toMatchObject({ text: 'Task' })
    turns.messages = [...confirmedMessages, {
      id: 'steer', role: 'user', parts: [{ type: 'text', text: 'Follow up' }],
      metadata: { delivery: 'steer', turnId: 'retry' },
    }]
    const replacement = run(1, 'New', 'retry')
    turns.activeTurnId = 'retry'
    const retry = await render(settled, replacement)
    expect(retry.surfaceAgentRuns).toEqual([settled, replacement])
    expect(retry.userMessageEntries.map(entry => entry.turnId)).toEqual(['prior', 'retry', 'retry'])
    bridge.pendingUserMessages = [{
      clientMessageId: 'queue-steer-next', displayText: 'Next', delivery: 'steer', createdAt: 100, imageAttachments: [],
    }]
    const pending = await render(settled, replacement)
    expect(pending.userMessageEntries.at(-1)).toMatchObject({ turnIndex: 1, text: 'Next' })
  } finally {
    await act(async () => root.unmount())
  }
})

it('releases the composer when the journal ends the turn named by a stale host snapshot', async () => {
  const root = createRoot(document.createElement('div'))
  const saved = { ...turns }
  const session = { isStreaming: true, activeTurnId: 'remote' as string | null }
  const bridge = {
    surfaceTurns: { ...turns, messages: [], agentRuns: [], isStreaming: false }, resolvedChatId: 'chat', snapshot: { session },
    firstChatSubmit: { finishStarting: vi.fn(), reconcile: vi.fn() }, chatCommandResultWaiter: { reconcile: vi.fn() },
    setPendingUserMessages: vi.fn(), pendingUserMessages: [], isInternalChatPageVisible: true,
    isStartingChat: false, pageContextBootstrap: {},
  }
  const composerState = { firstMessageSourceTopRef: { current: null }, setRecoveryRetryError: vi.fn() }
  let streaming: boolean | undefined
  function Probe() {
    streaming = useChatHistory({ bridge, composerState } as unknown as Parameters<typeof useChatHistory>[0]).isStreaming
    return null
  }
  const render = () => act(async () => root.render(<Probe />))
  try {
    turns.isStreaming = false
    await render()
    expect(streaming).toBe(false)
    session.activeTurnId = null // The next send is accepted before it has a turn ID.
    await render()
    expect(streaming).toBe(false)
    bridge.surfaceTurns.isStreaming = true
    session.activeTurnId = 'next'
    await render()
    expect(streaming).toBe(true)
  } finally {
    await act(async () => root.unmount())
    Object.assign(turns, saved)
  }
})
