import type { ChatConversationChange } from '@shared/chat/contracts'
import type { ChatTurnTelemetryStart, ChatTurnTelemetryEnd, TurnMetrics } from '../observability/chat-telemetry/turn-metrics'
import type { RadiusAgentHostBrowserHarnessContext, RadiusAgentHostBrowserHarnessRpcConfig } from '@shared/agent-runtime/agent-host-contracts'
import type { RadiusProductSkillRuntimeContext } from '../skills/skills-service'
import type { TurnStallReport } from '../observability/agent-turn-stall-monitor'
import type { WorkerEvent } from '../agent-runtime/harness-events'
import type { TraceCarrier } from '@inspector/observability'

/** Desktop capabilities captured at admission. Never persisted with the turn. */
export interface TurnContext {
  cwd: string
  environment: Record<string, string>
  secretValues: Record<string, string>
  radiusProductSkills?: RadiusProductSkillRuntimeContext
  privateBrowsing: boolean
  shareTelemetry?: boolean
}

export type HostEffect =
  | { type: 'worker'; event: WorkerEvent }
  | { type: 'daemon-error'; operation: string; code: string }
  | { type: 'started'; conversationId: string; provider: string; context: RadiusAgentHostBrowserHarnessContext; takenOver?: boolean }
  | { type: 'measure'; start: ChatTurnTelemetryStart; requestId: string; trace?: TraceCarrier; share: boolean }
  | { type: 'finish'; turnId: string; end: ChatTurnTelemetryEnd; metrics?: TurnMetrics }
  | { type: 'ended'; requestId: string; ok: boolean }
  | { type: 'stall'; report: TurnStallReport }
  | { type: 'cursor'; turnId: string; label: string }
  | { type: 'compacted'; requestId: string }
  | { type: 'conversation'; change: ChatConversationChange }
  | { type: 'notify'; channel: string; payload: unknown }

export interface TurnHost {
  emitHostEffect(effect: HostEffect): void
  hasDesktop(): boolean
  browserRpc: { ensureStarted(): Promise<RadiusAgentHostBrowserHarnessRpcConfig> }
}
