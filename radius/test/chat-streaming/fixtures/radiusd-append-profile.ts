// In-memory streaming benchmark. Excludes socket, renderer and disk waits.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { deserialize, serialize } from 'node:v8'
import { advanceCursor, publication } from '../../../src/main/radiusd/protocol.ts'
import { ensureAgentChatSchema, openAgentChatDatabase } from '../../../src/main/lib/chat/chat-sqlite.ts'
import { ConversationService, type Subscription } from '../../../src/main/radiusd/conversation-service.ts'

function sample(limit: number) {
  const db = openAgentChatDatabase({ dbPath: ':memory:' })
  ensureAgentChatSchema(db)
  let scanned = 0
  let single = 0
  let sqlMs = 0
  const service = new ConversationService({
    exec: sql => db.exec(sql),
    prepare(sql, options) {
      const statement = db.prepare(sql, options)
      if (!sql.includes('FROM turns WHERE conversation_id')) return statement
      const all = statement.all.bind(statement)
      const get = statement.get.bind(statement)
      statement.get = (...args) => {
        const start = performance.now()
        const row = get(...args)
        sqlMs += performance.now() - start
        if (row) scanned++
        single++
        return row
      }
      statement.all = (...args) => {
        const start = performance.now()
        const rows = all(...args)
        sqlMs += performance.now() - start
        scanned += rows.length
        return rows
      }
      return statement
    },
  })
  const turn = db.prepare("INSERT INTO turns(id,conversation_id,request_id,model,status,active_turn_index,created_at) VALUES (?,'chat',?,'model',?,?,?)")
  const insert = db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?)')
  function event(id: string, seq: number, kind: string, payload: object) {
    const eventId = id + ':' + seq
    insert.run(id, seq, eventId, kind, seq, JSON.stringify({
      protocol: 'radius.agent.event', version: 1, eventId, conversationId: 'chat',
      turnId: id, runId: id, seq, kind, createdAt: seq, source: 'pi', payload,
    }))
  }
  const latest = 't624'
  db.transaction(() => {
    for (let i = 0; i < 625; i++) {
      const id = 't' + i
      turn.run(id, id, id === latest ? 'running' : 'completed', i, i)
      event(id, 1, 'turn.started', { userMessage: { role: 'user', id: 'u' + i, parts: [{ type: 'text', text: 'test' }] } })
      if (id !== latest) {
        event(id, 2, 'message.completed', { itemId: id, text: 'test' })
        event(id, 3, 'turn.completed', {})
      }
    }
  })()

  const active = new Set([latest])
  const sub: Subscription = { conversationId: 'chat', initial: true, limit, revisions: new Map(), itemPatches: true }
  const initial = service.read(sub, active)!
  assert.equal(initial.order.length, limit)
  const cursor: Parameters<typeof advanceCursor>[0] = { known: [] }
  advanceCursor(cursor, deserialize(serialize(publication('page', initial, sub.revisions))))
  let legacyBytes = 0
  let wireBytes = 0
  let compact = 0
  const digest = createHash('sha256')
  const hint = process.argv.includes('--full') ? undefined : latest
  let readMs = 0
  let encodeMs = 0
  const n = 192
  for (let i = 0; i < n + 32; i++) {
    if (i === 32) scanned = sqlMs = single = 0
    event(latest, i + 2, 'message.delta', { itemId: 'answer', text: 's'.repeat(240) })
    const before = sub.revisions
    const start = performance.now()
    const frame = service.read(sub, active, hint)!
    service.retainAfterUpdate(before, sub, [sub])
    const end = performance.now()
    const encoded = JSON.stringify({ known: [...sub.revisions], update: frame })
    if (i >= 32) {
      readMs += end - start
      encodeMs += performance.now() - end
    }
    assert.equal(frame.changedTurnId, latest)
    assert.deepEqual(frame.order, initial.order)
    assert.equal(frame.hasEarlier, initial.hasEarlier)
    if (process.argv.includes('--wire')) {
      const packet = publication('page', frame, sub.revisions, before === sub.revisions ? sub.appendHead : undefined)
      const data = serialize(packet)
      if (i >= 32) {
        legacyBytes += serialize(publication('page', frame, sub.revisions)).length
        wireBytes += data.length
        if ('tailRevision' in packet) compact++
      }
      assert.deepEqual(advanceCursor(cursor, deserialize(data)), frame)
      assert.deepEqual(cursor.known, [...sub.revisions])
    }
    digest.update(encoded)
  }
  db.close()
  assert.equal(single, hint ? n : 0)
  assert.equal(scanned, n * (hint ? 1 : limit + 1))
  const us = (ms: number) => Math.round(ms * 1000 / n)
  return { limit, scanned: scanned / n, single, readUs: us(readMs), listUs: us(sqlMs), encodeUs: us(encodeMs), digest: digest.digest('hex'),
    ...(wireBytes ? { compact, legacyBytes, wireBytes } : {}) }
}

const order = [8, 64, 512]
const results = [order, order.slice().reverse(), order].flatMap(limits => limits.map(sample))
for (const limit of order) assert.equal(new Set(results.filter(r => r.limit === limit).map(r => r.digest)).size, 1)
console.log(JSON.stringify({ node: process.version, results }))
