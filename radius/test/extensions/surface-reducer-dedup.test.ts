import test from 'node:test'
import assert from 'node:assert/strict'

import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
// Import the runtime values from their source modules: tsx's ESM loader does
// not surface `export *`-re-exported values through the chat-core barrel
// (types resolve fine), so the barrel import works only for the type above.
import * as radiusEventReducerModule from '../../../packages/chat-core/src/agent/radius-event-reducer.ts'
import * as canonicalRadiusEventsModule from '../../../packages/chat-core/src/agent/canonical-radius-events.ts'

const radiusEventReducer = (
  radiusEventReducerModule as typeof radiusEventReducerModule & { default?: typeof radiusEventReducerModule }
).default ?? radiusEventReducerModule
const canonicalRadiusEvents = (
  canonicalRadiusEventsModule as typeof canonicalRadiusEventsModule & { default?: typeof canonicalRadiusEventsModule }
).default ?? canonicalRadiusEventsModule
const { RadiusAgentEventReducer } = radiusEventReducer
const { createCanonicalRadiusAgentEvent } = canonicalRadiusEvents

function event(
  seq: number,
  kind: CanonicalRadiusAgentEvent['kind'],
  payload: Record<string, unknown> = {},
  createdAt = seq,
): CanonicalRadiusAgentEvent {
  return createCanonicalRadiusAgentEvent({
    conversationId: 'conversation-1',
    turnId: 'turn-1',
    seq,
    kind,
    source: 'pi',
    runId: 'run-1',
    payload,
    createdAt,
  })
}

function assistantText(state: radiusEventReducerModule.RadiusAgentEventReducerState) {
  return state.agentItems.map(item => item.kind === 'assistant' ? item.text : '').join('')
}

const turnEvents: CanonicalRadiusAgentEvent[] = [
  event(1, 'turn.started'),
  event(2, 'message.delta', { itemId: 'assistant-1', text: 'Hello' }),
  event(3, 'message.delta', { itemId: 'assistant-1', text: ' world' }),
  event(4, 'turn.completed', { exitCode: 0 }),
]

for (const [first, second] of [
  [['a', 'answer'], ['b', 'answer']],
  [['a::b', 'answer'], ['a', 'b::answer']],
] as const) test(`assistant deltas, finalization and replay stay local to ${first.join('/')} and ${second.join('/')}`, () => {
  const reducer = new RadiusAgentEventReducer()
  const emit = ([runId, itemId]: readonly [string, string], seq: number, text: string, final = false) =>
    createCanonicalRadiusAgentEvent({
      conversationId: 'conversation-1', turnId: `turn-${runId}`, runId, seq,
      source: 'pi', createdAt: 2 * seq + Number(runId === second[0]),
      kind: final ? 'message.completed' : 'message.delta', payload: { itemId, text },
    })
  const batch = [emit(first, 1, 'A'), emit(second, 1, 'B'), emit(first, 2, 'Alpha', true)]
  assert.equal(assistantText(reducer.apply(batch, { isStreaming: true })), 'AlphaB')
  const journal = [...batch, emit(second, 2, 'eta')]
  const result = reducer.apply(journal, { isStreaming: true, readJournal: () => journal })
  assert.equal(assistantText(result), 'AlphaBeta')
  assert.deepEqual(result.agentRuns.map(run => run.items.flatMap(item =>
    item.kind === 'assistant' ? [item.text] : [])), [['Alpha'], ['Beta']])
})

test('matching completions finalize each segment and later corrections preserve its neighbors', () => {
  const reducer = new RadiusAgentEventReducer()
  const batch = [
    event(1, 'message.delta', { itemId: 'one', text: 'One' }),
    event(2, 'message.delta', { itemId: 'two', text: 'Two' }),
    event(3, 'message.completed', { itemId: 'one', text: 'One' }),
    event(4, 'message.completed', { itemId: 'two', text: 'Two' }),
  ]
  const original = reducer.apply(batch, { isStreaming: false })
  assert.equal(assistantText(original), 'OneTwo')
  assert.deepEqual(original.agentRuns[0].items.map(item => item.kind === 'assistant' && item.isFinal), [true, true])
  assert.equal(assistantText(reducer.apply([
    event(5, 'message.delta', { itemId: 'two', text: 'late' }),
  ])), 'OneTwo')
  assert.equal(assistantText(reducer.apply([
    event(6, 'message.completed', { itemId: 'one', text: 'Corrected' }),
  ])), 'CorrectedTwo')
  assert.equal(assistantText(original), 'OneTwo')
})

test('a late delta stays ignored during journal replay without closing the next message', () => {
  const journal = [
    event(1, 'message.completed', { itemId: 'first', text: 'A' }),
    event(2, 'message.delta', { itemId: 'second', text: 'B' }),
    event(3, 'message.delta', { itemId: 'first', text: 'late' }),
    event(4, 'message.completed', { itemId: 'first', text: 'Corrected' }),
    event(5, 'message.delta', { itemId: 'second', text: 'C' }),
  ]
  const live = new RadiusAgentEventReducer()
  for (const item of journal) live.apply([item], { isStreaming: true })
  const replay = new RadiusAgentEventReducer().apply(journal, { isStreaming: true })
  assert.equal(assistantText(replay), 'CorrectedBC')
  assert.deepEqual(live.getState().agentItems, replay.agentItems)
})

test('the same event delivered live and again via resume does not duplicate output', () => {
  const reducer = new RadiusAgentEventReducer()
  // Live: subscribe caught events 1-2.
  reducer.apply(turnEvents.slice(0, 2), { readJournal: () => turnEvents, isStreaming: true })
  // Resume backfill overlaps (re-delivers 2) and adds 3-4.
  const state = reducer.apply(turnEvents.slice(1), { readJournal: () => turnEvents, isStreaming: false })

  assert.match(JSON.stringify(state.agentItems), /Hello world/)
  assert.equal(state.agentRuns.length, 1)
  assert.equal(state.terminalStatus, 'completed')
})

test('re-applying the full turn is a no-op (idempotent)', () => {
  const reducer = new RadiusAgentEventReducer()
  const first = reducer.apply(turnEvents, { readJournal: () => turnEvents, isStreaming: false })
  const second = reducer.apply(turnEvents, { readJournal: () => turnEvents, isStreaming: false })

  assert.deepEqual(second.agentItems, first.agentItems)
  assert.equal(second.agentRuns.length, first.agentRuns.length)
})

test('out-of-order, overlapping live/resume batches converge to the in-order state', () => {
  const reference = new RadiusAgentEventReducer().apply(turnEvents, { readJournal: () => turnEvents, isStreaming: false })

  const scrambled = new RadiusAgentEventReducer()
  scrambled.apply([turnEvents[2], turnEvents[0]], { readJournal: () => turnEvents, isStreaming: true }) // 3, 1
  scrambled.apply([turnEvents[3], turnEvents[1], turnEvents[2]], { readJournal: () => turnEvents, isStreaming: false }) // 4, 2, dup 3
  const state = scrambled.apply(turnEvents.slice(0, 2), { readJournal: () => turnEvents, isStreaming: false }) // dup 1, 2

  assert.deepEqual(state.agentItems, reference.agentItems)
  assert.equal(state.agentRuns.length, reference.agentRuns.length)
  assert.equal(state.terminalStatus, reference.terminalStatus)
})

test('an end (turn.completed) seen before earlier deltas still resolves correctly', () => {
  const reducer = new RadiusAgentEventReducer()
  // End races ahead of the resume that carries the missing deltas.
  reducer.apply([event(4, 'turn.completed', { exitCode: 0 })], { readJournal: () => turnEvents, isStreaming: false })
  const state = reducer.apply(turnEvents.slice(0, 3), { readJournal: () => turnEvents, isStreaming: false })

  assert.match(JSON.stringify(state.agentItems), /Hello world/)
  assert.equal(state.terminalStatus, 'completed')
})

test('system notices survive the out-of-order rebuild exactly once', () => {
  // The rebuild path (out-of-order arrival) resets the incremental processor
  // and re-feeds every event. System/log items are append-only inside the
  // processor, so a reset that misses them duplicates each notice per rebuild
  // — observed live as 4x "Compacting conversation…" rows on a /compact turn.
  const compactEvents: CanonicalRadiusAgentEvent[] = [
    event(1, 'turn.started'),
    event(2, 'system.notice', { level: 'info', message: 'Compacting conversation…', display: 'status' }),
    event(3, 'system.notice', { level: 'warning', message: 'Compaction failed: Not enough messages to compact.', display: 'notice' }),
    event(4, 'message.completed', { itemId: 'assistant-1', text: 'Not enough messages to compact.' }),
    event(5, 'turn.completed', { exitCode: 0 }),
  ]

  const reducer = new RadiusAgentEventReducer()
  // Both notices land, then genuinely new lower-seq events arrive late
  // (resume backfill racing the live push) — each forces a full rebuild.
  reducer.apply([compactEvents[1], compactEvents[2], compactEvents[4]], { readJournal: () => compactEvents, isStreaming: true })
  reducer.apply([compactEvents[0]], { readJournal: () => compactEvents, isStreaming: true })
  reducer.apply([compactEvents[3]], { readJournal: () => compactEvents, isStreaming: false })
  const state = reducer.getState()

  const systemMessages = state.agentRuns
    .flatMap((run) => run.items)
    .filter((item): item is { kind: 'system'; message: string } =>
      (item as { kind?: string }).kind === 'system')
    .map((item) => item.message)
  assert.deepEqual(systemMessages, [
    'Compacting conversation…',
    'Compaction failed: Not enough messages to compact.',
  ])
})

for (const interleavedTools of ['all', 'explore-and-edits']) {
  test(`ordered transcript retains the same runs without a second event log (${interleavedTools})`, () => {
    const transcript = new RadiusAgentEventReducer()
    const stream = [
      event(1, 'turn.started', { transcript: { interleavedTools } }),
      event(2, 'tool.started', { toolId: 'tool', name: 'Bash', args: { command: 'npm run build' } }),
      event(3, 'tool.completed', { toolId: 'tool', name: 'Bash', result: 'built' }),
      event(4, 'message.completed', { itemId: 'answer', text: 'Done' }),
      event(5, 'turn.completed'),
    ]
    for (const item of stream) {
      const options = { isStreaming: item.seq < stream.length }
      const expected = new RadiusAgentEventReducer().apply(stream.slice(0, item.seq), options)
      const actual = transcript.apply([item], options)
      assert.deepEqual(actual.agentRuns, expected.agentRuns)
      assert.deepEqual(actual.agentItems, expected.agentItems)
      assert.equal('events' in actual || 'agentEvents' in actual || 'tools' in actual, false)
    }
  })
}
