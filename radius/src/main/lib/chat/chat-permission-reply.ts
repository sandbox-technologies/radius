import { respondToRuntimeManagedAgentPermission } from '@main/lib/agent-runtime/extensions/service'
import { resolvePermissionReply } from '@main/lib/agent-runtime/permission-router'
import type {
  BrowserShellPermissionReplyPayload,
  BrowserShellPermissionReplyResponse,
} from '@shared/chat/contracts'

import { chatTurnService } from './chat-turn-service'

/**
 * Delivers one answer to a permission prompt and journals it. Every way of
 * answering goes through here: the chat surface over IPC, and the Radius CLI
 * (so also another Mac) over the automation socket.
 */
export async function replyToChatPermission(
  payload: BrowserShellPermissionReplyPayload,
): Promise<BrowserShellPermissionReplyResponse> {
  try {
    const { replyToSubagentPermission } = await import('./subagent-store')
    const child = replyToSubagentPermission(payload)
    if (child) return child.ok ? { ok: true } : { ok: false, error: child.error ?? 'Child permission was not accepted.' }
    const provider = await chatTurnService.pendingPermissionProvider(payload.requestId, payload.permissionId)
    if (!provider) {
      return { ok: false, error: 'This request is no longer awaiting a response.' }
    }
    const handledByHarness = await respondToRuntimeManagedAgentPermission(provider, payload)
    const handledLocally = handledByHarness ? false : resolvePermissionReply(payload)
    if (!handledByHarness && !handledLocally) {
      return { ok: false, error: 'The agent did not accept this response. Please try again.' }
    }
    if (!await chatTurnService.recordPermissionResolved(payload)) {
      return { ok: false, error: 'The request closed before its response could be recorded.' }
    }
    return { ok: true }
  } catch (error) {
    console.warn('[agent-harness] failed to relay permission response', error)
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Failed to send the response to the agent.',
    }
  }
}
