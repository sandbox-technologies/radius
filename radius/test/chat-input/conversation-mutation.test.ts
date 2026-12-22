import test from 'node:test'
import assert from 'node:assert/strict'
import { parseConversationMutation } from '../../src/renderer/features/chat/transport/conversation-mutation'
import { toChatPageCommand } from '../../src/renderer/features/tabs/hooks/chat-page-command'

for (const type of ['send', 'steer', 'queue', 'queue-steer', 'queue-remove', 'queue-clear', 'select-runtime', 'cancel']) {
  test(type + ' requires a conversation and is never a chrome command', () => {
    const input = { type, chatId: 'tab', queuedMessageId: 'q', text: 'next', runtime: { model: 'chosen' } }
    assert.equal(toChatPageCommand(input), null)
    assert.equal(parseConversationMutation(input), null)
    assert.equal(parseConversationMutation({ ...input, conversationId: 'id' })?.conversationId, 'id')
  })
}
