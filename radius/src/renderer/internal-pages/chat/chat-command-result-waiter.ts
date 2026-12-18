import type { ChatPageCommandResult } from '@shared/internal-pages/contracts/chat'
import { recordChatDeliveryDiagnostic } from '@shared/observability/chat-delivery-diagnostics'

const DEFAULT_COMMAND_RESULT_TIMEOUT_MS = 30_000

type PendingCommandResult = {
  resolve: (result: ChatPageCommandResult) => void
  timeoutId: ReturnType<typeof setTimeout>
  context: CommandResultContext
}

type CommandResultContext = {
  operation: 'question-answer' | 'resubmit' | 'context-recovery' | 'send'
  conversationId?: string
  turnId?: string
}

export class ChatCommandResultWaiter {
  private readonly pending = new Map<string, PendingCommandResult>()

  constructor(private readonly timeoutMs = DEFAULT_COMMAND_RESULT_TIMEOUT_MS) {}

  wait(clientMessageId: string, context: CommandResultContext = { operation: 'resubmit' }): Promise<ChatPageCommandResult> {
    if (this.pending.has(clientMessageId)) {
      throw new Error(`Already waiting for chat command ${clientMessageId}`)
    }

    const startedAt = Date.now()
    return new Promise((resolve) => {
      const timeoutId = setTimeout(() => {
        this.pending.delete(clientMessageId)
        recordChatDeliveryDiagnostic('command.ack_timeout', {
          ...context, clientMessageId, channel: 'chat:command-result',
          elapsedMs: Date.now() - startedAt,
        })
        resolve({
          clientMessageId,
          ok: false,
          error: context.operation === 'question-answer'
            ? 'Timed out waiting for chat to acknowledge your answer.'
            : context.operation === 'context-recovery'
              ? 'Timed out waiting for the host to accept conversation recovery.'
              : context.operation === 'send'
                ? 'The chat did not acknowledge your message. Check the conversation before retrying.'
                : 'Timed out waiting for the host to accept the edited message.',
        })
      }, this.timeoutMs)
      this.pending.set(clientMessageId, { resolve, timeoutId, context })
    })
  }

  /** New messages and question steers are published only after the host accepts their delivery. */
  reconcile(confirmedIds: ReadonlySet<string>, conversationId: string): void {
    for (const [clientMessageId, pending] of this.pending) {
      // Resubmits publish optimistic replacements before startup succeeds and
      // may roll them back. Their explicit receipt must decide acceptance.
      if (pending.context.operation !== 'question-answer' && pending.context.operation !== 'send') continue
      if (pending.context.conversationId === conversationId && confirmedIds.has(clientMessageId)) {
        this.settle({ clientMessageId, ok: true })
      }
    }
  }

  settle(result: ChatPageCommandResult): boolean {
    const pending = this.pending.get(result.clientMessageId)
    if (!pending) return false
    clearTimeout(pending.timeoutId)
    this.pending.delete(result.clientMessageId)
    pending.resolve(result)
    return true
  }

  dispose(): void {
    for (const [clientMessageId, pending] of this.pending) {
      clearTimeout(pending.timeoutId)
      pending.resolve({
        clientMessageId,
        ok: false,
        error: pending.context.operation === 'question-answer'
          ? 'Chat surface closed before your answer was acknowledged.'
          : pending.context.operation === 'context-recovery'
            ? 'Chat surface closed before conversation recovery was accepted.'
            : 'Chat surface closed before the message was accepted.',
      })
    }
    this.pending.clear()
  }
}
