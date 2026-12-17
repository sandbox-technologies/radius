import assert from 'node:assert/strict'
import test from 'node:test'
import { createDetachedChatDelivery } from '../../src/renderer/features/radius-core-surfaces/detached-chat-delivery'
import type { BrowserShellChatTurnEventsPayload as TurnEvents } from '../../src/shared/chat/contracts'

function delta(seq: number, text = 'x'): TurnEvents {
  return { turnId: 't', events: [{
    protocol: 'radius.agent.event', version: 1, conversationId: 'chat', runId: 'r', turnId: 't',
    seq, eventId: String(seq), createdAt: seq, source: 'pi', payload: { text },
    kind: seq % 4 ? 'message.delta' : 'tool.output.delta',
  }] }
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
  const received: TurnEvents[] = []
  const queue = delivery.events('t', p => received.push(p))
  return { target, delivery, queue, listeners, received }
}

test('all four detached flags are required; changing any one flushes without a new event', () => {
  for (const change of [{ pageVisible: true }, { viewportVisible: true }, { boundToViewport: true },
    { lifecycleVisibility: 'visible' }, { pageVisible: undefined }, { lifecycleVisibility: 'unknown' }]) {
    const { queue, received, target, listeners } = setup()
    queue.push(delta(1))
    queue.push(delta(2))
    assert.equal(received.length, 0)
    Object.assign(target, change)
    for (const fn of listeners) fn()
    assert.equal(received.length, 1)
    const next = delta(3)
    queue.push(next)
    assert.equal(received[1], next)
    assert.deepEqual(received.flatMap(p => p.events), [1, 2, 3].flatMap(i => delta(i).events))
    queue.release()
    assert.equal(listeners.size, 0)
  }
})

test('bounded envelopes retain every event, including repeated and out-of-order sequences', () => {
  const { queue, delivery, received } = setup()
  const input = Array.from({ length: 1000 }, (_, i) => delta(i % 47))
  for (const p of input) queue.push(p)
  assert.equal(received.length, 62)
  delivery.beforeEnd('other')
  assert.equal(received.length, 62)
  delivery.beforeEnd('t')
  assert.equal(received.length, 63)
  assert.deepEqual(received.flatMap(p => p.events), input.flatMap(p => p.events))
  queue.release()
})

test('oversize, multi-event, extended envelopes and non-deltas are immediate ordering barriers', () => {
  const { queue, received } = setup()
  const terminal = delta(2)
  terminal.events[0].kind = 'turn.completed'
  for (const barrier of [terminal, delta(2, 'x'.repeat(20000)), { ...delta(2), extra: 1 },
    { turnId: 't', events: [delta(2).events[0], delta(3).events[0]] }]) {
    queue.push(delta(1))
    queue.push(barrier)
    assert.deepEqual(received.splice(0), [delta(1), barrier])
  }
  queue.push(delta(4, 'x'.repeat(9000)))
  queue.push(delta(5, 'x'.repeat(9000)))
  assert.equal(received.length, 1)
  queue.release()
})

test('sparse bursts flush once; cancellation and scope discard do not leak across lifetimes', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { delivery, queue, received, listeners } = setup()
  queue.push(delta(1))
  t.mock.timers.tick(199)
  queue.push(delta(2))
  t.mock.timers.tick(1)
  assert.deepEqual(received.flatMap(p => p.events.map(e => e.seq)), [1, 2])
  queue.push(delta(3))
  delivery.discard()
  t.mock.timers.tick(400)
  queue.push(delta(4))
  queue.release()
  queue.release()
  queue.push(delta(5))
  t.mock.timers.tick(400)
  assert.equal(received.length, 1)
  assert.equal(listeners.size, 0)
})
