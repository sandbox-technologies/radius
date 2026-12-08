import assert from 'node:assert/strict'
import test from 'node:test'
import { createChatTurnRuntime } from '../../src/main/lib/chat/chat-turn-runtime-core'
import type { ChatTurnService } from '../../src/main/lib/chat/chat-turn-service'

test('chat runtime import and inactive cleanup do not load the service or open its journal', async () => {
  let loads = 0
  const runtime = createChatTurnRuntime(async () => { loads++; throw Error('not used') })
  runtime.service.cancelTurn({ requestId: 'absent' })
  runtime.service.cancelConversation('absent')
  assert.equal(runtime.service.hasActiveProject('/project'), false)
  assert.deepEqual(await runtime.service.stopProject('/project'), { stoppedCount: 0, remainingCount: 0 })
  await Promise.resolve()
  assert.equal(loads, 0)
})

test('concurrent first uses share one instance, preserve receivers and queue pending cancellation', async () => {
  let loads = 0, resolve!: (value: ChatTurnService) => void
  const calls: unknown[] = []
  const service = {
    readChatBlob(id: string) { assert.equal(this, service); calls.push(['read', id]); return { mimeType: 'text/plain', base64: id } },
    cancelTurn(request: unknown) { assert.equal(this, service); calls.push(['cancel', request]) },
    hasActiveProject: () => true,
    stopProject: async () => ({ stoppedCount: 1, remainingCount: 0 }),
  } as unknown as ChatTurnService
  const runtime = createChatTurnRuntime(() => { loads++; return new Promise(done => { resolve = done }) })
  const first = runtime.service.readChatBlob('first'), second = runtime.service.readChatBlob('second')
  runtime.service.cancelTurn({ requestId: 'pending' })
  await Promise.resolve()
  assert.equal(loads, 1)
  resolve(service)
  assert.deepEqual(await first, { mimeType: 'text/plain', base64: 'first' })
  await second
  assert.deepEqual(calls, [['read', 'first'], ['read', 'second'], ['cancel', { requestId: 'pending' }]])
  assert.equal(runtime.service.hasActiveProject('/project'), true)
  assert.deepEqual(await runtime.service.stopProject('/project'), { stoppedCount: 1, remainingCount: 0 })
  assert.equal(await runtime.get(), service)
})

test('initialization failure is explicit and pending cleanup reports it without retrying construction', async () => {
  const failure = Error('journal failed'), errors: unknown[] = []
  let loads = 0
  const runtime = createChatTurnRuntime(async () => { loads++; throw failure }, error => errors.push(error))
  const first = runtime.service.readChatBlob('blob')
  runtime.service.cancelConversation('pending')
  await assert.rejects(first, error => error === failure)
  await assert.rejects(runtime.get(), error => error === failure)
  assert.deepEqual(errors, [failure])
  assert.equal(loads, 1)
})

for (const byConversation of [false, true]) test(`cancellation during import does not start a later turn (conversation=${byConversation})`, async () => {
  let resolve!: (value: ChatTurnService) => void, starts = 0
  const service = { startTurn: async () => { starts++; return { ok: true } },
    cancelTurn() {}, cancelConversation() {} } as unknown as ChatTurnService
  const runtime = createChatTurnRuntime(() => new Promise(done => { resolve = done }))
  const request = { requestId: 'pending', conversationId: 'conversation' } as Parameters<ChatTurnService['startTurn']>[0]
  const pending = runtime.service.startTurn(request, {} as Parameters<ChatTurnService['startTurn']>[1])
  if (byConversation) runtime.service.cancelConversation('conversation')
  else runtime.service.cancelTurn({ requestId: 'pending' })
  await Promise.resolve()
  resolve(service)
  assert.equal((await pending).ok, false)
  assert.equal(starts, 0)
})

test('workspace activity includes pending starts and deletion waits for their cancellation', async () => {
  let resolve!: (value: ChatTurnService) => void
  const started: string[] = []
  const service = {
    startTurn: async (request: { requestId: string }) => { started.push(request.requestId); return { ok: true } },
    stopProject: async () => ({ stoppedCount: 0, remainingCount: 0 }),
    hasActiveProject: () => false,
  } as unknown as ChatTurnService
  const runtime = createChatTurnRuntime(() => new Promise(done => { resolve = done }), undefined,
    request => request.requestId === 'target' ? '/project/worktree/child' : '/unrelated')
  const request = (requestId: string) => ({ requestId, conversationId: requestId } as Parameters<ChatTurnService['startTurn']>[0])
  const first = runtime.service.startTurn(request('target'), {} as Parameters<ChatTurnService['startTurn']>[1])
  const second = runtime.service.startTurn(request('other'), {} as Parameters<ChatTurnService['startTurn']>[1])
  assert.equal(runtime.service.hasActiveProject('/project/worktree'), true)
  assert.equal(runtime.service.hasActiveProject('/project/other'), false)
  let stopped = false
  const stop = runtime.service.stopProject('/project/worktree').then(result => { stopped = true; return result })
  await Promise.resolve()
  assert.equal(stopped, false)
  resolve(service)
  assert.equal((await first).ok, false)
  assert.equal((await second).ok, true)
  assert.deepEqual(await stop, { stoppedCount: 1, remainingCount: 0 })
  assert.deepEqual(started, ['other'])
  assert.equal(runtime.service.hasActiveProject('/project/worktree'), false)
})

test('cancellation while start is preparing also cancels the eventual native turn receipt', async () => {
  let started!: () => void, finish!: (value: { ok: boolean; turnId: string }) => void
  const entered = new Promise<void>(resolve => { started = resolve }), calls: unknown[] = []
  const service = {
    startTurn: () => { started(); return new Promise(resolve => { finish = resolve }) },
    cancelConversation: (id: string) => calls.push(['conversation', id]),
    cancelTurn: (request: unknown) => calls.push(['turn', request]),
  } as unknown as ChatTurnService
  const runtime = createChatTurnRuntime(async () => service)
  const request = { requestId: 'pending', conversationId: 'conversation' } as Parameters<ChatTurnService['startTurn']>[0]
  const result = runtime.service.startTurn(request, {} as Parameters<ChatTurnService['startTurn']>[1])
  await entered
  runtime.service.cancelConversation('conversation')
  finish({ ok: true, turnId: 'created-late' })
  await result
  assert.deepEqual(calls, [['conversation', 'conversation'], ['turn', { requestId: 'pending', turnId: 'created-late' }]])
})
