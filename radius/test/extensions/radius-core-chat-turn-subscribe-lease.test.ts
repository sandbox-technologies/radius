import test from 'node:test'
import assert from 'node:assert/strict'
import { subscribeRadiusCoreBrowserShellPath } from '../../src/renderer/features/radius-core-surfaces/host-api-dispatch.ts'

const tick = () => new Promise(resolve => setTimeout(resolve, 0))
function fixture(granted = true) {
  const calls = { attach: 0, off: 0, detach: [] as unknown[], delivered: 0 }
  const listeners = new Set<(value: unknown) => void>()
  let id = 'chat'
  const shell = {
    onConversation: (conversation: string, _limit: number, _known: unknown, listener: (value: unknown) => void) => {
      assert.equal(conversation, 'chat')
      listeners.add(listener)
      return () => { listeners.delete(listener); calls.off++ }
    },
    chatTurnControlAttach: async () => {
      calls.attach++
      return { ok: granted, active: granted, attachmentId: 'control' }
    },
    chatTurnControlDetach: (request: unknown) => calls.detach.push(request),
  }
  ;(globalThis as { window?: unknown }).window = { browserShell: shell }
  const watch = (surfaceId?: string) => subscribeRadiusCoreBrowserShellPath(
    'agent.conversation', [8], () => { calls.delivered++ }, { surfaceId, chatConversationId: id },
    () => ({ surfaceId, chatConversationId: id }),
  )!
  const emit = (status = 'running') => {
    for (const listener of listeners) listener({ conversationId: 'chat', active: status === 'running' ? { turnId: 'turn', requestId: 'request' } : null, changed: [{ id: 'turn', status }], order: ['turn'] })
  }
  return { calls, watch, emit, navigate() { id = 'other' } }
}

test('overlapping windows share a control lease and release it once on settlement', async () => {
  const { watch, emit, calls } = fixture()
  const first = watch('page')
  const second = watch('page')
  emit()
  await tick()
  assert.equal(calls.attach, 1)
  first()
  first()
  assert.equal(calls.detach.length, 0)
  emit('completed')
  second()
  assert.equal(calls.off, 2)
  assert.deepEqual(calls.detach, [{ turnId: 'turn', conversationId: 'chat', surfaceId: 'page', attachmentId: 'control' }])
})

test('an unmounted surface releases a late grant and ignores a denial', async () => {
  for (const grant of [true, false]) {
    const { watch, emit, calls } = fixture(grant)
    const off = watch('page')
    emit()
    off()
    await tick()
    assert.equal(calls.detach.length, Number(grant))
  }
})

test('no lease for a background observer and no delivery across route changes', () => {
  const { calls, watch, emit, navigate } = fixture()
  const off = watch()
  emit()
  navigate()
  emit()
  off()
  assert.equal(calls.attach, 0)
  assert.equal(calls.delivered, 1)
  assert.throws(() => subscribeRadiusCoreBrowserShellPath('agent.conversation', [8], () => {}), /bound conversation/)
})
