import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { TurnQueue } from '../../src/main/lib/chat/turn-queue'
import type { TurnContext } from '../../src/main/lib/chat/turn-host'
import type { BrowserShellChatTurnStartRequest } from '../../src/shared/chat/contracts'

function request(requestId: string, conversationId = 'a') {
  return { conversationId, requestId, queue: { id: requestId, text: 'files' },
    request: { attachments: [{ id: 'pdf' }, { id: 'png' }] } } as BrowserShellChatTurnStartRequest
}
const host = { cwd: '/project' } as TurnContext

test('a queued steer retains its identity and files across rejection and duplicate clicks', async () => {
  const attempts: BrowserShellChatTurnStartRequest[] = []
  const result = Promise.withResolvers<{ ok: boolean; error?: string }>()
  const queue = new TurnQueue(() => true, async ({ request }) => {
    attempts.push(request)
    return attempts.length === 1 ? result.promise : { ok: true }
  })
  const message = request('one')
  queue.add(message, host)
  queue.add(request('one'), host)
  const steer = () => queue.update({ conversationId: 'a', action: 'steer', id: 'one' })
  const pending = steer()
  assert.equal((await steer())?.ok, false)
  assert.deepEqual(attempts, [message])
  result.resolve({ ok: false, error: 'rejected' })
  assert.equal((await pending)?.ok, false)
  assert.equal(queue.snapshot('a')?.[0].request.queue?.steerError, 'rejected')
  assert.equal((await steer())?.ok, true)
  assert.equal(attempts[1], message)
  assert.equal(queue.busy, false)
})

test('completion racing a refused steer drains once, in order, without a renderer', async () => {
  const sends: string[] = []
  let running = true
  const result = Promise.withResolvers<{ ok: boolean }>()
  const queue = new TurnQueue(() => running, async ({ request }, steer) => {
    if (steer) return result.promise
    sends.push(request.requestId)
    running = true
    return { ok: true }
  })
  queue.add(request('one'), host)
  queue.add(request('two'), host)
  const steer = queue.update({ conversationId: 'a', action: 'steer', id: 'one' })
  running = false
  await queue.drain('a')
  assert.deepEqual(sends, [])
  result.resolve({ ok: false })
  await steer
  await setImmediate()
  assert.deepEqual(sends, ['one'])
  running = false
  await queue.drain('a')
  assert.deepEqual(sends, ['one', 'two'])
  assert.equal(queue.busy, false)
})

test('failed delivery preserves editable content, clears by project and never blocks another conversation', async () => {
  const queue = new TurnQueue(() => false, async ({ request }) => {
    if (request.requestId === 'bad') throw Error('offline')
    return { ok: true }
  })
  queue.add(request('bad'), host)
  queue.add(request('ok', 'b'), host)
  await setImmediate()
  assert.equal(queue.snapshot('a')?.[0].request.queue?.steerError, 'offline')
  assert.equal(queue.snapshot('b'), undefined)
  assert(queue.matches(cwd => cwd === '/project', true))
  assert(!queue.busy)
})
