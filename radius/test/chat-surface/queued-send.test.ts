import { activeChatTarget, observeConversation, watchConversation } from '../../src/renderer/features/chat/transport/active-chat-turns'
import type { ConversationFrame } from '../../src/shared/chat/conversation'
import { expect, it, vi } from 'vitest'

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
    const revision = { conversationId: 'a', active, order: ['turn'], changed: '[]', hasEarlier: false }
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
