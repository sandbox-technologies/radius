import assert from 'node:assert/strict'
import test from 'node:test'
import { createClaudeSessionRuntime, type ClaudeSessionService } from '../../src/main/lib/claude-code/session-runtime-core'
import type { BrowserShellChatEndPayload } from '../../src/shared/chat/contracts'

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function fixture() {
  const events: string[] = []
  let listener: Parameters<ClaudeSessionService['subscribeBackgroundTasks']>[0] | undefined
  const service: Partial<ClaudeSessionService> = {
    subscribeBackgroundTasks(next) { events.push('subscribe'); listener = next; return () => { events.push('unsubscribe'); listener = undefined } },
    async startTurn(input) { events.push(`start:${input.requestId}`) },
    interruptTurn(id) { events.push(`interrupt:${id}`) },
    recordConversationActivity(id) { events.push(`activity:${id}`) },
    async stopSession(id) { events.push(`stop:${id}`) },
    async closeAll() { events.push('close') },
    hasActiveProject: () => false,
    async stopProject(path) { events.push(`stop-project:${path}`); return { stoppedCount: 0, remainingCount: 0 } },
    getBackgroundTasks: () => [],
  }
  const loading = deferred<ClaudeSessionService>()
  let loads = 0
  const errors: unknown[] = []
  const runtime = createClaudeSessionRuntime(() => { loads++; return loading.promise }, error => errors.push(error))
  const input = (id = 'one', cwd = '/project') => ({
    requestId: id, cwd, request: { conversationId: id },
    sink: { end: (result: BrowserShellChatEndPayload) => events.push(`end:${id}:${result.reason}`) },
    onSessionReady: () => events.push(`ready:${id}`),
  } as unknown as Parameters<ClaudeSessionService['startTurn']>[0])
  return { runtime, loading, service: service as ClaudeSessionService, events, errors, input, loads: () => loads,
    emit: () => listener?.({ conversationId: 'one', tasks: [] }) }
}

test('polling, subscriptions, cancellation and unused shutdown do not load the SDK', async () => {
  const f = fixture()
  const release = f.runtime.subscribeBackgroundTasks(() => assert.fail('unused service'))
  f.runtime.recordConversationActivity('one')
  assert.equal(f.runtime.peek(), undefined)
  assert.equal(f.runtime.hasActiveProject('/project'), false)
  assert.deepEqual(await f.runtime.ifStarted(value => value.getBackgroundTasks('one'), []), [])
  f.runtime.interruptTurn('missing')
  await f.runtime.stopSession('missing', 'deleted')
  assert.deepEqual(await f.runtime.stopProject('/project', 'deleted'), { stoppedCount: 0, remainingCount: 0 })
  release()
  await f.runtime.closeAll()
  assert.equal(f.loads(), 0)
  await assert.rejects(f.runtime.run(() => 1), /closed/)
})

test('concurrent demand shares one import and registers observers before operations', async () => {
  const f = fixture(), snapshots: string[] = []
  f.runtime.recordConversationActivity('one'); f.runtime.recordConversationActivity('one')
  const release = f.runtime.subscribeBackgroundTasks(value => snapshots.push(value.conversationId))
  const first = f.runtime.startTurn(f.input())
  const second = f.runtime.run(value => value.getBackgroundTasks('one'))
  await Promise.resolve()
  assert.equal(f.loads(), 1)
  f.loading.resolve(f.service)
  await first; assert.deepEqual(await second, [])
  assert.deepEqual(f.events, ['activity:one', 'activity:one', 'subscribe', 'start:one'])
  f.runtime.recordConversationActivity('two')
  assert.equal(f.events.at(-1), 'activity:two', 'loaded activity remains synchronous')
  f.emit(); release(); f.emit()
  assert.deepEqual(snapshots, ['one'])
  const close = f.runtime.closeAll()
  assert.equal(f.runtime.closeAll(), close)
  await close
  assert.deepEqual(f.events.slice(-2), ['close', 'unsubscribe'])
})

test('cancellation settles a first-use turn without waiting for import or starting it later', async () => {
  const f = fixture()
  const first = f.runtime.startTurn(f.input())
  await Promise.resolve()
  f.runtime.interruptTurn('one'); f.runtime.interruptTurn('one')
  await first
  assert.deepEqual(f.events, ['end:one:aborted', 'ready:one'])
  f.loading.resolve(f.service)
  await f.runtime.run(() => {})
  assert.ok(!f.events.includes('start:one'))
  await f.runtime.closeAll()
})

test('deleting a conversation during import fences only its waiting turn', async () => {
  const f = fixture()
  const first = f.runtime.startTurn(f.input('one'))
  const second = f.runtime.startTurn(f.input('two'))
  const stopping = f.runtime.stopSession('one', 'deleted')
  await first
  f.loading.resolve(f.service)
  await second; await stopping
  assert.ok(!f.events.includes('start:one'))
  assert.ok(f.events.includes('start:two'))
  assert.ok(f.events.includes('stop:one'))
  await f.runtime.closeAll()
})

test('workspace activity includes waiting starts and deletion cancels only descendants', async () => {
  const f = fixture()
  const owned = f.runtime.startTurn(f.input('one', '/project/sub'))
  const other = f.runtime.startTurn(f.input('two', '/project-other'))
  assert.equal(f.runtime.hasActiveProject('/project'), true)
  const stopping = f.runtime.stopProject('/project', 'deleted')
  await owned
  assert.equal(f.runtime.hasActiveProject('/project'), false)
  f.loading.resolve(f.service)
  await other; await stopping
  assert.ok(!f.events.includes('start:one'))
  assert.ok(f.events.includes('start:two'))
  await f.runtime.closeAll()
})

test('quit during import prevents dispatch and closes the late implementation exactly once', async () => {
  const f = fixture()
  const first = f.runtime.startTurn(f.input())
  await Promise.resolve()
  const closing = f.runtime.closeAll()
  await first
  f.loading.resolve(f.service)
  await closing; await f.runtime.closeAll()
  assert.deepEqual(f.events, ['end:one:aborted', 'ready:one', 'close'])
  assert.equal(f.runtime.peek(), undefined)
})

test('import failure is explicit and is not automatically replayed', async () => {
  const f = fixture()
  const first = f.runtime.run(() => assert.fail('must not dispatch'))
  f.loading.reject(Error('SDK unavailable'))
  await assert.rejects(first, /SDK unavailable/)
  await assert.rejects(f.runtime.run(() => 2), /SDK unavailable/)
  assert.equal(f.loads(), 1)
  await f.runtime.closeAll()
})

test('observer exceptions do not prevent another subscriber or subsequent operation', async () => {
  const f = fixture(), received: number[] = []
  f.runtime.subscribeBackgroundTasks(() => { throw Error('subscriber') })
  f.runtime.subscribeBackgroundTasks(() => received.push(1))
  const first = f.runtime.run(() => true)
  f.loading.resolve(f.service); await first
  f.emit(); f.emit()
  assert.deepEqual(received, [1, 1])
  assert.equal(f.errors.length, 2)
  f.runtime.interruptTurn('one')
  assert.equal(f.events.at(-1), 'interrupt:one')
  await f.runtime.closeAll()
})

test('a replaced subscription removed before import receives no late events', async () => {
  const f = fixture()
  f.runtime.subscribeBackgroundTasks(() => assert.fail('removed subscriber'))()
  const first = f.runtime.run(() => true)
  f.loading.resolve(f.service); await first
  f.emit(); await f.runtime.closeAll()
})

test('reentrant quit from a cancelled sink shares the already-published shutdown barrier', async () => {
  const f = fixture(), input = f.input()
  let reentrant: Promise<void> | undefined
  input.sink.end = () => { reentrant = f.runtime.closeAll() }
  const first = f.runtime.startTurn(input)
  await Promise.resolve()
  const close = f.runtime.closeAll()
  assert.equal(reentrant, close)
  f.loading.resolve(f.service)
  await first; await close
  assert.equal(f.events.filter(event => event === 'close').length, 1)
})

test('duplicate waiting request ids fail, and cancelling one does not erase its replacement', async () => {
  const f = fixture()
  const first = f.runtime.startTurn(f.input())
  await assert.rejects(f.runtime.startTurn(f.input()), /already starting/)
  f.runtime.interruptTurn('one'); await first
  const replacement = f.runtime.startTurn(f.input())
  f.loading.resolve(f.service)
  await replacement
  assert.equal(f.events.filter(event => event === 'start:one').length, 1)
  await f.runtime.closeAll()
})
