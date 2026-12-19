import { ConversationStore } from '../../src/renderer/internal-pages/chat/conversation-store'
import type { ConversationUpdate } from '../../src/shared/chat/conversation'
import { expect, it, vi } from 'vitest'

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
