import assert from 'node:assert/strict'
import test from 'node:test'

import type { ChatMessage } from '@inspector/contracts'

import {
  getConfirmedUserMessageIds,
  isPendingUserMessageConfirmed,
  type PendingUserMessage,
} from '../../src/renderer/internal-pages/chat/pending-user-message-reconciliation.ts'

function userMessage(
  text: string,
  metadata: ChatMessage['metadata'] = {},
): ChatMessage {
  return {
    id: `user-${text}`,
    role: 'user',
    parts: [{ type: 'text', text }],
    metadata,
  }
}

function pendingMessage(overrides: Partial<PendingUserMessage> = {}): PendingUserMessage {
  return {
    clientMessageId: 'client-1',
    displayText: 'hello',
    createdAt: 1,
    imageAttachments: [],
    ...overrides,
  }
}

test('pending user messages reconcile by clientMessageId even when display text differs from transport text', () => {
  const confirmedClientMessageIds = getConfirmedUserMessageIds([
    userMessage('hello\n\nAttached image:\n1. image.png', { clientMessageId: 'client-1' }),
  ])

  assert.equal(isPendingUserMessageConfirmed(pendingMessage(), confirmedClientMessageIds), true)
})

test('pending user message reconciliation does not treat transport text as identity', () => {
  const confirmedClientMessageIds = getConfirmedUserMessageIds([
    userMessage('hello\n\nAttached image:\n1. image.png'),
  ])

  assert.equal(isPendingUserMessageConfirmed(pendingMessage(), confirmedClientMessageIds), false)
})

test('edits and truncation invalidate user confirmations', () => {
  const user = userMessage('question', { clientMessageId: 'old' })
  const previous = [user, { ...user, role: 'assistant' as const }]
  const ids = getConfirmedUserMessageIds(previous)
  const edited = [userMessage('question', { clientMessageId: 'new' })]
  assert.deepEqual([...getConfirmedUserMessageIds(edited)], ['new'])
  const cleared: ChatMessage[] = []
  assert.equal(getConfirmedUserMessageIds(cleared).size, 0)
  assert.deepEqual([...ids], ['old'])
})
