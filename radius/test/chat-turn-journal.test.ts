import { decodeConversation } from '../src/shared/chat/conversation.ts'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { childTurnDiffDataSource } from '../src/main/lib/chat/subagent-turn-diff.ts'
import { ClaudeCodeSessionStore } from '../src/main/lib/claude-code/session-map.ts'
import { remoteProjectPath } from '../src/main/lib/remote-macs/remote-project.ts'
import { readInspectorChanges } from '../src/main/lib/chat/inspector-changes.ts'
import { projectSubagentTurns } from '../src/main/lib/codex/subagent-tracker.ts'
import { ConversationService } from '../src/main/radiusd/conversation-service.ts'
import { observeConversationCommits } from '../src/main/lib/chat/conversation-changes.ts'
import { CodexSubagentStore } from '../src/main/lib/codex/subagent-store.ts'

import type { CanonicalRadiusAgentEvent, RadiusAgentEventKind } from '@inspector/chat-core'
import {
  openChatTurnJournal,
  type ChatTurnJournal,
} from '../src/main/lib/chat/chat-turn-journal.ts'
import {
  openAgentChatDatabase,
  type AgentChatDatabase,
} from '../src/main/lib/chat/chat-sqlite.ts'
function event(seq: number, kind: RadiusAgentEventKind, payload: Record<string, unknown> = {}): CanonicalRadiusAgentEvent {
  return {
    protocol: 'radius.agent.event' as const,
    version: 1 as const,
    eventId: `turn-1:${seq}`,
    conversationId: 'conversation-1',
    turnId: 'turn-1',
    seq,
    createdAt: seq,
    kind,
    source: 'pi' as const,
    runId: 'run-1',
    payload,
  }
}

async function withJournal(
  run: (journal: ChatTurnJournal, db: AgentChatDatabase, dir: string) => void | Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'radius-chat-journal-'))
  try {
    const db = openAgentChatDatabase({ dbPath: join(dir, 'agent-chat.sqlite') })
    await run(openChatTurnJournal({ db, blobDir: join(dir, 'chat-blobs') }), db, dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('journal hints signal durable single-turn appends but never terminal or mixed commits', async () => {
  await withJournal(async (journal, db) => {
    for (const id of ['prior', 'turn-1']) {
      journal.createTurn({ id, conversationId: 'conversation-1', requestId: id,
        status: 'running', model: 'test', activeTurnIndex: id === 'prior' ? 0 : 1, createdAt: 1 })
    }
    const seen: (string | undefined)[] = []
    const off = observeConversationCommits('conversation-1', ({ appendedTurn }) => { seen.push(appendedTurn) })
    try {
      journal.appendEvents([event(1, 'turn.started'), event(2, 'message.delta', { itemId: 'a', text: 'A' })])
      journal.flushAll()
      await Promise.resolve()
      assert.deepEqual(seen, ['turn-1'])
      assert.equal(db.prepare("SELECT seq FROM events WHERE turn_id = 'turn-1'").all().length, 2)
      journal.appendEvents([{ ...event(1, 'turn.started'), turnId: 'prior', eventId: 'prior:1' },
        event(3, 'message.delta', { itemId: 'a', text: 'B' })])
      journal.flushAll()
      await Promise.resolve()
      journal.appendEvents([event(4, 'turn.completed')])
      journal.completeTurn('turn-1', 'completed')
      await Promise.resolve()
      assert.deepEqual(seen, ['turn-1', undefined, undefined])
    } finally {
      off()
    }
  })
})

test('replacing a parent turn removes its captured subagent history', async () => {
  await withJournal((journal, _db, dir) => {
    const store = new CodexSubagentStore(join(dir, 'codex-subagents'))
    journal.createTurn({ id: 'parent-turn', conversationId: 'chat', requestId: 'parent-request',
      status: 'completed', model: 'codex-bridge/gpt-6-astra', activeTurnIndex: 0, createdAt: 1 })
    store.write('chat', 'parent-request', { threadId: 'child', name: 'Child', agentPath: '/root/child',
      status: 'completed', updatedAt: 1, runs: [] })
    journal.createTurn({ id: 'replacement', conversationId: 'chat', requestId: 'replacement-request',
      status: 'running', model: 'codex-bridge/gpt-6-astra', activeTurnIndex: 0, replaceFromTurnIndex: 0, createdAt: 2 })
    assert.deepEqual(store.read('chat').agents, [])
    assert.equal(store.read('chat', 'child').detail, undefined)
    store.write('chat', 'parent-request', { threadId: 'late-child', name: 'Late child', agentPath: '/root/late',
      status: 'completed', updatedAt: 3, runs: [] })
    assert.deepEqual(store.read('chat').agents, [], 'a worker finishing after journal pruning cannot recreate the capture')
  })
})

test('replacement uses journal receipts to block uncaptured removed children without blocking earlier history', async () => {
  await withJournal(async (journal, _db, dir) => {
    const store = new CodexSubagentStore(join(dir, 'codex-subagents'))
    journal.createTurn({ id: 'earlier', conversationId: 'chat', requestId: 'earlier-request',
      status: 'completed', model: 'codex-bridge/gpt-6-astra', activeTurnIndex: 0, createdAt: 1 })
    journal.createTurn({ id: 'later', conversationId: 'chat', requestId: 'later-request',
      status: 'completed', model: 'codex-bridge/gpt-6-astra', activeTurnIndex: 1, createdAt: 2 })
    journal.appendEvents([{ ...event(1, 'tool.completed', { toolName: 'CodexSubagentActivity', args: { agentThreadId: 'removed-child' } }),
      conversationId: 'chat', turnId: 'later', runId: 'later-request', source: 'codex-bridge' }])
    journal.createTurn({ id: 'replacement', conversationId: 'chat', requestId: 'replacement-request',
      status: 'running', model: 'codex-bridge/gpt-6-astra', activeTurnIndex: 1, replaceFromTurnIndex: 1, createdAt: 3 })
    const removed = await store.readWithFallback('chat', 'removed-child', async () => { assert.fail('Pruned native child must not be read') })
    assert.equal(removed.detail, undefined)
    const earlier = await store.readWithFallback('chat', 'earlier-child', async () => ({
      threadId: 'earlier-child', name: 'Earlier child', agentPath: '/root/earlier', status: 'completed', updatedAt: 1, runs: [],
    }))
    assert.equal(earlier.detail?.name, 'Earlier child')
  })
})

test('chat turn journal appends, dedupes, and replays after seq', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    const first = event(1, 'turn.started')
    const second = event(2, 'message.delta', { text: 'hi' })

    journal.appendEvents([first, second, second])
    assert.deepEqual(journal.getEventsAfter('turn-1', 0).map((event) => event.seq), [1, 2])
    assert.deepEqual(journal.getEventsAfter('turn-1', 1).map((event) => event.seq), [2])
  })
})

test('full replay streams a single read snapshot and supports all-only stores', async () => {
  await withJournal((writer, _db, dir) => {
    writer.createTurn({ id: 'turn-1', conversationId: 'conversation-1', requestId: 'request-1',
      status: 'running', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    writer.appendEvents([event(1, 'turn.started'), event(2, 'message.delta', { text: 'first' })])
    writer.flushAll()
    let appended = false
    for (const streaming of [true, false]) {
      const reader = openAgentChatDatabase({ dbPath: join(dir, 'agent-chat.sqlite') })
      const prepare = reader.prepare.bind(reader)
      let reads = 0
      reader.prepare = (sql, options) => {
        const statement = prepare(sql, streaming ? options : undefined)
        if (!/SELECT payload_json FROM events\s+WHERE turn_id = \? AND seq > \?\s+ORDER BY seq ASC\s*$/i.test(sql)) return statement
        const all = statement.all.bind(statement)
        statement.all = (...args) => {
          assert.equal(streaming, false, 'should not buffer the entire serialized turn')
          reads++
          return all(...args)
        }
        if (streaming) {
          const iterate = statement.iterate!.bind(statement)
          statement.iterate = function* (...args) {
            reads++
            for (const row of iterate(...args)) {
              assert.ok(Array.isArray(row))
              yield row
              if (!appended) {
                appended = true
                writer.appendEvents([event(3, 'message.delta', { text: 'concurrent' })])
                writer.flushAll()
              }
            }
          }
        } else statement.iterate = undefined
        return statement
      }
      const journal = openChatTurnJournal({ db: reader, blobDir: join(dir, 'chat-blobs') })
      assert.deepEqual(journal.getEventsAfter('turn-1', 0).map(e => e.seq), streaming ? [1, 2] : [1, 2, 3])
      assert.equal(reads, 1)
      assert.ok(appended)
      assert.deepEqual(journal.getEventsAfter('turn-1', 2).map(e => e.seq), [3])
    }
  })
})

test('full replay releases a failed read and merges sparse persisted and pending events after repair', async () => {
  await withJournal((journal, db) => {
    journal.createTurn({ id: 'turn-1', conversationId: 'conversation-1', requestId: 'request-1',
      status: 'running', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    const first = event(1, 'turn.started')
    const middle = event(5, 'message.delta', { text: 'こんにちは 🌿' })
    const last = event(12, 'message.delta', { text: 'end' })
    journal.appendEvents([first, middle, last])
    journal.flushAll()
    const update = db.prepare("UPDATE events SET payload_json = ? WHERE turn_id = 'turn-1' AND seq = 5")
    update.run('{')
    assert.throws(() => journal.getEventsAfter('turn-1', 0), SyntaxError)
    db.exec('PRAGMA wal_checkpoint(PASSIVE)')
    update.run(JSON.stringify(middle))
    const pending = event(9, 'message.delta', { text: 'later write' })
    journal.appendEvents([pending, last])
    assert.deepEqual(journal.getEventsAfter('turn-1', 1), [middle, pending, last])
    journal.flushAll()
    assert.deepEqual(journal.getEventsAfter('turn-1', 0), [first, middle, pending, last])
  })
})

test('a post-turn question resolution updates a settled conversation and survives replay', async () => {
  await withJournal((journal, db) => {
    const service = new ConversationService(db)
    const sub = { conversationId: 'conversation-1', limit: 8, revisions: new Map<string, string>() }
    const read = () => decodeConversation(service.read(sub, new Set())!).changed[0].runs
    journal.createTurn({
      id: 'turn-1', conversationId: 'conversation-1', requestId: 'request-1',
      status: 'running', model: 'codex-bridge/gpt-6-astra', activeTurnIndex: 0, createdAt: 1,
    })
    journal.appendEvents([
      event(1, 'turn.started'),
      event(2, 'message.completed', {
        itemId: 'question-1', text: 'Which format?',
        asyncQuestions: [{ question: 'Which format?', header: 'Format', answerKey: '0', options: [{ label: 'Markdown' }] }],
      }),
      event(3, 'turn.completed'),
    ])
    journal.completeTurn('turn-1', 'completed')
    assert.ok(read().length)
    journal.appendEvents([event(4, 'question.resolved', { itemId: 'question-1', resolution: 'dismissed' })])
    journal.flushTurn('turn-1')
    const question = read().flatMap((run) => run.items).find((item) => item.kind === 'assistant')
    assert.ok(question?.kind === 'assistant')
    assert.equal(question.asyncQuestions?.[0].question, 'Which format?')
    assert.equal(question.questionResolution, 'dismissed')
    journal.appendEvents([event(5, 'question.resolved', { itemId: 'question-1', resolution: 'answered' })])
    journal.flushTurn('turn-1')
    const answered = read().flatMap((run) => run.items).find((item) => item.kind === 'assistant')
    assert.equal(answered?.questionResolution, 'answered', 'an answer from the transcript replaces the earlier dismissal')
  })
})

test('chat turn journal exposes terminal end payloads', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    assert.equal(journal.getEndPayload('turn-1'), undefined)
    journal.completeTurn('turn-1', 'failed', 'boom')
    assert.deepEqual(journal.getEndPayload('turn-1'), {
      ok: false,
      reason: 'error',
      message: 'boom',
    })
  })
})

test('chat turn journal includes cancelled turn duration in terminal end payloads', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1_000,
    })

    journal.completeTurn('turn-1', 'cancelled', undefined, 273_000)

    assert.deepEqual(journal.getEndPayload('turn-1'), {
      ok: false,
      reason: 'aborted',
      message: undefined,
      durationMs: 272_000,
    })
  })
})

test('chat turn journal hydrates conversation turns with canonical events', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })
    journal.createTurn({
      id: 'turn-2',
      conversationId: 'conversation-1',
      requestId: 'request-2',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 1,
      createdAt: 2,
    })

    journal.appendEvents([
      event(1, 'turn.started'),
      {
        ...event(1, 'turn.started'),
        eventId: 'turn-2:1',
        turnId: 'turn-2',
        runId: 'run-2',
        createdAt: 2,
      },
    ])
    journal.completeTurn('turn-2', 'completed')

    const turns = journal.listConversationTurns('conversation-1').map(row => journal.getTurnForRequest(row.conversationId, row.requestId)!)
    assert.deepEqual(turns.map((turn) => turn.id), ['turn-1', 'turn-2'])
    assert.deepEqual(turns.map((turn) => turn.events.map((turnEvent) => turnEvent.turnId)), [
      ['turn-1'],
      ['turn-2'],
    ])
    assert.deepEqual(turns[1].end, {
      ok: true,
      reason: 'completed',
      message: undefined,
    })
  })
})

test('chat turn journal persists bounded events without raw Pi payload duplication', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    const fullContent = 'x'.repeat(240_000)
    const diff = [
      'diff --git a/Presentation.tsx b/Presentation.tsx',
      '--- a/Presentation.tsx',
      '+++ b/Presentation.tsx',
      '@@ -1,1 +1,1 @@',
      '-old',
      '+new',
    ].join('\n')
    const toolEvent: CanonicalRadiusAgentEvent = {
      ...event(1, 'tool.completed', {
        toolName: 'edit',
        result: {
          success: {
            path: 'Presentation.tsx',
            linesAdded: 1,
            linesRemoved: 1,
            details: {
              diff,
              beforeFullFileContent: fullContent,
              afterFullFileContent: fullContent,
            },
          },
        },
      }),
      parentId: 'tool-1',
      raw: {
        type: 'tool_execution_end',
        result: {
          success: {
            details: {
              diff,
              beforeFullFileContent: fullContent,
              afterFullFileContent: fullContent,
            },
          },
        },
      },
    }

    journal.appendEvents([toolEvent])
    journal.flushAll()

    const [persisted] = journal.getEventsAfter('turn-1', 0)
    assert.equal('raw' in persisted, false)
    const result = persisted.payload.result as { success: { details: Record<string, unknown> } }
    assert.equal(result.success.details.diff, diff)
    assert.deepEqual(result.success.details.beforeFullFileContent, {
      omitted: true,
      reason: 'full file content omitted from chat journal because a diff is available',
      originalLength: fullContent.length,
    })
    assert.deepEqual(result.success.details.afterFullFileContent, {
      omitted: true,
      reason: 'full file content omitted from chat journal because a diff is available',
      originalLength: fullContent.length,
    })
  })
})

test('chat turn journal indexes turn file changes from canonical patch events', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    const patch = [
      'diff --git a/src/app.ts b/src/app.ts',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n')

    journal.appendEvents([
      event(1, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'tool-1',
        file: {
          path: 'src/app.ts',
          kind: 'modified',
          additions: 1,
          deletions: 1,
          patch,
          diff: patch,
          diffString: patch,
          displayDiff: '-1 old\n+1 new',
          firstChangedLine: 1,
        },
      }),
    ])

    journal.flushTurn('turn-1')
    const stored = journal.getEventsAfter('turn-1', 0)[0].payload.file as Record<string, unknown>
    assert.deepEqual(stored, { path: 'src/app.ts', kind: 'modify', linesAdded: 1, linesRemoved: 1, patch })
    // The separate worktree index still exposes its original navigation metadata.
    assert.deepEqual(journal.getFileChangesForTurn('turn-1', '/tmp/other'), [])
    assert.deepEqual(journal.getFileChangesForTurn('turn-1', '/tmp/work'), [
      {
        turnId: 'turn-1',
        seq: 1,
        eventId: 'turn-1:1',
        runId: 'run-1',
        projectPath: '/tmp/work',
        toolId: 'tool-1',
        path: 'src/app.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch,
        displayDiff: '-1 old\n+1 new',
        firstChangedLine: 1,
        snapshotScope: 'item',
        isBinary: false,
        createdAt: 1,
      },
    ])
  })
})

test('chat turn journal replaces cumulative turn snapshots and preserves the latest snapshot after reload', async () => {
  await withJournal((journal, db) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    const firstPatch = [
      'diff --git a/src/app.ts b/src/app.ts',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1 +1,2 @@',
      ' old',
      '+first',
    ].join('\n')
    const finalPatch = [
      'diff --git a/src/app.ts b/src/app.ts',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1 +1,3 @@',
      ' old',
      '+first',
      '+second',
    ].join('\n')

    journal.appendEvents([
      event(1, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'exec-1',
        snapshotScope: 'turn',
        snapshotPaths: ['src/app.ts'],
        file: {
          path: 'src/app.ts',
          kind: 'modify',
          linesAdded: 1,
          linesRemoved: 0,
          patch: firstPatch,
        },
      }),
      event(2, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'exec-2',
        snapshotScope: 'turn',
        snapshotPaths: ['src/app.ts'],
        file: {
          path: 'src/app.ts',
          kind: 'modify',
          linesAdded: 2,
          linesRemoved: 0,
          patch: finalPatch,
        },
      }),
    ])
    journal.completeTurn('turn-1', 'completed')

    const reloaded = openChatTurnJournal({ db })
    assert.deepEqual(reloaded.getFileChangesForTurn('turn-1', '/tmp/work').map((change) => ({
      seq: change.seq,
      toolId: change.toolId,
      path: change.path,
      additions: change.additions,
      deletions: change.deletions,
      patch: change.patch,
      snapshotScope: change.snapshotScope,
    })), [{
      seq: 2,
      toolId: 'exec-2',
      path: 'src/app.ts',
      additions: 2,
      deletions: 0,
      patch: finalPatch,
      snapshotScope: 'turn',
    }])
  })
})

test('chat turn journal removes paths omitted from a newer cumulative turn snapshot', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    const snapshotPaths = ['src/app.ts', 'src/reverted.ts']
    journal.appendEvents([
      event(1, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'exec-1',
        snapshotScope: 'turn',
        snapshotPaths,
        file: { path: 'src/app.ts', kind: 'modify', linesAdded: 1, linesRemoved: 0, patch: 'patch-a-1' },
      }),
      event(2, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'exec-1',
        snapshotScope: 'turn',
        snapshotPaths,
        file: { path: 'src/reverted.ts', kind: 'modify', linesAdded: 1, linesRemoved: 0, patch: 'patch-b-1' },
      }),
      event(3, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'exec-2',
        snapshotScope: 'turn',
        snapshotPaths: ['src/app.ts'],
        file: { path: 'src/app.ts', kind: 'modify', linesAdded: 2, linesRemoved: 0, patch: 'patch-a-2' },
      }),
    ])

    assert.deepEqual(journal.getFileChangesForTurn('turn-1', '/tmp/work').map((change) => ({
      path: change.path,
      additions: change.additions,
      snapshotScope: change.snapshotScope,
    })), [{ path: 'src/app.ts', additions: 2, snapshotScope: 'turn' }])

    journal.appendEvents([
      event(4, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'exec-3',
        snapshotScope: 'turn',
        snapshotPaths: [],
        snapshotComplete: true,
        snapshotCleared: true,
      }),
    ])
    assert.deepEqual(journal.getFileChangesForTurn('turn-1', '/tmp/work'), [])
  })
})

test('chat turn journal complete final snapshot replaces item records and can represent a reverted turn', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai/gpt-5.6-sol',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    journal.appendEvents([
      event(1, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'write-1',
        snapshotScope: 'item',
        snapshotPaths: ['src/transient.ts'],
        file: {
          path: 'src/transient.ts',
          kind: 'modify',
          linesAdded: 1,
          linesRemoved: 0,
          patch: 'transient-patch',
        },
      }),
      event(2, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'turn-worktree:turn-1',
        snapshotScope: 'turn',
        snapshotPaths: ['src/final.ts'],
        snapshotComplete: true,
        file: {
          path: 'src/final.ts',
          kind: 'modify',
          linesAdded: 2,
          linesRemoved: 1,
          patch: 'final-patch',
        },
      }),
    ])

    assert.deepEqual(journal.getFileChangesForTurn('turn-1', '/tmp/work').map((change) => ({
      path: change.path,
      snapshotScope: change.snapshotScope,
    })), [{ path: 'src/final.ts', snapshotScope: 'turn' }])

    journal.appendEvents([
      event(3, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'turn-worktree:turn-1',
        snapshotScope: 'turn',
        snapshotPaths: [],
        snapshotComplete: true,
        snapshotCleared: true,
      }),
    ])
    assert.deepEqual(journal.getFileChangesForTurn('turn-1', '/tmp/work'), [])
  })
})

test('chat turn journal normalizes absolute canonical paths and patch headers to the project', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    journal.appendEvents([
      event(1, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'tool-1',
        file: {
          path: '/tmp/work/test.md',
          kind: 'delete',
          linesAdded: 0,
          linesRemoved: 1,
          patch: [
            'diff --git a/tmp/work/test.md b/tmp/work/test.md',
            'deleted file mode 100644',
            '--- a/tmp/work/test.md',
            '+++ /dev/null',
            '@@ -1 +0,0 @@',
            '-# Test',
          ].join('\n'),
        },
      }),
    ])

    const [change] = journal.getFileChangesForTurn('turn-1', '/tmp/work')
    assert.ok(change)
    assert.equal(change.path, 'test.md')
    assert.equal(change.status, 'deleted')
    assert.match(String(change.patch), /^diff --git a\/test\.md b\/test\.md/m)
    assert.match(String(change.patch), /^--- a\/test\.md$/m)
    assert.doesNotMatch(String(change.patch), /tmp\/work\/test\.md/)
  })
})

test('chat turn journal rejects absolute canonical paths outside the declared project', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    journal.appendEvents([
      event(1, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'tool-1',
        file: {
          path: '/Users/test/.agents/skills/ATTEMPTS.md',
          kind: 'modify',
          linesAdded: 3,
          linesRemoved: 1,
          patch: '@@ -1 +1,3 @@',
        },
      }),
      event(2, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'tool-1',
        file: {
          path: '/tmp/work/src/inside.ts',
          kind: 'modify',
          linesAdded: 2,
          linesRemoved: 0,
          patch: '@@ -0,0 +1,2 @@',
        },
      }),
    ])

    assert.deepEqual(journal.getFileChangesForTurn('turn-1', '/tmp/work').map((change) => change.path), [
      'src/inside.ts',
    ])
  })
})

test('chat turn journal rejects completed-tool file patches outside the declared project', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    journal.appendEvents([
      event(1, 'tool.completed', {
        projectPath: '/tmp/work',
        toolId: 'tool-1',
        toolName: 'CodexApplyPatch',
        label: 'Applying patch',
        args: {},
        result: {
          success: {
            path: '2 files',
            files: [
              {
                path: '/Users/test/.agents/skills/ATTEMPTS.md',
                kind: 'modify',
                patch: '@@ -1 +1,3 @@\n-old\n+new\n+lines',
                linesAdded: 2,
                linesRemoved: 1,
              },
              {
                path: '/tmp/work/src/inside.ts',
                kind: 'modify',
                patch: '@@ -1 +1 @@\n-old\n+new',
                linesAdded: 1,
                linesRemoved: 1,
              },
            ],
          },
        },
        tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
      }),
    ])

    assert.deepEqual(journal.getFileChangesForTurn('turn-1', '/tmp/work').map((change) => ({
      path: change.path,
      additions: change.additions,
      deletions: change.deletions,
    })), [{ path: 'src/inside.ts', additions: 1, deletions: 1 }])
  })
})

test('chat turn journal backfills full-content new-file events without a patch', async () => {
  await withJournal((journal, db) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    journal.appendEvents([
      event(1, 'tool.completed', {
        toolId: 'tool-1',
        toolName: 'CodexApplyPatch',
        label: 'Applying patch',
        args: { path: '/tmp/work/test.md' },
        result: {
          success: {
            path: '/tmp/work/test.md',
            kind: 'modify',
            afterFullFileContent: '# Test Markdown File\n\nCreated by Codex.\n',
            linesAdded: 3,
            linesRemoved: 0,
            newFile: true,
          },
        },
        tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
      }),
      event(2, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'tool-1',
        file: {
          path: '/tmp/work/test.md',
          kind: 'modify',
          afterFullFileContent: '# Test Markdown File\n\nCreated by Codex.\n',
          linesAdded: 3,
          linesRemoved: 0,
          newFile: true,
        },
      }),
    ])

    db.prepare('UPDATE turns SET file_index_current = 0 WHERE id = ?').run('turn-1')
    db.prepare(`
      INSERT INTO turn_file_changes (
        turn_id, seq, event_id, run_id, project_path, tool_id, path, status,
        additions, deletions, patch, display_diff, first_changed_line, is_binary, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'turn-1',
      2,
      'turn-1:2',
      'run-1',
      '/tmp/work',
      'tool-1',
      'tmp/work/test.md',
      'modified',
      3,
      0,
      null,
      null,
      null,
      0,
      2,
    )

    const changes = journal.getFileChangesForTurn('turn-1', '/tmp/work')
    assert.equal(changes.length, 1)
    const [change] = changes
    assert.ok(change)
    assert.equal(change.path, 'test.md')
    assert.equal(change.status, 'added')
    assert.equal(change.additions, 3)
    assert.equal(change.deletions, 0)
    assert.match(String(change.patch), /new file mode 100644/)
    assert.match(String(change.patch), /diff --git a\/test\.md b\/test\.md/)
    assert.match(String(change.patch), /\+# Test Markdown File/)
  })
})

test('chat turn journal indexes completed write tool patches for Last-turn diffs', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    const patch = [
      'diff --git a/src/write.ts b/src/write.ts',
      '--- a/src/write.ts',
      '+++ b/src/write.ts',
      '@@ -1,1 +1,1 @@',
      '-old',
      '+new',
    ].join('\n')

    journal.appendEvents([
      event(1, 'tool.completed', {
        projectPath: '/tmp/work',
        toolId: 'write-1',
        toolName: 'write',
        label: 'write',
        args: { path: 'src/write.ts' },
        result: {
          success: {
            path: 'src/write.ts',
            content: [{ type: 'text', text: 'Successfully wrote 4 bytes to src/write.ts' }],
            details: {
              path: 'src/write.ts',
              kind: 'modify',
              patch,
              diff: patch,
              linesAdded: 1,
              linesRemoved: 1,
              firstChangedLine: 1,
            },
          },
        },
        tool: { kind: 'write', protocol: 'native', isExploreLike: false },
      }),
    ])

    assert.deepEqual(journal.getFileChangesForTurn('turn-1', '/tmp/work'), [
      {
        turnId: 'turn-1',
        seq: 1,
        eventId: 'turn-1:1',
        runId: 'run-1',
        projectPath: '/tmp/work',
        toolId: 'write-1',
        path: 'src/write.ts',
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch,
        displayDiff: null,
        firstChangedLine: 1,
        isBinary: false,
        createdAt: 1,
      },
    ])
  })
})

test('chat turn journal backfills turn file changes from persisted completed edit tools', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    const patch = [
      '--- src/renderer/features/agents/components/agent-send-button.tsx',
      '+++ src/renderer/features/agents/components/agent-send-button.tsx',
      '@@ -219,2 +219,2 @@',
      '-old',
      '+new',
    ].join('\n')

    journal.appendEvents([
      event(1, 'tool.completed', {
        toolId: 'tool-1',
        toolName: 'edit',
        label: 'edit',
        result: {
          success: {
            content: [{
              type: 'text',
              text: 'Successfully replaced 1 block(s) in src/renderer/features/agents/components/agent-send-button.tsx.',
            }],
            details: {
              diff: '-219 old\n+219 new',
              patch,
              firstChangedLine: 219,
            },
          },
        },
        tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
        kind: 'edit',
        protocol: 'native',
      }),
    ])

    assert.deepEqual(journal.getFileChangesForTurn('turn-1', '/tmp/work'), [
      {
        turnId: 'turn-1',
        seq: 1,
        eventId: 'turn-1:1',
        runId: 'run-1',
        projectPath: null,
        toolId: 'tool-1',
        path: 'src/renderer/features/agents/components/agent-send-button.tsx',
        status: 'modified',
        additions: 1,
        deletions: 1,
        patch,
        displayDiff: '-219 old\n+219 new',
        firstChangedLine: 219,
        isBinary: false,
        createdAt: 1,
      },
    ])
  })
})

test('chat turn journal synthesizes a patch for Claude-style edits carrying only before/after snippets', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'claude-code/claude-fable-5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    journal.appendEvents([
      event(1, 'tool.completed', {
        projectPath: '/tmp/work',
        toolId: 'edit-1',
        toolName: 'Edit',
        label: 'Edited file',
        kind: 'edit',
        args: { file_path: '/tmp/work/src/app.ts', old_string: 'old line', new_string: 'new line' },
        result: {
          success: {
            path: '/tmp/work/src/app.ts',
            beforeFullFileContent: 'old line',
            afterFullFileContent: 'new line',
            linesAdded: 1,
            linesRemoved: 1,
            firstChangedLine: 42,
          },
        },
        tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
      }),
    ])

    const [record] = journal.getFileChangesForTurn('turn-1', '/tmp/work')
    assert.ok(record)
    assert.equal(record.path, 'src/app.ts')
    assert.equal(record.status, 'modified')
    assert.equal(record.firstChangedLine, 42)
    assert.equal(record.patch, [
      'diff --git a/src/app.ts b/src/app.ts',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -42,1 +42,1 @@',
      '-old line',
      '+new line',
      '',
    ].join('\n'))
  })
})

test('chat turn journal synthesizes a patch for content-only file.patch.updated payloads', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    journal.appendEvents([
      event(1, 'file.patch.updated', {
        projectPath: '/tmp/work',
        toolId: 'apply-1',
        file: {
          path: 'src/new.ts',
          kind: 'add',
          afterFullFileContent: 'line one\nline two\n',
          linesAdded: 2,
          linesRemoved: 0,
          newFile: true,
        },
      }),
    ])

    const [record] = journal.getFileChangesForTurn('turn-1', '/tmp/work')
    assert.ok(record)
    assert.equal(record.path, 'src/new.ts')
    assert.equal(record.status, 'added')
    assert.equal(record.additions, 2)
    assert.equal(record.patch, [
      'diff --git a/src/new.ts b/src/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/new.ts',
      '@@ -0,0 +1,2 @@',
      '+line one',
      '+line two',
      '',
    ].join('\n'))
  })
})

test('journal binds the checked serialization once and preserves fallback notice metadata', async t => {
  await withJournal((journal, db) => {
    const delta = event(1, 'message.delta', { text: 'hello 👋', raw: 'not persisted' })
    const large = event(2, 'tool.output.delta', { parts: Array(6).fill('x'.repeat(180_000)) })
    const stringify = t.mock.method(JSON, 'stringify')
    try {
      journal.appendEvents([delta, large])
      journal.flushAll()
    } finally {
      stringify.mock.restore()
    }
    const rows = db.prepare('SELECT seq, kind, payload_json FROM events WHERE turn_id = ? ORDER BY seq')
      .all(delta.turnId) as Array<{ seq: number; kind: string; payload_json: string }>
    assert.equal(rows.length, 2)
    assert.deepEqual(JSON.parse(rows[0].payload_json), event(1, 'message.delta', { text: 'hello 👋' }))
    assert.equal(rows[1].kind, 'system.notice')
    const fallback = JSON.parse(rows[1].payload_json)
    assert.equal(fallback.seq, rows[1].seq)
    assert.equal(fallback.kind, rows[1].kind)
    assert.equal(fallback.payload.originalKind, large.kind)
    assert.equal(fallback.payload.reason, 'serialized event length exceeded 1000000 chars')
    assert.equal(stringify.mock.calls.filter(call => call.result === rows[0].payload_json).length, 1)
  })
})

test('chat turn journal serializes circular and non-json payload values before sqlite binding', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    const circular: Record<string, unknown> = { label: 'cycle' }
    circular.self = circular
    circular.details = circular
    journal.appendEvents([
      event(1, 'tool.completed', {
        circular,
        bigint: 42n,
        fn: () => 'skip',
        symbol: Symbol('skip'),
      }),
    ])
    journal.flushAll()

    const [persisted] = journal.getEventsAfter('turn-1', 0)
    assert.deepEqual(persisted.payload.circular, {
      label: 'cycle',
      self: '[Circular]',
      details: '[Circular]',
    })
    assert.equal(persisted.payload.bigint, '42')
    assert.equal('fn' in persisted.payload, false)
    assert.equal('symbol' in persisted.payload, false)
  })
})

test('chat turn journal coerces malformed event metadata before sqlite binding', async () => {
  await withJournal((journal) => {
    const malformed = {
      ...event(1, 'message.delta', { text: 'hi' }),
      turnId: undefined,
      seq: Number.NaN,
      eventId: Symbol('event'),
      kind: undefined,
      createdAt: Number.POSITIVE_INFINITY,
    } as unknown as CanonicalRadiusAgentEvent

    journal.appendEvents([malformed])
    assert.doesNotThrow(() => journal.flushAll())

    const [persisted] = journal.getEventsAfter('unknown-turn', -1)
    assert.equal(persisted.turnId, 'unknown-turn')
    assert.equal(persisted.seq, 0)
    assert.equal(persisted.eventId, 'unknown-turn:0')
    assert.equal(persisted.kind, 'system.notice')
    assert.equal(Number.isFinite(persisted.createdAt), true)
    assert.deepEqual(persisted.payload, { text: 'hi' })
  })
})

test('chat turn journal files large images to blobs and hydrates refs', async () => {
  await withJournal((journal) => {
    journal.createTurn({
      id: 'turn-1',
      conversationId: 'conversation-1',
      requestId: 'request-1',
      status: 'running',
      model: 'openai-codex/gpt-5.5',
      activeTurnIndex: 0,
      createdAt: 1,
    })

    const bigBase64 = 'A'.repeat(20_000)
    journal.appendEvents([
      event(1, 'tool.completed', {
        result: { success: { content: [{ type: 'image', data: bigBase64, mimeType: 'image/png' }] } },
      }),
    ])
    journal.completeTurn('turn-1', 'completed')

    const turns = journal.listConversationTurns('conversation-1').map(row => journal.getTurnForRequest(row.conversationId, row.requestId)!)
    const payload = turns[0].events[0].payload as {
      result: { success: { content: Array<{ data: unknown }> } }
    }
    const stored = payload.result.success.content[0].data
    // The base64 must NOT be stored inline anymore.
    assert.ok(typeof stored === 'string' && stored.startsWith('__INSPECTOR_IMG_REF__:'), `expected ref, got ${String(stored).slice(0, 30)}`)
    assert.ok(!stored.includes(bigBase64))

    // The ref resolves back to the original bytes via the blob store.
    const refId = stored.slice('__INSPECTOR_IMG_REF__:'.length)
    const blob = journal.readBlob(refId)
    assert.ok(blob)
    assert.equal(blob!.mimeType, 'image/png')
    assert.equal(blob!.base64, bigBase64)
  })
})

test('bounded journal reads never parse the count or UTF-8 byte lookahead', async () => {
  await withJournal((journal, db) => {
    journal.createTurn({ id: 'turn-1', conversationId: 'conversation-1', requestId: 'req',
      status: 'running', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    const first = event(1, 'message.delta', { text: '界'.repeat(1000) })
    journal.appendEvents([first, event(5, 'tool.output.delta')])
    journal.flushAll()
    db.prepare('UPDATE events SET payload_json = ? WHERE turn_id = ? AND seq = 5')
      .run('{' + 'x'.repeat(1000), 'turn-1')
    const bytes = Buffer.byteLength(JSON.stringify(first))
    for (const bounds of [{ limit: 1, maxBytes: 100_000 }, { limit: 100, maxBytes: bytes + 1000 }]) {
      assert.deepEqual(journal.readEventsAfter('turn-1', 0, bounds), { events: [first], bytes, more: true })
    }
    assert.throws(() => journal.readEventsAfter('turn-1', 1, { limit: 10, maxBytes: 1 }), SyntaxError)
    assert.equal(journal.readEventsAfter('turn-1', 0, { limit: 1, maxBytes: 1 }).bytes, bytes)
  })
})

test('a bounded cursor admits pending gap fills before a full persisted page', async () => {
  await withJournal(journal => {
    journal.createTurn({ id: 'turn-1', conversationId: 'conversation-1', requestId: 'req',
      status: 'running', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    const delta = (seq: number) => event(seq, 'message.delta', { text: '界' })
    journal.appendEvents([1, 4, 6, 8].map(delta))
    journal.flushAll()
    journal.appendEvents([delta(3), delta(2), delta(4), delta(7)])
    const page = (after: number) => journal.readEventsAfter('turn-1', after, { limit: 2, maxBytes: 4096 })
    const first = page(0)
    assert.deepEqual(first.events, [delta(1), delta(2)])
    assert.equal(first.bytes, first.events.reduce((n, item) => n + Buffer.byteLength(JSON.stringify(item)), 0))
    assert.equal(first.more, true)
    assert.deepEqual(page(2).events, [delta(3), delta(4)])
    assert.deepEqual(page(4).events, [delta(6), delta(7)])
    assert.deepEqual(page(7).events, [delta(8)])
    assert.equal(page(7).more, false)
    journal.flushAll()
    assert.deepEqual(page(0), first)
  })
})

test('bounded cursor matches persisted and queued uniqueness across both page boundaries', async () => {
  await withJournal(journal => {
    journal.createTurn({ id: 'turn-1', conversationId: 'conversation-1', requestId: 'req',
      status: 'running', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    const delta = (seq: number) => event(seq, 'message.delta')
    journal.appendEvents([1, 6, 8, 10].map(delta))
    journal.flushAll()
    journal.appendEvents([
      delta(2), { ...delta(3), eventId: delta(2).eventId },
      delta(12), { ...delta(4), eventId: delta(12).eventId },
      { ...delta(5), eventId: delta(10).eventId },
      { ...delta(6), eventId: 'ignored' }, delta(7),
    ])
    const page = () => journal.readEventsAfter('turn-1', 2, { limit: 2, maxBytes: 4096 })
    const before = page()
    journal.flushAll()
    assert.deepEqual(page().events, [delta(6), delta(7)])
    assert.deepEqual(before, page())
  })
})

test('a bounded cursor never encodes pending events beyond its count limit', async () => {
  await withJournal(journal => {
    journal.createTurn({ id: 'turn-1', conversationId: 'conversation-1', requestId: 'req',
      status: 'running', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    let encoded = 0
    const first = event(1, 'message.delta')
    journal.appendEvents([first, event(2, 'message.delta', { toJSON() { encoded++; return {} } })])
    const page = journal.readEventsAfter('turn-1', 0, { limit: 1, maxBytes: 4096 })
    assert.deepEqual(page.events, [first])
    assert.equal(page.more, true)
    assert.equal(encoded, 0)
    journal.flushAll()
  })
})

test('a bounded cursor page keeps its snapshot across a concurrent insert into a sequence gap', async () => {
  await withJournal((writer, db, dir) => {
    writer.createTurn({ id: 'turn-1', conversationId: 'conversation-1', requestId: 'req',
      status: 'running', model: 'test', activeTurnIndex: 0, createdAt: 1 })
    writer.appendEvents([event(1, 'turn.started'), event(5, 'message.delta')])
    writer.flushAll()
    const reader = openAgentChatDatabase({ dbPath: join(dir, 'agent-chat.sqlite') })
    const prepare = reader.prepare.bind(reader)
    let inserted = false
    reader.prepare = (sql, options) => {
      const statement = prepare(sql, options)
      if (/SELECT payload_json FROM events/.test(sql) && sql.includes('LIMIT ?')) {
        const all = statement.all.bind(statement)
        statement.all = (...args) => {
          if (!inserted) {
            inserted = true
            writer.appendEvents([event(3, 'message.delta')])
            writer.flushAll()
          }
          return all(...args)
        }
      }
      return statement
    }
    const journal = openChatTurnJournal({ db: reader, blobDir: join(dir, 'chat-blobs') })
    const page = (target: ChatTurnJournal) => target.readEventsAfter('turn-1', 0, { limit: 10, maxBytes: 4096 })
    assert.deepEqual(page(journal).events.map(x => x.seq), [1, 5])
    assert.ok(inserted)
    assert.deepEqual(page(journal).events.map(x => x.seq), [1, 3, 5])
    writer.appendEvents([event(7, 'message.delta'), event(8, 'message.delta')])
    db.transaction(() => {
      assert.deepEqual(page(writer).events.map(x => x.seq), [1, 3, 5, 7, 8])
    })()
  })
})

test('journal preserves chronological ties and scoped plan lookup', async () => {
  await withJournal((journal, db) => {
    for (const [id, activeTurnIndex, createdAt] of [['d', 2, 1], ['b', 1, 3], ['a', 1, 3], ['c', 3, 2]] as const) {
      journal.createTurn({ id, conversationId: 'one', requestId: 'request-' + id, status: 'completed', model: 'test', activeTurnIndex, createdAt })
    }
    const pending = { ...event(1, 'turn.started'), conversationId: 'one', turnId: 'b' }
    journal.appendEvents([pending, pending])
    assert.equal(journal.getTurnForRequest('other', 'request-b'), null)
    assert.deepEqual(journal.getTurnForRequest('one', 'request-b')?.events, [pending])
    assert.equal(journal.maxActiveTurnIndex('one'), 3)
    assert.deepEqual(journal.listConversationTurns('one').map(turn => turn.id), ['d', 'c', 'a', 'b'])
    assert.equal(db.prepare('SELECT seq FROM events WHERE turn_id = ?').get('b'), undefined)
  })
})

test('a failed journal transaction leaves queued events available for retry', async () => {
  await withJournal((journal, db) => {
    journal.createTurn({ id: 'turn-1', conversationId: 'conversation-1', requestId: 'req', model: 'test',
      status: 'running', activeTurnIndex: 0, createdAt: 1 })
    journal.appendEvents([event(1, 'turn.started'), event(2, 'message.delta', { text: 'reply' })])
    db.exec("CREATE TEMP TRIGGER fail_write BEFORE INSERT ON events WHEN NEW.seq = 2 BEGIN SELECT RAISE(ABORT, 'write failed'); END")
    assert.throws(() => journal.flushTurn('turn-1'), /write failed/)
    assert.throws(() => journal.flushAll(), /write failed/)
    assert.deepEqual(journal.getEventsAfter('turn-1', 0).map(row => row.seq), [1, 2])
    db.exec('DROP TRIGGER fail_write')
    journal.flushAll()
    assert.equal(db.prepare('SELECT seq FROM events').all().length, 2)
  })
})

test('journal replay preserves a reported failed run across journal reopen', async () => {
  await withJournal((journal, _db, dir) => {
    journal.createTurn({ id: 'turn-1', conversationId: 'conversation-1', requestId: 'request-1',
      status: 'running', model: 'claude-code/opus', activeTurnIndex: 0, createdAt: 1 })
    const reportedRunId = 'claude-run-12345678-1234-4321-abcd-123456789abc'
    journal.completeTurn('turn-1', 'failed', 'boom', 500, reportedRunId)
    const replay = openChatTurnJournal({ dbPath: join(dir, 'agent-chat.sqlite') })
    assert.equal(replay.getTurnForRequest('conversation-1', 'request-1')?.end?.reportedRunId, reportedRunId)
    assert.deepEqual(replay.getEndPayload('turn-1'), { ok: false, reason: 'error', message: 'boom', reportedRunId })
  })
})

test('upgrading an existing journal keeps legacy failures eligible for fallback reporting', async () => {
  await withJournal((journal, db, dir) => {
    journal.createTurn({ id: 'legacy', conversationId: 'chat', requestId: 'request',
      status: 'failed', error: 'old failure', model: 'claude-code/opus', activeTurnIndex: 0, createdAt: 1 })
    db.exec('ALTER TABLE turns DROP COLUMN reported_run_id')
    const upgraded = openChatTurnJournal({ dbPath: join(dir, 'agent-chat.sqlite') })
    assert.deepEqual(upgraded.getEndPayload('legacy'), { ok: false, reason: 'error', message: 'old failure' })
  })
})

test('persistent write failure bounds the retry queue without blocking delivery, history or completion', async () => {
  await withJournal((journal, db) => {
    journal.createTurn({ id: 'turn-1', conversationId: 'conversation-1', requestId: 'req', model: 'test',
      status: 'running', activeTurnIndex: 0, createdAt: 1 })
    journal.appendEvents([event(1, 'turn.started')])
    journal.flushAll()
    db.exec('PRAGMA query_only = ON')
    for (let seq = 2; seq <= 1001; seq++) {
      journal.appendEvents([event(seq, 'message.delta', { text: 'chunk' })])
    }
    journal.completeTurn('turn-1', 'cancelled', undefined, 500)
    const events = journal.getEventsAfter('turn-1', 0)
    assert.ok(events.length <= 65)
    assert.equal(events.at(-1)?.seq, 1001)
    assert.equal(journal.getEndPayload('turn-1')?.reason, 'aborted')
    assert.equal(journal.listConversationTurns('conversation-1')[0]?.status, 'cancelled')
    assert.deepEqual(db.prepare('SELECT seq FROM events').all().map(row => (row as { seq: number }).seq), [1])
    db.exec('PRAGMA query_only = OFF')
    journal.flushAll()
    assert.equal((db.prepare('SELECT status FROM turns WHERE id = ?').get('turn-1') as { status: string }).status, 'cancelled')
    assert.equal(journal.getEventsAfter('turn-1', 0).length, events.length)
  })
})

test('an event insert failure alone cannot prevent the terminal state from being committed', async () => {
  await withJournal((journal, db) => {
    journal.createTurn({ id: 'turn-1', conversationId: 'conversation-1', requestId: 'req', model: 'test',
      status: 'running', activeTurnIndex: 0, createdAt: 1 })
    db.exec("CREATE TEMP TRIGGER reject_events BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'write failed'); END")
    journal.appendEvents(Array.from({ length: 64 }, (_, i) => event(i + 1, 'message.delta')))
    journal.completeTurn('turn-1', 'completed')
    assert.equal(journal.getEndPayload('turn-1')?.ok, true)
    assert.equal(journal.listConversationTurns('conversation-1')[0]?.status, 'completed')
    assert.deepEqual(db.prepare('SELECT seq FROM events').all(), [])
    db.exec('DROP TRIGGER reject_events')
    journal.flushAll()
    assert.equal(db.prepare('SELECT seq FROM events').all().length, 64)
  })
})

test('a pending write hides only the incomplete turn and leaves its rich history retryable', async () => {
  await withJournal(async (journal, db) => {
    const conversationId = 'conversation-1'
    const reader = new ConversationService(db)
    const sub = { conversationId, limit: 8, revisions: new Map<string, string>() }
    journal.createTurn({ id: 'older', conversationId, requestId: 'old', model: 'test',
      status: 'completed', activeTurnIndex: 0, createdAt: 1 })
    journal.createTurn({ id: 'turn-1', conversationId, requestId: 'new', model: 'test',
      status: 'running', activeTurnIndex: 1, createdAt: 2 })
    journal.appendEvents([
      { ...event(1, 'turn.started'), turnId: 'older', eventId: 'older:1' },
      event(1, 'turn.started'),
    ])
    journal.flushAll()
    db.exec("CREATE TEMP TRIGGER reject_tail BEFORE INSERT ON events WHEN NEW.seq = 2 BEGIN SELECT RAISE(ABORT, 'write failed'); END")
    journal.appendEvents([event(2, 'message.delta', { itemId: 'a', text: 'Recovered' })])
    journal.completeTurn('turn-1', 'completed')
    const before = decodeConversation(reader.read(sub, new Set())!)
    assert.deepEqual(before.order, ['older', 'turn-1'])
    assert.equal(before.changed[1].seq, 1)
    db.exec('DROP TRIGGER reject_tail')
    journal.flushAll()
    const recovered = decodeConversation(reader.read(sub, new Set())!)
    assert.equal(recovered.changed.length, 1)
    assert.equal(recovered.changed[0].seq, 2)
  })
})

test('overview follows parent and child edits outside a dirty starting checkout', async () => {
  await withJournal(async (journal, _db, dir) => {
    const home = join(dir, 'starting-checkout')
    const worktree = join(dir, 'feature')
    const output = join(dir, 'logos')
    await mkdir(output)
    execFileSync('git', ['init', '-q', home])
    execFileSync('git', ['-C', home, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'initial'])
    execFileSync('git', ['-C', home, 'worktree', 'add', '-q', '-b', 'feature', worktree])
    await writeFile(join(home, 'unrelated.txt'), 'unrelated\n'.repeat(1000))
    const logo = join(output, 'logo.svg')
    const childOnly = join(output, 'child.svg')
    journal.createTurn({ id: 'turn-1', conversationId: 'conversation-1', requestId: 'parent',
      status: 'running', model: 'codex', activeTurnIndex: 0, createdAt: 1 })
    journal.appendEvents([
      event(1, 'tool.completed', { projectPath: home, toolName: 'CodexApplyPatch', toolId: 'patch',
        result: { success: { files: [logo, '../feature/logo.svg'].map(path => ({ path, kind: 'add', linesAdded: 5, afterFullFileContent: '<svg/>' })) } } }),
      event(2, 'file.patch.updated', { projectPath: home, toolId: 'turn-worktree:turn-1',
        snapshotScope: 'turn', snapshotComplete: true, snapshotSource: 'worktree-final', snapshotPaths: [] }),
    ])
    const children = new CodexSubagentStore(join(dir, 'codex-subagents'))
    children.write('conversation-1', 'parent', { threadId: 'child', name: 'Fold', agentPath: '/root/fold', status: 'completed',
      updatedAt: 1, runs: projectSubagentTurns('child', [{ id: 'child-turn', status: 'completed', cwd: output,
        items: [{ id: 'edit', type: 'fileChange', status: 'completed',
          changes: [logo, 'child.svg'].map(path => ({ path, kind: { type: 'add', content: '<svg/>' } })) }] }], 1) })
    const changes = await readInspectorChanges('conversation-1', journal, [], children, {
      folders: [worktree, output], files: [join(worktree, 'logo.svg'), childOnly],
    })
    const folders = changes.changedFolders!
    assert.deepEqual(folders.map(folder => folder.path).sort(), [output, worktree].sort())
    const git = folders.find(folder => folder.isGit)!
    assert.equal(git.path, worktree)
    assert.deepEqual(git.files[0].reviews, [{ turnId: 'turn-1', projectPath: worktree, path: 'logo.svg', label: 'Turn 1', additions: 5, deletions: 0 }])
    assert.deepEqual(folders.find(folder => !folder.isGit)?.files.map(file => [file.path, file.additions]),
      [[childOnly, 1], [logo, 5]])
    const childReview = folders.find(folder => !folder.isGit)!.files.find(file => file.path === childOnly)!.reviews[0]
    const sourceForChild = childTurnDiffDataSource('conversation-1', childReview.turnId, children)!
    assert.equal(sourceForChild.getConversationIdForTurn(childReview.turnId), 'conversation-1')
    assert.match(sourceForChild.getFileChangesForTurn(childReview.turnId, output).find(file => file.path === 'child.svg')?.patch ?? '', /<svg\/>/)
    assert.equal(childTurnDiffDataSource('unrelated-chat', childReview.turnId, children)?.getConversationIdForTurn(childReview.turnId), null)
    assert.deepEqual(journal.getFileChangesForTurn('turn-1', home), [])
    const child = children.read('conversation-1', 'child').detail!
    children.write('conversation-1', 'parent', { ...child, runs: [...child.runs, {
      key: 'later-edit', turnId: 'later-edit', runId: 'later-edit', turnIndex: 1, items: [],
      fileDeltas: [{ path: logo, linesAdded: 2, linesRemoved: 1, kind: 'modify' }],
    }] }, false, { clientMessageId: 'later-input', baseRunCount: 1 })
    const followup = await readInspectorChanges('conversation-1', journal, [], children, { folders: [], files: [], reviewPath: logo })
    assert.deepEqual(followup.fileReviews?.map(review => review.additions), [5, 2])
    journal.createTurn({ id: 'replacement', conversationId: 'conversation-1', requestId: 'restart',
      status: 'running', model: 'codex', activeTurnIndex: 0, replaceFromTurnIndex: 0, createdAt: 3 })
    assert.deepEqual((await readInspectorChanges('conversation-1', journal, [], children)).changedFolders, [])
    assert.deepEqual((await readInspectorChanges('unrelated-chat', journal, [], children)).changedFolders, [])
  })
})

test('Claude edits on another Mac stay out of local file reviews after the session returns home', async () => {
  await withJournal(async (journal, db, dir) => {
    const id = 'conversation-1'
    const sessions = new ClaudeCodeSessionStore(db)
    const target = join(dir, 'shared.txt')
    const project = remoteProjectPath({ host: 'studio', cwd: dir })
    function recordEdit(index: number, cwd: string) {
      const turnId = 'turn-' + index
      const remoteHost = sessions.getTurnRemoteHost(id, cwd)
      journal.createTurn({ id: turnId, conversationId: id, requestId: 'request-' + index, model: 'claude-code',
        activeTurnIndex: index, createdAt: index, status: 'completed', remoteHost })
      journal.appendEvents([{ ...event(1, 'file.patch.updated', { projectPath: dir, toolId: 'write',
        file: { path: target, kind: 'add', linesAdded: 1, patch: '@@ -0,0 +1 @@\n+edit' } }),
        turnId, source: 'claude-code' }])
      return remoteHost
    }
    assert.equal(recordEdit(0, project), 'studio')
    sessions.setClaudeSessionId(id, 'session')
    sessions.setLocation(id, { host: 'mini', cwd: dir })
    assert.equal(recordEdit(1, dir), 'mini')
    sessions.setLocation(id, null)
    assert.equal(recordEdit(2, project), undefined)
    const changes = await readInspectorChanges(id, journal, [], new CodexSubagentStore(join(dir, 'children')), {
      folders: [], files: [], reviewPath: target,
    })
    assert.deepEqual(changes.fileReviews?.map(review => review.turnId), ['turn-2'])
  })
})
