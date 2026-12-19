import { harness } from './image-limit-page-fixture.ts'
import assert from 'node:assert/strict'
import test from 'node:test'

import { ChatCommandResultWaiter } from '../../src/renderer/internal-pages/chat/chat-command-result-waiter.ts'
import { setChatDeliveryReporter, type ChatDeliveryContext } from '../../src/shared/observability/chat-delivery-diagnostics'

test('question timeouts report correlation and operation without the answer or edited-message wording', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const events: Array<{ stage: string; context: ChatDeliveryContext }> = []
  const restore = setChatDeliveryReporter((stage, context) => events.push({ stage, context }))
  const waiter = new ChatCommandResultWaiter(1_000)
  t.after(() => { restore(); waiter.dispose() })
  const pending = waiter.wait('reply-1', { operation: 'question-answer', conversationId: 'chat-1', turnId: 'turn-1' })
  t.mock.timers.tick(1_000)
  const result = await pending
  assert.match(result.error!, /acknowledge your answer/)
  assert.equal(events[0].stage, 'command.ack_timeout')
  assert.deepEqual(events[0].context, { operation: 'question-answer', conversationId: 'chat-1', turnId: 'turn-1',
    clientMessageId: 'reply-1', channel: 'chat:command-result', elapsedMs: 1_000 })
})

test('durable command acceptance requires both conversation and request identity', async () => {
  const waiter = new ChatCommandResultWaiter()
  const pending = waiter.wait('reply-1', { operation: 'question-answer', conversationId: 'chat-1' })
  waiter.reconcile(new Set(['reply-1']), 'other-chat')
  waiter.reconcile(new Set(['other-request']), 'chat-1')
  assert.equal(waiter.settle({ clientMessageId: 'reply-1', ok: true }), true)
  assert.equal((await pending).ok, true)
  const recovered = waiter.wait('reply-2', { operation: 'question-answer', conversationId: 'chat-1' })
  waiter.reconcile(new Set(['reply-2']), 'chat-1')
  assert.equal((await recovered).ok, true)
  waiter.dispose()
})

test('an optimistic resubmit snapshot cannot hide a later host rejection', async t => {
  const waiter = new ChatCommandResultWaiter()
  t.after(() => waiter.dispose())
  const pending = waiter.wait('edit-1', { operation: 'resubmit', conversationId: 'chat-1' })
  // The host publishes the replacement before awaiting chatTurnStart. It
  // rolls that replacement back if startup fails, then rejects the command.
  waiter.reconcile(new Set(['edit-1']), 'chat-1')
  waiter.reconcile(new Set(), 'chat-1')
  const rejection = { clientMessageId: 'edit-1', ok: false, error: 'Turn startup failed.' }
  assert.equal(waiter.settle(rejection), true, 'the explicit receipt must still own settlement')
  assert.deepEqual(await pending, rejection)
})

test('chat command waiter resolves the matching host result', async () => {
  const waiter = new ChatCommandResultWaiter()
  const resultPromise = waiter.wait('message-1')

  assert.equal(waiter.settle({ clientMessageId: 'other-message', ok: true }), false)
  assert.equal(waiter.settle({ clientMessageId: 'message-1', ok: true }), true)
  assert.deepEqual(await resultPromise, { clientMessageId: 'message-1', ok: true })
})

test('chat command waiter reports host rejection without losing the reason', async () => {
  const waiter = new ChatCommandResultWaiter()
  const resultPromise = waiter.wait('message-2')

  waiter.settle({ clientMessageId: 'message-2', ok: false, error: 'preflight failed' })
  assert.deepEqual(await resultPromise, {
    clientMessageId: 'message-2',
    ok: false,
    error: 'preflight failed',
  })
})

test('chat command waiter times out when the host never responds', async () => {
  const waiter = new ChatCommandResultWaiter(1)
  const result = await waiter.wait('message-3')

  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /Timed out waiting for the host/)
})

test('context recovery requires an explicit receipt and reports recovery-specific timeouts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const waiter = new ChatCommandResultWaiter(1_000)
  t.after(() => waiter.dispose())
  const pending = waiter.wait('recovery-1', { operation: 'context-recovery', conversationId: 'chat-1' })
  waiter.reconcile(new Set(['recovery-1']), 'chat-1')
  t.mock.timers.tick(1_000)
  assert.match((await pending).error!, /accept conversation recovery/)
  const closing = waiter.wait('recovery-2', { operation: 'context-recovery' })
  waiter.dispose()
  assert.match((await closing).error!, /conversation recovery was accepted/)
})

test('a regular send settles from its own durable message or reports a lost command', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const waiter = new ChatCommandResultWaiter(1000)
  const send = (id: string) => waiter.wait(id, { operation: 'send', conversationId: 'restored' })
  const delivered = send('first')
  const lost = send('second')
  waiter.reconcile(new Set(['second']), 'old')
  waiter.reconcile(new Set(['first']), 'restored')
  t.mock.timers.tick(1000)
  assert.equal((await delivered).ok, true)
  assert.match((await lost).error!, /did not acknowledge your message/)
  waiter.dispose()
})

test('a rejected follow-up can retry the same command without replaying a previous turn', async t => {
  const h = harness()
  t.after(() => h.waiter.dispose())
  const command = { type: 'send' as const, chatId: 'chat', clientMessageId: 'follow-up', text: 'Continue here' }
  h.sandbox.postChatCommand(command)
  h.reject(new Error('Send failed'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.receipts[0].ok, false)
  h.sandbox.recoveryRetryError = {
    chatId: 'chat', message: 'Send failed',
    retrySend: () => h.sandbox.postChatCommand({ ...command, preserveDraft: true }),
  }
  h.sandbox.retry()
  assert.equal(h.sends.length, 2)
  assert.equal(h.firstRetries(), 0)
  assert.equal(h.resubmits.length, 0)
  assert.equal(h.draftClears(), 1)
  h.accept()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.receipts[1].clientMessageId, command.clientMessageId)
  assert.equal(h.receipts[1].ok, true)
})
