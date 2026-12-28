import { isAbsolute } from 'node:path'
import {
  decodeChatCursor,
  encodeChatCursor,
  type RadiusAutomationCommand,
  type RadiusAutomationErrorCode,
  type RadiusChatCursor,
  type RadiusChatEventsPage,
  type RadiusChatStatus,
} from '@sandbox-technologies/radius-cli/protocol'
import type { CloudHistoryChatSummary } from '@inspector/contracts/cloud-history'
import type { BrowserShellPermissionReplyResponse } from '@shared/chat/contracts'

import type { ChatConversationJournalPage } from '@main/lib/chat/chat-turn-service'

/** What chat automation needs from the turn service; narrow so it can be faked. */
export interface ChatAutomationHost {
  syncedChats: (project?: string) => Promise<CloudHistoryChatSummary[]>
  pullChat: (chatId: string, projectPath: string) => Promise<{ conversationId: string; projectPath: string; added: number }>
  cancelConversation: (conversationId: string) => void
  readConversationJournal: (
    conversationId: string,
    after: { turnId: string; seq: number } | null,
    limit: number,
  ) => ChatConversationJournalPage | null | Promise<ChatConversationJournalPage | null>
  replyToPermission: (payload: {
    decision: 'allow_once' | 'deny'
    guidance?: string
    permissionId: string
    requestId: string
  }) => Promise<BrowserShellPermissionReplyResponse>
}

const DEFAULT_EVENT_LIMIT = 500
const MAX_EVENT_LIMIT = 5_000

function failure(code: RadiusAutomationErrorCode, message: string, details?: Record<string, unknown>): Error {
  return Object.assign(new Error(message), { code, ...(details ? { details } : {}) })
}

function conversationIdOf(command: RadiusAutomationCommand): string {
  const conversationId = command.subject?.trim()
  if (!conversationId) throw failure('INVALID_REQUEST', `chat ${command.verb} requires a conversation id`)
  return conversationId
}

function statusOf(conversationId: string, page: ChatConversationJournalPage): RadiusChatStatus {
  return {
    activeTurnId: page.activeTurnId,
    conversationId,
    pendingPermissions: page.pendingPermissions.map(({ permissionId, toolName, turnId }) => ({
      permissionId,
      ...(toolName ? { toolName } : {}),
      turnId,
    })),
    turns: page.turns.map((turn) => ({
      id: turn.id,
      status: turn.status,
      ...(turn.error ? { error: turn.error } : {}),
    })),
  }
}

async function requirePage(
  host: ChatAutomationHost,
  conversationId: string,
  after: { turnId: string; seq: number } | null,
  limit: number,
): Promise<ChatConversationJournalPage> {
  const page = await host.readConversationJournal(conversationId, after, limit)
  if (!page) {
    throw failure('CHAT_NOT_FOUND', `No conversation ${conversationId} has run a turn here`, { conversationId })
  }
  return page
}

/** True for the chat verbs the main process answers itself; `send` belongs to the window. */
export function isMainChatCommand(command: RadiusAutomationCommand): boolean {
  return command.resource === 'chat'
    && ['events', 'status', 'approve', 'deny', 'cancel', 'synced', 'pull'].includes(command.verb)
}

export async function executeChatCommand(
  command: RadiusAutomationCommand,
  host: ChatAutomationHost,
): Promise<unknown> {
  if (command.verb === 'synced') {
    return (await host.syncedChats(command.subject?.trim() || undefined)).map((chat) => ({
      id: chat.chatId, title: chat.title, agent: chat.agent, project: chat.projectKey, computer: chat.machineName,
      status: chat.status, at: new Date(chat.statusAtMs).toISOString(),
    }))
  }
  const conversationId = conversationIdOf(command)

  if (command.verb === 'pull') {
    const projectPath = command.options?.projectPath
    if (typeof projectPath !== 'string' || !isAbsolute(projectPath)) {
      throw failure('INVALID_REQUEST', 'chat pull requires --project-path')
    }
    return await host.pullChat(conversationId, projectPath)
  }

  if (command.verb === 'status') {
    return statusOf(conversationId, await requirePage(host, conversationId, null, 0))
  }

  if (command.verb === 'events') {
    const afterValue = command.options?.after
    const after = typeof afterValue === 'string' && afterValue ? decodeChatCursor(afterValue) : null
    if (typeof afterValue === 'string' && afterValue && !after) {
      throw failure('INVALID_REQUEST', `--after is not a cursor from chat events: ${afterValue}`)
    }
    const requested = command.options?.limit
    const limit = typeof requested === 'number' && Number.isFinite(requested)
      ? Math.max(1, Math.min(MAX_EVENT_LIMIT, Math.floor(requested)))
      : DEFAULT_EVENT_LIMIT
    const page = await requirePage(host, conversationId, after, limit)
    const events = page.events.map((event) => ({
      ...event,
      cursor: encodeChatCursor(event.turnId, event.seq),
    })) as RadiusChatEventsPage['events']
    // Keep the caller's cursor when nothing new arrived, unless it named a turn
    // that no longer exists: then the next read starts over, as this one did.
    const cursorStillValid = after !== null && page.turns.some((turn) => turn.id === after.turnId)
    const cursor: RadiusChatCursor | null = events.at(-1)?.cursor
      ?? (cursorStillValid && after ? encodeChatCursor(after.turnId, after.seq) : null)
    const result: RadiusChatEventsPage = {
      ...statusOf(conversationId, page),
      cursor,
      events,
      truncated: page.truncated,
    }
    return result
  }

  if (command.verb === 'cancel') {
    const page = await requirePage(host, conversationId, null, 0)
    host.cancelConversation(conversationId)
    return { cancelled: page.activeTurnId !== null, conversationId }
  }

  if (command.verb === 'approve' || command.verb === 'deny') {
    const page = await requirePage(host, conversationId, null, 0)
    const requestedId = command.values?.[0]?.trim()
    if (page.pendingPermissions.length === 0) {
      throw failure('COMMAND_CONFLICT', 'This conversation is not waiting for a permission answer', { conversationId })
    }
    if (!requestedId && page.pendingPermissions.length > 1) {
      throw failure('INVALID_REQUEST', 'Several permission prompts are waiting: name the one to answer', {
        permissionIds: page.pendingPermissions.map((pending) => pending.permissionId),
      })
    }
    const pending = requestedId
      ? page.pendingPermissions.find((candidate) => candidate.permissionId === requestedId)
      : page.pendingPermissions[0]
    if (!pending) {
      throw failure('COMMAND_CONFLICT', `No permission prompt ${requestedId} is waiting`, {
        permissionIds: page.pendingPermissions.map((candidate) => candidate.permissionId),
      })
    }
    const guidance = typeof command.options?.guidance === 'string' ? command.options.guidance : undefined
    // One prompt, once: a standing "always allow" is granted at the Mac itself.
    const decision = command.verb === 'approve' ? 'allow_once' : 'deny'
    const response = await host.replyToPermission({
      decision,
      ...(guidance ? { guidance } : {}),
      permissionId: pending.permissionId,
      requestId: pending.requestId,
    })
    if (!response.ok) {
      throw failure('COMMAND_CONFLICT', response.error, { conversationId })
    }
    return { conversationId, decision, permissionId: pending.permissionId }
  }

  throw failure('CAPABILITY_UNAVAILABLE', `Unsupported chat command: ${command.verb}`)
}
