import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'
import { observeConversationCommits } from '../../src/main/lib/chat/conversation-changes.ts'
import { ConversationService } from '../../src/main/radiusd/conversation-service.ts'
import { decodeConversation } from '../../src/shared/chat/conversation.ts'
import vm from 'node:vm'
import ts from 'typescript'


const source = ts.createSourceFile('chat-turn-service.ts', readFileSync(new URL(
  '../../src/main/lib/chat/chat-turn-service.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
const service = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'ChatTurnService') as ts.ClassDeclaration
const persist = service.members.find(node => node.name?.getText(source) === 'persist')!
const compiled = ts.transpileModule('class Service {' + persist.getText(source) + '} new Service()', {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText

for (const retired of [false, true]) {
  test(`daemon persists background completion without UI (retired subscriber: ${retired})`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'background-owner-'))
    const dbPath = join(root, 'chat.sqlite')
    const db = openAgentChatDatabase({ dbPath })
    const journal = openChatTurnJournal({ db, blobDir: join(root, 'blobs') })
    const reader = openAgentChatDatabase({ dbPath })
    t.after(() => {
      reader.close?.()
      db.close?.()
      rmSync(root, { recursive: true, force: true })
    })
    const owner = vm.runInNewContext(compiled, { noteTurnActivity() {}, turnStallContext: () => ({}) })
    owner.journal = journal
    const active = { conversationId: 'chat', turnId: 'turn', host: { privateBrowsing: true } }
    journal.createTurn({ id: 'turn', conversationId: 'chat', requestId: 'run', status: 'running',
      activeTurnIndex: 0, createdAt: 1, model: 'local' })
    const send = (seq: number, kind: string, payload: object) => owner.persist(active, [{
      protocol: 'radius.agent.event', version: 1, eventId: 'e' + seq, conversationId: 'chat',
      turnId: 'turn', runId: 'run', source: 'pi', seq, createdAt: seq, kind, payload,
    }])
    const durable = () => reader.prepare('SELECT kind FROM events ORDER BY seq').all().map(r => (r as { kind: string }).kind)
    if (retired) {
      const off = observeConversationCommits('chat', () => assert.fail('retired UI notified'))
      off()
    }
    send(1, 'task.completed', { title: 'Background work finished' })
    journal.flushAll()
    await Promise.resolve()
    assert.deepEqual(durable(), ['task.completed'])
    const view = new ConversationService(reader)
    const sub = { conversationId: 'chat', limit: 8, revisions: new Map<string, string>() }
    const running = new Set(['turn'])
    assert.deepEqual(view.read(sub, running)?.order, ['turn'])
    const receipts: string[][] = []
    const off = observeConversationCommits('chat', () => receipts.push(durable()))
    t.after(off)
    send(2, 'message.delta', { itemId: 'reply', text: 'Follow-up' })
    assert.deepEqual(receipts, [])
    journal.flushAll()
    await Promise.resolve()
    assert.deepEqual(receipts, [['task.completed', 'message.delta']])
    const next = decodeConversation(view.read(sub, running)!)
    assert.equal(next.changed.length, 1)
    assert.equal(next.changed[0].seq, 2)
    assert.equal(view.read(sub, running), undefined)
  })
}
