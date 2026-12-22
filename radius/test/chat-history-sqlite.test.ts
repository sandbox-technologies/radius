import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  defaultAgentChatDbPath,
  openAgentChatDatabase,
} from '../src/main/lib/chat/chat-sqlite.ts'
import { SqliteChatHistoryStore } from '../src/main/lib/chat/chat-history-store.ts'
import { SqliteChatConversationIndexStore } from '../src/main/lib/chat/chat-conversation-index.ts'

async function withStore(
  run: (
    store: SqliteChatHistoryStore,
    conversationIndex: SqliteChatConversationIndexStore,
    db: ReturnType<typeof openAgentChatDatabase>,
  ) => void | Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'radius-chat-history-'))
  try {
    const db = openAgentChatDatabase({ dbPath: join(dir, 'agent-chat.sqlite') })
    const conversationIndex = new SqliteChatConversationIndexStore(db)
    await run(new SqliteChatHistoryStore(db, conversationIndex), conversationIndex, db)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('SQLite chat conversation index preserves renderer metadata and sorts by recency', async () => {
  await withStore(async (_store, conversationIndex) => {
    conversationIndex.upsertMany({
      conversations: [
        {
          conversationId: 'older',
          sessionId: 'older',
          scopeId: 'no-project:default',
          persistenceRootPath: 'no-project:default',
          label: 'Older Chat',
          preview: 'old preview',
          createdAt: 10,
          updatedAt: 20,
          lastUsedAt: 20,
          lastMessageAt: 20,
          workspaceKind: 'no-project',
          profileId: 'profile-a',
        },
        {
          conversationId: 'newer',
          sessionId: 'newer',
          scopeId: 'scope:project:/repo',
          persistenceRootPath: '/repo',
          label: 'Newer Project Chat',
          preview: 'new preview',
          createdAt: 10,
          updatedAt: 30,
          lastUsedAt: 25,
          lastMessageAt: 30,
          workspaceKind: 'project',
          projectPath: '/repo',
          projectLabel: 'Repo',
          profileId: 'profile-b',
        },
      ],
    })

    const entries = conversationIndex.listRecent()

    assert.deepEqual(entries.map((entry) => entry.conversationId), ['newer', 'older'])
    assert.equal(entries[0].label, 'Newer Project Chat')
    assert.equal(entries[0].preview, 'new preview')
    assert.equal(entries[0].projectPath, '/repo')
    assert.equal(entries[0].projectLabel, 'Repo')
    assert.equal(entries[0].profileId, 'profile-b')
    assert.equal(entries[1].workspaceKind, 'no-project')
  })
})

test('SQLite chat conversation index hides renderer-only empty conversations', async () => {
  await withStore(async (_store, conversationIndex) => {
    conversationIndex.upsertMany({
      conversations: [
        {
          conversationId: 'empty',
          sessionId: 'empty',
          scopeId: 'no-project:default',
          persistenceRootPath: 'no-project:default',
          label: 'New Chat',
          createdAt: 10,
          updatedAt: 20,
          lastUsedAt: 20,
          workspaceKind: 'no-project',
        },
      ],
    })

    assert.deepEqual(conversationIndex.listRecent(), [])
  })
})

test('SQLite chat conversation index treats first sent message as created date after an empty shell', async () => {
  await withStore(async (store, conversationIndex) => {
    conversationIndex.upsertMany({
      conversations: [
        {
          conversationId: 'chat-shell',
          sessionId: 'chat-shell',
          scopeId: 'no-project:default',
          persistenceRootPath: 'no-project:default',
          label: 'New Chat',
          createdAt: 10,
          updatedAt: 10,
          lastUsedAt: 10,
          workspaceKind: 'no-project',
        },
      ],
    })

    store.touch({ scopeId: 'no-project:default', sessionId: 'chat-shell' }, 100)

    conversationIndex.upsertMany({
      conversations: [
        {
          conversationId: 'chat-shell',
          sessionId: 'chat-shell',
          scopeId: 'no-project:default',
          persistenceRootPath: 'no-project:default',
          label: 'New Chat',
          createdAt: 10,
          updatedAt: 10,
          lastUsedAt: 10,
          workspaceKind: 'no-project',
        },
      ],
    })

    const [entry] = conversationIndex.listRecent()

    assert.equal(entry.conversationId, 'chat-shell')
    assert.equal(entry.createdAt, 100)
    assert.equal(entry.lastMessageAt, 100)
  })
})

test('default agent chat DB path lives under the Radius browser durable state root', async () => {
  const previous = process.env.RADIUS_HOME
  const dir = await mkdtemp(join(tmpdir(), 'radius-chat-home-'))
  try {
    process.env.RADIUS_HOME = dir
    assert.equal(defaultAgentChatDbPath(), join(dir, 'state', 'agent-chat.sqlite'))
  } finally {
    if (previous === undefined) delete process.env.RADIUS_HOME
    else process.env.RADIUS_HOME = previous
    await rm(dir, { recursive: true, force: true })
  }
})

test('estimateSessionJsonChars estimates persisted conversation bytes via SQL without loading messages', async () => {
  await withStore(async (store, _index, db) => {
    const identity = { scopeId: 'no-project:default', sessionId: 'conv-est', persistenceRootPath: 'root' }
    assert.equal(store.estimateSessionJsonChars(identity), 0)
    db.prepare(`
      INSERT INTO turns (id, conversation_id, request_id, status, model, active_turn_index, created_at)
      VALUES ('turn-1', 'conv-est', 'req-1', 'completed', 'claude-code/opus', 0, 100)
    `).run()
    db.prepare(`
      INSERT INTO events (turn_id, seq, event_id, kind, created_at, payload_json)
      VALUES
        ('turn-1', 1, 'turn-1:1', 'turn.started', 100, '{"payload":{"userMessage":{"role":"user","parts":[{"type":"text","text":"hello"}]}}}'),
        ('turn-1', 2, 'turn-1:2', 'message.delta', 101, '{"payload":{"text":"partial"}}'),
        ('turn-1', 3, 'turn-1:3', 'message.completed', 102, '{"payload":{"text":"complete answer"}}')
    `).run()
    const bytes = store.estimateSessionJsonChars(identity)
    assert.ok(bytes > 0, 'estimate should count committed turn events')
    // When message.completed exists for the turn, message.delta is excluded so bytes aren't double-counted.
    const expected = Buffer.byteLength('{"payload":{"userMessage":{"role":"user","parts":[{"type":"text","text":"hello"}]}}}')
      + Buffer.byteLength('{"payload":{"text":"complete answer"}}')
    assert.equal(bytes, expected)
  })
})

test('conversation metadata survives stale chrome snapshots and late harness titles', async () => {
  await withStore(async (store, index) => {
    const identity = { scopeId: 'no-project:default', sessionId: 'c', conversationId: 'c', persistenceRootPath: 'root' }
    const shell = { ...identity, label: 'New Chat', createdAt: 10, updatedAt: 10, lastUsedAt: 10, workspaceKind: 'scratch' as const }
    index.upsertMany({ conversations: [shell] })
    store.touch(identity, 100)
    index.setTitle('c', 'Provider title', 'if-not-user')
    index.upsertMany({ conversations: [shell] })
    assert.equal(index.getByConversationId('c')?.label, 'Provider title')
    index.upsertMany({ conversations: [{ ...shell, label: 'My title', userTitle: true }] })
    index.setTitle('c', 'Late provider title', 'always')
    index.upsertMany({ conversations: [shell] })
    const entry = index.getByConversationId('c')
    assert.equal(entry?.label, 'My title')
    assert.equal(entry?.userTitle, true)
    assert.ok(entry && entry.updatedAt >= 100)
  })
})
