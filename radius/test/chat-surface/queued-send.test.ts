import { activeChatTarget, observeConversation, watchConversation } from '../../src/renderer/features/chat/transport/active-chat-turns'
import type { ConversationFrame } from '../../src/shared/chat/conversation'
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
  expect(measure(false)).toEqual({ hidden: 100, total: 100, seq: 101 })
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
  const metadata = vi.fn()
  const stop = watchConversation('a', metadata)
  const detach = observeConversation('a', 8, [], delivery.push)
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
    expect(metadata).toHaveBeenCalledTimes(1)
    expect(activeChatTarget('a')?.queued).toEqual([chip])
    const failed = { ...chip, steerError: 'retry' }
    update({ ...revision, queued: [failed] })
    expect(frames[2].itemPatches).toEqual(['2', '3'])
    expect(frames[3].queued).toEqual([failed])
    update(patch(4))
    update(patch(5))
    target.pageVisible = true
    reveal()
    expect(frames.at(-1)?.itemPatches).toEqual(['5'])
    expect(activeChatTarget('a')?.queued).toEqual([failed])
    expect(metadata).toHaveBeenCalledTimes(2)
    update({ ...revision, queued: [] })
    expect(activeChatTarget('a')?.queued).toEqual([])
    expect(metadata).toHaveBeenCalledTimes(3)
  } finally {
    delivery.release()
    detach()
    stop()
    vi.unstubAllGlobals()
  }
})

it('routes commands from the same subscription that supplies the transcript', () => {
  let update!: (value: ConversationFrame) => void
  const off = vi.fn()
  vi.stubGlobal('window', { browserShell: {
    onConversation: (_id: string, _limit: number, _known: unknown, receive: typeof update) => {
      update = receive
      return off
    },
  } })
  const metadata = vi.fn()
  const render = vi.fn()
  const stop = watchConversation('a', metadata)
  const detach = observeConversation('a', 8, [], render)
  try {
    const active = { turnId: 'turn', requestId: 'request' }
    const revision = { conversationId: 'a', active, order: ['turn'], changed: [], hasEarlier: false }
    update(revision)
    update({ ...revision, conversationId: 'other' })
    expect(activeChatTarget('a')?.active).toEqual(active)
    update(revision)
    expect(metadata).toHaveBeenCalledTimes(1)
    expect(render).toHaveBeenCalledTimes(2)
    update({ ...revision, active: null })
    expect(activeChatTarget('a')?.active).toBeNull()
  } finally {
    detach()
    stop()
    vi.unstubAllGlobals()
  }
  expect(off).toHaveBeenCalledOnce()
  expect(activeChatTarget('a')).toBeUndefined()
})
