import type {
  BrowserShellChatIdentity, BrowserShellChatTurnActiveForConversationResponse, BrowserShellChatTurnStartRequest,
  ConversationRuntimeChoice, ConversationWriteResult,
} from '@shared/chat/contracts'
import type { BrowserShellChatConversationIndexEntry } from '@shared/chat/history-contracts'
import { steerMessageFromRequest } from '@shared/chat/steer-message'
import { call } from './radiusd-client'
import type { TurnContext } from './turn-host'

// After an update, the radiusd that owns a running turn stays until that turn
// ends. It may predate `steerConversation` and `selectRuntime`, so ask it with
// the commands it has. Remove this once every supported update starts from a build that has both.

type OlderCall = (method: string, ...args: unknown[]) => Promise<unknown>

export function createOlderRadiusd(older: OlderCall) {
  const onlyIfUnknown = (error: unknown) => {
    if (!(error instanceof Error) || error.message !== 'Unknown radiusd method') throw error
  }
  return {
    async selectRuntime(error: unknown, { conversationId }: BrowserShellChatIdentity, choice: ConversationRuntimeChoice) {
      onlyIfUnknown(error)
      const { permissionMode, ...runtime } = choice
      const entry = await older('lookupConversation', conversationId) as BrowserShellChatConversationIndexEntry | null
      // A chat that is not indexed yet is saved, with this choice, by the window.
      if (entry && runtime.selection.model) await older('upsertConversations', { conversations: [{ ...entry, runtime }] })
      if (permissionMode) await older('setPermissionMode', conversationId, permissionMode)
    },

    async steerConversation(error: unknown, request: BrowserShellChatTurnStartRequest, host: TurnContext,
      { strict, expectedTurnId }: { strict?: boolean; expectedTurnId?: string }): Promise<ConversationWriteResult> {
      onlyIfUnknown(error)
      const { conversationId, requestId } = request
      if (!strict && expectedTurnId === undefined && request.queue) {
        // The queue keeps the message if this turn cannot take it.
        await older('enqueue', request, host)
        await older('updateQueue', { conversationId, action: 'steer', id: requestId })
        return { ok: true, queued: true }
      }
      const active = await older('activeTurnForConversation', { conversationId }) as BrowserShellChatTurnActiveForConversationResponse
      if (!active.turnId || !active.requestId || (expectedTurnId !== undefined && active.turnId !== expectedTurnId)) {
        return { ok: false, error: expectedTurnId === undefined ? 'No active turn to steer.' : 'This question is no longer accepting answers.' }
      }
      return await older('steerTurn', {
        turnId: active.turnId, requestId: active.requestId, ...steerMessageFromRequest(request),
      }) as ConversationWriteResult
    },
  }
}

export const olderRadiusd = createOlderRadiusd((method, ...args) => Reflect.apply(call, undefined, [method, ...args]))

/** An older radiusd answers a queue command with nothing, or with a boolean. */
export function queueResult(result: unknown): ConversationWriteResult {
  if (result === undefined || result === true) return { ok: true }
  if (result === false) return { ok: false, error: 'Message could not be steered.' }
  return result as ConversationWriteResult
}
