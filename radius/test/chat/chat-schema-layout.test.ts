import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import { CodexSubagentStore } from '../../src/main/lib/codex/subagent-store.ts'
import {
  ensureAgentChatSchema,
  openAgentChatDatabase,
  readSubagentThreadIndexWatermark,
  type AgentChatDatabase,
} from '../../src/main/lib/chat/chat-sqlite.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'

async function withDatabase(run: (db: AgentChatDatabase, dir: string) => void | Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'radius-chat-schema-'))
  try {
    await run(openAgentChatDatabase({ dbPath: join(dir, 'agent-chat.sqlite') }), dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function columnNames(db: AgentChatDatabase, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name)
}

function subagentEvent(turnId: string, seq: number, agentThreadId: string): CanonicalRadiusAgentEvent {
  return {
    protocol: 'radius.agent.event', version: 1, eventId: `${turnId}:${seq}`, conversationId: 'chat', turnId,
    runId: `${turnId}-request`, source: 'codex-bridge', seq, createdAt: seq, kind: 'tool.completed',
    payload: { toolName: 'CodexSubagentActivity', args: { agentThreadId } },
  } as CanonicalRadiusAgentEvent
}

test('fresh journals use the sequence primary key for ordered replay without a duplicate index', async () => {
  await withDatabase((db) => {
    ensureAgentChatSchema(db)
    ensureAgentChatSchema(db)
    const indexes = db.prepare("SELECT name, origin FROM pragma_index_list('events')").all() as Array<{ name: string; origin: string }>
    const primary = indexes.find(index => index.origin === 'pk')
    assert.ok(primary)
    const matching = indexes.filter(index => {
      const columns = db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(index.name)
      return columns.map(column => (column as { name: string }).name).join(',') === 'turn_id,seq'
    })
    assert.deepEqual(matching, [primary])
    for (const limit of ['', ' LIMIT 25']) {
      const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT payload_json FROM events
        WHERE turn_id = ? AND seq > ? ORDER BY seq ASC${limit}`).all('turn', 1) as Array<{ detail: string }>
      assert.ok(plan.some(row => String(row.detail).includes(primary.name)))
      assert.ok(!plan.some(row => String(row.detail).includes('TEMP B-TREE')))
    }
  })
})

test('schema initialization preserves the sequence index and events written by older builds', async () => {
  await withDatabase((db) => {
    ensureAgentChatSchema(db)
    db.exec('CREATE INDEX IF NOT EXISTS idx_agent_chat_events_turn_seq ON events(turn_id, seq)')
    const insert = db.prepare("INSERT INTO events VALUES ('turn', ?, ?, 'tool.completed', 1, '{}')")
    insert.run(2, 'second')
    insert.run(1, 'first')
    ensureAgentChatSchema(db)
    assert.ok(db.prepare("SELECT 1 FROM pragma_index_list('events') WHERE name = 'idx_agent_chat_events_turn_seq'").get())
    assert.throws(() => insert.run(1, 'other'), /UNIQUE/)
    assert.throws(() => insert.run(3, 'first'), /UNIQUE/)
    assert.deepEqual(db.prepare("SELECT event_id FROM events WHERE turn_id = 'turn' ORDER BY seq").all()
      .map(row => (row as { event_id: string }).event_id), ['first', 'second'])
  })
})

test('legacy turn_file_changes is rebuilt with patch text stored last', async () => {
  await withDatabase((db) => {
    // The original layout; display_diff, first_changed_line and snapshot_scope
    // arrived later via ALTER TABLE and so sit after patch.
    db.exec(`CREATE TABLE turn_file_changes (
      turn_id TEXT NOT NULL, seq INTEGER NOT NULL, event_id TEXT NOT NULL, run_id TEXT NOT NULL,
      project_path TEXT, tool_id TEXT, path TEXT NOT NULL, status TEXT NOT NULL,
      additions INTEGER NOT NULL DEFAULT 0, deletions INTEGER NOT NULL DEFAULT 0, patch TEXT,
      is_binary INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
      PRIMARY KEY (turn_id, seq, path), UNIQUE (turn_id, event_id, path)
    )`)
    db.prepare(`INSERT INTO turn_file_changes
      (turn_id, seq, event_id, run_id, project_path, tool_id, path, status, additions, deletions, patch, created_at)
      VALUES ('turn', 1, 'event', 'run', '/p', 'tool', 'a.ts', 'modified', 2, 1, 'diff --git a/a.ts b/a.ts', 7)`).run()

    ensureAgentChatSchema(db)
    ensureAgentChatSchema(db)

    const columns = columnNames(db, 'turn_file_changes')
    assert.deepEqual(columns.slice(-2), ['patch', 'display_diff'])
    assert.ok(columns.includes('content_hash') && columns.includes('snapshot_scope'))
    assert.deepEqual(db.prepare('SELECT path, additions, patch, content_hash FROM turn_file_changes').all().map((row) => ({ ...row })), [
      { path: 'a.ts', additions: 2, patch: 'diff --git a/a.ts b/a.ts', content_hash: null },
    ])
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'turn_file_changes'").all() as Array<{ name: string }>)
      .map((row) => row.name)
    assert.ok(indexes.includes('idx_agent_chat_turn_file_changes_turn'))
    assert.ok(indexes.includes('idx_agent_chat_turn_file_changes_project'))
  })
})

test('subagent index trigger records thread ids and never fails an event insert', async () => {
  await withDatabase((db) => {
    ensureAgentChatSchema(db)
    const insert = db.prepare('INSERT INTO events (turn_id, seq, event_id, kind, created_at, payload_json) VALUES (?, ?, ?, ?, 1, ?)')
    insert.run('turn', 1, 'e1', 'tool.completed', JSON.stringify(subagentEvent('turn', 1, 'child')))
    insert.run('turn', 2, 'e2', 'tool.completed', '{not json, but mentions SubagentActivity')
    insert.run('turn', 3, 'e3', 'tool.completed', JSON.stringify(subagentEvent('turn', 3, '')))
    insert.run('turn', 4, 'e4', 'tool.started', JSON.stringify(subagentEvent('turn', 4, 'started-only')))
    assert.deepEqual(db.prepare('SELECT turn_id, thread_id FROM turn_subagent_threads').all().map((row) => ({ ...row })), [
      { turn_id: 'turn', thread_id: 'child' },
    ])
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get()?.n, 4)
  })
})

test('replacement still blocks children of turns journaled before the subagent index existed', async () => {
  await withDatabase(async (db, dir) => {
    ensureAgentChatSchema(db)
    // Simulate a database written before this build: no trigger or watermark.
    db.exec(`DROP TRIGGER events_index_subagent_threads; DELETE FROM chat_schema_markers;`)
    db.prepare(`INSERT INTO turns (id, conversation_id, request_id, status, model, active_turn_index, created_at)
      VALUES ('legacy', 'chat', 'legacy-request', 'completed', 'codex', 0, 1)`).run()
    db.prepare('INSERT INTO events (turn_id, seq, event_id, kind, created_at, payload_json) VALUES (?, 1, ?, ?, 1, ?)')
      .run('legacy', 'legacy:1', 'tool.completed', JSON.stringify(subagentEvent('legacy', 1, 'legacy-child')))

    const journal = openChatTurnJournal({ db, blobDir: join(dir, 'chat-blobs') })
    assert.equal(readSubagentThreadIndexWatermark(db), 1)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM turn_subagent_threads').get()?.n, 0)

    journal.createTurn({ id: 'later', conversationId: 'chat', requestId: 'later-request', status: 'completed',
      model: 'codex', activeTurnIndex: 1, createdAt: 2 })
    journal.appendEvents([subagentEvent('later', 1, 'indexed-child')])
    journal.createTurn({ id: 'replacement', conversationId: 'chat', requestId: 'replacement-request', status: 'running',
      model: 'codex', activeTurnIndex: 0, replaceFromTurnIndex: 0, createdAt: 3 })

    const store = new CodexSubagentStore(join(dir, 'codex-subagents'))
    for (const child of ['legacy-child', 'indexed-child']) {
      const removed = await store.readWithFallback('chat', child, async () => assert.fail(`${child} must stay pruned`))
      assert.equal(removed.detail, undefined, child)
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM turn_subagent_threads').get()?.n, 0, 'pruned turns leave no index rows')
  })
})
