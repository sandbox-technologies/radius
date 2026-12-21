import assert from 'node:assert/strict'
import test from 'node:test'
import { bindConversation, boundConversation, ConversationStore, subscribeBinding,
  type WatchConversation } from '../../src/renderer/internal-pages/chat/conversation-store.ts'
import type { ConversationTurn, ConversationUpdate } from '../../src/shared/chat/conversation.ts'

function turn(id: string, index: number, seq: number, status: ConversationTurn['status'] = 'running'): ConversationTurn {
  return { id, index, seq, status,
    messages: [{ id: id + '-user', role: 'user', parts: [{ type: 'text', text: 'question' }] }],
    runs: [{ key: id, runId: id, turnId: id, turnIndex: index, items: [
      { kind: 'assistant', key: id, runId: id, segmentId: id, text: String(seq), isFinal: status !== 'running' },
    ] }], plans: [] }
}

function frame(conversationId: string, changed: ConversationTurn[], order = changed.map(t => t.id)): ConversationUpdate {
  return { conversationId, changed, order, hasEarlier: false }
}

function harness() {
  const subscriptions: Array<{ limit: number; receive: (value: ConversationUpdate) => void;
    known: [string, string][]; disposed: boolean }> = []
  const watch: WatchConversation = (limit, receive, known) => {
    const record = { limit, receive, known, disposed: false }
    subscriptions.push(record)
    return () => { record.disposed = true }
  }
  return { subscriptions, watch }
}

test('active suffix preserves stable projections but reorders and plan edits reconcile normally', () => {
  const { subscriptions, watch } = harness()
  const store = new ConversationStore('a', watch)
  const off = store.subscribe(() => {})
  const { receive } = subscriptions[0]
  const old = turn('old', 0, 3, 'completed')
  const row = turn('live', 1, 1)
  receive(frame('a', [old, row]))
  const first = store.getSnapshot()
  const patch = (seq: number, order = ['old', 'live']) => {
    const { runs, ...next } = turn('live', 1, seq)
    const { items, ...run } = runs[0]
    if (seq === 3) next.plans.push({ turnId: 'live', key: 'plan', contributingToolIds: [], steps: [],
      completedCount: 0, totalCount: 1, currentStepIndex: 0, lastSeq: seq })
    receive({ ...frame('a', [], order), itemPatches: [{ base: (seq - 1) + '/running',
      turn: next, run, size: 1, items: [[0, items[0]]] }] })
  }
  patch(2)
  const second = store.getSnapshot()
  assert.equal(second.planProgress, first.planProgress)
  assert.equal(second.messages, first.messages)
  assert.equal(second.agentRuns[0], first.agentRuns[0])
  assert.notEqual(second.agentRuns[1], first.agentRuns[1])
  assert.equal(first.turns[1].seq, 1)
  patch(3)
  assert.equal(store.getSnapshot().planProgress[0].key, 'plan')
  patch(4)
  assert.equal(store.getSnapshot().planProgress.length, 0)
  patch(5, ['live', 'old'])
  assert.deepEqual(store.getSnapshot().turns.map(t => t.id), ['live', 'old'])
  off()
})

test('each document follows its own visibility and hidden work cannot cross teardown', () => {
  const { subscriptions, watch } = harness()
  const hidden = Object.assign(new EventTarget(), { hidden: true })
  const visible = Object.assign(new EventTarget(), { hidden: false })
  const first = new ConversationStore('a', watch, hidden)
  const second = new ConversationStore('a', watch, visible)
  const off = first.subscribe(() => {})
  const release = second.subscribe(() => {})
  for (const seq of [1, 2, 3]) {
    for (const sub of subscriptions) sub.receive(frame('a', [turn('one', 0, seq)]))
  }
  assert.equal(first.getSnapshot().turns[0].seq, 1)
  assert.equal(second.getSnapshot().turns[0].seq, 3)
  off()
  hidden.hidden = false
  hidden.dispatchEvent(new Event('visibilitychange'))
  assert.equal(first.getSnapshot().turns[0].seq, 1)
  const resume = first.subscribe(() => {})
  assert.deepEqual(subscriptions[2].known, [['one', '1/running']])
  subscriptions[2].receive(frame('a', [turn('one', 0, 4)]))
  assert.equal(first.getSnapshot().turns[0].seq, 4)
  resume()
  release()
})

test('binding changes clear old plans, ignore stale callbacks and never poll a stopped stream', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const { subscriptions, watch } = harness()
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { chrome: { corona: { agent: { onConversation: watch } } } } })
  let changes = 0
  const off = subscribeBinding(() => { changes++ })
  t.after(() => {
    off()
    bindConversation(null)
    if (prior) Object.defineProperty(globalThis, 'window', prior)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  bindConversation('a')
  const row = turn('first', 0, 1)
  row.plans.push({ turnId: 'first', key: 'step', contributingToolIds: [], steps: [],
    totalCount: 1, completedCount: 0, currentStepIndex: 0, lastSeq: 1 })
  subscriptions[0].receive(frame('a', [row]))
  assert.equal(boundConversation('a').getSnapshot().planProgress.length, 1)
  bindConversation('a')
  assert.equal(changes, 1)
  bindConversation('b')
  assert.equal(subscriptions[0].disposed, true)
  subscriptions[0].receive(frame('a', [turn('first', 0, 2)]))
  subscriptions[1].receive(frame('a', [row]))
  assert.equal(boundConversation('b').getSnapshot().attached, false)
  assert.equal(boundConversation('a').getSnapshot().turns.length, 0)
  subscriptions[1].receive(frame('b', [turn('second', 0, 5, 'completed')]))
  const page = boundConversation('b').getSnapshot()
  assert.equal(page.isStreaming, false)
  assert.equal(page.lastTurnEnd?.ok, true)
  assert.deepEqual(page.planProgress, [])
  t.mock.timers.tick(60000)
  assert.equal(subscriptions.length, 2)
  assert.equal(changes, 2)
})

test('tearing down during history extension releases both observers and ignores late responses', () => {
  const { subscriptions, watch } = harness()
  const store = new ConversationStore('a', watch)
  const off = store.subscribe(() => {})
  subscriptions[0].receive({ ...frame('a', [turn('live', 8, 1)]), hasEarlier: true })
  store.loadEarlier({ prefetchTurnIndexes: [8] })
  const before = store.getSnapshot()
  subscriptions[1].receive(frame('different', [turn('wrong', 0, 1)]))
  subscriptions[0].receive(frame('a', [turn('live', 8, 2)]))
  assert.equal(store.getSnapshot(), before)
  assert.deepEqual(subscriptions.map(s => s.disposed), [false, false])
  off()
  assert.deepEqual(subscriptions.map(s => s.disposed), [true, true])
  subscriptions[1].receive(frame('a', [turn('live', 8, 3)]))
  assert.equal(store.getSnapshot(), before)
})

test('a synchronous history handoff retires late-returning cleanup handles exactly once', () => {
  const stopped: number[] = []
  const store = new ConversationStore('a', (limit, receive) => {
    receive({ ...frame('a', [turn('live', 8, limit)]), hasEarlier: limit === 8 })
    return () => { stopped.push(limit) }
  })
  const off = store.subscribe(() => store.loadEarlier({ prefetchTurnIndexes: [8] }))
  assert.deepEqual(stopped, [8])
  assert.equal(store.getSnapshot().turns[0].seq, 16)
  off()
  assert.deepEqual(stopped, [8, 16])
})

test('the latest observer replaces attempts atomically even when the older page finishes late', () => {
  const { subscriptions, watch } = harness()
  const store = new ConversationStore('a', watch)
  let commits = 0
  const off = store.subscribe(() => { commits++ })
  const first = turn('first', 4, 5, 'completed')
  const next = turn('next', 5, 8)
  subscriptions[0].receive({ ...frame('a', [first, next]), hasEarlier: true })
  const previous = store.getSnapshot()
  for (let i = 0; i < 10; i++) store.loadEarlier({ prefetchTurnIndexes: [4] })
  assert.deepEqual(subscriptions.map(r => r.limit), [8, 16])
  assert.deepEqual(subscriptions[1].known, [['first', '5/completed'], ['next', '8/running']])
  assert.equal(previous, store.getSnapshot())
  const retry = turn('retry', 5, 1)
  subscriptions[1].receive(frame('a', [retry], ['first', 'retry']))
  assert.deepEqual(subscriptions.map(s => s.disposed), [true, false])
  subscriptions[0].receive(frame('a', [first, next]))
  const after = store.getSnapshot()
  assert.equal(after.turns[0], previous.turns[0])
  assert.deepEqual(after.agentRuns.map(r => r.turnId), ['first', 'retry'])
  assert.equal(after.activeTurnId, 'retry')
  assert.equal(commits, 2)
  const end = frame('a', [turn('retry', 5, 2, 'cancelled')], ['first', 'retry'])
  subscriptions[1].receive(end)
  subscriptions[1].receive(structuredClone(end))
  assert.equal(commits, 3)
  assert.equal(store.getSnapshot().isStreaming, false)
  assert.equal(store.getSnapshot().lastTurnEnd?.ok, false)
  off()
  assert.ok(subscriptions.every(r => r.disposed))
})

test('a terminal revision cannot be resurrected by an earlier live state at the same sequence', () => {
  const { subscriptions, watch } = harness()
  const store = new ConversationStore('a', watch)
  const off = store.subscribe(() => {})
  const { receive } = subscriptions[0]
  receive(frame('a', [turn('first', 0, 5)]))
  receive(frame('a', [turn('first', 0, 5, 'completed')]))
  const completed = store.getSnapshot()
  receive(frame('a', [turn('first', 0, 5)]))
  assert.equal(store.getSnapshot(), completed)
  off()
})
