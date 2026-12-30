import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import * as canonical from '@inspector/chat-core/agent/canonical-radius-events'
import { unwrapModuleNamespace } from '../../src/main/lib/module-interop.ts'
import { openAgentChatDatabase } from '../../src/main/lib/chat/chat-sqlite.ts'
import { openChatTurnJournal } from '../../src/main/lib/chat/chat-turn-journal.ts'
import * as indexes from '../../src/main/lib/chat/chat-turn-index-assignment.ts'
import { providerHistory } from '../../src/main/lib/chat/provider-history.ts'

const { createCanonicalRadiusAgentEvent } = unwrapModuleNamespace(canonical)
// Exercise the service methods without importing desktop startup or launching a provider.
const source = ts.createSourceFile('chat-turn-service.ts', readFileSync(new URL(
  '../../src/main/lib/chat/chat-turn-service.ts', import.meta.url,
), 'utf8'), ts.ScriptTarget.Latest, true)
const service = source.statements.find((node): node is ts.ClassDeclaration =>
  ts.isClassDeclaration(node) && node.name?.text === 'ChatTurnService')!
const methods = ['startTurn', 'persist', 'appendServiceEvent', 'runningTurns'].map(name =>
  service.members.find(node => node.name?.getText(source) === name)!.getText(source))
const code = ts.transpileModule('class Service {' + methods.join('\n') + '} new Service()', {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText

for (const fault of ['turn', 'event', 'ignore', 'none']) {
  test('retry admission before launch: ' + fault, async t => {
    const root = mkdtempSync(join(tmpdir(), 'retry-admission-'))
    const dbPath = join(root, 'chat.sqlite')
    const database = openAgentChatDatabase({ dbPath })
    const journal = openChatTurnJournal({ db: database, blobDir: join(root, 'blobs') })
    const reader = openAgentChatDatabase({ dbPath })
    t.after(() => {
      reader.close?.()
      database.close?.()
      rmSync(root, { recursive: true, force: true })
    })
    const message = (id: string) => ({ role: 'user', id, parts: [{ type: 'text', text: id }] })
    journal.createTurn({ id: 'previous', requestId: 'previous', conversationId: 'chat',
      status: 'completed', model: 'local', createdAt: 1, activeTurnIndex: 1 })
    journal.appendEvents([createCanonicalRadiusAgentEvent({
      turnId: 'previous', conversationId: 'chat', runId: 'previous', seq: 1, source: 'pi',
      kind: 'turn.started', payload: { userMessage: message('original') },
    })])
    journal.flushAll()
    if (fault !== 'none') {
      const table = fault === 'turn' ? 'turns' : 'events'
      const action = fault === 'ignore' ? 'IGNORE' : "ABORT, 'disk fault'"
      database.exec(`CREATE TEMP TRIGGER reject BEFORE INSERT ON ${table} BEGIN SELECT RAISE(${action}); END`)
    }
    const saved: { selection: { permissionMode?: string } }[] = []
    const state = { timers: 0, starts: 0, launches: 0, snapshots: 0, activity: 0 }
    const instance = vm.runInNewContext(code, {
      ...indexes, database, journal, randomUUID, providerHistory, createCanonicalRadiusAgentEvent,
      history: { touch: (_identity: unknown, _now: number, _title: unknown, runtime: typeof saved[number]) => { saved.push(runtime) } }, summarizeStartRequest() {}, logChatSendDebug() {},
      blockedWorkspaceActivity: () => false, activeTurnSourceForRequest: () => 'pi',
      // The folder guard runs before admission; a live cwd keeps it out of the way.
      missingProjectFolderError: () => null,
      modelIdForRequest: () => 'local', runIdPrefixForSource: () => 'pi',
      remoteHostForTurn: () => null, createTurnStallState: () => ({}),
      captureTurnWorktreeSnapshot: async () => { state.snapshots++; return null },
      setInterval: () => { state.timers++; return { unref() {} } }, HEARTBEAT_INTERVAL_MS: 1,
      transcriptCapabilitiesForSource: () => undefined, isTerminalTurnEventKind: () => false,
      noteTurnActivity: () => { state.activity++ }, turnStallContext: () => ({}),
    })
    const messages = () => providerHistory(reader, 'chat').map(m => m.id)
    Object.assign(instance, {
      journal, activeByRequestId: new Map(), activeByTurnId: new Map(),
      planContinuationRuntimeGate: { consume: () => ({}) },
      begin() { state.starts++ },
      reportHistory() {},
      launch(active: { nextSeq: number }) {
        state.launches++
        if (fault === 'none') {
          assert.deepEqual(messages(), ['edited'])
          assert.equal(active.nextSeq, 2)
        }
      },
    })
    const request = { requestId: 'retry', conversationId: 'chat', context: { identity: {}, runtime: { permissionMode: 'default' } }, selectedPermissionMode: 'ask',
      request: { replacesMessageId: 'original', messages: [message('edited')] } }
    const start = () => instance.startTurn(request, { cwd: root, privateBrowsing: true })
    if (fault !== 'none') {
      await assert.rejects(start, /disk fault|not inserted/)
      assert.deepEqual(messages(), ['original'])
      assert.equal(instance.runningTurns('chat').length, 0)
      assert.deepEqual(state, { timers: 0, starts: 0, launches: 0, snapshots: 0, activity: 0 })
    } else {
      const result = await start()
      assert.equal(result.ok, true)
      assert.equal(saved[0].selection.permissionMode, 'ask', 'A provider fallback must not replace the saved choice')
      assert.equal(request.context.runtime.permissionMode, 'default', 'The provider still runs with a mode it supports')
      const repeated = await start()
      assert.equal(repeated.ok, true)
      assert.equal(repeated.turnId, result.turnId)
      const newRequest = await instance.startTurn({ ...request, requestId: 'new-request' }, { cwd: root, privateBrowsing: true })
      assert.equal(newRequest.ok, false)
      assert.match(newRequest.error, /no longer exists/)
      assert.deepEqual(state, { timers: 1, starts: 1, launches: 1, snapshots: 1, activity: 1 })
      journal.flushAll()
      assert.equal(journal.getEventsAfter(result.turnId, 0).length, 1)
    }
  })
}
