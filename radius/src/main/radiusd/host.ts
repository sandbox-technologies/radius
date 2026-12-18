import type { ChatTurnTelemetryStart, ChatTurnTelemetryEnd, TurnMetrics } from '../lib/observability/chat-telemetry/chat-turn-recorder'
import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'
import { BrowserHarnessRpcServer, type BrowserHarnessRpcPayload } from '../features/browser-harness/rpc/browser-harness-rpc-core'
import type { Socket } from 'node:net'
import { send, type Request } from './protocol'
import type { RadiusProductSkillRuntimeContext } from '../lib/skills/skills-service'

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
  | { type: 'health'; diagnostic: Parameters<typeof import('../lib/observability/process-health-sentry-adapter').captureProcessHealthDiagnostic>[0] }
  | { type: 'started'; conversationId: string; provider: string; context: RadiusAgentHostBrowserHarnessContext }
  | { type: 'measure'; start: ChatTurnTelemetryStart; requestId: string; trace?: import('@inspector/observability').TraceCarrier; share: boolean }
  | { type: 'finish'; turnId: string; end: ChatTurnTelemetryEnd; metrics?: TurnMetrics }
  | { type: 'ended'; requestId: string; ok: boolean }
  | { type: 'stall'; report: import('../lib/observability/agent-turn-stall-monitor').TurnStallReport }
  | { type: 'cursor'; turnId: string; label: string }
  | { type: 'compacted'; requestId: string }
  | { type: 'notify'; channel: string; payload: unknown }

// Provider workers keep their HTTP endpoint across Electron restarts. Only
// the current desktop may execute calls. Never retry a browser side effect.
let desktop: Socket | undefined
let serial = 0
const pending = new Map<number, (response: BrowserReply) => void>()
type BrowserReply = Extract<Request, { op: 'browserReply' }>
const unavailable = 'Browser unavailable. Reopen Radius to use browser tools.'

export function bindDesktop(socket: Socket | undefined) {
  if (desktop === socket) return
  desktop = socket
  for (const id of pending.keys()) acceptBrowserReply(socket, { op: 'browserReply', id, error: unavailable })
}

export function detachDesktop(socket: Socket) {
  if (desktop === socket) bindDesktop(undefined)
}

export function acceptBrowserReply(socket: Socket | undefined, reply: BrowserReply) {
  if (socket !== desktop) return
  pending.get(reply.id)?.(reply)
  pending.delete(reply.id)
}

export function emitHostEffect(effect: HostEffect) {
  if (desktop && !desktop.destroyed) send(desktop, { effect })
}

export function hasDesktop() {
  return !!desktop && !desktop.destroyed
}

function requestBrowser(payload: BrowserHarnessRpcPayload): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = desktop
    if (!socket || socket.destroyed) return reject(new Error(unavailable))
    const id = ++serial
    send(socket, { browser: payload, id })
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error('Browser request timed out'))
    }, 600_000)
    pending.set(id, ({ error, value }) => {
      clearTimeout(timer)
      if (error) reject(new Error(error))
      else resolve(value)
    })
  })
}

export const browserRpc = new BrowserHarnessRpcServer(requestBrowser)

export async function buildBrowserHarnessPromptHint(context: RadiusAgentHostBrowserHarnessContext | undefined, text: string) {
  if (!hasDesktop()) return ''
  const value = await requestBrowser({ method: 'browser.promptHint', params: { context, text } }).catch(() => '')
  return typeof value === 'string' ? value : ''
}
