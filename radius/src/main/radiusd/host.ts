import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'
import type { BrowserHarnessRpcEndpoint } from '../lib/browser-use/rpc'
import type { RadiusProductSkillRuntimeContext } from '../lib/skills/skills-service'

/** Desktop capabilities captured at admission. Never persisted with the turn. */
export interface TurnContext {
  cwd: string
  environment: Record<string, string>
  secretValues: Record<string, string>
  browserHarnessRpc: BrowserHarnessRpcEndpoint
  radiusProductSkills?: RadiusProductSkillRuntimeContext
  privateBrowsing: boolean
}

export type HostEffect =
  | { type: 'started'; conversationId: string; provider: string; context: RadiusAgentHostBrowserHarnessContext }
  | { type: 'ended'; requestId: string; ok: boolean }
  | { type: 'stall'; report: import('../lib/observability/agent-turn-stall-monitor').TurnStallReport }
  | { type: 'compacted'; requestId: string }
  | { type: 'notify'; channel: string; payload: unknown }

const hosts = new Set<(effect: HostEffect) => void>()
export function observeHostEffects(send: (effect: HostEffect) => void) {
  hosts.add(send)
  return () => hosts.delete(send)
}
export function emitHostEffect(effect: HostEffect) {
  for (const host of hosts) host(effect)
}
export function hasDesktop() {
  return hosts.size > 0
}
