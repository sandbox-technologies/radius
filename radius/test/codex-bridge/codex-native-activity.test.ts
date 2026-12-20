import assert from 'node:assert/strict'
import test from 'node:test'
import { CodexCanonicalEventNormalizer } from '../../src/main/lib/codex/codex-canonical-events.ts'

test('native subagent receipts retain resolved metadata without inventing a child lifetime', async () => {
  const { RadiusAgentEventReducer } = await import('@inspector/chat-core')
  const { createCanonicalRadiusAgentEvent } = await import('@inspector/chat-core/agent/canonical-radius-events')
  const normalizer = new CodexCanonicalEventNormalizer('r')
  const item = { id: 'start', type: 'subAgentActivity', kind: 'started', agentThreadId: 'child', agentPath: '/root/review',
    model: 'gpt-6.1-terra', reasoningEffort: 'high' }
  assert.deepEqual(normalizer.normalize({ method: 'item/started', params: { item } }), [])
  const receipts = ['started', 'interacted', 'interrupted', 'completed'].flatMap((kind) => normalizer.normalize({
    method: 'item/completed', params: { item: { ...item, id: kind, kind,
      ...(kind !== 'started' ? { model: null, reasoningEffort: null } : {}) } },
  }))
  assert.equal(receipts.length, 4)
  assert.ok(receipts.every((event) => event.status === 'completed'))
  assert.match(String(receipts[0].payload.label), /Started subagent.*gpt-6.1-terra.*high/)
  assert.match(String(receipts[3].payload.label), /Subagent turn completed.*gpt-6.1-terra.*high/)
  assert.equal((receipts[3].payload.args as Record<string, unknown>).resolvedModel, 'gpt-6.1-terra')
  const events = receipts.map((event, index) => createCanonicalRadiusAgentEvent({ ...event,
    conversationId: 'chat', turnId: 'turn', runId: 'r', seq: index + 1 }))
  const live = new RadiusAgentEventReducer()
  live.apply(events)
  const replay = new RadiusAgentEventReducer()
  replay.apply(JSON.parse(JSON.stringify(events)))
  assert.match(JSON.stringify(live.getState().agentItems), /Subagent turn completed/)
  assert.equal(live.getState().terminalStatus, 'running')
  assert.deepEqual(replay.getState().agentItems, live.getState().agentItems)
})

test('native collaboration calls expose call lifecycle and requested model separately', () => {
  const normalizer = new CodexCanonicalEventNormalizer('r')
  const item = { id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', status: 'inProgress',
    senderThreadId: 'parent', receiverThreadIds: ['child'], model: 'requested-model', reasoningEffort: 'low' }
  const [start] = normalizer.normalize({ method: 'item/started', params: { item } })
  const [end] = normalizer.normalize({ method: 'item/completed', params: { item: { ...item, status: 'failed', agentsStates: { child: { status: 'errored' } } } } })
  assert.equal(start.status, 'running')
  assert.equal(end.status, 'failed')
  assert.equal(start.parentId, end.parentId)
  assert.equal((start.payload.args as Record<string, unknown>).requestedModel, 'requested-model')
  assert.equal((start.payload.args as Record<string, unknown>).resolvedModel, undefined)
  assert.match(String(end.payload.label), /failed/)
})

test('compaction start, completion, and deprecated receipts share one row but subsequent compactions do not', () => {
  const normalizer = new CodexCanonicalEventNormalizer('r')
  const notify = (method: string, id?: string) => normalizer.normalize({ method, params: {
    threadId: 'thread', turnId: 'turn', ...(id ? { item: { type: 'contextCompaction', id } } : {}),
  } })
  const [started] = notify('item/started', 'c1')
  const [completed] = notify('item/completed', 'c1')
  assert.equal(started.parentId, completed.parentId)
  assert.equal(started.status, 'running')
  assert.equal(completed.status, 'completed')
  assert.deepEqual(notify('thread/compacted'), [])
  const [next] = notify('item/started', 'c2')
  assert.notEqual(next.parentId, completed.parentId)
  const [stopped] = normalizer.normalize({ method: 'turn/completed', params: { turn: { id: 'turn', status: 'interrupted' } } })
  assert.equal(stopped.parentId, next.parentId)
  assert.equal(stopped.status, 'cancelled')
  assert.ok((stopped.payload.result as { error: string }).error)
})

test('legacy compaction first does not duplicate the native completion', () => {
  const normalizer = new CodexCanonicalEventNormalizer('r')
  const [legacy] = normalizer.normalize({ method: 'thread/compacted', params: { turnId: 'turn' } })
  const [native] = normalizer.normalize({ method: 'item/completed', params: { turnId: 'turn', item: { type: 'contextCompaction', id: 'c1' } } })
  assert.equal(legacy.parentId, native.parentId)
})

test('incomplete failure preserves the reason and continuation guidance through canonical replay', async () => {
  const { RadiusAgentEventReducer } = await import('@inspector/chat-core')
  const { createCanonicalRadiusAgentEvent } = await import('@inspector/chat-core/agent/canonical-radius-events')
  const normalizer = new CodexCanonicalEventNormalizer('r')
  for (const reason of ['max_output_tokens', 'content_filter', 'unknown']) {
    const [event] = normalizer.normalize({ method: 'error', params: { willRetry: false,
      error: { message: `Incomplete response returned, reason: ${reason}` } } })
    assert.equal(event.kind, 'turn.error')
    const reducer = new RadiusAgentEventReducer()
    reducer.apply([createCanonicalRadiusAgentEvent({ ...event, conversationId: 'chat', turnId: 'turn', runId: 'r', seq: 1 })])
    const error = reducer.getState().agentItems.find((item) => item.kind === 'error')
    assert.ok(error?.kind === 'error')
    assert.equal(error.details?.reason, reason)
    assert.equal(String(error.details?.guidance).includes('Send “Continue”'), reason === 'max_output_tokens')
  }
})
