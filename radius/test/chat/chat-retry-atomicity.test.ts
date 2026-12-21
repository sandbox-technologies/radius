import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'
import { SqliteChatHistoryStore } from '../../src/main/lib/chat/chat-history-store.ts'
import { providerHistory } from '../../src/main/lib/chat/provider-history.ts'
import { ConversationService } from '../../src/main/radiusd/conversation-service.ts'
import { ChatBlobStore } from '../../src/main/lib/chat/chat-blob-store.ts'
import { decodeConversation } from '../../src/shared/chat/conversation.ts'

const failures = {
  'second-delete': 'AFTER DELETE ON turns WHEN (SELECT COUNT(*) FROM turns) = 0',
  'turn-insert': 'BEFORE INSERT ON turns',
  'prefix-update': 'BEFORE UPDATE ON chat_schema_markers',
  'ignored-insert': 'BEFORE INSERT ON turns',
  none: null,
}
for (const [failure, fault] of Object.entries(failures)) {
  test('retry across legacy boundary after reopen: ' + failure, async t => {
    const root = mkdtempSync(join(tmpdir(), 'retry-history-'))
    const dbPath = join(root, 'chat.sqlite')
    const blobDir = join(root, 'blobs')
    let db = openAgentChatDatabase({ dbPath })
    t.after(() => {
      db.close?.()
      rmSync(root, { recursive: true, force: true })
    })
    const request = { scopeId: 'work', persistenceRootPath: '/work', sessionId: 'chat' }
    const history = new SqliteChatHistoryStore(db)
    history.touch(request, 17)
    db.exec(`CREATE TABLE chat_messages (scope_hash TEXT, session_hash TEXT, ordinal INTEGER,
      message_id TEXT, role TEXT, message_json TEXT, PRIMARY KEY(scope_hash, session_hash, ordinal))`)
    const message = (id: string) => ({ id, role: 'user', parts: [{ type: 'text', text: id }] })
    const insert = db.prepare('INSERT INTO chat_messages SELECT scope_hash, session_hash, ?, ?, ?, ? FROM chat_sessions')
    for (const [i, id] of ['legacy0', 'legacy1'].entries()) insert.run(i, id, 'user', JSON.stringify(message(id)))
    const journal = openChatTurnJournal({ db, blobDir })
    const write = (id: string, index: number, retry = false) => {
      journal.createTurn({ id, requestId: id, conversationId: 'chat', model: 'local', status: 'completed',
        activeTurnIndex: index, createdAt: index + 20, ...(retry ? { replaceFromTurnIndex: index } : {}) })
      journal.appendEvents([{ protocol: 'radius.agent.event', version: 1, eventId: id + ':1', conversationId: 'chat',
        runId: id, turnId: id, seq: 1, createdAt: 30, kind: 'turn.started', source: 'pi',
        payload: { userMessage: message(id) } }])
      journal.flushAll()
    }
    write('new2', 2)
    write('new3', 3)
    const original = ['legacy0', 'legacy1', 'new2', 'new3']
    assert.deepEqual(providerHistory(db, 'chat').map(m => m.id), original)
    const blobs = new ChatBlobStore(blobDir)
    const ref = blobs.store({ turnId: 'new2', seq: 1, index: 0, mimeType: 'image/png', base64: 'YWJj' })
    assert.ok(ref)
    if (fault) {
      const reject = failure === 'ignored-insert' ? 'IGNORE' : "ABORT, 'interrupted retry'"
      db.exec(`CREATE TEMP TRIGGER reject_retry ${fault} BEGIN SELECT RAISE(${reject}); END`)
      assert.throws(() => write('retry', 1, true), /interrupted retry|Replacement turn not inserted/)
    } else write('retry', 1, true)
    db.close?.()
    db = openAgentChatDatabase({ dbPath })
    const reopened = new SqliteChatHistoryStore(db)
    const expected = fault ? original : ['legacy0', 'retry']
    assert.deepEqual(providerHistory(db, 'chat').map(m => m.id), expected)
    assert.deepEqual((await reopened.load(request)).messages.map(m => m.id), expected)
    const sub = { conversationId: 'chat', limit: 8, revisions: new Map<string, string>() }
    const frame = new ConversationService(db).read(sub, new Set())!
    assert.equal(frame.order.length, expected.length)
    assert.deepEqual(decodeConversation(frame).changed.flatMap(turn => turn.messages.map(m => m.id)), expected)
    assert.equal(db.prepare('SELECT message_json FROM chat_messages').all().length, 2)
    assert.equal(db.prepare('SELECT event_id FROM events').all().length, fault ? 2 : 1)
    assert.equal(blobs.read(ref)?.base64, fault ? 'YWJj' : undefined)
  })
}

test('journal-only retry rolls back on a failed insert, including a pending event', t => {
  const root = mkdtempSync(join(tmpdir(), 'retry-canonical-'))
  const dbPath = join(root, 'chat.sqlite')
  const blobDir = join(root, 'blobs')
  let db = openAgentChatDatabase({ dbPath })
  t.after(() => {
    db.close?.()
    rmSync(root, { recursive: true, force: true })
  })
  let journal = openChatTurnJournal({ db, blobDir })
  const record = { conversationId: 'chat', model: 'local', status: 'completed' as const, createdAt: 20 }
  for (const [i, id] of ['first', 'last'].entries()) {
    journal.createTurn({ ...record, id, requestId: id, activeTurnIndex: i })
    journal.appendEvents([{ protocol: 'radius.agent.event', version: 1, eventId: id + ':1', conversationId: 'chat',
      runId: id, turnId: id, seq: 1, createdAt: 30, kind: 'message.completed', source: 'pi',
      payload: { itemId: 'answer', text: id } }])
  }
  const retry = { ...record, id: 'again', requestId: 'again', activeTurnIndex: 1, replaceFromTurnIndex: 1 }
  db.exec("CREATE TEMP TRIGGER reject_retry BEFORE INSERT ON turns BEGIN SELECT RAISE(ABORT, 'rejected'); END")
  assert.throws(() => journal.createTurn(retry), /rejected/)
  db.close?.()
  db = openAgentChatDatabase({ dbPath })
  journal = openChatTurnJournal({ db, blobDir })
  assert.deepEqual(providerHistory(db, 'chat').map(m => m.id), ['assistant-first', 'assistant-last'])
  assert.equal(journal.getEventsAfter('last', 0)[0].payload.text, 'last')
  assert.throws(() => journal.createTurn({ ...retry, id: 'first' }), /already exists/)
  assert.equal(journal.getEventsAfter('last', 0).length, 1)
  journal.createTurn(retry)
  assert.equal(journal.getEventsAfter('last', 0).length, 0)
  assert.equal(journal.getEventsAfter('first', 0).length, 1)
})
