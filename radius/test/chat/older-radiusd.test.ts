import assert from 'node:assert/strict'
import test from 'node:test'
import { createOlderRadiusd, queueResult } from '../../src/main/lib/chat/older-radiusd'

const unknown = Error('Unknown radiusd method')
const host = { cwd: '/project' } as never
const image = { id: 'i', originalName: 'a.png', mimeType: 'image/png', attachmentKind: 'image', dataUrl: 'data:image/png;base64,QUJD' }
const request = (extra = {}) => ({
  requestId: 'message', conversationId: 'chat', queue: { id: 'message' },
  request: { imageAttachments: [image], messages: [
    { id: 'm', role: 'user', metadata: { clientMessageId: 'message' }, parts: [{ type: 'text', text: 'hello' }] },
  ] },
  ...extra,
}) as never

function fixture(replies: Record<string, unknown> = {}) {
  const calls: [string, ...unknown[]][] = []
  const older = createOlderRadiusd(async (method, ...args) => {
    calls.push([method, ...args])
    return replies[method]
  })
  return { older, calls, methods: () => calls.map(([method]) => method) }
}

test('a real failure is not retried against the older commands', async () => {
  const { older, calls } = fixture()
  const failure = Error('Lost radiusd connection')
  await assert.rejects(older.steerConversation(failure, request(), host, {}), failure)
  await assert.rejects(older.selectRuntime(failure, { conversationId: 'chat' } as never, { selection: {}, status: 'inheriting' }), failure)
  assert.deepEqual(calls, [])
})

test('steering puts the message in the queue first, so a refusal cannot lose it', async () => {
  const { older, calls } = fixture({ updateQueue: false })
  const message = request()
  assert.deepEqual(await older.steerConversation(unknown, message, host, {}), { ok: true, queued: true })
  assert.deepEqual(calls, [
    ['enqueue', message, host],
    ['updateQueue', { conversationId: 'chat', action: 'steer', id: 'message' }],
  ])
})

test('an answer goes only to the turn that asked, with its images', async () => {
  const active = { ok: true, turnId: 'turn', requestId: 'request' }
  const { older, calls } = fixture({ activeTurnForConversation: active, steerTurn: { ok: true } })
  assert.equal((await older.steerConversation(unknown, request(), host, { expectedTurnId: 'turn' })).ok, true)
  assert.deepEqual(calls[1], ['steerTurn', {
    turnId: 'turn', requestId: 'request', message: 'hello', clientMessageId: 'message',
    metadata: { clientMessageId: 'message' }, images: [{ type: 'image', mimeType: 'image/png', data: 'QUJD' }],
  }])
  const late = fixture({ activeTurnForConversation: { ...active, turnId: 'next' } })
  assert.equal((await late.older.steerConversation(unknown, request(), host, { expectedTurnId: 'turn' })).ok, false)
  assert.deepEqual(late.methods(), ['activeTurnForConversation'])
})

test('a runtime choice is saved and reaches the running session', async () => {
  const entry = { conversationId: 'chat', label: 'Chat' }
  const { older, calls } = fixture({ lookupConversation: entry })
  await older.selectRuntime(unknown, { conversationId: 'chat' } as never,
    { selection: { model: 'm' }, status: 'conversation-scoped', permissionMode: 'auto' })
  assert.deepEqual(calls.slice(1), [
    ['upsertConversations', { conversations: [{ ...entry, runtime: { selection: { model: 'm' }, status: 'conversation-scoped' } }] }],
    ['setPermissionMode', 'chat', 'auto'],
  ])
})

test('queue answers from every radiusd version mean the same thing', () => {
  assert.deepEqual(queueResult(undefined), { ok: true })
  assert.deepEqual(queueResult(true), { ok: true })
  assert.equal(queueResult(false).ok, false)
  assert.deepEqual(queueResult({ ok: false, error: 'x' }), { ok: false, error: 'x' })
})
