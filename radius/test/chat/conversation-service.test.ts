import { createConnection, createServer } from 'node:net'
import { advanceCursor, hello, publication, send, receive, type Request, type Response } from '../../src/main/radiusd/protocol.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { fork } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { call, conversationSocketPath, registerConversations } from '../../src/main/lib/chat/radiusd-client.ts'
import { claudePreferences } from '../../src/main/lib/claude-code/preferences.ts'
import { providerHistory } from '../../src/main/lib/chat/provider-history.ts'
import { defaultAgentChatDbPath, openAgentChatDatabase, ensureAgentChatSchema } from '../../src/main/lib/chat/chat-sqlite.ts'
import { decodeConversation, CONVERSATION_ATTACH, CONVERSATION_DETACH, conversationChannel } from '../../src/shared/chat/conversation.ts'
import { ConversationService } from '../../src/main/radiusd/conversation-service.ts'
import { conversationCommitted, conversationMetadataCommitted, observeConversationCommits } from '../../src/main/lib/chat/conversation-changes.ts'
import { chatStorage } from '../../src/main/lib/chat/chat-storage-runtime.ts'
import { ConversationStore } from '../../src/renderer/internal-pages/chat/conversation-store.ts'
import type { ConversationUpdate } from '../../src/shared/chat/conversation.ts'
import * as appendModule from '../../../packages/chat-core/src/agent/tool-output-append.ts'
import { unwrapModuleNamespace } from '../../src/main/lib/module-interop.ts'

const { appendedPayload, appendedSuffix } = unwrapModuleNamespace(appendModule) as typeof appendModule

function reader(db: ReturnType<typeof openAgentChatDatabase>) {
  const service = new ConversationService(db)
  return {
    read(...args: Parameters<ConversationService['read']>) {
      const frame = service.read(...args)
      return frame && decodeConversation(frame)
    },
  }
}

function fixture(path = ':memory:') {
  const db = openAgentChatDatabase({ dbPath: path })
  ensureAgentChatSchema(db)
  const service = reader(db)
  const active = new Set<string>()
  const sub = (limit = 8) => ({ limit, conversationId: 'chat', revisions: new Map<string, string>() })
  const event = (turnId: string, seq: number, kind: string, payload: Record<string, unknown> = {}) => {
    db.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?)').run(turnId, seq, turnId + seq, kind, seq, JSON.stringify({
      protocol: 'radius.agent.event', version: 1, eventId: turnId + seq, conversationId: 'chat',
      runId: turnId, turnId, seq, createdAt: seq, kind, source: 'pi', payload,
    }))
  }
  const begin = (id: string, index: number, parent?: number) => {
    db.prepare("INSERT INTO turns (id, conversation_id, request_id, model, status, active_turn_index, created_at) VALUES (?, 'chat', ?, 'model', 'running', ?, ?)").run(id, id, index, index)
    active.add(id)
    event(id, 1, 'turn.started', parent == null ? {
      userMessage: { role: 'user', id: 'user-' + id, parts: [{ type: 'text', text: 'hello' }] },
    } : { origin: 'agent', parentTurnIndex: parent })
    event(id, 2, 'message.delta', { itemId: id, text: 'A' })
  }
  const finish = (id: string, seq = 3) => {
    event(id, seq, 'message.completed', { itemId: id, text: 'AB' })
    event(id, seq + 1, 'turn.completed')
    db.prepare("UPDATE turns SET status = 'completed' WHERE id = ?").run(id)
    active.delete(id)
  }
  return { db, sub, service, active, begin, finish, event }
}

test('commit routing coalesces by conversation and resolves current listeners at delivery', async () => {
  const seen: string[] = []
  const old = observeConversationCommits('a', () => seen.push('old'))
  const other = observeConversationCommits('b', () => seen.push('b'))
  conversationCommitted('a')
  conversationCommitted('a')
  old()
  const first = observeConversationCommits('a', () => seen.push('first'))
  const second = observeConversationCommits('a', () => seen.push('second'))
  old()
  await Promise.resolve()
  assert.deepEqual(seen, ['first', 'second'])
  conversationCommitted('b')
  conversationCommitted('a')
  first()
  await Promise.resolve()
  assert.deepEqual(seen, ['first', 'second', 'b', 'second'])
  conversationCommitted('a')
  second()
  other()
  await Promise.resolve()
  assert.equal(seen.length, 4)
})

test('only a single-turn commit can carry an append hint', async t => {
  const seen: (string | undefined)[] = []
  t.after(observeConversationCommits('hint', change => { seen.push(change.appendedTurn) }))
  for (const batch of [['a', 'a'], ['a', 'b', 'a'], [undefined, 'a'], ['b', undefined], ['c']]) {
    for (const turn of batch) conversationCommitted('hint', turn)
    await Promise.resolve()
  }
  assert.deepEqual(seen, ['a', undefined, undefined, undefined, 'c'])
})

test('a metadata-only commit does not claim a transcript change', async t => {
  const seen: { transcript: boolean; metadata: boolean }[] = []
  t.after(observeConversationCommits('meta', ({ transcript, metadata }) => { seen.push({ transcript, metadata }) }))
  conversationMetadataCommitted('meta')
  await Promise.resolve()
  conversationMetadataCommitted('meta')
  conversationCommitted('meta', 'a')
  await Promise.resolve()
  assert.deepEqual(seen, [{ transcript: false, metadata: true }, { transcript: true, metadata: true }])
})

test('single-head appends match full reads across observers, gaps, page changes and terminal updates', t => {
  const { db, active, begin, sub, event, finish } = fixture()
  t.after(() => db.close())
  for (const [i, id] of ['old', 'prior'].entries()) { begin(id, i); finish(id) }
  begin('head', 2)
  const fast = new ConversationService(db)
  const full = new ConversationService(db)
  const watches = [true, false].map(itemPatches => ({ ...sub(2), itemPatches }))
  const refs = watches.map(w => ({ ...sub(2), itemPatches: w.itemPatches }))
  function compare(hint?: string) {
    for (const [i, watch] of watches.entries()) {
      const expected = full.read(refs[i], active)
      assert.deepEqual(fast.read(watch, active, hint), expected)
      assert.deepEqual([...watch.revisions], [...refs[i].revisions])
    }
  }
  compare()
  const first = watches[0].revisions
  const append = (seq: number) => event('head', seq, 'message.delta', { itemId: 'head', text: String(seq) })
  append(3)
  compare('head')
  assert.equal(watches[0].revisions, first, 'ordinary append preserves the page cursor')
  append(5)
  compare('head')
  append(4)
  compare('head')
  assert.notEqual(watches[0].revisions, first, 'gap recovery reconciles the page')
  append(6)
  for (const w of [...watches, ...refs]) w.limit = 3
  compare('head')
  for (const w of [...watches, ...refs]) w.limit = 2
  append(7)
  compare()
  begin('newer', 3)
  finish('newer')
  append(8)
  compare('head')
  assert.deepEqual([...watches[0].revisions.keys()], ['head', 'newer'])
  finish('head', 9)
  compare()
})

test('compact tail frames restore ordered cursors and reconnects without changing the renderer frame', t => {
  const { db, active, begin, sub, event, finish } = fixture()
  t.after(() => db.close())
  for (const [i, id] of ['old', 'prior'].entries()) { begin(id, i); finish(id) }
  begin('head', 2)
  const service = new ConversationService(db)
  const watch = { ...sub(2), initial: true, itemPatches: true }
  const cursor: Parameters<typeof advanceCursor>[0] = { known: [] }
  function publish(compact: boolean, hint?: string) {
    const before = watch.revisions
    const update = service.read(watch, active, hint)!
    const frame = publication('one', update, watch.revisions, before === watch.revisions ? hint : undefined)
    assert.equal('tailRevision' in frame, compact)
    const legacy = publication('two', update, watch.revisions)
    assert.deepEqual(legacy, { key: 'two', update, known: [...watch.revisions] })
    if ('tailRevision' in frame) {
      assert.deepEqual(frame.update.order, [])
      assert.throws(() => advanceCursor({ known: cursor.known }, frame), /Missing radiusd append base/)
      assert.throws(() => advanceCursor({ known: [['other', '1']], order: ['other'] }, frame), /Missing radiusd append base/)
    }
    assert.deepEqual(advanceCursor(cursor, structuredClone(frame)), update)
    assert.deepEqual(cursor.known, [...watch.revisions])
  }
  publish(false)
  const order = cursor.order
  for (let seq = 3; seq <= 6; seq++) {
    event('head', seq, 'message.delta', { itemId: 'head', text: String(seq) })
    publish(true, 'head')
    assert.equal(cursor.order, order)
  }
  watch.initial = true
  watch.revisions = new Map(cursor.known)
  publish(false, 'head')
  event('head', 7, 'message.delta', { itemId: 'head', text: '7' })
  publish(false) // drain cannot assume only the tail changed
  begin('new', 3)
  publish(false, 'head')
  finish('head', 8)
  publish(false, 'head')
})

test('ordinary updates skip unrelated cursors; a delayed window shift retains a sibling’s page until release', () => {
  const { db, begin, finish, sub, active } = fixture()
  const prepare = db.prepare.bind(db)
  let reads = 0
  db.prepare = (sql, options) => {
    const statement = prepare(sql, options)
    if (sql.startsWith('SELECT payload_json, seq FROM events')) {
      const iterate = statement.iterate!.bind(statement)
      statement.iterate = (...args) => { reads++; return iterate(...args) }
    }
    return statement
  }
  const service = new ConversationService(db)
  const a = sub(1), b = sub(1)
  begin('one', 0)
  service.read(a, active)
  service.read(b, active)
  const before = a.revisions
  finish('one')
  service.read(a, active)
  service.retainAfterUpdate(before, a, { [Symbol.iterator]() { throw Error('global cursor scan') } })
  const cursor = a.revisions
  begin('two', 1)
  finish('two')
  service.read(a, active)
  let passes = 0
  function* attached() { passes++; yield a; yield b }
  service.retainAfterUpdate(cursor, a, attached())
  assert.equal(passes, 1)
  assert.deepEqual([...a.revisions.keys()], ['two'])
  assert.deepEqual([...b.revisions.keys()], ['one'])
  // Count cache misses without reading private service state.
  db.exec("DELETE FROM turns WHERE id = 'two'")
  reads = 0
  const restored = service.read(sub(1), active)!
  assert.deepEqual(restored.order, ['one'])
  assert.equal(reads, 0)
  service.retain([])
  assert.deepEqual(service.read(sub(1), active), restored)
  assert.equal(reads, 1)
  db.close()
})

test('superseded navigation never enters SQLite; visible reads stay synchronous', async () => {
  const { db, begin, finish, sub, active } = fixture()
  begin('one', 0)
  finish('one')
  let transactions = 0
  const exec = db.exec.bind(db)
  db.exec = sql => { if (sql === 'BEGIN') transactions++; return exec(sql) }
  const service = new ConversationService(db)
  const pending = sub()
  const errors: Error[] = []
  const cancel = service.schedulePrewarm(pending, () => active, e => errors.push(e))
  cancel()
  cancel()
  service.schedulePrewarm(sub(), () => undefined, e => errors.push(e))
  const current = sub()
  service.schedulePrewarm(current, () => active, e => errors.push(e))
  assert.equal(transactions, 0)
  const attached = service.read(sub(), active)
  assert.deepEqual(attached?.order, ['one'])
  assert.equal(transactions, 1)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(transactions, 2)
  assert.equal(current.revisions.size, 0)
  assert.deepEqual(errors, [])
  db.close()
})

test('radiusd reads payloads incrementally and shares a decoded revision across subscribers', () => {
  const { db, active, begin, sub, event } = fixture()
  begin('one', 0)
  const prepare = db.prepare.bind(db)
  let decoded = 0
  db.prepare = (sql, options) => {
    const statement = prepare(sql, options)
    if (/SELECT payload_json, seq FROM events|SELECT t.id, t.request_id, t.active_turn_index, e.payload_json/.test(sql)) {
      const iterate = statement.iterate!.bind(statement)
      statement.all = () => { throw Error('Unbounded serialized payload array') }
      statement.iterate = function* (...args) {
        for (const row of iterate(...args)) {
          decoded++
          yield row
        }
      }
    }
    return statement
  }
  const service = reader(db)
  const watch = sub()
  assert.deepEqual(service.read(watch, active), service.read(sub(), active))
  assert.equal(decoded, 2)
  event('one', 3, 'message.delta', { itemId: 'one', text: 'B' })
  assert.equal(service.read(watch, active)?.changed.length, 1)
  assert.equal(decoded, 3)
  assert.deepEqual(providerHistory(db, 'chat').at(-1)?.parts, [{ type: 'text', text: 'AB' }])
  assert.equal(decoded, 6)
})

test('append provenance is local to one exact payload transition and never serialized', () => {
  const a = appendedPayload({}, { streamingOutput: 'A' }, 'A')
  const b = appendedPayload(a, { streamingOutput: 'AB' }, 'B')
  const c = appendedPayload(b, { streamingOutput: 'ABC' }, 'C')
  assert.equal(appendedSuffix(a, b), 'B')
  assert.equal(appendedSuffix(a, a), '')
  assert.equal(appendedSuffix(a, c), undefined)
  assert.equal(appendedSuffix(b, c), 'C')
  assert.equal(appendedSuffix(b, { streamingOutput: 'ABD' }), undefined)
  assert.equal(appendedSuffix(structuredClone(b), c), undefined)
  assert.deepEqual(JSON.parse(JSON.stringify(b)), { streamingOutput: 'AB' })
})

test('hidden streaming applies each revision but publishes only once on return, without resubscribing', () => {
  const { db, active, begin, sub, event, finish } = fixture()
  const service = new ConversationService(db)
  const watch = { ...sub(), itemPatches: true }
  const page = Object.assign(new EventTarget(), { hidden: false })
  let receive!: (value: ConversationUpdate) => void
  let connects = 0
  let renders = 0
  const store = new ConversationStore('chat', (_, fn) => {
    connects++
    receive = fn
    return () => {}
  }, page)
  const off = store.subscribe(() => renders++)
  const publish = () => receive(decodeConversation(service.read(watch, active)!))
  begin('one', 0)
  publish()
  const first = store.getSnapshot()
  page.hidden = true
  page.dispatchEvent(new Event('visibilitychange'))
  for (let i = 3; i <= 100; i++) {
    event('one', i, 'message.delta', { itemId: 'one', text: '界' + i })
    publish()
  }
  assert.equal(store.getSnapshot(), first)
  assert.equal(renders, 1)
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(renders, 2)
  assert.equal(connects, 1)
  assert.deepEqual(store.getSnapshot().turns, reader(db).read(sub(), active)?.changed)
  event('one', 101, 'message.delta', { itemId: 'one', text: 'next' })
  publish()
  assert.equal(renders, 3)
  page.hidden = true
  event('one', 102, 'message.delta', { itemId: 'one', text: 'last' })
  publish()
  assert.equal(renders, 3)
  finish('one', 103)
  publish()
  assert.equal(renders, 4)
  assert.equal(store.getSnapshot().isStreaming, false)
  off()
  page.hidden = false
  page.dispatchEvent(new Event('visibilitychange'))
  assert.equal(renders, 4)
})

test('a hidden patch chain copies the active items once, preserves its base and rejects a broken middle revision', async t => {
  const { db, active, begin, sub, event } = fixture()
  t.after(() => db.close())
  const service = new ConversationService(db)
  const watch = { ...sub(), itemPatches: true }
  begin('one', 0)
  event('one', 3, 'tool.started', { toolId: 'read', toolName: 'Read' })
  event('one', 4, 'tool.output.delta', { toolId: 'read', text: 'start' })
  event('one', 5, 'message.delta', { itemId: 'reply', text: 'initial' })
  const initial = decodeConversation(service.read(watch, active)!)
  const patches = Array.from({ length: 16 }, (_, i) => {
    if (i % 2) event('one', 6 + i, 'tool.output.delta', { toolId: 'read', text: '界' + i })
    else event('one', 6 + i, 'message.delta', { itemId: 'reply', text: '🌍' + i })
    const frame = decodeConversation(service.read(watch, active)!)
    assert.equal(frame.itemPatches?.length, 1)
    return frame.itemPatches![0]
  })
  const expected = reader(db).read(sub(), active)!.changed
  for (const broken of [false, true]) {
    let copies = 0
    const frame = structuredClone(initial)
    const run = frame.changed[0].runs[0]
    class Counted extends Array<(typeof run.items)[number]> {
      override slice(start?: number, end?: number) { copies++; return super.slice(start, end) }
    }
    run.items = Counted.from(run.items)
    const base = JSON.stringify(frame)
    let receive!: (value: ConversationUpdate) => void
    const page = Object.assign(new EventTarget(), { hidden: false })
    let connects = 0
    const store = new ConversationStore('chat', (_, fn) => { receive = fn; connects++; return () => {} }, page)
    const off = store.subscribe(() => {})
    receive(frame)
    const published = store.getSnapshot()
    page.hidden = true
    const itemPatches = structuredClone(patches)
    if (broken) itemPatches[8].base = 'wrong'
    receive({ ...initial, changed: [], itemPatches })
    await Promise.resolve()
    assert.equal(store.getSnapshot(), published)
    assert.equal(JSON.stringify(frame), base)
    page.hidden = false
    page.dispatchEvent(new Event('visibilitychange'))
    assert.equal(connects, broken ? 2 : 1)
    if (broken) assert.equal(store.getSnapshot(), published)
    else {
      assert.deepEqual(structuredClone(store.getSnapshot().turns), expected)
      assert.equal(copies, 1)
    }
    off()
  }
})

test('text-only increments do not resend unchanged interleaved tool snapshots', () => {
  const { db, active, begin, sub, event } = fixture()
  const service = new ConversationService(db)
  const watch = { ...sub(), itemPatches: true }
  begin('one', 0)
  event('one', 3, 'tool.started', { toolId: 'read', toolName: 'Read' })
  event('one', 4, 'tool.output.delta', { toolId: 'read', text: 'x'.repeat(100000) })
  event('one', 5, 'message.delta', { itemId: 'reply', text: 'start' })
  const first = decodeConversation(service.read(watch, active)!)
  assert.ok(first.changed[0].runs[0].items.some(item => item.kind === 'interleaved-explore'))
  event('one', 6, 'message.delta', { itemId: 'reply', text: ' suffix' })
  const update = decodeConversation(service.read(watch, active)!)
  assert.deepEqual(update.itemPatches?.[0].items.map(change => change[1].kind), ['assistant'])
})

test('large tool increments, coalesced writes and terminal snapshots match a cold read', () => {
  const { db, active, begin, sub, event, finish } = fixture()
  const service = new ConversationService(db)
  const watch = { ...sub(), itemPatches: true }
  let receive!: (value: ConversationUpdate) => void
  const store = new ConversationStore('chat', (_, fn) => { receive = fn; return () => {} })
  const off = store.subscribe(() => {})
  const compare = () => {
    const frame = service.read(watch, active)!
    receive(decodeConversation(frame))
    assert.deepEqual(store.getSnapshot().turns, reader(db).read(sub(), active)?.changed)
    return frame
  }
  begin('one', 0)
  event('one', 3, 'tool.started', { toolId: 'read', toolName: 'Read' })
  event('one', 4, 'tool.output.delta', { toolId: 'read', text: '界'.repeat(100000) })
  compare()
  event('one', 5, 'tool.output.delta', { toolId: 'read', text: ' incremental' })
  const single = compare()
  assert.ok(single.itemPatches?.length && single.itemPatches[0].length < 2048)
  event('one', 6, 'tool.output.delta', { toolId: 'read', text: ' more' })
  event('one', 7, 'tool.output.delta', { toolId: 'read', text: ' batched' })
  compare()
  event('one', 8, 'tool.completed', { toolId: 'read', toolName: 'Read' })
  finish('one', 9)
  assert.equal(compare().itemPatches, undefined)
  off()
})

test('cold decoding spans batches without publishing partial replies or replaying the suffix twice', () => {
  const { db, begin, event, active, sub, service } = fixture()
  begin('one', 0)
  db.transaction(() => {
    for (let i = 3; i <= 520; i++) event('one', i, 'message.delta', { itemId: 'one', text: 'withdrawn' })
    event('one', 521, 'transcript.retracted', { targets: [{ kind: 'message', id: 'one' }] })
    for (let i = 522; i <= 1111; i++) event('one', i, 'message.delta', { itemId: 'two', text: '界' })
  })()
  const watch = sub()
  const update = service.read(watch, active)!
  assert.equal(update.changed[0].seq, 1111)
  const items = update.changed[0].runs.flatMap(r => r.items).filter(item => item.kind === 'assistant')
  assert.deepEqual(items.map(i => i.text), ['界'.repeat(590)])
  assert.equal(service.read(watch, active), undefined)
})

test('item updates match full frames; a missing base requests a fresh snapshot', async () => {
  const { db, active, begin, sub, event, finish } = fixture()
  const service = new ConversationService(db)
  const fast = { ...sub(), itemPatches: true }
  const full = sub()
  const callbacks: Array<(value: ConversationUpdate) => void> = []
  const cursors: [string, string][][] = []
  const store = new ConversationStore('chat', (_, fn, known) => {
    callbacks.push(fn)
    cursors.push(known)
    return () => {}
  })
  const off = store.subscribe(() => {})
  begin('one', 0)
  event('one', 3, 'message.completed', { itemId: 'one', text: 'A' })
  event('one', 4, 'message.delta', { itemId: 'two', text: 'B' })
  let patches = 0
  const update = (drop = false) => {
    const frame = decodeConversation(service.read(fast, active)!)
    const control = decodeConversation(service.read(full, active)!)
    if (frame.itemPatches) patches++
    if (!drop) callbacks.at(-1)!(frame)
    return control.changed
  }
  const initial = update()
  assert.deepEqual(store.getSnapshot().turns, initial)
  for (let i = 5; i < 15; i++) {
    event('one', i, 'message.delta', { itemId: 'two', text: '界' + i })
    const expected = update()
    assert.deepEqual(store.getSnapshot().turns, expected)
  }
  assert.ok(patches >= 9)
  event('one', 15, 'message.delta', { itemId: 'two', text: 'lost' })
  update(true)
  event('one', 16, 'message.delta', { itemId: 'two', text: 'next' })
  const latest = update()
  await Promise.resolve()
  assert.equal(callbacks.length, 2)
  assert.deepEqual(cursors[1], [])
  callbacks[1](decodeConversation(service.read(sub(), active)!))
  assert.deepEqual(store.getSnapshot().turns, latest)
  finish('one', 17)
  const terminal = update()
  assert.deepEqual(store.getSnapshot().turns, terminal)
  off()
})

test('a gap fill with unchanged max sequence reaches live subscribers and reconnects', () => {
  const { db, active, begin, sub, event, service } = fixture()
  begin('one', 0)
  event('one', 4, 'message.delta', { itemId: 'one', text: 'C' })
  const watch = sub()
  let receive!: (value: ConversationUpdate) => void
  const store = new ConversationStore('chat', (_, fn) => { receive = fn; return () => {} })
  const off = store.subscribe(() => {})
  receive(service.read(watch, active)!)
  const known = new Map(watch.revisions)
  assert.equal(service.read(watch, active), undefined)
  event('one', 3, 'message.delta', { itemId: 'one', text: 'B' })
  const update = service.read(watch, active)
  assert.ok(update)
  receive(update)
  const cold = reader(db).read(sub(), active)!
  assert.deepEqual(store.getSnapshot().turns, cold.changed)
  assert.deepEqual(reader(db).read({ ...sub(), initial: true, revisions: known }, active)?.changed, cold.changed)
  assert.equal(service.read(watch, active), undefined)
  off()
})

test('provider history never joins assistant segments with repeated item IDs across runs', () => {
  const { db, begin, event } = fixture()
  begin('one', 0)
  event('one', 3, 'message.delta', { itemId: 'one', text: 'only second' })
  db.exec("UPDATE events SET payload_json=json_set(payload_json,'$.runId','second') WHERE seq=3")
  assert.deepEqual(providerHistory(db, 'chat').at(-1)?.parts, [{ type: 'text', text: 'only second' }])
})

test('one revision renders identically on live delivery, mid-stream attach and cold restore', () => {
  const { db, service, sub, begin, event, active, finish } = fixture()
  const live = sub()
  let receive!: (value: ConversationUpdate) => void
  const store = new ConversationStore('chat', (_, fn) => { receive = fn; return () => {} })
  const off = store.subscribe(() => {})
  const update = () => receive(structuredClone(service.read(live, active)!))
  update()
  assert.equal(store.getSnapshot().attached, true)
  begin('a', 0)
  finish('a')
  begin('b', 1)
  update()
  const before = store.getSnapshot()
  assert.equal(before.activeTurnId, 'b')
  assert.equal(before.messages.length, 2)
  assert.equal(before.agentRuns.length, 2)
  event('b', 3, 'message.delta', { itemId: 'b', text: 'B' })
  update()
  assert.equal(store.getSnapshot().agentRuns[0], before.agentRuns[0])
  const fresh = service.read(sub(), active)!
  assert.deepEqual(fresh.changed, store.getSnapshot().turns)
  assert.equal(service.read(live, active), undefined)
  finish('b', 4)
  update()
  assert.equal(store.getSnapshot().isStreaming, false)
  const final = store.getSnapshot()
  const cold = reader(db).read(sub(), active)!
  assert.deepEqual(cold.changed, final.turns)
  receive(cold)
  assert.equal(store.getSnapshot(), final)
  off()
  receive(fresh)
  assert.equal(store.getSnapshot(), final)
})

test('steers, agent follow-ups, resubmit and late replies preserve turn identity', () => {
  const { service, sub, active, begin, finish, event, db } = fixture()
  begin('parent', 0)
  event('parent', 3, 'system.notice', { presentation: 'steering', userMessage: {
    role: 'user', id: 'steer', parts: [{ type: 'text', text: 'also' }], metadata: { delivery: 'steer' },
  } })
  finish('parent', 4)
  begin('child', 1, 0)
  finish('child')
  const watch = sub()
  const first = service.read(watch, active)!
  assert.equal(first.changed[0].messages[1].metadata?.turnId, 'parent')
  assert.equal(first.changed[1].runs[0].parentTurnIndex, 0)
  assert.equal(first.changed[1].messages.length, 0)
  event('child', 5, 'system.notice', { message: 'late' })
  assert.deepEqual(service.read(watch, active)?.changed.map(t => t.id), ['child'])
  db.exec("DELETE FROM turns WHERE active_turn_index >= 0")
  begin('retry', 0)
  const retry = service.read(watch, active)!
  assert.deepEqual(retry.order, ['retry'])
  assert.equal(retry.changed[0].status, 'running')
  assert.equal(service.read(watch, new Set())!.changed[0].status, 'interrupted')
})

test('async history extension retains the running reducer up to the replacement snapshot', () => {
  const { db, sub, active, begin, event, finish } = fixture()
  for (let i = 0; i < 8; i++) { begin(String(i), i); finish(String(i)) }
  begin('live', 8)
  const cursors: number[] = []
  const prepare = db.prepare.bind(db)
  db.prepare = (sql, opts) => {
    const stmt = prepare(sql, opts)
    if (sql.startsWith('SELECT payload_json, seq FROM events')) {
      const iterate = stmt.iterate!.bind(stmt)
      stmt.iterate = (...args) => {
        if (args[0] === 'live') cursors.push(Number(args[1]))
        return iterate(...args)
      }
    }
    return stmt
  }
  const service = new ConversationService(db)
  const attached = new Set<ReturnType<typeof sub>>()
  const pending: Array<() => void> = []
  const store = new ConversationStore('chat', (limit, receive, known) => {
    const cursor = { ...sub(limit), revisions: new Map(known), initial: true, itemPatches: true }
    pending.push(() => {
      attached.add(cursor)
      receive(decodeConversation(service.read(cursor, active)!))
    })
    return () => {
      assert.ok(attached.delete(cursor))
      service.retain(attached)
    }
  })
  const off = store.subscribe(() => {})
  pending.shift()!()
  assert.deepEqual(cursors, [-1])
  store.loadEarlier({ prefetchTurnIndexes: [1] })
  event('live', 3, 'message.delta', { itemId: 'live', text: 'B' })
  pending.shift()!()
  assert.deepEqual(cursors, [-1, 2])
  assert.equal(attached.size, 1)
  assert.equal(store.getSnapshot().turns.length, 9)
  assert.deepEqual(store.getSnapshot().turns, reader(db).read(sub(16), active)?.changed)
  off()
  assert.equal(attached.size, 0)
  db.close()
})

test('page extension preserves ready rows and ignores callbacks from a detached subscription', () => {
  const { service, sub, active, begin, finish, db } = fixture()
  for (let i = 0; i < 9; i++) { begin(String(i), i); finish(String(i)) }
  begin('9', 9)
  const subscriptions: Array<(update: ConversationUpdate) => void> = []
  const store = new ConversationStore('chat', (limit, receive, known) => {
    subscriptions.push(receive)
    const update = service.read({ ...sub(limit), revisions: new Map(known), initial: true }, active)!
    assert.equal(update.changed.length, subscriptions.length === 1 ? 8 : 2)
    receive(update)
    return () => {}
  })
  const release = store.subscribe(() => {})
  const initial = store.getSnapshot()
  assert.equal(initial.turns.length, 8)
  store.loadEarlier({ prefetchTurnIndexes: [2] })
  const next = store.getSnapshot()
  assert.equal(next.turns.length, 10)
  assert.equal(next.turns[2], initial.turns[0])
  assert.equal(next.turns[9].status, 'running')
  assert.equal(next.turns[9], initial.turns[7])
  subscriptions[0]({ conversationId: 'chat', order: [], changed: [], hasEarlier: false })
  subscriptions[1]({ conversationId: 'another', order: [], changed: [], hasEarlier: false })
  assert.equal(next, store.getSnapshot())
  release()
  db.close()
})

test('retraction during streaming replays only that turn and cannot revive a withdrawn item', () => {
  const { service, sub, active, begin, finish, event, db } = fixture()
  begin('old', 0)
  finish('old')
  begin('a', 1)
  const watch = sub()
  service.read(watch, active)
  event('a', 3, 'transcript.retracted', { targets: [{ kind: 'message', id: 'a' }] })
  const changed = service.read(watch, active)!.changed
  assert.equal(changed.length, 1)
  assert.equal(changed[0].runs.length, 0)
  event('a', 4, 'message.delta', { itemId: 'a', text: 'tombstoned' })
  event('a', 5, 'message.completed', { itemId: 'next', text: 'replacement' })
  const next = service.read(watch, active)!.changed[0]
  assert.doesNotMatch(JSON.stringify(next), /tombstoned/)
  assert.match(JSON.stringify(next), /replacement/)
  assert.deepEqual(reader(db).read(sub(), active)!.changed[1], next)
})

test('the desktop bridge delivers committed turns through the server to multiple surfaces', { timeout: 12000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'radius-' + 'long-profile-'.repeat(8)))
  const previous = process.env.RADIUS_HOME
  process.env.RADIUS_HOME = home
  const path = defaultAgentChatDbPath()
  const socket = conversationSocketPath()
  if (process.platform !== 'win32') assert.ok(Buffer.byteLength(socket) <= 103)
  const { db, begin, finish } = fixture(path)
  begin('done', 0)
  finish('done')
  begin('orphan', 1)
  const daemon = fork(new URL('../../src/main/radiusd/radiusd.ts', import.meta.url), [socket, path], {
    execArgv: ['--import', 'tsx'], env: { ...process.env, TSX_TSCONFIG_PATH: 'tsconfig.test.json' },
  })
  const ipc = new EventEmitter()
  const sender = Object.assign(new EventEmitter(), {
    id: 42, isDestroyed: () => false,
    send(channel: string, update: import('../../src/shared/chat/conversation').ConversationFrame) { this.emit(channel, decodeConversation(update)) },
  })
  t.after(async () => {
    sender.emit('destroyed')
    if (daemon.exitCode === null && daemon.signalCode === null) {
      const exited = once(daemon, 'exit')
      daemon.kill()
      await exited
    }
    if (previous === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  const [ready] = await once(daemon, 'message')
  assert.deepEqual(ready, { ready: true, hello })
  const app = new EventEmitter()
  const disconnected = once(app, 'disconnected')
  const dispose = registerConversations(ipc as never, {
    app: app as never,
    onDisconnect: () => app.emit('disconnected'),
    onEffect() {},
    preferences: () => claudePreferences,
    async handleBrowserRpc() { assert.fail('unexpected browser RPC') },
  })
  app.emit('web-contents-created', {}, sender)
  assert.equal(sender.listenerCount('did-start-navigation'), 1)
  const next = async (key: string) => (await once(sender, conversationChannel(key)))[0] as ConversationUpdate
  const attach = (key: string, limit = 8) => {
    const result = next(key)
    ipc.emit(CONVERSATION_ATTACH, { sender }, key, 'chat', limit)
    return result
  }
  const snapshot = await attach('page')
  db.exec(`INSERT INTO chat_conversations
    (conversation_id,session_id,scope_id,persistence_root_path,label,created_at,updated_at,last_used_at,profile_id)
    VALUES ('one','one','work','work','First',1,1,1,'local'),
           ('two','two','work','work','Second',2,2,2,'local'),
           ('foreign','foreign','other','other','Other',3,3,3,'other')`)
  const ids = ['two', 'foreign', 'one', 'two', ...Array.from({ length: 496 }, (_, i) => 'absent-' + i)]
  const restored = await chatStorage.lookupConversations({ profileId: 'local', conversationIds: ids })
  assert.deepEqual(restored.map(row => row.conversationId), ['two', 'one'])
  assert.deepEqual(snapshot.order, ['done', 'orphan'])
  assert.deepEqual(snapshot.changed.map(row => row.status), ['completed', 'interrupted'])
  assert.deepEqual(await attach('dock'), snapshot)
  const control = await attach('control', 0)
  assert.equal(control.active, null)
  assert.deepEqual(control.changed, [])
  ipc.emit(CONVERSATION_DETACH, { sender }, 'page')
  ipc.emit(CONVERSATION_DETACH, { sender }, 'dock')
  assert.deepEqual(await attach('restored'), snapshot)
  ipc.emit(CONVERSATION_DETACH, { sender }, 'restored')
  ipc.emit(CONVERSATION_DETACH, { sender }, 'control')
  daemon.kill()
  await disconnected
  dispose()
  assert.equal(app.listenerCount('web-contents-created'), 0)
  assert.equal(sender.listenerCount('did-start-navigation'), 0)
  assert.equal(ipc.listenerCount(CONVERSATION_ATTACH), 0)
  assert.equal(ipc.listenerCount(CONVERSATION_DETACH), 0)
  assert.equal(sender.listenerCount('destroyed'), 0)
})

test('provider history follows edits, steering, retractions and the final visible segment from the journal', () => {
  const { db, begin, event, finish } = fixture()
  begin('a', 0)
  event('a', 3, 'system.notice', { userMessage: { role: 'user', id: 'steer', parts: [{ type: 'text', text: 'change' }] } })
  event('a', 4, 'message.completed', { itemId: 'a', text: 'hidden' })
  event('a', 5, 'transcript.retracted', { targets: [{ kind: 'message', id: 'a' }] })
  event('a', 6, 'message.delta', { itemId: 'answer', text: 'yes' })
  event('a', 7, 'message.delta', { itemId: 'answer', text: 'yes' })
  begin('b', 1)
  finish('b')
  const beforeEdit = providerHistory(db, 'chat', 1)
  assert.deepEqual(beforeEdit.map(m => m.id), ['user-a', 'steer', 'assistant-a'])
  assert.deepEqual(beforeEdit[2].parts, [{ type: 'text', text: 'yesyes' }])
  assert.deepEqual(providerHistory(db, 'chat').at(-1)?.parts, [{ type: 'text', text: 'AB' }])
  assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'chat_messages'").get(), undefined)
})

test('a failed turn has the same recovery message on live and restored surfaces', () => {
  const { db, service, sub, active, begin } = fixture()
  begin('fail', 0)
  const cursor = sub()
  const attachments: ConversationStore[] = []
  for (const live of [true, false]) {
    const store = new ConversationStore('chat', (_, receive) => {
      if (live) {
        receive(service.read(cursor, active)!)
        db.prepare("UPDATE turns SET status = 'failed', error = 'Too many images' WHERE id = 'fail'").run()
        active.clear()
      }
      receive(service.read(live ? cursor : sub(), active)!)
      return () => {}
    })
    store.subscribe(() => {})
    assert.deepEqual(store.getSnapshot().lastTurnEnd, { ok: false, message: 'Too many images' })
    attachments.push(store)
  }
  assert.deepEqual(attachments[0].getSnapshot(), attachments[1].getSnapshot())
})

test('large snapshot frames preserve the same turns, cursor and following messages with and without compression', async t => {
  const server = createServer()
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const connection = once(server, 'connection')
  const client = createConnection(address.port, '127.0.0.1')
  const [peer] = await connection
  t.after(() => { client.destroy(); peer.destroy() })
  const snapshot: Response = {
    key: 'page', known: [['turn', '1/completed']],
    update: { conversationId: 'chat', order: ['turn'], hasEarlier: false,
      changed: [JSON.stringify({ output: 'saved output\n'.repeat(50000) })] },
  }
  const end = { id: 1, value: 'done' }
  const received: Response[] = []
  const finished = new Promise<void>(resolve => receive<Response>(client, message => {
    received.push(message)
    if (received.length === 3) resolve()
  }))
  send(peer, snapshot)
  const plain = peer.bytesWritten
  send(peer, snapshot, true)
  assert.ok(peer.bytesWritten - plain < plain / 2)
  send(peer, end, true)
  await finished
  assert.deepEqual(received, [snapshot, snapshot, end])
})

test('an updated desktop can replace an idle radiusd and reopen a fresh database', { timeout: 15000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'radius-update-'))
  const path = join(home, 'chat.sqlite')
  const socket = process.platform === 'win32' ? conversationSocketPath() : join(home, 'test.sock')
  t.after(() => rmSync(home, { recursive: true, force: true }))
  for (const build of ['updated', hello.build]) {
    const daemon = fork(new URL('../../src/main/radiusd/radiusd.ts', import.meta.url), [socket, path], {
      execArgv: ['--import', 'tsx'], env: { ...process.env, TSX_TSCONFIG_PATH: 'tsconfig.test.json' },
    })
    t.after(() => { if (daemon.exitCode === null) daemon.kill() })
    const exited = once(daemon, 'exit')
    await once(daemon, 'message')
    if (build !== hello.build) {
      // An overlapping desktop keeps the old service busy. The new client
      // must be able to read until the old one leaves and handoff is safe.
      const owner = createConnection(socket)
      const attached = new Promise<Response>(resolve => receive<Response>(owner, resolve))
      send(owner, hello)
      assert.deepEqual(await attached, { hello: 'accepted', protocol: hello.protocol, build: hello.build, idleHandoff: false })
      const updated = createConnection(socket)
      const messages = new EventEmitter()
      receive<Response>(updated, message => messages.emit('response', message))
      const accepted = once(messages, 'response')
      send(updated, { ...hello, build })
      assert.deepEqual((await accepted)[0], { hello: 'accepted', protocol: hello.protocol, build: hello.build, idleHandoff: true })
      const read = once(messages, 'response')
      send(updated, { op: 'command', method: 'listRecent', args: [10], id: 42 })
      assert.deepEqual((await read)[0], { id: 42, value: [] })
      const idle = once(messages, 'response')
      owner.destroy()
      assert.deepEqual((await idle)[0], { idle: true })
      const closed = once(updated, 'close')
      updated.destroy()
      await closed
    }
    const client = createConnection(socket)
    const reply = new Promise<Response>(resolve => receive<Response>(client, resolve))
    send(client, { ...hello, build })
    assert.deepEqual(await reply, { hello: build === hello.build ? 'accepted' : 'replacing', protocol: hello.protocol, build: hello.build, idleHandoff: build !== hello.build })
    const closed = once(client, 'close')
    client.destroy()
    await closed
    assert.equal(client.listenerCount('readable'), 0)
    if (build === hello.build) daemon.kill()
    else assert.equal((await exited)[0], 0)
  }
})

test('an older radiusd that never ran a turn is still asked to hand off', { timeout: 5000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'legacy-'))
  const previous = process.env.RADIUS_HOME
  process.env.RADIUS_HOME = home
  t.mock.timers.enable({ apis: ['setInterval'] })
  const dispose = registerConversations(new EventEmitter() as never)
  let connections = 0
  const reconnected = new EventEmitter()
  const server = createServer(socket => {
    const generation = ++connections
    if (generation === 2) reconnected.emit('again')
    receive<Request>(socket, message => {
      // No idleHandoff: this build predates the idle signal.
      if (message.op === 'hello') send(socket, { hello: 'accepted', protocol: hello.protocol, build: generation === 1 ? 'old' : hello.build })
      else if (message.op === 'command') send(socket, { id: message.id, value: [{ label: String(generation) }] })
    })
  })
  t.after(() => {
    dispose()
    server.close()
    if (previous === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  server.listen(conversationSocketPath())
  await once(server, 'listening')
  assert.equal((await call('listRecent', 1))[0].label, '1')
  const again = once(reconnected, 'again')
  // Another caller keeps the client interested in a connection.
  t.mock.timers.tick(30_000)
  const next = call('listRecent', 2)
  await again
  assert.equal((await next)[0].label, '2')
})

test('a build handoff drains a racing command and holds the next one for the new server', { timeout: 5000 }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'handoff-'))
  const previous = process.env.RADIUS_HOME
  process.env.RADIUS_HOME = home
  const dispose = registerConversations(new EventEmitter() as never)
  const calls: number[] = []
  let connections = 0
  const server = createServer(socket => {
    const generation = ++connections
    receive<Request>(socket, message => {
      if (message.op === 'hello') {
        send(socket, { hello: 'accepted', protocol: hello.protocol, build: generation === 1 ? 'old' : hello.build,
          idleHandoff: generation === 1 })
      } else if (message.op === 'command') {
        calls.push(generation)
        if (generation === 1) send(socket, { idle: true })
        send(socket, { id: message.id, value: [{ label: String(generation) }] })
      }
    })
  })
  t.after(() => {
    dispose()
    server.close()
    if (previous === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previous
    rmSync(home, { recursive: true, force: true })
  })
  server.listen(conversationSocketPath())
  await once(server, 'listening')
  assert.equal((await call('listRecent', 1))[0].label, '1')
  assert.equal((await call('listRecent', 2))[0].label, '2')
  assert.deepEqual(calls, [1, 2])
})
