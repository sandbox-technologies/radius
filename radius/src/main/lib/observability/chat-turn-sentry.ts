import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import { validTraceCarrier, type TraceCarrier } from '@inspector/observability'
import { withSentryMain, type SentryMainSdk } from './sentry-runtime'

type Span = ReturnType<SentryMainSdk['startInactiveSpan']>
type Turn = {
  span: Span
  tools: Map<string, Span>
  attributes: Record<string, string>
  lastSeq: number
  firstOutput: boolean
  startedAt: number
}

/** Canonical host events cover every harness, including external CLIs and hidden chat tabs. */
export class ChatTurnSentryRecorder {
  private readonly turns = new Map<string, Turn>()
  constructor(private readonly sdk: typeof withSentryMain = withSentryMain) {}

  private report(callback: (sdk: SentryMainSdk) => void): void {
    try { this.sdk(callback) } catch { /* Telemetry must not interrupt chat delivery. */ }
  }

  start(input: { turnId: string; conversationId: string; requestId: string; provider: string; model: string; startedAt: number; trace?: TraceCarrier }): void {
    this.report(Sentry => {
      if (this.turns.has(input.turnId)) return
      // A leaked/abandoned operation must not grow process memory indefinitely.
      const oldestTurnId = this.turns.keys().next().value
      if (this.turns.size >= 128 && oldestTurnId) this.finish(oldestTurnId, 'cancelled')
      const attributes = {
        'gen_ai.operation.name': 'invoke_agent',
        'gen_ai.agent.name': input.provider,
        'gen_ai.request.model': input.model,
        'gen_ai.conversation.id': input.conversationId,
        'radius.turn_id': input.turnId,
        'radius.request_id': input.requestId,
        provider: input.provider,
        model: input.model,
      }
      const span = Sentry.continueTrace(validTraceCarrier(input.trace), () => Sentry.startInactiveSpan({
        name: `chat ${input.provider}`, op: 'gen_ai.invoke_agent', forceTransaction: true,
        startTime: input.startedAt / 1000, attributes,
      }))
      this.turns.set(input.turnId, { span, attributes, tools: new Map(), lastSeq: 0, firstOutput: false, startedAt: input.startedAt })
      Sentry.withActiveSpan(span, () => Sentry.logger.info('chat.turn.started', attributes))
    })
  }

  record(turnId: string, events: CanonicalRadiusAgentEvent[]): void {
    const turn = this.turns.get(turnId)
    if (!turn) return
    this.report(Sentry => Sentry.withActiveSpan(turn.span, () => {
      for (const event of events) {
        if (event.seq <= turn.lastSeq) continue
        turn.lastSeq = event.seq
        const p = event.payload
        const dimensions = { provider: turn.attributes.provider, model: turn.attributes.model }
        if (!turn.firstOutput && (event.kind === 'message.delta' || event.kind === 'message.completed')) {
          turn.firstOutput = true
          const elapsedMs = Math.max(0, event.createdAt - turn.startedAt)
          turn.span.setAttribute('gen_ai.response.time_to_first_token', elapsedMs / 1000)
          Sentry.metrics.distribution('chat.host.ttft_ms', elapsedMs, { unit: 'millisecond', attributes: dimensions })
          Sentry.logger.info('chat.turn.first_output', { ...turn.attributes, elapsedMs })
        }
        if (event.kind === 'context.updated') {
          // Providers report usage snapshots with different scopes, not guaranteed turn totals.
          for (const [field, metric] of [['inputTokens', 'input'], ['outputTokens', 'output'], ['cachedTokens', 'cached']] as const) {
            const value = p[field]
            if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue
            Sentry.metrics.distribution(`chat.usage_snapshot.${metric}_tokens`, value, { attributes: dimensions })
            turn.span.setAttribute(`radius.usage_snapshot.${metric}_tokens`, value)
          }
          continue
        }
        if (event.kind !== 'tool.started' && event.kind !== 'tool.completed') continue
        const toolId = typeof p.toolId === 'string' ? p.toolId : event.parentId ?? event.eventId
        const toolName = typeof p.toolName === 'string' ? p.toolName.slice(0, 120) : 'unknown'
        if (event.kind === 'tool.started') {
          if (turn.tools.has(toolId) || turn.tools.size >= 128) continue
          const tool = Sentry.startInactiveSpan({
            name: toolName, op: 'gen_ai.execute_tool', parentSpan: turn.span,
            startTime: event.createdAt / 1000,
            attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': toolName, 'gen_ai.tool.call.id': toolId, 'radius.tool.protocol': typeof p.protocol === 'string' ? p.protocol : 'unknown' },
          })
          turn.tools.set(toolId, tool)
          Sentry.withActiveSpan(tool, () => Sentry.logger.info('chat.tool.started', { ...turn.attributes, toolName, toolId }))
        } else {
          const tool = turn.tools.get(toolId)
          const result = p.result && typeof p.result === 'object' ? p.result as Record<string, unknown> : undefined
          const failed = event.status === 'failed' || result?.isError === true || result?.ok === false || result?.success === false
          const outcome = event.status === 'cancelled' ? 'cancelled' : failed ? 'failed' : 'completed'
          const cancelled = outcome === 'cancelled'
          if (tool) {
            tool.setStatus({ code: failed || cancelled ? 2 : 1, ...(failed || cancelled ? { message: cancelled ? 'cancelled' : 'internal_error' } : {}) })
            tool.setAttribute('radius.outcome', outcome)
            Sentry.withActiveSpan(tool, () => Sentry.logger[failed ? 'error' : 'info']('chat.tool.completed', { ...turn.attributes, toolName, toolId, outcome }))
            tool.end(event.createdAt / 1000)
            turn.tools.delete(toolId)
          }
          Sentry.metrics.count('chat.tool_call_completed', 1, { attributes: { ...dimensions, toolName, outcome } })
        }
      }
    }))
  }

  finish(turnId: string, outcome: 'completed' | 'failed' | 'cancelled' | 'disconnected', completedAt = Date.now()): void {
    const turn = this.turns.get(turnId)
    if (!turn) return
    this.turns.delete(turnId)
    this.report(Sentry => Sentry.withActiveSpan(turn.span, () => {
      for (const span of turn.tools.values()) {
        span.setStatus({ code: 2, message: 'cancelled' })
        span.end(completedAt / 1000)
      }
      // Losing the desktop ends its trace without deciding the turn's outcome.
      if (outcome === 'disconnected') {
        turn.span.setAttribute('radius.disconnected', true)
        turn.span.end(completedAt / 1000)
        return
      }
      turn.span.setAttribute('radius.outcome', outcome)
      turn.span.setStatus({ code: outcome === 'completed' ? 1 : 2, ...(outcome !== 'completed' ? { message: outcome === 'failed' ? 'internal_error' : 'cancelled' } : {}) })
      Sentry.logger[outcome === 'failed' ? 'error' : 'info']('chat.turn.finished', { ...turn.attributes, outcome, activeTools: turn.tools.size })
      Sentry.metrics.count('chat.host.turn', 1, { attributes: { provider: turn.attributes.provider, model: turn.attributes.model, outcome } })
      Sentry.metrics.distribution('chat.host.duration_ms', Math.max(0, completedAt - turn.startedAt), { unit: 'millisecond', attributes: { provider: turn.attributes.provider, outcome } })
      turn.span.end(completedAt / 1000)
    }))
  }
}

export const chatTurnSentryRecorder = new ChatTurnSentryRecorder()
