// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { loadChatPageState, saveChatPageState } from '../../src/renderer/internal-pages/chat/chat-page-state'
import { useChatSendGates } from '../../src/renderer/internal-pages/chat/use-chat-send-gates'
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
      selection: {}, attachmentState: {}, controls: {}, focus: {}, history: { confirmedClientMessageIds: new Set(), isStreaming: false },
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
      history: { confirmedClientMessageIds: new Set(), isStreaming: true, canSteerActiveTurn: true },
    } as unknown as Parameters<typeof useChatQueue>[0]).queueFeature
    return null
  }
  try {
    await act(async () => root.render(<Page />))
    await act(async () => queue.onSteer?.('Next'))
    expect(queue.messages).toHaveLength(0)
    expect(queue.onSteer).toBeUndefined()
    expect(mutateConversation).toHaveBeenCalledOnce()
    expect(pending).toMatchObject([{
      clientMessageId: mutateConversation.mock.calls[0][0].queuedMessageId, displayText: 'Next', delivery: 'steer', turnId: 'live', turnIndex: 8,
    }])
  } finally {
    await act(async () => root.unmount())
  }
})

it.each(['queueContent', 'steerContent'] as const)('%s clears at once and puts a rejected draft back ahead of newer text', async (send) => {
  const root = createRoot(document.createElement('div'))
  const receipt = Promise.withResolvers<{ ok: boolean }>()
  const mutateConversation = vi.fn(() => receipt.promise)
  let draft = 'Original'
  const updateDraft = vi.fn((next: string) => { draft = next })
  const clearAttachments = vi.fn()
  const restoreQueuedPageContext = vi.fn()
  let queue!: ReturnType<typeof useChatQueue>
  function Page() {
    queue = useChatQueue({
      bridge: { resolvedChatId: 'chat', surfaceTurns: {}, mutateConversation, pendingUserMessages: [],
        setPendingUserMessages: vi.fn(), pageDraft: { getSnapshot: () => draft } },
      composerState: { attachments: { attachments: [], clearAttachments }, quoteAttachments: [], clearQuoteAttachments: vi.fn(),
        setQuoteAttachments: vi.fn(), setRecoveryRetryError: vi.fn(), draftHtmlRef: { current: '' } },
      attachmentState: { getMentionContexts: () => [], consumePageContext: vi.fn(), updateDraft, restoreQueuedPageContext },
      selection: { runtimeForModelSelection: () => ({ provider: 'codex-bridge', model: 'codex-bridge/gpt-5.4' }) },
      controls: {}, focus: { editorRef: { current: null }, omnibarFocusLeaseRef: { current: { isActive: () => true } } },
      history: { confirmedClientMessageIds: new Set(), isStreaming: true, canSteerActiveTurn: true },
    } as unknown as Parameters<typeof useChatQueue>[0])
    return null
  }
  try {
    await act(async () => root.render(<Page />))
    const pending = queue[send]({ text: 'Original', html: '<p>Original</p>' })
    await vi.waitFor(() => expect(mutateConversation).toHaveBeenCalledOnce())
    expect(draft).toBe('')
    // A second Enter now sees an empty composer, so it has nothing to send.
    await queue[send]({ text: draft, html: '' })
    expect(mutateConversation).toHaveBeenCalledOnce()
    draft = 'Typed since'
    await act(async () => { receipt.resolve({ ok: false }); await pending })
    expect(draft).toBe('Original\n\nTyped since')
  } finally {
    await act(async () => root.unmount())
  }
})

it.each([true, false])('resuming from a summary queues it first and keeps text typed meanwhile (accepted: %s)', async (accepted) => {
  const root = createRoot(document.createElement('div'))
  const summary = Promise.withResolvers<{ ok: boolean }>()
  const mutateConversation = vi.fn((command: { text: string }) =>
    command.text === '/compact' ? summary.promise : Promise.resolve({ ok: true }))
  let draft = 'Original'
  let gates!: ReturnType<typeof useChatSendGates>
  function Page() {
    const attachments = { attachments: [], clearAttachments: vi.fn() }
    const queue = useChatQueue({
      bridge: { resolvedChatId: 'chat', surfaceTurns: {}, mutateConversation, pendingUserMessages: [],
        setPendingUserMessages: vi.fn(), pageDraft: { getSnapshot: () => draft } },
      composerState: { attachments, quoteAttachments: [], clearQuoteAttachments: vi.fn(),
        setQuoteAttachments: vi.fn(), setRecoveryRetryError: vi.fn(), draftHtmlRef: { current: '' } },
      attachmentState: { getMentionContexts: () => [], consumePageContext: vi.fn(),
        updateDraft: (next: string) => { draft = next }, restoreQueuedPageContext: vi.fn() },
      selection: { runtimeForModelSelection: () => ({ provider: 'claude-code', model: 'test' }) },
      controls: {}, focus: { editorRef: { current: null }, omnibarFocusLeaseRef: { current: { isActive: () => true } } },
      history: { confirmedClientMessageIds: new Set(), isStreaming: false },
    } as unknown as Parameters<typeof useChatQueue>[0])
    gates = useChatSendGates({
      submission: { submitContent: vi.fn() }, bridge: { resolvedChatId: 'chat' }, queue,
      composerState: { staleResumeGateRef: { current: null }, agentConnectGateRef: { current: null }, setDismissedErrorMessage: vi.fn(),
        attachments, quoteAttachments: [], noteComposerDraftChanged: vi.fn() },
      project: { projectPath: null }, history: { visibleError: null }, controls: { providerConnectionStatus: {} },
    } as unknown as Parameters<typeof useChatSendGates>[0])
    return null
  }
  const globals = window as unknown as { chrome?: unknown }
  const previous = globals.chrome
  globals.chrome = { corona: { agent: { resumeAdvice: async () => ({ warn: true, summarizeCommand: '/compact' }) } } }
  try {
    await act(async () => root.render(<Page />))
    await act(async () => {
      await gates.staleResumeGate.gate({ content: { text: 'Original', html: '<p>Original</p>' }, options: {} } as never, 'chat', 'claude-code')
    })
    const { notice } = gates.staleResumeGate
    if (!notice) throw Error('Expected the stale session warning')
    await act(async () => notice.onSelect('resume-from-summary'))
    expect(mutateConversation.mock.calls.map(([command]) => command.text)).toEqual(['/compact'])
    expect(draft).toBe('')
    draft = 'Typed since'
    await act(async () => { summary.resolve({ ok: accepted }) })
    await vi.waitFor(() => expect(mutateConversation.mock.calls.map(([command]) => command.text)).toEqual(['/compact', 'Original']))
    expect(draft).toBe('Typed since')
  } finally {
    globals.chrome = previous
    await act(async () => root.unmount())
  }
})

it.each(['queueContent', 'steerContent'] as const)('%s keeps text typed while an attachment is read, and returns a rejected draft to its own chat', async (send) => {
  const root = createRoot(document.createElement('div'))
  const receipt = Promise.withResolvers<{ ok: boolean }>()
  const mutateConversation = vi.fn(() => receipt.promise)
  const reading = Promise.withResolvers<void>()
  const file = new File(['image'], 'shot.png', { type: 'image/png' })
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
    void reading.promise.then(() => {
      Object.defineProperty(this, 'result', { value: 'data:image/png;base64,aW1hZ2U=' })
      this.onload?.({} as ProgressEvent<FileReader>)
    })
  })
  let draft = 'Original'
  let chat = 'chat-a'
  const chatId = `${send}-a`
  let queue!: ReturnType<typeof useChatQueue>
  function Page() {
    queue = useChatQueue({
      bridge: { resolvedChatId: chat === 'chat-a' ? chatId : chat, surfaceId: null, surfaceTurns: {}, mutateConversation, pendingUserMessages: [],
        setPendingUserMessages: vi.fn(), pageDraft: { getSnapshot: () => draft } },
      composerState: { attachments: { attachments: [{ id: 'shot', file, metadata: { id: 'shot', originalName: 'shot.png', mimeType: 'image/png' } }], clearAttachments: vi.fn(), restoreAttachments: vi.fn() },
        quoteAttachments: [], clearQuoteAttachments: vi.fn(), setQuoteAttachments: vi.fn(), setRecoveryRetryError: vi.fn(), draftHtmlRef: { current: '' } },
      attachmentState: { getMentionContexts: () => [], consumePageContext: vi.fn(), updateDraft: (next: string) => { draft = next }, restoreQueuedPageContext: vi.fn() },
      selection: { runtimeForModelSelection: () => ({ provider: 'codex-bridge', model: 'codex-bridge/gpt-5.4' }) },
      controls: {}, focus: { editorRef: { current: null }, omnibarFocusLeaseRef: { current: { isActive: () => true } } },
      history: { confirmedClientMessageIds: new Set(), isStreaming: true, canSteerActiveTurn: true },
    } as unknown as Parameters<typeof useChatQueue>[0])
    return null
  }
  try {
    await act(async () => root.render(<Page />))
    const pending = queue[send]({ text: 'Original', html: '<p>Original</p>' })
    expect(draft).toBe('')
    draft = 'Typed while reading'
    reading.resolve()
    await vi.waitFor(() => expect(mutateConversation).toHaveBeenCalledOnce())
    expect(draft).toBe('Typed while reading')

    // Move to another chat before radiusd rejects the write.
    saveChatPageState(chatId, { composer: { draft } })
    chat = 'chat-b'
    draft = 'Draft in B'
    await act(async () => root.render(<Page />))
    await act(async () => { receipt.resolve({ ok: false }); await pending })
    expect(draft).toBe('Draft in B')
    expect(loadChatPageState(chatId)?.composer.draft).toBe('Original\n\nTyped while reading')
    // Nothing could store the image here, so its bytes stay with the draft.
    expect(loadChatPageState(chatId)?.composer.imageAttachments).toEqual([
      expect.objectContaining({ id: 'shot', dataUrl: 'data:image/png;base64,aW1hZ2U=' }),
    ])
  } finally {
    read.mockRestore()
    await act(async () => root.unmount())
  }
})

it.each(['queueContent', 'steerContent'] as const)('%s sends nothing and returns the draft when an attachment cannot be read', async (send) => {
  const root = createRoot(document.createElement('div'))
  const mutateConversation = vi.fn().mockResolvedValue({ ok: true })
  const returnAttachments = vi.fn()
  const setRecoveryRetryError = vi.fn()
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
    queueMicrotask(() => this.onerror?.({} as ProgressEvent<FileReader>))
  })
  const taken = [{ id: 'shot', file: new File(['image'], 'shot.png', { type: 'image/png' }), metadata: { id: 'shot', originalName: 'shot.png', mimeType: 'image/png' } }]
  let queue!: ReturnType<typeof useChatQueue>
  function Page() {
    queue = useChatQueue({
      bridge: { resolvedChatId: 'chat', surfaceTurns: {}, mutateConversation, pendingUserMessages: [], setPendingUserMessages: vi.fn(), pageDraft: { getSnapshot: () => '' } },
      composerState: { attachments: { attachments: taken, clearAttachments: vi.fn(), returnAttachments }, quoteAttachments: [],
        clearQuoteAttachments: vi.fn(), setQuoteAttachments: vi.fn(), setRecoveryRetryError, draftHtmlRef: { current: '' } },
      attachmentState: { getMentionContexts: () => [], consumePageContext: vi.fn(), updateDraft: vi.fn(), restoreQueuedPageContext: vi.fn() },
      selection: { runtimeForModelSelection: () => ({ provider: 'codex-bridge', model: 'codex-bridge/gpt-5.4' }) },
      controls: {}, focus: { editorRef: { current: null }, omnibarFocusLeaseRef: { current: { isActive: () => true } } },
      history: { confirmedClientMessageIds: new Set(), isStreaming: true, canSteerActiveTurn: true },
    } as unknown as Parameters<typeof useChatQueue>[0])
    return null
  }
  try {
    await act(async () => root.render(<Page />))
    await act(async () => queue[send]({ text: '', html: '' }))
    expect(mutateConversation).not.toHaveBeenCalled()
    expect(returnAttachments).toHaveBeenCalledExactlyOnceWith(taken)
    expect(setRecoveryRetryError).toHaveBeenCalledWith(expect.objectContaining({ chatId: 'chat' }))
  } finally {
    read.mockRestore()
    await act(async () => root.unmount())
  }
})

it('returns an edited queued message to its own chat when the page has moved on', async () => {
  const root = createRoot(document.createElement('div'))
  const removal = Promise.withResolvers<{ ok: boolean }>()
  let chat = 'edit-a'
  let draft = ''
  let queue!: ReturnType<typeof useChatQueue>['queueFeature']
  function Page() {
    queue = useChatQueue({
      bridge: { resolvedChatId: chat, surfaceId: null, hostQueuedMessages: [message('Queued in A')], surfaceTurns: {}, mutateConversation: () => removal.promise,
        pendingUserMessages: [], pageDraft: { getSnapshot: () => draft } },
      composerState: { attachments: { attachments: [] }, quoteAttachments: [] },
      attachmentState: { updateDraft: (next: string) => { draft = next } },
      selection: {}, controls: {}, focus: {}, history: { confirmedClientMessageIds: new Set(), isStreaming: true, canSteerActiveTurn: true },
    } as unknown as Parameters<typeof useChatQueue>[0]).queueFeature
    return null
  }
  try {
    await act(async () => root.render(<Page />))
    const editing = queue.onEdit?.('Queued in A')
    chat = 'edit-b'
    draft = 'Draft in B'
    await act(async () => root.render(<Page />))
    await act(async () => { removal.resolve({ ok: true }); await editing })
    expect(draft).toBe('Draft in B')
    await vi.waitFor(() => expect(loadChatPageState('edit-a')?.composer.draft).toBe('Queued in A'))
  } finally {
    await act(async () => root.unmount())
  }
})
