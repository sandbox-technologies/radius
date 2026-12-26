import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import {
  proposedActiveTurnIndex,
  resolveAssignedActiveTurnIndex,
} from '../../src/main/lib/chat/chat-turn-index-assignment.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'
import { CodexCommandOutputStore } from '../../src/main/lib/codex/command-output-store.ts'
import type { BrowserShellChatTurnStartRequest } from '../../src/shared/chat/contracts.ts'

test('editing an earlier user turn preserves the preceding background reply and archived output', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'radius-resubmit-turn-index-'))
  try {
    const journal = openChatTurnJournal({ dbPath: path.join(dir, 'agent-chat.sqlite') })
    for (let index = 0; index <= 3; index += 1) {
      const turnId = `turn-${index}`
      journal.createTurn({
        id: turnId, conversationId: 'audit', requestId: index === 1 ? 'agent-init-background' : `request-${index}`,
        status: 'running', model: 'model', activeTurnIndex: index, createdAt: index,
      })
      journal.appendEvents([{
        protocol: 'radius.agent.event', version: 1, eventId: `${turnId}:1`, conversationId: 'audit', turnId,
        seq: 1, createdAt: index, kind: 'message.completed', source: 'pi', runId: `run-${index}`,
        payload: { text: `REPLY-${index}` },
      }])
      journal.completeTurn(turnId, 'completed', undefined, index + 1)
    }
    const outputStore = new CodexCommandOutputStore(path.join(dir, 'codex-command-output'))
    const commandEvent: CanonicalRadiusAgentEvent = {
      protocol: 'radius.agent.event', version: 1, eventId: 'tool-archive', conversationId: 'audit', turnId: 'turn-1',
      seq: 2, createdAt: 2, kind: 'tool.completed', source: 'codex-bridge', runId: 'background',
      payload: { toolName: 'CodexCommandExec', result: { success: { stdout: 'background output\n'.repeat(5000) } } },
      raw: { params: { threadId: 'thread-background', item: { id: 'command-background' } } },
    }
    outputStore.preserve(commandEvent)
    const archive = outputStore.find('audit', 'thread-background', 'command-background')
    assert.ok(archive && existsSync(archive.path), 'background output exists before editing')

    // The edit as ChatTurnService.startTurn sees it once it has resolved the
    // edited message's stored turn index.
    const startRequest = {
      request: {
        messages: [{ id: 'request-edited', role: 'user', parts: [{ type: 'text', text: 'Edited question' }] }],
        activeTurnIndex: 2, restartPolicy: 'replace-active', replacesMessageId: 'user-2',
      },
    } as unknown as BrowserShellChatTurnStartRequest
    const assigned = resolveAssignedActiveTurnIndex({
      requested: proposedActiveTurnIndex(startRequest) ?? 0,
      maxExisting: journal.maxActiveTurnIndex('audit') ?? -1, replaceActive: true,
    })
    assert.equal(assigned, 2)
    journal.createTurn({
      id: 'turn-edited', conversationId: 'audit', requestId: 'request-edited', status: 'running', model: 'model',
      activeTurnIndex: assigned, replaceFromTurnIndex: assigned, createdAt: 10,
    })

    const turns = journal.listConversationTurns('audit').map(row => journal.getTurnForRequest(row.conversationId, row.requestId)!)
    assert.deepEqual(turns.map(turn => turn.id), ['turn-0', 'turn-1', 'turn-edited'])
    assert.ok(JSON.stringify(turns).includes('REPLY-1'), 'earlier background reply survives')
    assert.ok(existsSync(archive.path), 'earlier background command output survives')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
