import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import { openAgentChatDatabase } from '../../../src/main/lib/chat/chat-sqlite.ts'
import { SqliteChatHistoryStore } from '../../../src/main/lib/chat/chat-history-store.ts'
import { SqliteChatConversationIndexStore } from '../../../src/main/lib/chat/chat-conversation-index.ts'
import { openChatTurnJournal } from '../../../src/main/lib/chat/chat-turn-journal.ts'
import { SubagentStore } from '../../../src/main/lib/chat/subagent-store.ts'

export const CLAUDE_CLIPPING_CHAT_ID = 'claude-clipping-synthetic-ui'
const turnId = 'claude-clipping-turn'
const requestId = 'claude-clipping-request'
const runId = 'claude-clipping-run'
const childId = 'claude:synthetic:layout-probe'
const childName = 'Public documentation typography and fetching layout review'
const finalText = 'SYNTHETIC UI FIXTURE COMPLETE — no live Claude request was sent.'

/** Seed real persistence for a disposable packaged-app UI check, never auth. */
export async function seedClaudeClippingChat(home: string) {
  const dbPath = join(home, 'state', 'agent-chat.sqlite')
  if (existsSync(dbPath)) throw new Error('Refusing to overwrite an existing chat database; use a fresh disposable RADIUS_HOME.')
  const db = openAgentChatDatabase({ dbPath })
  const index = new SqliteChatConversationIndexStore(db)
  const journal = openChatTurnJournal({ db, blobDir: join(home, 'state', 'chat-blobs') })
  const now = Date.now() - 60_000
  const scopeId = 'no-project:default:99'
  new SqliteChatHistoryStore(db, index).touch({ scopeId, sessionId: CLAUDE_CLIPPING_CHAT_ID, persistenceRootPath: home }, now)
  index.upsertMany({ conversations: [{ conversationId: CLAUDE_CLIPPING_CHAT_ID, sessionId: CLAUDE_CLIPPING_CHAT_ID,
    scopeId, persistenceRootPath: home, label: 'Seeded Claude clipping UI check', profileId: 'default',
    createdAt: now, updatedAt: now + 10_000, lastUsedAt: now + 10_000, lastMessageAt: now + 10_000, workspaceKind: 'scratch' }] })
  journal.createTurn({ id: turnId, conversationId: CLAUDE_CLIPPING_CHAT_ID, requestId,
    status: 'completed', model: 'claude-code/synthetic-ui-fixture', activeTurnIndex: 0, createdAt: now })
  const payloads: CanonicalRadiusAgentEvent['payload'][] = [
    { toolId: 'child-start', toolName: 'ClaudeSubagentActivity', label: 'Subagent started',
      tool: { kind: 'subagent', protocol: 'native', isExploreLike: false }, args: {
      activity: 'started', agentThreadId: childId, agentPath: 'layout-probe', displayName: childName, agentType: 'general-purpose',
    } },
    ...['example.org', 'a-deliberately-long-public-documentation-host.example.org'].map((domain, ordinal) => ({
      toolId: `fetch-${ordinal}`, toolName: 'WebFetch', label: 'Fetched page',
      tool: { kind: 'browser', protocol: 'native', isExploreLike: true },
      args: { url: `https://${domain}/reference`, prompt: 'Read the public heading.' },
      result: { success: { url: `https://${domain}/reference`, status_code: 200, response: 'Synthetic public heading. Check descenders: g j p q y. Nothing was fetched from the network.' } },
    })),
    { toolId: 'child-done', toolName: 'ClaudeSubagentActivity', label: 'Subagent completed',
      tool: { kind: 'subagent', protocol: 'native', isExploreLike: false }, args: {
      activity: 'completed', agentThreadId: childId, agentPath: 'layout-probe', displayName: childName, agentType: 'general-purpose',
    } },
  ]
  const events: CanonicalRadiusAgentEvent[] = payloads.map((payload, ordinal) => ({
    protocol: 'radius.agent.event', version: 1, eventId: `${turnId}:${ordinal + 2}`,
    conversationId: CLAUDE_CLIPPING_CHAT_ID, turnId, runId, source: 'claude-code', seq: ordinal + 2,
    createdAt: now + ordinal + 2, kind: 'tool.completed', payload,
  }))
  events.unshift({ protocol: 'radius.agent.event', version: 1, eventId: `${turnId}:1`,
    conversationId: CLAUDE_CLIPPING_CHAT_ID, turnId, runId, source: 'claude-code', seq: 1,
    createdAt: now, kind: 'turn.started', payload: { userMessage: { id: 'synthetic-user', role: 'user',
      parts: [{ type: 'text', text: 'Seeded local UI test: inspect Claude subagent and WebFetch rows.' }] } } })
  events.push({ protocol: 'radius.agent.event', version: 1, eventId: `${turnId}:6`,
    conversationId: CLAUDE_CLIPPING_CHAT_ID, turnId, runId, source: 'claude-code', seq: 6,
    createdAt: now + 10_000, kind: 'message.completed', payload: { itemId: 'synthetic-answer', phase: 'final_answer', text: finalText } })
  journal.appendEvents(events)
  journal.completeTurn(turnId, 'completed', undefined, now + 10_000)
  new SubagentStore(join(home, 'state', 'codex-subagents')).write(CLAUDE_CLIPPING_CHAT_ID, requestId, {
    threadId: childId, provider: 'claude-code', name: childName, agentPath: 'layout-probe', agentType: 'general-purpose',
    status: 'completed', updatedAt: now + 10_000,
    runs: [{ key: 'child-run', runId: 'child-run', turnIndex: 0, items: [
      { kind: 'assistant', key: 'child-answer', segmentId: 'child-answer', runId: 'child-run',
        text: 'SYNTHETIC CHILD TRANSCRIPT — inspect the title, avatar, and descenders: g j p q y.', isFinal: true },
    ] }],
  })
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  return { home, dbPath, conversationId: CLAUDE_CLIPPING_CHAT_ID,
    url: `radius://chat/?id=${CLAUDE_CLIPPING_CHAT_ID}`, eventCount: events.length,
    limitations: ['Seeded completed UI only; not live agent or authentication proof.', 'Fetching/loading states require a supported live turn.'] }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (!process.argv[2]) throw new Error('Pass a fresh disposable RADIUS_HOME directory.')
  console.log(JSON.stringify(await seedClaudeClippingChat(resolve(process.argv[2])), null, 2))
}
