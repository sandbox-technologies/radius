import { decodeConversation } from '../../src/shared/chat/conversation.ts'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { seedClaudeClippingChat, CLAUDE_CLIPPING_CHAT_ID } from './fixtures/claude-clipping-seed.ts'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'
import { ConversationService } from '../../src/main/radiusd/conversation-service.ts'
import { SubagentStore } from '../../src/main/lib/chat/subagent-store.ts'

test('the synthetic clipping fixture hydrates through production persistence without modifying existing chats', async () => {
  const home = await mkdtemp(join(tmpdir(), 'radius-claude-clipping-seed-test-'))
  try {
    const seeded = await seedClaudeClippingChat(home)
    const db = openAgentChatDatabase({ dbPath: seeded.dbPath })
    const journal = openChatTurnJournal({ db, blobDir: join(home, 'state', 'chat-blobs') })
    const [turn] = journal.listConversationTurns(CLAUDE_CLIPPING_CHAT_ID).map(row => journal.getTurnForRequest(row.conversationId, row.requestId)!)
    assert.equal(turn.status, 'completed')
    assert.equal(turn.events.length, 6)
    assert.equal(turn.events.filter(event => event.payload.toolName === 'WebFetch').length, 2)
    const projection = new ConversationService(db).read({ conversationId: CLAUDE_CLIPPING_CHAT_ID, limit: 8, revisions: new Map() }, new Set())!
    const projected = JSON.stringify(decodeConversation(projection).changed[0].runs)
    assert.match(projected, /ClaudeSubagentActivity/)
    assert.match(projected, /WebFetch/)
    assert.match(projected, /SYNTHETIC UI FIXTURE COMPLETE/)
    const children = new SubagentStore(join(home, 'state', 'codex-subagents')).read(CLAUDE_CLIPPING_CHAT_ID)
    assert.equal(children.agents.length, 1)
    assert.equal(children.agents[0].provider, 'claude-code')
    assert.equal(children.agents[0].status, 'completed')
    await assert.rejects(seedClaudeClippingChat(home), /Refusing to overwrite/)
    assert.equal(journal.listConversationTurns(CLAUDE_CLIPPING_CHAT_ID).map(row => journal.getTurnForRequest(row.conversationId, row.requestId)!)[0].events.length, 6)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
