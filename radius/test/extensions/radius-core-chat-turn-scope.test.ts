import test from 'node:test'
import assert from 'node:assert/strict'

import { scopeChatRequestArgs, invokeRadiusCoreBrowserShellPath } from '../../src/renderer/features/radius-core-surfaces/host-api-dispatch.ts'

// The host stamps each chat request with the conversation the surface is bound
// to (derived from its own URL), so one surface can never read another
// conversation's raw turn stream. These tests pin that scoping rule.

const ownScope = { chatConversationId: 'conversation-own' }

test('subagent history is scoped to the owning chat surface', () => {
  assert.deepEqual(scopeChatRequestArgs('agent.getSubagents', [{ conversationId: 'other', threadId: 'child' }], ownScope),
    [{ conversationId: 'conversation-own', threadId: 'child' }])
  assert.throws(() => scopeChatRequestArgs('agent.getSubagents', [{}], { chatConversationId: null }))
})

test('non-chat paths pass their args through untouched', () => {
  const args = [{ projectPath: '/repo' }]
  assert.equal(scopeChatRequestArgs('projectGit.status', args, ownScope), args)
})

test('a conversation-scoped chat path without a bound surface is rejected', () => {
  assert.throws(
    () => scopeChatRequestArgs('agent.inspector', [{ turnId: 't' }], { chatConversationId: null }),
    /requires a bound conversation surface/,
  )
  assert.throws(
    () => scopeChatRequestArgs('agent.getSubagents', [{}], undefined),
    /requires a bound conversation surface/,
  )
})


for (const type of ['replyToPermission', 'replyToPlan', 'resolveQuestion', 'send', 'cancel']) {
  test(type + ' rejects a stale or unbound target before dispatch', async () => {
    const input = type === 'send' || type === 'cancel'
      ? { type, conversationId: 'other' } : { type, payload: { conversationId: 'other' } }
    const old = globalThis.window
    Object.assign(globalThis, { window: { browserShell: {} } })
    try {
      await assert.rejects(invokeRadiusCoreBrowserShellPath('agent.mutate', [input], ownScope), /Conversation changed/)
      await assert.rejects(invokeRadiusCoreBrowserShellPath('agent.mutate', [input], { chatConversationId: null }), /bound conversation/)
    } finally {
      Object.assign(globalThis, { window: old })
    }
  })
}
