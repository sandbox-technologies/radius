import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'
import { ChatBlobStore } from '../../src/main/lib/chat/chat-blob-store.ts'
import { SubagentStore } from '../../src/main/lib/chat/subagent-store.ts'
import { CodexCommandOutputStore } from '../../src/main/lib/codex/command-output-store.ts'

for (const scenario of ['failed COMMIT', 'successful COMMIT', 'cleanup failure', 'acknowledgement failure']) {
  test('retry sidecars after ' + scenario, async t => {
    const rollback = scenario === 'failed COMMIT'
    const root = mkdtempSync(join(tmpdir(), 'retry-sidecars-'))
    const dbPath = join(root, 'chat.sqlite')
    const blobDir = join(root, 'blobs')
    const childDir = join(root, 'codex-subagents')
    const db = openAgentChatDatabase({ dbPath })
    let closed = false
    t.after(() => {
      if (!closed) db.close?.()
      rmSync(root, { recursive: true, force: true })
    })
    const journal = openChatTurnJournal({ db, blobDir })
    const writer = new SubagentStore(childDir)
    const blobs = new ChatBlobStore(blobDir)
    const commands = new CodexCommandOutputStore(join(root, 'codex-command-output'))
    const child = { threadId: 'child', agentPath: '/root/child', name: 'Child', status: 'completed' as const,
      updatedAt: 1000, runs: [{ key: 'x', runId: 'x', turnIndex: 0, items: [] }] }
    const record = { conversationId: 'chat', status: 'completed' as const, model: 'local', createdAt: 1 }
    journal.createTurn({ ...record, id: 'original', requestId: 'parent', activeTurnIndex: 1 })
    writer.write('chat', 'parent', child, true)
    writer.write('chat', 'keep', { ...child, threadId: 'unrelated' }, true)
    const blob = blobs.store({ turnId: 'original', seq: 1, index: 0, mimeType: 'image/png', base64: 'YWJj' })
    assert.ok(blob)
    const event = { protocol: 'radius.agent.event' as const, version: 1 as const, conversationId: 'chat',
      turnId: 'original', source: 'codex-bridge' as const, runId: 'x', createdAt: 1, kind: 'tool.completed' as const }
    const output = 'abc'.repeat(30000)
    journal.appendEvents([
      { ...event, seq: 1, eventId: 'one', payload: { toolName: 'CodexSubagentActivity', args: { agentThreadId: 'child' } } },
      { ...event, seq: 2, eventId: 'two', payload: { toolName: 'CodexCommandExec', result: { success: { stdout: output } } },
        raw: { params: { threadId: 'thread', item: { id: 'item' } } } },
    ])
    journal.flushAll()
    assert.equal(writer.read('chat', 'child').detail?.threadId, 'child')
    assert.equal(commands.find('chat', 'thread', 'item')?.bytes, output.length)
    const replace = () => journal.createTurn({ ...record, id: 'next', requestId: 'again', activeTurnIndex: 1, replaceFromTurnIndex: 1 })
    if (rollback) {
      db.exec(`CREATE TABLE allowed (id INTEGER PRIMARY KEY);
        CREATE TABLE guard (id INTEGER REFERENCES allowed(id) DEFERRABLE INITIALLY DEFERRED);
        CREATE TRIGGER reject_commit AFTER INSERT ON turns BEGIN INSERT INTO guard VALUES (42); END;`)
      assert.throws(replace, /FOREIGN KEY constraint failed/)
    } else if (scenario === 'cleanup failure') {
      const fault = t.mock.method(SubagentStore.prototype, 'deleteRun', () => { throw new Error('cleanup unavailable') })
      replace()
      fault.mock.restore()
      assert.equal(writer.read('chat', 'child').detail?.threadId, 'child')
      assert.equal(blobs.read(blob)?.base64, 'YWJj')
      assert.equal(commands.find('chat', 'thread', 'item')?.bytes, output.length)
    } else {
      if (scenario === 'acknowledgement failure') {
        db.exec(`CREATE TEMP TRIGGER reject_ack BEFORE DELETE ON chat_retry_cleanup
          BEGIN SELECT RAISE(ABORT, 'acknowledgement unavailable'); END;`)
      }
      replace()
    }
    const pending = (connection: typeof db) => connection.prepare('SELECT cleanup_id FROM chat_retry_cleanup').all().length
    const expected = scenario.endsWith('failure') ? 1 : 0
    assert.equal(pending(db), expected)
    db.close?.()
    closed = true
    const reader = openAgentChatDatabase({ dbPath })
    try {
      openChatTurnJournal({ db: reader, blobDir: join(root, 'other', 'blobs') })
      assert.equal(pending(reader), expected)
      const fresh = openChatTurnJournal({ db: reader, blobDir })
      assert.equal(pending(reader), 0)
      const children = new SubagentStore(childDir)
      assert.equal(fresh.getEventsAfter('original', 0).length, rollback ? 2 : 0)
      assert.equal(fresh.getTurnConversationId('next'), rollback ? null : 'chat')
      assert.equal(blobs.read(blob)?.base64, rollback ? 'YWJj' : undefined)
      const archive = commands.find('chat', 'thread', 'item')
      if (rollback) assert.equal(readFileSync(archive!.path, 'utf8'), output)
      else assert.equal(archive, null)
      assert.equal(children.read('chat', 'unrelated').detail?.threadId, 'unrelated')
      assert.equal(children.read('chat', 'child').detail?.threadId, rollback ? 'child' : undefined)
      if (rollback) writer.write('chat', 'parent', child, true)
      else {
        assert.throws(() => writer.write('chat', 'parent', child, true), /removed/)
        await children.readWithFallback('chat', 'child', async () => assert.fail('removed child must stay removed'))
      }
    } finally {
      reader.close?.()
    }
  })
}
