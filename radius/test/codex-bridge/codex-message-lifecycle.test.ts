import assert from 'node:assert/strict'
import test from 'node:test'

import { CodexCanonicalEventNormalizer } from '../../src/main/lib/codex/codex-canonical-events.ts'

test('command completion preserves an early prefix absent from streamed output', async () => {
  const { RadiusAgentEventReducer } = await import('@inspector/chat-core')
  const { createCanonicalRadiusAgentEvent } = await import('@inspector/chat-core/agent/canonical-radius-events')
  const normalizer = new CodexCanonicalEventNormalizer('command-prefix')
  const item = { id: 'exec-1', type: 'commandExecution', command: 'cat example.txt' }
  const normalized = [
    ...normalizer.normalize({ method: 'item/started', params: { item: { ...item, status: 'inProgress' } } }),
    ...normalizer.normalize({ method: 'item/commandExecution/outputDelta', params: { itemId: item.id, delta: 'LATE\n' } }),
    ...normalizer.normalize({ method: 'item/completed', params: { item: { ...item, status: 'completed', aggregatedOutput: 'EARLY\nLATE\n', exitCode: 0 } } }),
  ]
  const events = normalized.map((event, index) => createCanonicalRadiusAgentEvent({
    ...event, turnId: 'turn-1', conversationId: 'chat-1', runId: 'run-1', seq: index + 1,
  }))
  const reducer = new RadiusAgentEventReducer()
  reducer.apply(events)
  const renderedTool = reducer.getState().agentItems.flatMap((entry) => (
    entry.kind === 'interleaved-explore' ? entry.items : [entry]
  )).find((entry) => entry.kind === 'tool')
  assert.ok(renderedTool?.kind === 'tool')
  assert.equal(renderedTool.status, 'completed')
  assert.deepEqual(renderedTool.payload, {
    args: { command: item.command, cwd: undefined },
    streamingOutput: 'LATE\n',
    result: { success: { command: item.command, stdout: 'EARLY\nLATE\n', stderr: '', exitCode: 0 } },
  })
})

test('agent message starts preserve final-answer timing without finalizing subsequent deltas', (t) => {
  t.mock.method(Date, 'now', () => 1_000)
  const normalizer = new CodexCanonicalEventNormalizer('message-lifecycle')
  const item = { id: 'message-1', type: 'agentMessage', text: 'Initial text', phase: 'final_answer' }

  assert.deepEqual(normalizer.normalize({ method: 'item/started', params: { item } }), [])
  t.mock.method(Date, 'now', () => 2_000)
  const deltas = ['**', 'Streamed', '** answer.'].flatMap((delta) => normalizer.normalize({
    method: 'item/agentMessage/delta',
    params: { itemId: item.id, delta },
  }))
  assert.deepEqual(deltas.map((event) => event.kind), ['message.delta', 'message.delta', 'message.delta'])
  assert.equal(deltas.map((event) => event.payload.text).join(''), '**Streamed** answer.')
  for (const event of deltas) {
    assert.equal(event.payload.phase, 'final_answer')
    assert.equal(event.payload.startedAtMs, 1_000)
  }

  const completed = normalizer.normalize({
    method: 'item/completed',
    params: { item: { ...item, text: '**Streamed** answer with final correction.' } },
  })
  assert.equal(completed.length, 1)
  assert.equal(completed[0].kind, 'message.completed')
  assert.equal(completed[0].payload.itemId, item.id)
  assert.equal(completed[0].payload.text, '**Streamed** answer with final correction.')
  assert.equal(completed[0].payload.phase, 'final_answer')
  assert.equal(completed[0].payload.startedAtMs, 1_000)
})

for (const display of [
  { version: 1, mode: 'hide', replacement: { kind: 'wellbeingPromptHelpline' } },
  { version: 1, mode: 'block', reason: { kind: 'protection', protectionType: 'test' } },
]) test(`${display.mode} completions retract streamed answers and suppress async question fallbacks`, async () => {
  const { RadiusAgentEventReducer } = await import('@inspector/chat-core')
  const { createCanonicalRadiusAgentEvent } = await import('@inspector/chat-core/agent/canonical-radius-events')
  const normalizer = new CodexCanonicalEventNormalizer('moderated-message')
  const reducer = new RadiusAgentEventReducer()
  let seq = 0
  const canonicalize = (events: ReturnType<typeof normalizer.normalize>) => events.map(event => createCanonicalRadiusAgentEvent({
    ...event, turnId: 'turn-1', conversationId: 'chat-1', runId: 'run-1', seq: ++seq,
  }))
  const streamed = canonicalize(normalizer.normalize({ method: 'item/agentMessage/delta', params: {
    itemId: 'restricted', delta: 'RESTRICTED_STREAM',
  } }))
  reducer.apply(streamed)
  assert.match(JSON.stringify(reducer.getState().agentItems), /RESTRICTED_STREAM/)
  const completion = normalizer.normalize({ method: 'item/completed', params: { item: {
    id: 'restricted', type: 'agentMessage', delivery: 'async',
    questions: [{ title: 'RESTRICTED_QUESTION' }], moderation: { moderated: true, display },
  } } })
  assert.equal(completion.some(event => event.kind === 'message.completed'), false)
  assert.doesNotMatch(JSON.stringify(completion), /RESTRICTED_QUESTION/)
  const completed = canonicalize(completion)
  reducer.apply(completed, { readJournal: () => [...streamed, ...completed] })
  assert.deepEqual(reducer.getState().agentItems, [])
  const replay = new RadiusAgentEventReducer()
  replay.apply([...streamed, ...completed])
  assert.deepEqual(replay.getState().agentItems, [])
  assert.deepEqual(normalizer.normalize({ method: 'item/completed', params: { item: {
    type: 'agentMessage', text: 'RESTRICTED_WITHOUT_ID', moderation: { moderated: true, display },
  } } }), [])
})

test('0.153 structured async questions render once without blocking the active turn', () => {
  const normalizer = new CodexCanonicalEventNormalizer('async-question-lifecycle')
  // request_user_input_async emits the full question in both item/started
  // and item/completed, without agentMessage deltas or a server request.
  const item = {
    id: 'question-1',
    type: 'agentMessage',
    text: 'Which format should I use?\n- Markdown\n- Plain text',
    phase: 'final_answer',
    delivery: 'async',
    questions: [{ title: 'Which format should I use?', options: ['Markdown', 'Plain text'] }],
    memoryCitation: null,
  }
  const questionEvents = ['item/started', 'item/completed'].flatMap((method) => (
    normalizer.normalize({ method, params: { item } })
  ))
  assert.equal(questionEvents.length, 1)
  assert.equal(questionEvents[0].kind, 'message.completed')
  assert.equal(questionEvents[0].payload.text, item.text)
  assert.equal(questionEvents[0].payload.itemId, item.id)
  assert.equal(questionEvents[0].payload.phase, 'final_answer')
  assert.equal(questionEvents[0].payload.delivery, 'async')
  assert.deepEqual(questionEvents[0].payload.asyncQuestions, [{ question: 'Which format should I use?', answerKey: '0', header: 'Question 1', options: [{ label: 'Markdown' }, { label: 'Plain text' }] }])
  assert.deepEqual((questionEvents[0].raw as { params: { item: unknown } }).params.item, item)

  const continuation = normalizer.normalize({
    method: 'item/agentMessage/delta',
    params: { itemId: 'message-2', delta: 'I can continue the independent work.' },
  })
  assert.equal(continuation[0].kind, 'message.delta')
  assert.equal(continuation[0].payload.itemId, 'message-2')
  assert.deepEqual(normalizer.normalize({
    method: 'turn/completed', params: { turn: { status: 'completed' } },
  }), [])
})


test('async questions survive canonical replay and resolve after the turn without blocking it', async () => {
  const { RadiusAgentEventReducer } = await import('@inspector/chat-core')
  const { createCanonicalRadiusAgentEvent } = await import('@inspector/chat-core/agent/canonical-radius-events')
  const { validateCanonicalEventStream } = await import('@inspector/chat-core/agent/canonical-event-grammar')
  const normalizer = new CodexCanonicalEventNormalizer('question-replay')
  const question = normalizer.normalize({ method: 'item/completed', params: { item: {
    id: 'q-1', type: 'agentMessage', delivery: 'async', text: 'Which format?', questions: [{ title: 'Which format?', options: ['Markdown'] }],
  } } })[0]
  const events = [
    { kind: 'turn.started' as const, payload: {} },
    question,
    { kind: 'message.completed' as const, payload: { itemId: 'final-1', text: 'Finished independent work.' } },
    { kind: 'turn.completed' as const, payload: {} },
    { kind: 'question.resolved' as const, payload: { itemId: 'q-1', resolution: 'answered' } },
  ].map((event, index) => createCanonicalRadiusAgentEvent({ ...event, turnId: 'turn-1', conversationId: 'chat-1', runId: 'run-1', seq: index + 1 }))
  const reducer = new RadiusAgentEventReducer()
  reducer.apply(events)
  const state = reducer.getState()
  const questionItem = state.agentItems.find((item) => item.kind === 'assistant' && item.segmentId === 'q-1')
  assert.ok(questionItem?.kind === 'assistant')
  assert.equal(questionItem.asyncQuestions?.[0].question, 'Which format?')
  assert.equal(questionItem.questionResolution, 'answered')
  assert.doesNotMatch(JSON.stringify(state.agentItems), /permissionRequest/)
  assert.equal(state.terminalStatus, 'completed')
  assert.ok(JSON.stringify(state.agentItems).includes('Finished independent work.'))
  assert.deepEqual(validateCanonicalEventStream(events).filter((violation) => violation.severity === 'error'), [])
})
