import type { ChatMessage, ChatMessagePart } from '@inspector/contracts'
import type { AgentEvent, CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import * as canonicalEventsModule from '@inspector/chat-core/agent/canonical-radius-events'
const { visibleCanonicalRadiusEvents, projectCanonicalRadiusEventToAgentEvents } = (Reflect.get(canonicalEventsModule, 'default') ?? canonicalEventsModule) as typeof canonicalEventsModule
import type {
  BrowserShellChatEndPayload,
  BrowserShellChatTurnStartRequest,
} from '@shared/chat/contracts'

import {
  SqliteChatHistoryStore,
  type SqliteChatHistoryMessage,
} from './chat-history-store.ts'

let defaultStore: SqliteChatHistoryStore | null = null

const CHAT_HISTORY_TRANSCRIPT_PROJECTION_VERSION = 1
const CHAT_HISTORY_ASSISTANT_TEXT_MODE = 'final-visible-segment'

function getDefaultStore(): SqliteChatHistoryStore {
  defaultStore ??= new SqliteChatHistoryStore()
  return defaultStore
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function eventSegmentId(event: CanonicalRadiusAgentEvent): string {
  return typeof event.payload.itemId === 'string'
    ? event.payload.itemId
    : event.parentId ?? event.eventId
}

function finalAssistantSegmentFromEvents(events: CanonicalRadiusAgentEvent[]): { text: string; runId: string } | null {
  const order: string[] = []
  const seen = new Set<string>()
  const finalText = new Map<string, string>()
  const deltaText = new Map<string, string[]>()
  const runIds = new Map<string, string>()

  for (const event of visibleCanonicalRadiusEvents(events)) {
    if (event.kind !== 'message.delta' && event.kind !== 'message.completed') continue
    const key = eventSegmentId(event)
    if (!seen.has(key)) {
      seen.add(key)
      order.push(key)
    }
    const text = typeof event.payload.text === 'string' ? event.payload.text : ''
    if (!text) continue
    runIds.set(key, event.runId)
    if (event.kind === 'message.completed') {
      finalText.set(key, text)
      continue
    }
    const chunks = deltaText.get(key) ?? []
    chunks.push(text)
    deltaText.set(key, chunks)
  }

  // Persist the final visible assistant segment, not every interim preamble.
  // Rich history puts earlier assistant text beside its tool activity inside
  // Worked; concatenating those segments into the durable lightweight message
  // creates a wall of text that later collapses when rich projection arrives.
  for (let index = order.length - 1; index >= 0; index -= 1) {
    const key = order[index]
    const text = (finalText.get(key) ?? (deltaText.get(key) ?? []).join('')).trim()
    const runId = runIds.get(key)
    if (text && runId !== undefined) return { text, runId }
  }
  return null
}

function sanitizeAgentEventForHistory(event: AgentEvent): AgentEvent | null {
  if (event.type !== 'system' && event.type !== 'error') return null
  const { raw: _raw, __adapter: _adapter, ...copy } = event
  return cloneJson(copy)
}

function sanitizeDataPartForHistory(part: Extract<ChatMessagePart, { type: `data-${string}` }>): ChatMessagePart | null {
  if (part.type !== 'data-normalizedAgentEvent') return cloneJson(part)
  const data = part.data as AgentEvent | undefined
  if (!data || typeof data !== 'object') return null
  const sanitized = sanitizeAgentEventForHistory(data)
  return sanitized ? { type: part.type, data: sanitized } : null
}

function sanitizePartForHistory(part: ChatMessagePart): ChatMessagePart | null {
  if (!part || typeof part !== 'object') return null
  const type = (part as { type?: unknown }).type
  if (typeof type === 'string' && type.startsWith('data-')) {
    return sanitizeDataPartForHistory(part as Extract<ChatMessagePart, { type: `data-${string}` }>)
  }
  return cloneJson(part)
}

function sanitizeMessageForHistory(message: ChatMessage): ChatMessage | null {
  if (message.role !== 'user' && message.role !== 'assistant') return null
  const parts = (message.parts ?? [])
    .map(sanitizePartForHistory)
    .filter((part): part is ChatMessagePart => part !== null)
  if (parts.length === 0) return null
  return {
    ...cloneJson({ ...message, parts: [] }),
    parts,
  }
}

function historyMessagesFromRequest(request: BrowserShellChatTurnStartRequest): ChatMessage[] {
  return (request.request.historyMessages ?? request.request.messages ?? [])
    .map((message) => sanitizeMessageForHistory(message))
    .filter((message): message is ChatMessage => message !== null)
}

function sqliteMessagesFromChatMessages(messages: ChatMessage[]): SqliteChatHistoryMessage[] {
  return messages.map((message) => {
    const copy = cloneJson(message)
    const sqliteMessage: SqliteChatHistoryMessage = {
      id: copy.id,
      role: copy.role,
      parts: copy.parts,
    }
    if (copy.metadata !== undefined) sqliteMessage.metadata = copy.metadata
    if (copy.createdAt !== undefined) sqliteMessage.createdAt = copy.createdAt
    return sqliteMessage
  })
}

function eventPartsFromCanonicalEvents(events: CanonicalRadiusAgentEvent[]): ChatMessagePart[] {
  return visibleCanonicalRadiusEvents(events)
    .filter(event => event.kind === 'system.notice' || event.kind === 'turn.error')
    .flatMap(projectCanonicalRadiusEventToAgentEvents)
    .map(sanitizeAgentEventForHistory)
    .filter((event): event is AgentEvent => event !== null)
    .map((event) => ({
      type: 'data-normalizedAgentEvent',
      data: event,
    }))
}

function completedAssistantMessage(
  request: BrowserShellChatTurnStartRequest,
  events: CanonicalRadiusAgentEvent[],
  end: BrowserShellChatEndPayload,
): ChatMessage | null {
  const segment = finalAssistantSegmentFromEvents(events)
  const parts: ChatMessagePart[] = []
  if (segment) parts.push({ type: 'text', text: segment.text })
  parts.push(...eventPartsFromCanonicalEvents(events))
  if (!end.ok && parts.length === 0 && end.message) {
    parts.push({
      type: 'data-normalizedAgentEvent',
      data: {
        type: 'error',
        runId: request.requestId,
        message: end.message,
      },
    })
  }
  if (parts.length === 0) return null
  return {
    id: `assistant-${request.requestId}`,
    role: 'assistant',
    parts,
    metadata: {
      createdAt: Date.now(),
      provider: 'pi',
      model: request.context.runtime.model,
      ...(segment ? { runId: segment.runId } : {}),
      radiusTranscriptProjection: {
        version: CHAT_HISTORY_TRANSCRIPT_PROJECTION_VERSION,
        assistantTextMode: CHAT_HISTORY_ASSISTANT_TEXT_MODE,
      },
    },
  }
}

export async function persistChatTurnStartedHistory(
  request: BrowserShellChatTurnStartRequest,
  store: SqliteChatHistoryStore = getDefaultStore(),
): Promise<void> {
  const messages = historyMessagesFromRequest(request)
  if (messages.length === 0) return
  await store.save({
    scopeId: request.context.identity.scopeId,
    sessionId: request.context.identity.sessionId,
    persistenceRootPath: request.context.identity.persistenceRootPath,
    state: {
      messages: sqliteMessagesFromChatMessages(messages),
      persistence: { updatedAt: Date.now() },
    },
  })
}

export async function persistChatTurnCompletedHistory(
  request: BrowserShellChatTurnStartRequest,
  events: CanonicalRadiusAgentEvent[],
  end: BrowserShellChatEndPayload,
  store: SqliteChatHistoryStore = getDefaultStore(),
): Promise<void> {
  const messages = historyMessagesFromRequest(request)
  // Steers arrive after the original request. The journal records each
  // accepted user message once, before the final assistant reply.
  for (const event of events) {
    if (event.kind !== 'system.notice' || event.payload.presentation !== 'steering') continue
    const message = event.payload.userMessage as ChatMessage | undefined
    if (message?.role === 'user') messages.push(message)
  }
  const assistantMessage = completedAssistantMessage(request, events, end)
  if (assistantMessage) messages.push(assistantMessage)
  if (messages.length === 0) return
  await store.save({
    scopeId: request.context.identity.scopeId,
    sessionId: request.context.identity.sessionId,
    persistenceRootPath: request.context.identity.persistenceRootPath,
    state: {
      messages: sqliteMessagesFromChatMessages(messages),
      persistence: { updatedAt: Date.now() },
    },
  })
}
