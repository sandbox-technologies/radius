// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FirstChatSubmit } from '../../src/renderer/internal-pages/chat/first-chat-submit'
import { useChatTranscript } from '../../src/renderer/internal-pages/chat/use-chat-transcript'

vi.mock('@lobehub/icons', () => ({ Claude: () => null }))
vi.mock('../../../packages/chat-ui/node_modules/@lobehub/icons', () => ({ Claude: () => null }))
// The suite aliases this subpath to QuestionPrompt alone; the hook also needs the provider.
vi.mock('@inspector/chat-ui/tools', async importOriginal => ({
  ...await importOriginal<object>(),
  ...await import('../../../packages/chat-ui/src/tools/AsyncQuestionChip'),
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

type Host = { resolvedChatId: string | null; acceptedStartChatId: string | null; surfaceId: string; live?: boolean }
type Entry = ReturnType<typeof entry>

const unbound: Host = { resolvedChatId: null, acceptedStartChatId: null, surfaceId: 'surface' }
const existing = (chatId: string): Host => ({ ...unbound, resolvedChatId: chatId })

function entry(key: string, turnIndex = 0) {
  return { key, turnIndex, messageIndex: turnIndex, text: `Message ${key}`, contentAsHTML: false, imageAttachments: [] }
}
const historyOf = (chat: string) => Array.from({ length: 60 }, (_, index) => entry(`${chat}-${index}`, index))
const storageKey = (chatId: string, surfaceId = 'surface') =>
  `browser-shell.chat.reading.v1:${encodeURIComponent(JSON.stringify([surfaceId, chatId]))}`
const savePosition = (chatId: string, key: string, offsetTop: number, surfaceId?: string) =>
  window.localStorage.setItem(storageKey(chatId, surfaceId), JSON.stringify({ kind: 'turn', key, offsetTop }))

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let outbox: FirstChatSubmit
const viewport = () => container.querySelector<HTMLElement>('[data-streaming-style-part="chat-scroll-container"]')!
const response = () => container.querySelector<HTMLElement>('[data-chat-agent-response]')!

function Page({ host, entries }: { host: Host; entries: Entry[] }) {
  const isStartingChat = React.useSyncExternalStore(outbox.subscribe, outbox.getIsStarting)
  const isStreaming = isStartingChat || Boolean(host.live)
  const { surfaceMessagesContent } = useChatTranscript({
    bridge: {
      ...host, conversationId: host.resolvedChatId, isStartingChat, firstChatSubmit: outbox,
      transcriptFollowsBottom: true, newtabGlobalSnapshot: { skills: [] }, postChatCommand: vi.fn(),
    },
    project: {},
    history: {
      userMessageEntries: entries, transcriptAgentRuns: [], visibleTranscriptAgentRuns: [], modelChangeEvents: [],
      isStreaming, transcriptIsStreaming: isStreaming, messageAttachmentPreviewUrls: new Map(), citationSources: [],
      asyncQuestion: { controls: { open: vi.fn(), state: () => 'pending' } },
    },
    submission: { submitText: vi.fn() }, selection: { runtime: { provider: 'codex-bridge', model: 'test' } },
    controls: { gatedModelOptions: [], providerConnectionStatus: {} }, composerState: {}, focus: {}, recovery: {},
  } as unknown as Parameters<typeof useChatTranscript>[0])
  return <>{surfaceMessagesContent}</>
}

async function render(host: Host, entries: Entry[]) {
  await act(async () => root.render(<React.StrictMode><Page host={host} entries={entries} /></React.StrictMode>))
  await act(async () => { vi.advanceTimersByTime(32) })
}

async function send(clientMessageId: string) {
  await act(async () => { void outbox.submit({ clientMessageId, prompt: 'Hello', imageAttachments: [] }, vi.fn()) })
}

const settle = (clientMessageId: string, chatId: string) =>
  act(async () => { outbox.settle({ clientMessageId, ok: true, chatId, browserTabId: 1 }) })

function nodes() {
  return { viewport: viewport(), response: response() }
}
function expectSameNodes(before: ReturnType<typeof nodes>) {
  expect(viewport()).toBe(before.viewport)
  expect(response()).toBe(before.response)
}

/** Sends the first message from an unbound page and accepts it in the given host order. */
async function acceptFirstMessage(chatId: string, order: 'result first' | 'snapshot first') {
  const entries = [entry(`first-${chatId}`)]
  await send(chatId)
  await render(unbound, entries)
  const before = nodes()
  expect(before.response.textContent).toContain('Thinking')
  if (order === 'snapshot first') {
    await render(existing(chatId), entries)
    expectSameNodes(before)
  }
  await settle(chatId, chatId)
  await render({ ...existing(chatId), acceptedStartChatId: chatId }, entries)
  expectSameNodes(before)
  return { entries, before }
}

beforeEach(() => {
  vi.useFakeTimers()
  window.localStorage.clear()
  outbox = new FirstChatSubmit()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(640)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(6000)
  // Each turn is 100px tall, placed by the number at the end of its key.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const key = this.dataset.messageKey
    const height = key ? 100 : 400
    const top = key ? Number(/-(\d+)$/.exec(key)?.[1] ?? 0) * 100 - (viewport()?.scrollTop ?? 0) : 0
    return { top, bottom: top + height, left: 0, right: 640, width: 640, height, x: 0, y: top, toJSON() {} }
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  outbox.dispose()
  container.remove()
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it.each(['result first', 'snapshot first'] as const)(
  'accepting the first message keeps the transcript and Thinking response (%s)', async order => {
    await acceptFirstMessage('chat-a', order)
  })

it('saves the reading position under the accepted chat without remounting', async () => {
  const { entries, before } = await acceptFirstMessage('chat-a', 'result first')
  const accepted = { ...existing('chat-a'), acceptedStartChatId: 'chat-a', live: true }
  await render(accepted, entries)
  await act(async () => outbox.finishStarting())
  await render(accepted, entries)
  expectSameNodes(before)

  await act(async () => {
    viewport().dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }))
    viewport().scrollTop = 1235
    viewport().dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(32)
  })
  expect(JSON.parse(window.localStorage.getItem(storageKey('chat-a')) ?? 'null'))
    .toMatchObject({ kind: 'turn', key: 'first-chat-a' })

  await render({ ...existing('chat-a'), live: true }, entries)
  expectSameNodes(before)
})

it('switching chats rebuilds the transcript and restores that chat\'s position', async () => {
  savePosition('chat-a', 'a-12', -25)
  savePosition('chat-b', 'b-20', -10)
  await render(existing('chat-a'), historyOf('a'))
  const before = viewport()
  expect(before.scrollTop).toBe(1225)

  await render(existing('chat-b'), historyOf('b'))
  expect(viewport()).not.toBe(before)
  expect(viewport().scrollTop).toBe(2010)
})

it('a new chat after an accepted one starts over, then keeps its own transcript on acceptance', async () => {
  const first = await acceptFirstMessage('chat-a', 'result first')
  await act(async () => outbox.finishStarting())

  await render(unbound, [entry('draft')])
  expect(viewport()).not.toBe(first.before.viewport)
  expect(response()).not.toBe(first.before.response)

  await acceptFirstMessage('chat-b', 'result first')
})

it('opening an existing chat from an idle unbound page restores its position', async () => {
  savePosition('chat-b', 'b-20', -10)
  await render(unbound, [entry('draft')])
  const before = viewport()

  await render(existing('chat-b'), historyOf('b'))
  expect(viewport()).not.toBe(before)
  expect(viewport().scrollTop).toBe(2010)
})

it('opening an existing chat while a first message is starting restores its position', async () => {
  savePosition('chat-b', 'b-20', -10)
  await send('first')
  await render(unbound, [entry('first')])
  const before = viewport()

  await render(existing('chat-b'), historyOf('b'))
  expect(viewport()).not.toBe(before)
  expect(viewport().scrollTop).toBe(2010)
})

it('the same chat on another surface rebuilds the transcript', async () => {
  savePosition('chat-a', 'a-12', -25)
  savePosition('chat-a', 'a-20', -10, 'other-surface')
  await render(existing('chat-a'), historyOf('a'))
  const before = viewport()

  await render({ ...existing('chat-a'), surfaceId: 'other-surface' }, historyOf('a'))
  expect(viewport()).not.toBe(before)
  expect(viewport().scrollTop).toBe(2010)
})
