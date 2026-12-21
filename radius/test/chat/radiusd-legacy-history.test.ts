import assert from 'node:assert/strict'
import test from 'node:test'
import { SqliteChatHistoryStore } from '../../src/main/lib/chat/chat-history-store.ts'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { ConversationService } from '../../src/main/radiusd/conversation-service.ts'
import { ConversationStore } from '../../src/renderer/internal-pages/chat/conversation-store.ts'
import { decodeConversation } from '../../src/shared/chat/conversation.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'
import { providerHistory } from '../../src/main/lib/chat/provider-history.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('pre-journal chats load only from their original scoped rows and never overwrite them', async () => {
  const db = openAgentChatDatabase({ dbPath: ':memory:' })
  const history = new SqliteChatHistoryStore(db)
  const request = { scopeId: 'work', sessionId: 'old', persistenceRootPath: '/work' }
  history.touch(request, 17)
  db.exec(`CREATE TABLE chat_messages (
    scope_hash TEXT NOT NULL, session_hash TEXT NOT NULL, ordinal INTEGER NOT NULL,
    message_id TEXT, role TEXT, message_json TEXT NOT NULL,
    PRIMARY KEY(scope_hash, session_hash, ordinal))`)
  const insert = db.prepare('INSERT INTO chat_messages SELECT scope_hash, session_hash, ?, ?, ?, ? FROM chat_sessions WHERE session_id = ?')
  const messages = ['user', 'assistant'].map((role, i) => ({
    id: 'm' + i, role, parts: [{ type: 'text', text: 'legacy 界 ' + i }], metadata: { activeTurnIndex: 0 },
  }))
  const raw = messages.map(m => JSON.stringify({ ...m, metadata: { ...m.metadata, restoredTurnLayout: { stale: true } } }))
  for (const i of [1, 0]) insert.run(i, messages[i].id, messages[i].role, raw[i], request.sessionId)
  assert.deepEqual((await history.load(request)).messages, messages)
  assert.equal(history.estimateSessionJsonChars(request), raw.reduce((n, s) => n + Buffer.byteLength(s), 0))
  assert.deepEqual((await history.load({ ...request, persistenceRootPath: '/other' })).messages, [])
  assert.equal(history.estimateSessionJsonChars({ ...request, persistenceRootPath: '/other' }), 0)
  assert.deepEqual(db.prepare('SELECT message_json FROM chat_messages ORDER BY ordinal').all().map(r => (r as {message_json:string}).message_json), raw)
  assert.equal(db.prepare('SELECT 1 FROM events').get(), undefined)
})

test('mixed history recovers only an exact attempt’s missing prompt, never a superseded reply', async t => {
  const db = openAgentChatDatabase({ dbPath: ':memory:' })
  const history = new SqliteChatHistoryStore(db)
  const request = { scopeId: 'work', sessionId: 'mixed', persistenceRootPath: '/work' }
  history.touch(request, 17)
  const blobDir = mkdtempSync(join(tmpdir(), 'mixed-history-'))
  t.after(() => rmSync(blobDir, { recursive: true, force: true }))
  const journal = openChatTurnJournal({ db, blobDir })
  journal.createTurn({ id: 'kept', conversationId: 'mixed', requestId: 'run', status: 'completed',
    model: 'm', activeTurnIndex: 2, createdAt: 1 })
  journal.appendEvents([{ protocol: 'radius.agent.event', version: 1, eventId: 'kept:1', conversationId: 'mixed',
    runId: 'run', turnId: 'kept', seq: 1, createdAt: 1, kind: 'message.completed', source: 'pi',
    payload: { itemId: 'a', text: 'canonical' } }])
  journal.flushAll()
  db.exec(`CREATE TABLE chat_messages (scope_hash TEXT, session_hash TEXT, ordinal INTEGER,
    message_id TEXT, role TEXT, message_json TEXT, PRIMARY KEY(scope_hash, session_hash, ordinal))`)
  const insert = db.prepare('INSERT INTO chat_messages SELECT scope_hash, session_hash, ?, ?, ?, ? FROM chat_sessions WHERE session_id = ?')
  for (const [ordinal, turnId, role] of [[0, 'removed', 'user'], [1, 'kept', 'user'], [2, 'kept', 'assistant']] as const) {
    const id = 'm' + ordinal
    insert.run(ordinal, id, role, JSON.stringify({ id, role, parts: [{ type: 'text', text: id }],
      metadata: { activeTurnIndex: 2, turnId, restoredTurnLayout: { stale: true } } }), 'mixed')
  }
  const sub = { conversationId: 'mixed', limit: 8, revisions: new Map<string, string>() }
  const service = new ConversationService(db)
  const page = decodeConversation(service.read(sub, new Set())!)
  assert.deepEqual(page.order, ['kept'])
  assert.deepEqual(page.changed[0].messages.map(m => m.id), ['m1'])
  assert.ok(!JSON.stringify(page).includes('stale'))
  assert.deepEqual((await history.load(request)).messages.map(m => m.id), ['m1', 'assistant-run'])
  assert.equal(service.read(sub, new Set()), undefined)
})

test('daemon pages old chats by indexed root without duplicate transfer on reconnect', t => {
  const db = openAgentChatDatabase({ dbPath: ':memory:' })
  const history = new SqliteChatHistoryStore(db)
  db.exec(`CREATE TABLE chat_messages (
    scope_hash TEXT NOT NULL, session_hash TEXT NOT NULL, ordinal INTEGER NOT NULL,
    message_id TEXT, role TEXT, message_json TEXT NOT NULL,
    PRIMARY KEY(scope_hash, session_hash, ordinal))`)
  const insert = db.prepare('INSERT INTO chat_messages SELECT scope_hash, session_hash, ?, ?, ?, ? FROM chat_sessions WHERE persistence_root_path = ?')
  for (const root of ['other', 'work']) {
    history.touch({ scopeId: root, sessionId: 'old', persistenceRootPath: root }, 17)
    for (let i = 0; i < 30; i++) {
      const role = i % 3 === 2 ? 'assistant' : 'user'
      const message = { id: root + i, role, parts: [{ type: 'text', text: root }], metadata: i % 3 === 1 ? { delivery: 'steer' } : {} }
      insert.run(i, message.id, role, JSON.stringify(message), root)
    }
  }
  let scans = 0
  let payloadReads = 0
  const prepare = db.prepare.bind(db)
  db.prepare = (sql, options) => {
    if (/SELECT ordinal, octet_length/.test(sql)) scans++
    if (/SELECT message_json FROM chat_messages/.test(sql)) payloadReads++
    return prepare(sql, options)
  }
  const service = new ConversationService(db)
  const sub = { conversationId: 'old', limit: 8, revisions: new Map<string, string>() }
  const initial = decodeConversation(service.read(sub, new Set())!)
  assert.equal(initial.hasEarlier, true)
  assert.deepEqual(initial.changed.map(t => t.index), [2, 3, 4, 5, 6, 7, 8, 9])
  const store = new ConversationStore('old', (_, receive) => {
    receive(initial)
    return () => {}
  })
  const off = store.subscribe(() => {})
  const runs = store.getSnapshot().agentRuns
  assert.equal(runs.length, 8)
  assert.equal(runs[0].turnIndex, 2)
  assert.deepEqual(runs[0].items.map(item => item.kind), ['system', 'assistant'])
  const answer = runs[0].items.at(-1)
  assert.equal(answer?.kind === 'assistant' && answer.text, 'work')
  off()
  assert.deepEqual(initial.changed.flatMap(t => t.messages.map(m => m.id)), Array.from({ length: 24 }, (_, i) => 'work' + (i + 6)))
  for (let i = 0; i < 60; i++) assert.equal(service.read(sub, new Set()), undefined)
  assert.deepEqual([scans, payloadReads], [1, 1])
  service.retain([])
  assert.equal(service.read(sub, new Set()), undefined)
  assert.deepEqual([scans, payloadReads], [2, 1])
  const reconnect = new ConversationService(db).read({ ...sub, initial: true }, new Set())!
  assert.deepEqual(reconnect.order, initial.order)
  assert.deepEqual(reconnect.changed, [])
  sub.limit = 16
  const more = decodeConversation(service.read(sub, new Set())!)
  assert.equal(more.hasEarlier, false)
  assert.deepEqual(more.changed.map(t => t.index), [0, 1])
  assert.equal(db.prepare('SELECT 1 FROM turns').get(), undefined)
  const blobDir = mkdtempSync(join(tmpdir(), 'legacy-prefix-'))
  t.after(() => rmSync(blobDir, { recursive: true, force: true }))
  const journal = openChatTurnJournal({ db, blobDir })
  assert.equal(journal.maxActiveTurnIndex('old'), 9)
  assert.equal(providerHistory(db, 'old', 9).length, 27)
  const start = (id: string, index: number, replace = false) => {
    journal.createTurn({ id, conversationId: 'old', requestId: id, status: 'completed', model: 'm',
      activeTurnIndex: index, createdAt: index, ...(replace ? { replaceFromTurnIndex: index } : {}) })
    journal.appendEvents([{ protocol: 'radius.agent.event', version: 1, eventId: id + ':1', conversationId: 'old',
      runId: id, turnId: id, seq: 1, createdAt: index, kind: 'turn.started', source: 'pi',
      payload: { userMessage: { id, role: 'user', parts: [{ type: 'text', text: id }] } } }])
    journal.flushAll()
  }
  start('new', 10)
  assert.deepEqual(service.read(sub, new Set())?.order, [...more.order, 'new'])
  assert.equal(providerHistory(db, 'old').length, 31)
  start('retry', 2, true)
  assert.deepEqual(new ConversationService(db).read({ ...sub, revisions: new Map() }, new Set())?.order,
    [...more.order.slice(0, 2), 'retry'])
  assert.deepEqual(providerHistory(db, 'old').map(m => m.id), ['work0', 'work1', 'work2', 'work3', 'work4', 'work5', 'retry'])
})
