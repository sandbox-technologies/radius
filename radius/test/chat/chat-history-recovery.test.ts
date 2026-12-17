import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import type { ChatMessage } from '@inspector/contracts'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { SqliteChatHistoryStore } from '../../src/main/lib/chat/chat-history-store.ts'
import { recoverChatHistoryReplies } from '../../src/main/lib/chat/chat-history-recovery.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'


const conversationId = 'restored-chat'
const user = (index = 0): ChatMessage => ({ id: `user-${index}`, role: 'user',
  parts: [{ type: 'text', text: 'Please investigate' }], metadata: { activeTurnIndex: index } })

async function fixture(t: test.TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'chat-history-recovery-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const db = openAgentChatDatabase({ dbPath: join(dir, 'chat.sqlite') })
  const journal = openChatTurnJournal({ db, blobDir: join(dir, 'blobs') })
  const store = new SqliteChatHistoryStore(db)
  const request = { scopeId: 'no-project:default:1', sessionId: conversationId }
  function turn(id = 'turn', index = 0, createdAt = 1, status: 'completed' | 'running' = 'completed') {
    journal.createTurn({ id, conversationId, requestId: `request-${id}`, status, model: 'test', activeTurnIndex: index, createdAt })
  }
  const insert = db.prepare('INSERT INTO events (turn_id, seq, event_id, kind, created_at, payload_json) VALUES (?, ?, ?, ?, ?, ?)')
  function event(seq: number, kind: CanonicalRadiusAgentEvent['kind'], payload: Record<string, unknown>, turnId = 'turn') {
    const event: CanonicalRadiusAgentEvent = { protocol: 'radius.agent.event', version: 1,
      eventId: `${turnId}:${seq}`, conversationId, turnId, runId: `run-${turnId}`,
      seq, createdAt: seq, source: 'codex', kind, payload }
    insert.run(turnId, seq, event.eventId, kind, seq, JSON.stringify(event))
  }
  return { db, journal, store, request, turn, event }
}

test('cold SQLite load recovers a missing final reply from a turn exceeding the 64 MiB replay budget', async t => {
  const f = await fixture(t)
  f.turn()
  // Direct inserts model pre-fileback journals. The answer-only recovery must
  // not read these old tool bodies into JavaScript or raise the replay limit.
  for (let seq = 1; seq <= 65; seq++) f.event(seq, 'tool.completed', {
    toolId: `tool-${seq}`, toolName: 'exec_command', result: { output: 'x'.repeat(1024 * 1024) },
  })
  f.event(66, 'message.completed', { itemId: 'answer', phase: 'final_answer', text: 'The complete recovered reply.' })
  await f.store.save({ ...f.request, state: { messages: [user()] } })
  const before = f.db.prepare('SELECT COUNT(*) AS count FROM chat_messages').get()
  const loaded = await f.store.load(f.request)
  assert.deepEqual(loaded.messages.map(message => message.role), ['user', 'assistant'])
  assert.equal((loaded.messages[1].parts as Array<{ text: string }>)[0].text, 'The complete recovered reply.')
  assert.deepEqual(f.db.prepare('SELECT COUNT(*) AS count FROM chat_messages').get(), before, 'read-time recovery does not rewrite storage')
  assert.deepEqual((await f.store.load(f.request)).messages, loaded.messages, 'reload is stable and does not duplicate answers')
})

test('recovered answer follows steering in its own turn and respects main-assigned index gaps', async t => {
  const f = await fixture(t)
  f.turn('turn', 5)
  f.event(1, 'message.completed', { itemId: 'answer', text: 'Recovered first answer' })
  const messages: ChatMessage[] = [user(5),
    { id: 'steer', role: 'user', parts: [{ type: 'text', text: 'Follow-up' }], metadata: { delivery: 'steer', turnId: 'turn' } },
    user(8), { id: 'existing', role: 'assistant', parts: [{ type: 'text', text: 'Keep existing answer' }] }]
  const loaded = recoverChatHistoryReplies(f.db, conversationId, messages)
  assert.deepEqual(loaded.map(message => message.id), ['user-5', 'steer', 'assistant-request-turn', 'user-8', 'existing'])
  assert.equal((loaded[2].parts as Array<{ text: string }>)[0].text, 'Recovered first answer')
})

test('recovery excludes retracted messages and never resurrects an older replacement', async t => {
  const f = await fixture(t)
  f.turn()
  f.event(1, 'message.completed', { itemId: 'keep', text: 'Visible answer' })
  f.event(2, 'message.completed', { itemId: 'withdrawn', text: 'Withdrawn answer' })
  f.event(3, 'transcript.retracted', { targets: [{ kind: 'message', id: 'withdrawn' }] })
  const loaded = recoverChatHistoryReplies(f.db, conversationId, [user()])
  assert.equal((loaded[1].parts as Array<{ text: string }>)[0].text, 'Visible answer')
  f.turn('replacement', 0, 100, 'running')
  assert.equal(recoverChatHistoryReplies(f.db, conversationId, [user()]).length, 1)
  f.db.prepare("UPDATE turns SET status = 'completed' WHERE id = 'replacement'").run()
  f.event(1, 'message.completed', { itemId: 'new', text: 'New answer' }, 'replacement')
  const oldUser = { ...user(), metadata: { turnId: 'turn', activeTurnIndex: 0 } }
  assert.equal(recoverChatHistoryReplies(f.db, conversationId, [oldUser]).length, 1, 'mismatched turn identity is not repaired')
  assert.equal((recoverChatHistoryReplies(f.db, conversationId, [user()])[1].parts as Array<{ text: string }>)[0].text, 'New answer')
})

test('damaged and over-budget semantic history cannot break an otherwise readable transcript', async t => {
  const f = await fixture(t)
  f.turn()
  f.event(1, 'message.completed', { itemId: 'huge', text: 'a'.repeat(4 * 1024 * 1024) })
  assert.equal(recoverChatHistoryReplies(f.db, conversationId, [user()]).length, 1)
  f.db.prepare("UPDATE events SET payload_json = 'invalid json' WHERE turn_id = 'turn'").run()
  assert.equal(recoverChatHistoryReplies(f.db, conversationId, [user()]).length, 1)
  for (const invalid of ['null', '{}', '{"kind":"message.completed","payload":null}']) {
    f.db.prepare('UPDATE events SET payload_json = ? WHERE turn_id = ?').run(invalid, 'turn')
    assert.equal(recoverChatHistoryReplies(f.db, conversationId, [user()]).length, 1)
  }
})

test('recovery fills an empty assistant placeholder once and puts the reply after steering', async t => {
  const f = await fixture(t)
  f.turn()
  f.event(1, 'message.completed', { itemId: 'final', text: 'Recovered answer' })
  const messages: ChatMessage[] = [user(),
    { id: 'assistant-request-turn', role: 'assistant', parts: [], metadata: { custom: 'keep' } },
    { id: 'steer', role: 'user', parts: [{ type: 'text', text: 'Follow-up' }], metadata: { delivery: 'steer' } }]
  const loaded = recoverChatHistoryReplies(f.db, conversationId, messages)
  assert.deepEqual(loaded.map(message => message.id), ['user-0', 'steer', 'assistant-request-turn'])
  assert.equal((loaded[2].metadata as Record<string, unknown>).custom, 'keep')
  assert.deepEqual(loaded[2].parts, [{ type: 'text', text: 'Recovered answer' }])
  assert.deepEqual(recoverChatHistoryReplies(f.db, conversationId, loaded), loaded)
  assert.deepEqual(messages[1].parts, [], 'caller and durable message remain unchanged')
})
