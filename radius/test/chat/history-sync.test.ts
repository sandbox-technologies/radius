import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import { parseCloudHistoryPushRequest, type CloudHistoryStatus } from '@inspector/contracts/cloud-history'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'
import { SqliteChatConversationIndexStore } from '../../src/main/lib/chat/chat-conversation-index.ts'
import { attentionFor, HistoryOutbox } from '../../src/main/lib/chat/history-outbox.ts'
import { steerServiceFixture } from './steer-service-fixture.ts'
import { createHistorySync } from '../../src/main/features/chat-history-sync/sync.ts'

function rig(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'history-sync-'))
  const db = openAgentChatDatabase({ dbPath: join(root, 'chat.sqlite') })
  const journal = openChatTurnJournal({ db, blobDir: join(root, 'blobs') })
  const index = new SqliteChatConversationIndexStore(db)
  const outbox = new HistoryOutbox(db)
  const sent: Array<{ path: string; body: any }> = []
  const server = { status: 200, during: undefined as undefined | (() => void) }
  const state = { enabled: true, signedIn: true }
  const sync = createHistorySync({
    outbox: {
      pendingHistory: async limit => outbox.pending(limit),
      acknowledgeHistory: async receipt => outbox.acknowledge(receipt),
      discardHistory: async () => outbox.discard(),
    },
    enabled: () => state.enabled,
    connection: async () => state.signedIn ? { url: 'https://history.test', token: 'tok' } : null,
    machine: { id: 'home-mac', name: 'mac' },
    project: async () => ({ key: 'github.com/acme/app', branch: 'main' }),
    fetch: (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      assert.equal((init.headers as Record<string, string>).authorization, 'Bearer tok')
      const path = new URL(url).pathname
      // The server's own parser decides whether a report is well formed.
      if (path.endsWith('/push')) parseCloudHistoryPushRequest(body)
      const during = server.during
      server.during = undefined
      during?.()
      if (server.status === 200) sent.push({ path, body })
      return new Response('{}', { status: server.status })
    }) as typeof fetch,
  })
  t.after(() => { sync.stop(); db.close?.(); rmSync(root, { recursive: true, force: true }) })
  let seq = 0
  return {
    db, outbox, index, sent, server, state,
    turn(id: string, input: { chat?: string; at?: number; user?: string; reply?: string; agent?: string } = {}) {
      const conversationId = input.chat ?? 'chat'
      const activeTurnIndex = input.at ?? 0
      journal.createTurn({ id, requestId: `r-${id}`, conversationId, status: 'running', model: 'm', activeTurnIndex, createdAt: ++seq })
      const base = { protocol: 'radius.agent.event' as const, version: 1 as const, conversationId, turnId: id, source: input.agent ?? 'codex-bridge', runId: `run-${id}`, createdAt: seq }
      journal.appendEvents([
        { ...base, seq: 1, eventId: `${id}-1`, kind: 'turn.started', payload: { userMessage: { id: `u-${id}`, role: 'user', parts: [{ type: 'text', text: input.user ?? 'question' }] } } },
        { ...base, seq: 2, eventId: `${id}-2`, kind: 'tool.completed', payload: { toolName: 'x', result: 'TOOL-OUTPUT' } },
        { ...base, seq: 3, eventId: `${id}-3`, kind: 'message.completed', payload: { itemId: 'i', text: input.reply ?? 'answer' } },
      ] as never)
      journal.flushAll()
    },
    record(turnId: string, status: CloudHistoryStatus, over: Partial<Parameters<HistoryOutbox['record']>[0]> = {}) {
      outbox.record({ conversationId: 'chat', turnId, agent: 'codex-bridge', cwd: '/work', status, attention: null, replacesFrom: null, ...over })
    },
    async flush() {
      sync.changed()
      await new Promise(resolve => setTimeout(resolve, 300))
      await sync.settled()
    },
  }
}

test('reports a finished turn once, with its text but not tool output', async t => {
  const r = rig(t)
  r.index.touchFromHistorySave({ sessionId: 'chat', scopeId: 'scope', persistenceRootPath: '/p', updatedAt: 1, title: 'Fix login' })
  r.turn('t1', { user: 'fix it', reply: 'fixed' })
  r.record('t1', 'working')
  r.record('t1', 'finished')
  await r.flush()
  await r.flush()
  assert.equal(r.sent.length, 1)
  assert.equal(r.sent[0].path, '/v1/history/push')
  const { body } = r.sent[0]
  assert.equal(body.title, 'Fix login')
  assert.equal(body.agent, 'codex')
  assert.equal(body.status, 'finished')
  assert.deepEqual(body.turn, { turnId: 't1', index: 0, user: 'fix it', assistant: 'fixed' })
  assert.ok(!JSON.stringify(body).includes('TOOL-OUTPUT'))
  assert.ok(!JSON.stringify(body).includes('/work'), 'local paths stay on this Mac')
})

test('credentials are removed before anything is sent, and long replies keep their end', async t => {
  const r = rig(t)
  const key = `ghp_${'a1'.repeat(18)}`
  r.turn('t1', { user: `use ${key}`, reply: `${'x'.repeat(70_000)}THE-END` })
  r.record('t1', 'finished')
  await r.flush()
  const text = JSON.stringify(r.sent[0].body)
  assert.ok(!text.includes(key))
  assert.ok(r.sent[0].body.turn.assistant.endsWith('THE-END'))
  assert.equal(r.sent[0].body.turn.assistant.length, 64_000)
})

test('an unreachable server or a signed-out account loses nothing', async t => {
  const r = rig(t)
  r.turn('t1')
  r.record('t1', 'finished')
  r.server.status = 503
  await r.flush()
  r.server.status = 200
  r.state.signedIn = false
  await r.flush()
  assert.equal(r.sent.length, 0)
  r.state.signedIn = true
  await r.flush()
  assert.equal(r.sent.length, 1)
})

test('a report the server calls malformed does not block later ones', async t => {
  const r = rig(t)
  r.turn('t1')
  r.record('t1', 'finished')
  r.server.status = 400
  await r.flush()
  r.server.status = 200
  r.turn('t2', { at: 1 })
  r.record('t2', 'finished')
  await r.flush()
  assert.deepEqual(r.sent.map(s => s.body.turn.turnId), ['t2'])
})

test('a change made while its report is on the way is sent afterwards', async t => {
  const r = rig(t)
  r.turn('t1')
  r.record('t1', 'needs_input', { attention: { id: 'p1', text: 'Run git push' } })
  r.server.during = () => r.record('t1', 'finished')
  await r.flush()
  assert.deepEqual(r.sent.map(s => s.body.status), ['needs_input', 'finished'])
  assert.deepEqual(r.sent[0].body.attention, { id: 'p1', text: 'Run git push' })
  assert.ok(r.sent[1].body.statusAtMs > r.sent[0].body.statusAtMs)
})

test('an edit keeps its replace marker and drops turns that no longer exist', async t => {
  const r = rig(t)
  r.record('gone', 'finished')
  r.turn('t2')
  r.record('t2', 'working', { replacesFrom: 0 })
  r.record('t2', 'finished')
  await r.flush()
  assert.deepEqual(r.sent.map(s => [s.body.turn.turnId, s.body.replacesFromIndex]), [['t2', 0]])
  assert.deepEqual(r.outbox.pending(10), [])
})

test('turned off: nothing is sent and unsent turns are forgotten', async t => {
  const r = rig(t)
  r.turn('t1')
  r.record('t1', 'finished')
  r.state.enabled = false
  await r.flush()
  r.state.enabled = true
  await r.flush()
  assert.equal(r.sent.length, 0)
})

test('deleting a synced chat deletes the copy, even after sync is turned off', async t => {
  const r = rig(t)
  r.turn('t1')
  r.record('t1', 'finished')
  await r.flush()
  r.state.enabled = false
  r.outbox.deleteChat('chat')
  r.outbox.deleteChat('never-synced')
  await r.flush()
  assert.deepEqual(r.sent.slice(1), [{ path: '/v1/history/delete', body: { version: 1, chatId: 'chat' } }])
})

test('says what the person is being asked', () => {
  assert.equal(attentionFor('p', { request: { questions: [{ question: 'Which one?' }], summary: 's' } }).text, 'Which one?')
  assert.equal(attentionFor('p', { request: { summary: 'Run `npm install`' } }).text, 'Run `npm install`')
  assert.equal(attentionFor('p', { toolName: 'Bash' }).text, 'Approve Bash')
  assert.equal(attentionFor('p', {}).text, 'Waiting for your answer')
})

/** The real service methods, without the Electron startup around them. */
function serviceMethods(names: string[], globals: Record<string, unknown>) {
  const source = ts.createSourceFile('s.ts', readFileSync(new URL('../../src/main/lib/chat/chat-turn-service.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const service = source.statements.find((node): node is ts.ClassDeclaration => ts.isClassDeclaration(node) && node.name?.text === 'ChatTurnService')
  const helpers = source.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === 'turnStatusFromEnd')
  const methods = names.map(name => service?.members.find(node => node.name?.getText(source) === name)?.getText(source))
  const code = ts.transpileModule(`${helpers.map(node => node.getText(source)).join('\n')} class Service { ${methods.join('\n')} } new Service()`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  return vm.runInNewContext(code, { console, ...globals })
}

test('every way a turn ends is reported', async () => {
  const replaced = steerServiceFixture()
  replaced.replace()
  assert.deepEqual(replaced.reported, ['stopped'])
  for (const [end, status] of [[{ ok: true }, 'finished'], [{ ok: false, reason: 'error' }, 'failed'], [{ ok: false, reason: 'aborted' }, 'stopped']] as const) {
    const reported: string[] = []
    const reachedEnd = new Error('the rest of the method is not under test')
    const service = Object.assign(serviceMethods(['finalizeTurn'], {
      logChatSendDebug() {}, buildStoppedChatStatusNoticePayload: () => ({}), getStoppedChatStatusEventId: () => 'x', selectHarnessFailureDetails: () => null,
    }), {
      async appendWorktreeSnapshotChanges() {}, appendServiceEvent() {}, cancelPendingPermissions() {}, journal: { completeTurn() {} },
      reportHistory: (_: unknown, value: string) => { reported.push(value) },
      host: { emitHostEffect() { throw reachedEnd } },
    })
    await assert.rejects(service.finalizeTurn({ startedAt: 0 }, end), reachedEnd)
    assert.deepEqual(reported, [status])
  }
})

test('a turn is reported only when sync is on and it is not private', t => {
  const r = rig(t)
  const effects: unknown[] = []
  const service_ = Object.assign(serviceMethods(['reportHistory'], { attentionFor }), {
    outbox: r.outbox, host: { emitHostEffect: (effect: unknown) => effects.push(effect) },
  })
  r.turn('t1')
  const active = { conversationId: 'chat', turnId: 't1', source: 'codex-bridge', cwd: '/work', pendingPermissions: new Map([['p', { request: { summary: 'Run ls' } }]]) }
  service_.reportHistory({ ...active, host: { syncHistory: false } }, 'finished')
  service_.reportHistory({ ...active, host: { syncHistory: true, privateBrowsing: true } }, 'finished')
  assert.deepEqual([r.outbox.pending(10), effects], [[], []])
  service_.reportHistory({ ...active, host: { syncHistory: true } }, 'needs_input')
  assert.equal(r.outbox.pending(10)[0]?.attention?.text, 'Run ls')
  assert.equal(effects.length, 1)
})
