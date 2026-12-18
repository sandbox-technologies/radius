import assert from 'node:assert/strict'
import test from 'node:test'
import { createDetachedChatDelivery } from '../../src/renderer/features/radius-core-surfaces/detached-chat-delivery'
import type { ConversationFrame } from '../../src/shared/chat/conversation'

function frame(seq: number): ConversationFrame {
  return { conversationId: 'chat', order: ['a', 'b'], active: { turnId: 'b', requestId: 'r' },
    hasEarlier: false, changedTurnId: 'b', changed: [JSON.stringify({ id: 'b', seq, text: 'x'.repeat(seq) })] }
}

function setup() {
  const listeners = new Set<() => void>()
  const target = {
    lifecycleVisibility: 'hidden', pageVisible: false, viewportVisible: false, boundToViewport: false,
    observeState(fn: () => void) {
      listeners.add(fn)
      fn()
      return () => { listeners.delete(fn) }
    },
  }
  const delivery = createDetachedChatDelivery(target)
  const received: ConversationFrame[] = []
  const queue = delivery.conversation('chat', p => received.push(p))
  queue.push(frame(0))
  assert.deepEqual(received.splice(0), [frame(0)])
  return { target, delivery, queue, listeners, received }
}

test('all four detached flags are required; changing any one flushes without a new update', () => {
  for (const change of [{ pageVisible: true }, { viewportVisible: true }, { boundToViewport: true },
    { lifecycleVisibility: 'visible' }, { pageVisible: undefined }, { lifecycleVisibility: 'unknown' }]) {
    const { queue, received, target, listeners } = setup()
    queue.push(frame(1))
    queue.push(frame(2))
    assert.equal(received.length, 0)
    Object.assign(target, change)
    for (const fn of listeners) fn()
    assert.deepEqual(received, [frame(2)])
    const next = frame(3)
    queue.push(next)
    assert.equal(received[1], next)
    queue.release()
    assert.equal(listeners.size, 0)
  }
})

test('first active patch after hiding primes the page; further patches batch until reveal', () => {
  const { queue, target, listeners, received } = setup()
  const show = (visible: boolean) => {
    target.pageVisible = visible
    for (const fn of listeners) fn()
  }
  const patch = (seq: number) => ({ ...frame(seq), changed: [], itemPatches: [String(seq)] })
  show(true)
  show(false)
  show(false)
  queue.push(patch(1))
  show(false)
  queue.push(patch(2))
  queue.push(patch(3))
  assert.deepEqual(received, [patch(1)])
  show(true)
  assert.deepEqual(received, [patch(1), { ...patch(3), itemPatches: ['2', '3'] }])
  queue.release()
})

test('hidden patch delivery keeps a bounded chain and never drops the base replacement', () => {
  const { queue, received } = setup()
  const patch = (seq: number) => ({ ...frame(seq), changed: [], itemPatches: [String(seq)] })
  queue.push(frame(1))
  for (let i = 2; i <= 18; i++) queue.push(patch(i))
  assert.deepEqual(received, [{ ...frame(1), itemPatches: Array.from({ length: 16 }, (_, i) => String(i + 2)) }])
  queue.push(frame(19))
  queue.push(patch(20))
  const end = { ...frame(21), active: null }
  queue.push(end)
  assert.deepEqual(received.slice(1), [{ ...frame(19), itemPatches: ['20'] }, end])
  queue.release()
})

test('a different row, terminal state, queue edit or routing change flushes prior work first', () => {
  for (const barrier of [{ ...frame(2), active: null }, { ...frame(2), changedTurnId: 'a' },
    { ...frame(2), changedTurnId: undefined }, { ...frame(2), changed: ['one', 'two'] },
    { ...frame(2), order: ['b', 'a'] }, { ...frame(2), queued: [{ id: 'queued' }] } as ConversationFrame,
    { ...frame(2), active: { turnId: 'c', requestId: 'new' } }]) {
    const { queue, received } = setup()
    queue.push(frame(1))
    queue.push(barrier)
    assert.deepEqual(received, [frame(1), barrier])
    queue.release()
  }
})

test('hidden full revisions coalesce for at most 200 ms and cannot leak across document lifetimes', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { delivery, queue, received, listeners } = setup()
  queue.push(frame(1))
  t.mock.timers.tick(199)
  for (let i = 2; i <= 1000; i++) queue.push(frame(i))
  assert.equal(received.length, 0)
  t.mock.timers.tick(1)
  assert.deepEqual(received.splice(0), [frame(1000)])
  queue.push(frame(1001))
  delivery.discard()
  t.mock.timers.tick(400)
  assert.equal(received.length, 0)
  queue.push(frame(1002))
  assert.deepEqual(received.splice(0), [frame(1002)])
  queue.push(frame(1003))
  queue.release()
  queue.release()
  queue.push(frame(1004))
  t.mock.timers.tick(400)
  assert.equal(received.length, 0)
  assert.equal(listeners.size, 0)
})
