import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import type { ChatMessage } from '@inspector/contracts'
import { ensureAgentChatSchema, openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { ConversationService } from '../../src/main/radiusd/conversation-service.ts'
import { decodeConversation } from '../../src/shared/chat/conversation.ts'
import { SqliteChatHistoryStore } from '../../src/main/lib/chat/chat-history-store.ts'
import { recoverChatHistoryReplies } from './legacy-recovery-reference.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'
import { buildHistoricalMessageAgentRuns } from '../../src/renderer/internal-pages/chat/historical-agent-runs.ts'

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
  function legacy(messages: ChatMessage[]) {
    store.touch(request, 17)
    db.exec(`CREATE TABLE chat_messages (
      scope_hash TEXT, session_hash TEXT, ordinal INTEGER, message_id TEXT, role TEXT, message_json TEXT,
      PRIMARY KEY(scope_hash, session_hash, ordinal))`)
    const insert = db.prepare('INSERT INTO chat_messages SELECT scope_hash, session_hash, ?, ?, ?, ? FROM chat_sessions WHERE session_id = ?')
    messages.forEach((m, i) => insert.run(i, m.id, m.role, JSON.stringify(m), conversationId))
  }
  function cold() {
    const service = new ConversationService(db)
    return decodeConversation(service.read({ conversationId, limit: 8, revisions: new Map() }, new Set())!).changed
  }
  return { db, journal, store, request, turn, event, legacy, cold }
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
  const prompt = { ...user(), metadata: { activeTurnIndex: 0, turnId: 'turn' } }
  f.legacy([prompt])
  const before = f.db.prepare('SELECT COUNT(*) AS count FROM chat_messages').get()
  const loaded = await f.store.load(f.request)
  assert.deepEqual(loaded.messages.map(message => message.role), ['user', 'assistant'])
  assert.equal((loaded.messages[1].parts as Array<{ text: string }>)[0].text, 'The complete recovered reply.')
  assert.deepEqual(f.db.prepare('SELECT COUNT(*) AS count FROM chat_messages').get(), before, 'read-time recovery does not rewrite storage')
  const reference = recoverChatHistoryReplies(f.db, conversationId, [prompt])
  assert.deepEqual(loaded.messages[1].parts, reference[1].parts)
  assert.equal(f.db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'turn_viewport_projections'").get(), undefined)
  const runs = buildHistoricalMessageAgentRuns(loaded.messages as ChatMessage[], false)
  assert.equal(runs[0].turnId, 'turn')
  assert.equal(runs[0].items[0].kind === 'assistant' && runs[0].items[0].text, 'The complete recovered reply.')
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
  const runs = buildHistoricalMessageAgentRuns(loaded as ChatMessage[], false)
  assert.deepEqual(runs.map(run => run.turnIndex), [5, 8])
  assert.deepEqual(runs[0].items.map(item => item.kind), ['system', 'assistant'])
  f.legacy([{ ...messages[0], metadata: { activeTurnIndex: 5, turnId: 'turn' } }, messages[1]])
  const restored = await f.store.load(f.request)
  assert.deepEqual(restored.messages.map(m => m.id), loaded.slice(0, 3).map(m => m.id))
  const [turn] = f.cold()
  assert.equal(turn.index, 5)
  assert.deepEqual(turn.messages.map(m => m.id), ['user-5', 'steer'])
  assert.equal(turn.runs[0].turnIndex, 5)
  assert.equal(turn.runs[0].turnId, 'turn')
  assert.ok(turn.runs[0].items.some(item => item.kind === 'assistant' && item.text === 'Recovered first answer'))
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

test('reply recovery skips preparation for settled messages and reads sparse replies in one snapshot', async t => {
  const f = await fixture(t)
  f.turn()
  f.event(1, 'message.completed', { itemId: 'old', text: 'Original' })
  f.event(13, 'tool.output.delta', { text: 'unrelated' })
  f.event(24, 'message.completed', { itemId: 'new', text: 'Withdrawn' })
  f.event(35, 'transcript.retracted', { targets: [{ kind: 'message', id: 'new' }] })
  const prepare = f.db.prepare.bind(f.db)
  const queries: string[] = []
  f.db.prepare = (sql, options) => {
    queries.push(sql)
    return prepare(sql, options)
  }
  const recovered = recoverChatHistoryReplies(f.db, conversationId, [user()])
  assert.deepEqual(recovered[1].parts, [{ type: 'text', text: 'Original' }])
  assert.equal(queries.filter(sql => /FROM events/i.test(sql)).length, 1)
  queries.length = 0
  assert.equal(recoverChatHistoryReplies(f.db, conversationId, recovered), recovered)
  assert.equal(queries.length, 0)
})

test('reply recovery sizes UTF-8 before reading JSON and never repairs part of a turn', async t => {
  const f = await fixture(t)
  f.turn()
  f.event(1, 'message.completed', { itemId: 'a', text: 'First' })
  f.event(2, 'message.completed', { itemId: 'b', text: '雪'.repeat(1_400_000) })
  const messages = [user()]
  const prepare = f.db.prepare.bind(f.db)
  let transfers = 0
  f.db.prepare = (sql, options) => {
    const statement = prepare(sql, options)
    if (/FROM events/i.test(sql)) {
      const all = statement.all.bind(statement)
      statement.all = (...args) => {
        const rows = all(...args)
        transfers += rows.length
        return rows
      }
    }
    return statement
  }
  assert.equal(recoverChatHistoryReplies(f.db, conversationId, messages), messages)
  assert.equal(transfers, 0)
  f.db.exec('DELETE FROM events WHERE seq = 2')
  assert.deepEqual(recoverChatHistoryReplies(f.db, conversationId, messages)[1].parts, [{ type: 'text', text: 'First' }])
  assert.equal(transfers, 1)
})

test('reply recovery rejects a whole over-count turn and keeps the budget for older messages', async t => {
  const f = await fixture(t)
  f.turn('older', 0)
  f.turn('newer', 1)
  f.event(1, 'message.completed', { itemId: 'a', text: 'Older' }, 'older')
  f.db.transaction(() => {
    for (let i = 1; i <= 4097; i++) {
      f.event(i, 'message.completed', { itemId: String(i), text: 'Newer' }, 'newer')
    }
  })()
  const messages = [user(), user(1)]
  const over = recoverChatHistoryReplies(f.db, conversationId, messages)
  assert.deepEqual(over.map(m => m.id), ['user-0', 'assistant-request-older', 'user-1'])
  f.db.exec("DELETE FROM events WHERE turn_id = 'newer' AND seq = 4097")
  const exact = recoverChatHistoryReplies(f.db, conversationId, messages)
  assert.deepEqual(exact.map(m => m.id), ['user-0', 'user-1', 'assistant-request-newer'])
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

test('upgrade links only unique legacy prompts and rolls back the marker with a failed write', async t => {
  const f = await fixture(t)
  const base = 1700000000000
  const prompt = (i: number) => ({
    ...user(i), metadata: { createdAt: base + i * 5000 },
  })
  f.legacy([prompt(0), prompt(1), prompt(2), prompt(3), prompt(4),
    { ...prompt(5), metadata: { ...prompt(5).metadata, turnId: 'existing' } }])
  for (let i = 0; i <= 5; i++) {
    const stamp = base + i * 5000
    f.turn('t' + i, i, stamp + (i === 3 ? 2000 : 30))
    f.db.prepare('UPDATE turns SET request_id = ? WHERE id = ?').run(
      i === 4 ? 'unknown' : `chat-${stamp + 10}-abc`, 't' + i)
    f.event(1, 'message.completed', { itemId: 'answer', phase: 'final_answer', text: 'Reply' }, 't' + i)
  }
  f.turn('retry', 1, base + 8000)
  f.turn('nearby', 7, base + 10050)
  f.db.exec(`
    DELETE FROM chat_schema_markers WHERE name = 'legacy-prompt-turn-links-v1';
    INSERT OR IGNORE INTO chat_conversations
      (conversation_id, session_id, scope_id, persistence_root_path, label, created_at, updated_at, last_used_at)
      SELECT session_id, session_id, scope_id, persistence_root_path, '', 1, 1, 1 FROM chat_sessions;
    CREATE TRIGGER fail_upgrade BEFORE UPDATE ON chat_messages BEGIN SELECT RAISE(ABORT, 'forced'); END;
  `)
  assert.throws(() => ensureAgentChatSchema(f.db), /forced/)
  f.db.exec('DROP TRIGGER fail_upgrade')
  ensureAgentChatSchema(f.db)
  const messages = () => (f.db.prepare('SELECT message_json FROM chat_messages ORDER BY ordinal').all() as
    { message_json: string }[]).map(row => JSON.parse(row.message_json))
  assert.deepEqual(messages().map(m => m.metadata.turnId), ['t0', undefined, undefined, undefined, undefined, 'existing'])
  assert.deepEqual(f.cold().find(turn => turn.id === 't0')?.messages[0].parts, prompt(0).parts)
  f.db.exec("DELETE FROM turns WHERE id = 'retry'")
  ensureAgentChatSchema(f.db)
  assert.equal(messages()[1].metadata.turnId, undefined)
})
