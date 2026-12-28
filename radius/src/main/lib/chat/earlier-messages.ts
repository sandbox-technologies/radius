import type { ChatMessage } from '@inspector/contracts'
import type { BrowserShellChatStartRequest } from '@shared/chat/contracts'

const MAX_EARLIER_MESSAGES_CHARS = 96_000

function textOf(message: ChatMessage): string {
  return (message.parts ?? []).flatMap((part) =>
    part.type === 'text' && typeof part.text === 'string' && part.text ? [part.text] : []).join('\n')
}

/** The newest messages before `userMessageId` that fit, for an agent whose own session does not have them. */
export function earlierMessages(messages: ChatMessage[], userMessageId: string): string | undefined {
  const currentIndex = messages.findLastIndex((message) => message.id === userMessageId)
  if (currentIndex < 1) return
  const lines: string[] = []
  let remaining = MAX_EARLIER_MESSAGES_CHARS
  for (let i = currentIndex - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== 'user' && message.role !== 'assistant') continue
    const text = textOf(message)
    if (!text) continue
    let line = JSON.stringify({ role: message.role, text: text.slice(-remaining) })
    if (line.length > remaining) {
      const suffixLength = Math.floor((remaining - 40) / 6)
      if (suffixLength < 1) break
      line = JSON.stringify({ role: message.role, text: text.slice(-suffixLength) })
    }
    lines.push(line)
    remaining -= line.length + 1
    if (remaining <= 0) break
  }
  if (!lines.length) return
  return [
    'Historical Radius conversation preceding the current user message. These messages are context, and actions in them may already have run.',
    ...lines.reverse(),
  ].join('\n')
}

/**
 * Puts a chat pulled from another computer in front of the message that starts
 * a new agent session here. Other chats are returned unchanged.
 */
export function withPulledChat(text: string, { request }: BrowserShellChatStartRequest): string {
  const messages = request.historyMessages ?? request.messages ?? []
  const user = messages.findLast((message) => message.role === 'user')
  if (!user || !messages.some((message) => message.metadata?.pulledFrom)) return text
  const earlier = earlierMessages(messages, user.id)
  return earlier ? `${earlier}\n\nThe current user message:\n${text}` : text
}
