import assert from 'node:assert/strict'
import test from 'node:test'
import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import * as manifestModule from '../../../packages/chat-core/src/agent/chat-turn-render-manifest.ts'
import { openAgentChatDatabase, ensureAgentChatSchema } from '../../src/main/lib/chat/chat-sqlite.ts'
import { ConversationService } from '../../src/main/radiusd/conversation-service.ts'
import { decodeConversation } from '../../src/shared/chat/conversation.ts'

const { buildChatTurnRestorationSource, buildChatTurnRenderSource } =
  (Reflect.get(manifestModule, 'default') ?? manifestModule) as typeof manifestModule
const answer = 'Fixed the placeholder.\n\n- Work stays collapsed.\n- Reconnects stay visible.'
type Kind = CanonicalRadiusAgentEvent['kind']

function fixture(schema = 14, projectionFirst = false) {
  const db = openAgentChatDatabase({ dbPath: ':memory:' })
  ensureAgentChatSchema(db)
  const cols = ['projection_json TEXT', 'restoration_source_json TEXT']
  if (!projectionFirst) cols.reverse()
  db.exec(`CREATE TABLE turn_viewport_projections (turn_id TEXT PRIMARY KEY, schema_version INTEGER, ${cols.join(', ')})`)
  db.prepare("INSERT INTO turn_viewport_projections VALUES ('turn', ?, 'invalid old JSON', 'invalid old JSON')").run(schema)
  const stored = () => db.prepare('SELECT * FROM turn_viewport_projections').all()
  const before = stored()
  const turn = db.prepare("INSERT INTO turns(id, conversation_id, request_id, model, status, active_turn_index, created_at) VALUES (?, 'conversation', ?, 'test', 'completed', ?, ?)")
  turn.run('turn', 'run', 1, 0)
  const insert = db.prepare('INSERT INTO events(turn_id, seq, event_id, kind, created_at, payload_json) VALUES (?, ?, ?, ?, ?, ?)')
  let count = 0
  const append = (kind: Kind, payload: Record<string, unknown>, id = 'turn', seq = ++count) => {
    const event: CanonicalRadiusAgentEvent = { protocol: 'radius.agent.event', version: 1, eventId: id + ':' + seq,
      conversationId: 'conversation', turnId: id, runId: id, source: 'codex', seq, createdAt: (seq - 1) * 1000, kind, payload }
    insert.run(id, seq, event.eventId, kind, event.createdAt, JSON.stringify(event))
  }
  const cold = () => {
    const service = new ConversationService(db)
    const page = decodeConversation(service.read({ conversationId: 'conversation', limit: 8, revisions: new Map() }, new Set())!)
    assert.deepEqual(stored(), before, 'retired projection cache must remain untouched')
    return page.changed
  }
  const source = () => buildChatTurnRenderSource(cold()[0].runs)
  return { db, turn, append, cold, source }
}

test('schema 14 split compaction becomes one pinned work block on first daemon frame', () => {
  const { append, source } = fixture()
  for (const tool of [{ toolId: 'before', toolName: 'Read' },
    { toolId: 'compact', toolName: 'CodexCompaction', tool: { kind: 'compaction' } },
    { toolId: 'after', toolName: 'Read' }]) {
    append('tool.started', tool)
    append('tool.completed', tool)
  }
  append('message.completed', { itemId: 'answer', phase: 'final_answer', text: answer })
  const first = source()
  assert.equal(first.workBlocks.length, 1)
  assert.deepEqual(first.workBlocks[0].segments.map(s => s.kind), ['work', 'compaction-tool', 'work'])
  assert.equal(first.workBlocks[0].durationMs, 6000)
  assert.deepEqual(first.finalAssistantBlocks, [answer])
})

for (const projectionFirst of [true, false]) {
  test('schema 2 cache ignored without rebuilding table; projection first: ' + projectionFirst, () => {
    const { append, source } = fixture(2, projectionFirst)
    append('turn.started', {})
    append('message.completed', { itemId: 'answer', text: answer })
    append('turn.completed', {})
    assert.deepEqual(source().finalAssistantBlocks, [answer])
  })
}

test('schema 13 blank projection cannot hide the answer behind five MB of tools', () => {
  const { append, source } = fixture(13)
  for (let i = 0; i < 100; i++) {
    const tool = { toolId: 'tool-' + i, toolName: 'bash', label: 'Reading logs' }
    append('tool.started', { ...tool, args: { command: 'read logs' } })
    append('tool.completed', { ...tool, result: { output: 'x'.repeat(50_000) } })
  }
  append('message.completed', { itemId: 'answer', phase: 'final_answer', text: answer })
  append('turn.completed', {})
  assert.deepEqual(source().finalAssistantBlocks, [answer])
})

for (const format of ['legacy', 'canonical', 'both']) test('initial frame preserves work, reconnects, six files and the final response: ' + format, () => {
  const { append, cold } = fixture()
  append('reasoning.started', {})
  append('reasoning.delta', { text: 'Private tool output '.repeat(20_000) })
  append('reasoning.completed', {})
  for (let i = 0; i < 4; i++) append('system.notice', { display: 'status', presentation: 'reconnecting', message: 'Reconnecting… ' + (i+2) + '/5' })
  append('message.completed', { itemId: 'answer', text: answer, phase: 'final_answer' })
  const paths = Array.from({ length: 6 }, (_, i) => 'file-' + i + '.ts')
  if (format !== 'canonical') append('tool.completed', { toolId: 'files', toolName: 'TurnWorktreeDiff',
    result: { success: { snapshotScope: 'turn', snapshotSource: 'worktree-final',
      files: paths.map(path => ({ path, kind: 'modify', linesAdded: 1, linesRemoved: 0 })) } } })
  if (format !== 'legacy') for (const path of paths) append('file.patch.updated', {
    snapshotScope: 'turn', snapshotSource: 'worktree-final', snapshotPaths: paths, toolId: 'files',
    file: { path, kind: 'modify', linesAdded: 1, linesRemoved: 0 },
  })
  const source = buildChatTurnRestorationSource(cold()[0].runs)
  assert.ok(source)
  assert.deepEqual(source.fileSummaryCounts, [6])
  assert.equal(source.workBlocks[0].segments.filter(s => s.kind === 'reconnecting').length, 4)
  assert.deepEqual(source.workBlocks[0].expandedTextBlocks, [])
  assert.deepEqual(source.finalAssistantBlocks, [answer])
  assert.ok(JSON.stringify(source).length < 4000)
})

test('chronological progress prose stays top-level without emitting a file summary; a retry cannot borrow the old geometry', () => {
  const { db, append, source } = fixture()
  append('message.completed', { itemId: 'progress', text: 'Checking the regression.' })
  append('reasoning.started', {})
  append('reasoning.delta', { text: 'More work' })
  append('reasoning.completed', {})
  assert.deepEqual(source().finalAssistantBlocks, ['Checking the regression.'])
  assert.deepEqual(source().fileSummaryCounts, [])
  db.exec("DELETE FROM events WHERE turn_id='turn'")
  append('message.completed', { itemId: 'new', text: 'A different attempt', phase: 'final_answer' })
  assert.deepEqual(source().finalAssistantBlocks, ['A different attempt'])
})

test('speculation rejects oversized history from the index; visible attach still gets both turns', () => {
  const { db, turn, append } = fixture()
  turn.run('older', 'older', 0, 0)
  append('message.completed', { itemId: 'answer', text: 'Older' }, 'older', 1)
  db.transaction(() => {
    for (let i = 1; i <= 20_000; i++) append('message.delta', { itemId: 'answer', text: 'x' })
    append('message.completed', { itemId: 'answer', text: answer })
  })()
  const prepare = db.prepare.bind(db)
  const reads: string[] = []
  db.prepare = (sql, options) => {
    const statement = prepare(sql, options)
    if (/payload_json, seq FROM events|sum\(octet_length\(payload_json/i.test(sql)) {
      const get = statement.get.bind(statement)
      const iterate = statement.iterate!.bind(statement)
      statement.get = (...args) => { reads.push(String(args[0])); return get(...args) }
      statement.iterate = (...args) => { reads.push(String(args[0])); return iterate(...args) }
    }
    return statement
  }
  const service = new ConversationService(db)
  const sub = { conversationId: 'conversation', limit: 8, revisions: new Map<string, string>() }
  service.prewarm(sub, new Set())
  service.retain([sub])
  assert.equal(sub.revisions.size, 0)
  assert.deepEqual(reads, ['older', 'older'])
  reads.length = 0
  const page = decodeConversation(service.read(sub, new Set())!)
  assert.deepEqual(page.order, ['older', 'turn'])
  assert.deepEqual(reads, ['turn'])
  assert.deepEqual(buildChatTurnRenderSource(page.changed[1].runs).finalAssistantBlocks, [answer])
})

test('a late event between prewarm and registration invalidates the speculative snapshot', () => {
  const { db, append } = fixture()
  append('message.delta', { itemId: 'answer', text: 'partial' })
  const service = new ConversationService(db)
  const sub = { conversationId: 'conversation', limit: 8, revisions: new Map<string, string>() }
  service.prewarm(sub, new Set())
  append('message.completed', { itemId: 'answer', text: answer })
  const page = decodeConversation(service.read(sub, new Set())!)
  assert.deepEqual(buildChatTurnRenderSource(page.changed[0].runs).finalAssistantBlocks, [answer])
})

test('damaged JSON or mismatched event identity fails one turn atomically and allows repair', () => {
  const { db, turn, append } = fixture()
  turn.run('older', 'older', 0, 0)
  append('message.completed', { itemId: 'answer', text: 'Other answer' }, 'older', 1)
  append('message.delta', { itemId: 'answer', text: 'partial' })
  append('message.completed', { itemId: 'answer', text: answer })
  const update = db.prepare("UPDATE events SET payload_json = ? WHERE turn_id='turn' AND seq=2")
  const { payload_json: original } = db.prepare("SELECT payload_json FROM events WHERE turn_id='turn' AND seq=2").get() as { payload_json: string }
  for (const bad of ['null', 'invalid', JSON.stringify({ ...JSON.parse(original), seq: 7 }),
    JSON.stringify({ ...JSON.parse(original), conversationId: 'wrong' })]) {
    update.run(bad)
    const service = new ConversationService(db)
    const sub = { conversationId: 'conversation', limit: 8, revisions: new Map<string, string>() }
    const page = decodeConversation(service.read(sub, new Set())!)
    assert.deepEqual(page.order, ['older', 'turn'])
    assert.equal(page.changed[0].status, 'completed')
    assert.equal(page.changed[1].status, 'failed')
    assert.deepEqual(page.changed[1].runs, [])
    update.run(original)
    const repaired = decodeConversation(service.read(sub, new Set())!)
    assert.equal(repaired.changed.length, 1)
    assert.deepEqual(buildChatTurnRenderSource(repaired.changed[0].runs).finalAssistantBlocks, [answer])
  }
})

test('multibyte text is measured as characters without truncating Markdown', () => {
  const { append, cold } = fixture()
  const text = '修'.repeat(24000)
  append('message.completed', { itemId: 'answer', text, phase: 'final_answer' })
  const source = buildChatTurnRestorationSource(cold()[0].runs)
  assert.ok(source)
  assert.deepEqual(source.finalAssistantBlocks, [text])
  assert.ok(Buffer.byteLength(JSON.stringify(source)) > 65536)
})
