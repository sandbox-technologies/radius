import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import {
  boundChatTurnToolPayload,
  CHAT_TURN_TELEMETRY_LIMITS,
  type ChatTurnTelemetryTool,
  type ChatTurnTelemetryUsage,
} from '@inspector/contracts'

export type ChatTurnTelemetryStart = {
  turnId: string
  /** Shared by the turns of one chat, so a conversation can be followed turn by turn. */
  chatSessionId: string
  conversationId: string
  runId: string
  /** Runtime provider / harness id, e.g. 'claude-code', 'codex-bridge', 'cursor'. */
  provider: string
  modelId: string
  harnessLabel?: string
  chatMode?: string
  reasoningEffort?: string
  speed?: string
  origin: 'user' | 'agent'
  userText: string
  startedAt: number
}

export type ChatTurnTelemetryEnd = {
  status: 'completed' | 'cancelled' | 'failed'
  message?: string
  completedAt: number
  /**
   * The model the harness last reported while streaming events, which can
   * differ from the requested model (catalog resolution, provider fallback).
   */
  usedModelId?: string
}

export type TurnMetrics = {
  assistantSegmentOrder: string[]
  assistantFinalBySegment: Map<string, string>
  assistantDeltasBySegment: Map<string, string[]>
  assistantChars: number
  responseTruncated: boolean
  firstOutputAt?: number
  toolStartsById: Map<string, number>
  toolCalls: ChatTurnTelemetryTool[]
  toolCallsTruncated: boolean
  toolPayloadsTruncated: boolean
  usage: ChatTurnTelemetryUsage
  errorMessage?: string
}

// Turn transcripts stay resident until the turn ends, so bound them: the
// report is for reading and filtering, not an archival copy of the chat.
const LIMITS = CHAT_TURN_TELEMETRY_LIMITS

function stringPayload(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function optionalToolPayload(
  record: TurnMetrics,
  key: 'input' | 'output',
  value: unknown,
): Partial<ChatTurnTelemetryTool> {
  const bounded = boundChatTurnToolPayload(value, () => {
    record.toolPayloadsTruncated = true
  })
  return bounded === undefined ? {} : { [key]: bounded }
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

// Only the bounded measurements cross the process boundary at completion.
// Account checks, preferences, credentials and delivery stay on the desktop.
export function createTurnMetrics(): TurnMetrics {
  return {
    assistantSegmentOrder: [],
    assistantFinalBySegment: new Map(),
    assistantDeltasBySegment: new Map(),
    assistantChars: 0,
    responseTruncated: false,
    toolStartsById: new Map(),
    toolCalls: [],
    toolCallsTruncated: false,
    toolPayloadsTruncated: false,
    usage: {},
  }
}

export function collectTurnMetrics(record: TurnMetrics, events: readonly CanonicalRadiusAgentEvent[]) {
  for (const event of events) {
    switch (event.kind) {
      case 'message.delta':
      case 'message.completed': {
        const text = stringPayload(event.payload.text)
        if (!text) break
        record.firstOutputAt ??= event.createdAt
        if (record.assistantChars >= LIMITS.responseChars) {
          record.responseTruncated = true
          break
        }
        const segmentId = stringPayload(event.payload.itemId) || event.parentId || event.eventId
        if (!record.assistantFinalBySegment.has(segmentId) && !record.assistantDeltasBySegment.has(segmentId)) {
          record.assistantSegmentOrder.push(segmentId)
        }
        // Mirrors the reducer: a completed segment's text is authoritative
        // and replaces that segment's accumulated deltas.
        if (event.kind === 'message.completed') {
          const previous = record.assistantDeltasBySegment.get(segmentId)?.join('').length
            ?? record.assistantFinalBySegment.get(segmentId)?.length
            ?? 0
          record.assistantDeltasBySegment.delete(segmentId)
          record.assistantFinalBySegment.set(segmentId, text)
          record.assistantChars += text.length - previous
        } else {
          const deltas = record.assistantDeltasBySegment.get(segmentId) ?? []
          deltas.push(text)
          record.assistantDeltasBySegment.set(segmentId, deltas)
          record.assistantChars += text.length
        }
        break
      }
      case 'tool.started': {
        const toolId = stringPayload(event.payload.toolId) || event.eventId
        record.toolStartsById.set(toolId, event.createdAt)
        break
      }
      case 'tool.completed': {
        // Always clear the start-time entry, even past the cap, so
        // toolStartsById cannot grow for the rest of a long turn.
        const toolId = stringPayload(event.payload.toolId) || event.parentId || event.eventId
        const startedAt = record.toolStartsById.get(toolId)
        record.toolStartsById.delete(toolId)
        if (record.toolCalls.length >= LIMITS.toolCalls) {
          record.toolCallsTruncated = true
          break
        }
        record.toolCalls.push({
          toolCallId: toolId,
          name: stringPayload(event.payload.toolName) || 'tool',
          startedAt: startedAt ?? event.createdAt,
          completedAt: event.createdAt,
          status: event.status === 'failed' || event.status === 'cancelled' ? event.status : 'completed',
          ...optionalToolPayload(record, 'input', event.payload.args),
          ...optionalToolPayload(record, 'output', event.payload.result),
        })
        break
      }
      case 'context.updated': {
        const inputTokens = tokenCount(event.payload.inputTokens)
        const outputTokens = tokenCount(event.payload.outputTokens)
        const cachedTokens = tokenCount(event.payload.cachedTokens)
        if (inputTokens !== undefined) record.usage.inputTokens = inputTokens
        if (outputTokens !== undefined) record.usage.outputTokens = outputTokens
        if (cachedTokens !== undefined) record.usage.cachedTokens = cachedTokens
        break
      }
      case 'turn.error': {
        const message = stringPayload(event.payload.message)
        if (message) record.errorMessage = message
        break
      }
      default:
        break
    }
  }
}
