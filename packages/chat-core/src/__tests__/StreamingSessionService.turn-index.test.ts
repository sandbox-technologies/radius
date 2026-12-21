import { describe, expect, it } from 'vitest'
import type {
  ChatMessage,
  ChatMessageMetadata,
  ChatRequest,
  ChatTransport,
  UIMessageChunk,
} from '@inspector/contracts'
import { ChatSyncBusImpl } from '../index'
import { StreamingSessionServiceImpl } from '../StreamingSessionService'

function message(role: ChatMessage['role'], text: string, metadata?: ChatMessageMetadata): ChatMessage {
  return {
    id: `${role}-${text}`,
    role,
    parts: [{ type: 'text', text }],
    ...(metadata ? { metadata } : {}),
  }
}

async function* finishStream(): AsyncIterable<UIMessageChunk<ChatMessage, ChatMessageMetadata>> {
  yield { type: 'finish' }
}

describe('StreamingSessionService turn indexes', () => {
  it('does not count restored steering messages as user turns when starting the next run', async () => {
    const requests: ChatRequest<ChatMessage, ChatMessageMetadata>[] = []
    const transport: ChatTransport<
      ChatRequest<ChatMessage, ChatMessageMetadata>,
      ChatMessage,
      ChatMessageMetadata
    > = {
      async send() {
        return new Response(null)
      },
      async sendEvents(request) {
        requests.push(request)
        return finishStream()
      },
    }
    let nextMessageId = 0
    const service = new StreamingSessionServiceImpl<ChatMessage, ChatMessageMetadata>({
      transport,
      hostCapabilities: {},
      syncBus: new ChatSyncBusImpl(),
      messageBuilder: {
        createUserMessage(input) {
          return message('user', input.text, input.metadata)
        },
        createAssistantMessage() {
          nextMessageId += 1
          return {
            id: `assistant-${nextMessageId}`,
            role: 'assistant',
            parts: [],
          }
        },
      },
    })

    service.getOrCreateSession('scope-1', 'session-1')
    service.setMessages('scope-1', 'session-1', [
      message('user', 'what should I work on?'),
      message('assistant', 'Stabilize the current branch.'),
      message('user', 'be less specific', { delivery: 'steer' }),
      message('assistant', 'A few priorities...'),
    ])

    await service.sendMessage('scope-1', 'session-1', { text: 'how about now?' })

    expect(requests).toHaveLength(1)
    expect(requests[0].activeTurnIndex).toBe(1)
    expect(requests[0].messages.filter((item) => item.role === 'user')).toHaveLength(3)

    service.clear()
  })
})
