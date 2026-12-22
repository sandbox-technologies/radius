import type { ConversationFrame, ConversationUpdate } from '../../src/shared/chat/conversation'
import { expect, it, vi } from 'vitest'
import { createDetachedChatDelivery } from '../../src/renderer/features/radius-core-surfaces/detached-chat-delivery'
import { ConversationStore } from '../../src/renderer/internal-pages/chat/conversation-store'
import { decodeConversation } from '../../src/shared/chat/conversation'

it('keeps the same hidden queue from waking the transcript and publishes the newest revision on reveal', () => {
  const chip = { id: 'next', text: 'next', inputText: 'next', html: 'next', imageAttachments: [], quoteAttachments: [] }
  function measure(reuse: boolean) {
    const page = Object.assign(new EventTarget(), { hidden: false })
    let publish!: (frame: ConversationFrame) => void
    const store = new ConversationStore('chat', (_, receive) => {
      publish = frame => receive(decodeConversation(frame))
      return () => {}
    }, page)
    const listener = vi.fn()
    const off = store.subscribe(listener)
    const send = (seq: number) => publish({
      conversationId: 'chat', active: { turnId: 'turn', requestId: 'request' }, order: ['turn'],
      hasEarlier: false, changedTurnId: 'turn',
      changed: [JSON.stringify({ id: 'turn', index: 0, status: 'running', seq, messages: [], runs: [], plans: [] })],
      ...(reuse && seq > 1 ? { queueUnchanged: true as const } : { queued: [chip] }),
    })
    send(1)
    listener.mockClear()
    page.hidden = true
    page.dispatchEvent(new Event('visibilitychange'))
    for (let i = 2; i <= 101; i++) send(i)
    const hidden = listener.mock.calls.length
    page.hidden = false
    page.dispatchEvent(new Event('visibilitychange'))
    const result = { hidden, total: listener.mock.calls.length, seq: store.getSnapshot().turns[0].seq }
    off()
    return result
  }
  // An equal queue is no reason to wake a hidden page, whether it was resent or marked unchanged.
  expect(measure(false)).toEqual({ hidden: 0, total: 1, seq: 101 })
  expect(measure(true)).toEqual({ hidden: 0, total: 1, seq: 101 })
})

it('retains queued chip data while detached transcript patches batch, including after a failed steer', () => {
  let update!: (value: ConversationFrame) => void
  vi.stubGlobal('window', { browserShell: {
    onConversation: (_id: string, _limit: number, _known: unknown, receive: typeof update) => {
      update = receive
      return () => {}
    },
  } })
  let reveal!: () => void
  const target = {
    lifecycleVisibility: 'hidden', pageVisible: false, viewportVisible: false, boundToViewport: false,
    observeState(fn: () => void) { reveal = fn; return () => {} },
  }
  const frames: ConversationFrame[] = []
  const delivery = createDetachedChatDelivery(target).conversation('a', frame => frames.push(frame))
  const detach = window.browserShell.onConversation('a', 8, [], delivery.push)
  try {
    const active = { turnId: 'turn', requestId: 'request' }
    const revision = { conversationId: 'a', active, order: ['turn'], changed: [], hasEarlier: false }
    const chip = { id: 'follow', text: 'edit', inputText: 'edit', html: '<p>edit</p>', imageAttachments: [], quoteAttachments: [] }
    const patch = (seq: number): ConversationFrame => ({
      ...revision, queueUnchanged: true, changedTurnId: 'turn', itemPatches: [String(seq)],
    })
    update({ ...revision, queued: [chip] })
    update(patch(1))
    update(patch(2))
    update(patch(3))
    expect(frames).toHaveLength(2)
    expect(frames[0].queued).toEqual([chip])
    const failed = { ...chip, steerError: 'retry' }
    update({ ...revision, queued: [failed] })
    expect(frames[2].itemPatches).toEqual(['2', '3'])
    expect(frames[3].queued).toEqual([failed])
    update(patch(4))
    update(patch(5))
    target.pageVisible = true
    reveal()
    expect(frames.at(-1)?.itemPatches).toEqual(['5'])
    update({ ...revision, queued: [] })
    expect(frames.at(-1)?.queued).toEqual([])
  } finally {
    delivery.release()
    detach()
    vi.unstubAllGlobals()
  }
})

it('updates queue chips independently of transcript revisions and ignores other conversations', () => {
  let update!: (value: ConversationUpdate) => void
  const off = vi.fn()
  const store = new ConversationStore('a', (_, receive) => { update = receive; return off })
  const render = vi.fn()
  const stop = store.subscribe(render)
  const revision = { conversationId: 'a', order: [], changed: [], hasEarlier: false }
  update(revision)
  const messages = store.getSnapshot().messages
  const queued = [{ id: 'q', text: 'hello', inputText: 'hello', html: '', quoteAttachments: [], imageAttachments: [] }]
  update({ ...revision, queued })
  update({ ...revision, queued: structuredClone(queued) })
  update({ ...revision, conversationId: 'other' })
  expect(store.getSnapshot().queued).toEqual(queued)
  expect(store.getSnapshot().messages).toBe(messages)
  expect(render).toHaveBeenCalledTimes(2)
  update(revision)
  expect(store.getSnapshot().queued).toEqual([])
  stop()
  expect(off).toHaveBeenCalledOnce()
})
