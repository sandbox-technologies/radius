import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'
import { SqliteChatConversationIndexStore } from '../../src/main/lib/chat/chat-conversation-index.ts'
import { importPulledChat } from '../../src/main/lib/chat/chat-pull.ts'
import { withPulledChat } from '../../src/main/lib/chat/earlier-messages.ts'
import { HistoryOutbox } from '../../src/main/lib/chat/history-outbox.ts'
import { providerHistory } from '../../src/main/lib/chat/provider-history.ts'
import { CursorAgentThreadStore } from '../../src/main/lib/cursor/thread-map.ts'
import { createHistoryPull } from '../../src/main/features/chat-history-sync/pull.ts'

const chat = {
  chatId: 'chat', agent: 'codex', title: 'Fix login', projectKey: 'github.com/acme/app', branch: 'main',
  machineName: 'studio', status: 'finished' as const, statusAtMs: 5_000,
}
const turn = (index: number, turnId = `t${index}`) => ({ turnId, index, user: `ask ${index}`, assistant: `reply ${index}`, atMs: 1_000 + index })

function rig(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'chat-pull-'))
  const db = openAgentChatDatabase({ dbPath: join(root, 'chat.sqlite') })
  const journal = openChatTurnJournal({ db, blobDir: join(root, 'blobs') })
  const index = new SqliteChatConversationIndexStore(db)
  t.after(() => { db.close?.(); rmSync(root, { recursive: true, force: true }) })
  const pull = (turns: ReturnType<typeof turn>[]) => importPulledChat(db, journal, index, { chat, turns, projectPath: '/code/app' })
  const history = () => providerHistory(db, 'chat', 99).map((m) => [m.role, (m.parts[0] as { text: string }).text])
  return { db, journal, index, pull, history }
}

test('a pulled chat is listed in its project and its messages reach the next agent', t => {
  const r = rig(t)
  assert.deepEqual(r.pull([turn(0), turn(1)]), { added: 2 })
  assert.deepEqual(r.history(), [['user', 'ask 0'], ['assistant', 'reply 0'], ['user', 'ask 1'], ['assistant', 'reply 1']])
  const entry = r.index.getByConversationId('chat')
  assert.equal(entry?.label, 'Fix login')
  assert.equal(entry?.projectPath, '/code/app')

  const messages = [...providerHistory(r.db, 'chat', 99), { id: 'now', role: 'user' as const, parts: [{ type: 'text' as const, text: 'go on' }] }]
  const text = withPulledChat('go on', { request: { messages } } as never)
  assert.ok(text.includes('reply 1') && text.endsWith('go on'))
  const plain = messages.map(({ metadata: _, ...message }) => message)
  assert.equal(withPulledChat('go on', { request: { messages: plain } } as never), 'go on')
})

test('pulling again adds only what is new and drops the outdated agent session', t => {
  const r = rig(t)
  const cursor = new CursorAgentThreadStore(r.db)
  r.pull([turn(0)])
  cursor.setCursorAgentId('chat', 'old-session')
  cursor.setCursorAgentId('other', 'keep')
  assert.deepEqual(r.pull([turn(0)]), { added: 0 })
  assert.equal(cursor.getCursorAgentId('chat'), 'old-session')
  assert.deepEqual(r.pull([turn(0), turn(1)]), { added: 1 })
  assert.equal(cursor.getCursorAgentId('chat'), null)
  assert.equal(cursor.getCursorAgentId('other'), 'keep')
})

test('a chat that continued on both Macs is left alone', t => {
  const r = rig(t)
  r.pull([turn(0), turn(1, 'mine')])
  const before = r.history()
  assert.throws(() => r.pull([turn(0), turn(1, 'theirs'), turn(2)]), /continued on this Mac/)
  assert.deepEqual(r.history(), before)
})

test('a pulled chat is not sent back, and deleting it here deletes the synced copy', t => {
  const r = rig(t)
  const outbox = new HistoryOutbox(r.db)
  r.pull([turn(0)])
  assert.deepEqual(outbox.pending(10), [])
  outbox.deleteChat('chat')
  assert.equal(outbox.pending(10).length, 1)
})

test('pull reads every page, and refuses the wrong folder or a running chat', async () => {
  const saved: unknown[] = []
  let remote: Record<string, unknown> = chat
  let busy = false
  const pull = createHistoryPull({
    connection: async () => ({ url: 'https://history.test', token: 'tok' }),
    projectKey: async cwd => cwd === '/code/app' ? 'github.com/acme/app' : 'github.com/acme/other',
    busy: async () => busy,
    save: async value => { saved.push(value); return { added: value.turns.length } },
    fetch: (async (url: URL) => {
      if (url.searchParams.get('id') === 'missing') return new Response('{}', { status: 404 })
      const second = url.searchParams.get('cursor') === 'next'
      return Response.json({ version: 1, chat: remote, turns: [turn(second ? 1 : 0)], nextCursor: second ? null : 'next' })
    }) as typeof fetch,
  })
  assert.equal((await pull.pull('chat', '/code/app')).added, 2)
  await assert.rejects(pull.pull('chat', '/code/other'), /github.com\/acme\/app/)
  await assert.rejects(pull.pull('missing', '/code/app'), { code: 'CHAT_NOT_FOUND' })
  busy = true
  await assert.rejects(pull.pull('chat', '/code/app'), /running on this Mac/)
  busy = false
  remote = { ...chat, status: 'working', statusAtMs: Date.now() }
  await assert.rejects(pull.pull('chat', '/code/app'), /still running on studio/)
  assert.equal(saved.length, 1)
  remote = { ...chat, status: 'working', statusAtMs: Date.now() - 7 * 3_600_000 }
  assert.equal((await pull.pull('chat', '/code/app')).added, 2)
})
