import { createTurnMetrics, collectTurnMetrics, type TurnMetrics } from '../observability/chat-telemetry/chat-turn-recorder'
import { recordBrowserTraceEvents, finishBrowserTraceForTurn } from '@main/features/browser-harness/consolidation'
import { discardBrowserTraceForTurn } from '@main/features/browser-harness/consolidation/trace-recorder'
import { TurnQueue } from '../../radiusd/turn-queue'
import { SqliteChatHistoryStore } from './chat-history-store'
import { browserRpc, emitHostEffect, hasDesktop, type TurnContext } from '../../radiusd/host'
import { conversationCommitted } from './conversation-changes'
import type { TurnStallReport } from '../observability/agent-turn-stall-monitor'
import { providerHistory } from './provider-history'
import { openAgentChatDatabase } from './chat-sqlite'
import { randomUUID } from 'node:crypto'
import {
  agentEventToCanonicalRadiusEvents,
  createCanonicalRadiusAgentEvent,
  type AgentEvent,
  type CanonicalRadiusAgentEvent,
  type RadiusAgentEventKind,
} from '@inspector/chat-core'
import {
  CHAT_AUTH_FALLBACK_EVENT,
  CHAT_CONVERSATION_TITLE_UPDATED_EVENT,
  type BrowserShellChatAuthFallbackPayload,
  type BrowserShellChatConversationTitleReplacePolicy,
  type BrowserShellChatConversationTitleSource,
  type BrowserShellChatConversationTitleUpdatedPayload,
  type BrowserShellChatEndPayload,
  type BrowserShellChatTurnCancelRequest,
  type BrowserShellChatTurnActiveForConversationRequest,
  type BrowserShellChatTurnActiveForConversationResponse,
  type BrowserShellChatTurnStartRequest,
  type BrowserShellChatTurnStartResponse,
  type BrowserShellChatTurnSteerRequest,
  type BrowserShellChatTurnSteerResponse,
  type BrowserShellPermissionReplyPayload,
  type BrowserShellPlanReplyPayload,
  type BrowserShellQuestionResolvePayload,
  type BrowserShellPlanReplyResponse,
  type BrowserShellRuntimeProvider,
  PI_RUNTIME_PROVIDER_ID,
} from '@shared/chat/contracts'
import {
  buildStoppedChatStatusNoticePayload,
  getStoppedChatStatusEventId,
} from '@shared/chat/stopped-turn'
import { parseAsyncQuestionReplies } from '@shared/chat/async-question-replies'
import { parsePiRuntimeModelForDefaultProvider } from '@shared/pi/codex-models'
import { PI_DEFAULT_INFERENCE_PROVIDER_ID } from '@shared/pi/inference-providers'
import { CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID } from '@shared/codex/codex-bridge-runtime'
import { CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID } from '@shared/claude-code/claude-code-runtime'
import { CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID } from '@shared/cursor/cursor-agent-runtime'
import {
  blockedWorkspaceActivity,
  isPathWithinWorkspace,
} from '@main/features/worktrees/workspace-activity-guard'
import { cancelPermissionsForRequest } from '@main/lib/agent-runtime/permission-router'
import { browserHarnessContextForTurn } from '../../radiusd/browser-context'
import {
  getAgentHarnessTranscriptCapabilitiesForProvider,
  getRuntimeManagedAgentExtensionForProvider,
} from '@main/lib/agent-runtime/extensions/service.ts'
import { firstTurnPhaseTimer } from '@main/lib/agent-runtime/first-turn-timing.ts'
import type { AgentHarnessTranscriptCapabilities } from '@main/lib/agent-runtime/extensions/plugin-types.ts'
import { debugHarnessRuntime, warnHarnessRuntime } from '@main/lib/agent-runtime/harness-debug-log.ts'
import type {
  RuntimeAgentCanonicalEventInput,
  RuntimeAgentConversationTitleUpdate,
  RuntimeAgentTurnSink,
  RuntimeManagedAgentExtension,
} from '@main/lib/agent-runtime/extensions/types.ts'
import { normalizeProviderImagesForPi } from './image-normalization'
import { prepareSteerFileAttachments } from './steer-file-attachments'
import { chatSteerFileAttachments } from '@shared/chat/steer-attachments'
import {
  checkTurnStall,
  createTurnStallState,
  endTurnStall,
  noteTurnActivity,
  noteTurnDiagnostic,
  type TurnStallContext,
  type TurnStallState,
} from '@main/lib/observability/agent-turn-stall-monitor'
import {
  countNonSteerUserMessages,
  proposedActiveTurnIndex,
  resolveAssignedActiveTurnIndex,
  resolveReplaceActiveTurnIndex,
  stampTurnOnLatestUserMessage,
  stampedActiveTurnIndex,
} from './chat-turn-index-assignment.ts'
import { selectHarnessFailureDetails } from '@shared/chat/harness-failure'
import type {
  RadiusAgentHostBrowserHarnessControlLease,
  RadiusAgentHostImage,
} from '@shared/agent-runtime/agent-host-contracts'
import {
  openChatTurnJournal,
  type ChatTurnJournal,
  type ChatTurnRecord,
  type ChatTurnStatus,
  type ChatTurnFileChangeRecord,
  type ChatTurnFileChangeSummary,
} from './chat-turn-journal'
import { readConversationJournalPage } from './chat-conversation-journal-read.ts'
import { interceptTurn, stopReplayedTurn } from '@main/lib/agent-runtime/extensions/turn-recording'
import { replayNormalizerFactory } from '@main/lib/agent-runtime/extensions/turn-replay-normalizers'
import { getClaudeCodeSessionStore } from '../claude-code/session-map'
import { claudeSessionRuntime } from '../claude-code/session-runtime'
import {
  captureTurnWorktreeSnapshot,
  diffTurnWorktreeSnapshots,
  disposeTurnWorktreeSnapshot,
  type TurnWorktreeSnapshot,
} from './turn-worktree-snapshot'
import { buildPostTurnPlanResolutionEvent } from './plan-reply-persistence'
import { getCodexBridgeThreadStore } from '../codex/thread-map'
import { remoteProjectOf } from '@main/lib/remote-macs/remote-project.ts'
import { journalSafePermissionAnswers } from './permission-reply-persistence'
import {
  harnessProviderForRuntimeModel,
  PlanContinuationRuntimeGate,
} from './plan-continuation-runtime'

const CHAT_SEND_DEBUG_ENABLED =
  process.env.RADIUS_CHAT_DEBUG === '1' ||
  process.env.RADIUS_CHAT_SEND_DEBUG === '1'

const HEARTBEAT_INTERVAL_MS = 15_000
const MAX_HARNESS_CONVERSATION_TITLE_LENGTH = 120

function requestHasUserInput(request: BrowserShellChatTurnStartRequest): boolean {
  return (request.request.messages ?? []).some((message) => {
    if (message.role !== 'user') return false
    const parts = Array.isArray(message.parts) ? message.parts : []
    return parts.some((part) => {
      if (!part || typeof part !== 'object') return false
      const typed = part as { type?: unknown; text?: unknown }
      if (typeof typed.text === 'string') return typed.text.trim().length > 0
      return typeof typed.type === 'string'
    })
  })
}

function latestUserTextFromRequest(request: BrowserShellChatTurnStartRequest): string {
  const messages = request.request.messages ?? []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'user') continue
    const text = (message.parts ?? [])
      .map((part) => {
        if (!part || typeof part !== 'object') return ''
        const typed = part as { type?: unknown; text?: unknown }
        if (typed.type !== 'text' || typeof typed.text !== 'string') return ''
        return typed.text
      })
      .join('\n')
      .trim()
    if (text) return text
  }
  return ''
}

function steerImagesFromRequest(
  request: BrowserShellChatTurnStartRequest,
): NonNullable<BrowserShellChatTurnSteerRequest['images']> | undefined {
  const requestWithAttachments = request.request as { attachments?: unknown; imageAttachments?: unknown }
  const attachments = Array.isArray(requestWithAttachments.imageAttachments)
    ? requestWithAttachments.imageAttachments
    : requestWithAttachments.attachments
  if (!Array.isArray(attachments)) return undefined
  const images = attachments.flatMap((attachment) => {
    if (!attachment || typeof attachment !== 'object') return []
    const typed = attachment as { attachmentKind?: unknown; dataUrl?: unknown; mimeType?: unknown }
    const dataUrl = typeof typed.dataUrl === 'string' ? typed.dataUrl : ''
    const declaredMimeType = typeof typed.mimeType === 'string' ? typed.mimeType : ''
    const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl)
    if (!match) return []
    const mimeType = declaredMimeType || match[1]
    if (
      (typeof typed.attachmentKind === 'string' && typed.attachmentKind !== 'image') ||
      !/^image\//i.test(mimeType)
    ) {
      return []
    }
    return [{
      type: 'image' as const,
      mimeType,
      data: match[2],
    }]
  })
  return images.length > 0 ? images : undefined
}

/**
 * Browser-run traces feed the offline skill consolidation pass. Private
 * browsing turns never record traces — knowledge learned there must not
 * persist into the profile's skills.
 */
function reportTurnStall(report: TurnStallReport) {
  emitHostEffect({ type: 'stall', report })
}

function logChatSendDebug(stage: string, detail: Record<string, unknown> = {}): void {
  if (!CHAT_SEND_DEBUG_ENABLED) return
  console.info('[browser-shell:chat-send-debug]', stage, detail)
}

function warnChatSendDebug(stage: string, detail: Record<string, unknown> = {}): void {
  console.warn('[browser-shell:chat-send-debug]', stage, detail)
}

function logChatTitleDebug(_stage: string, _detail: Record<string, unknown> = {}): void {
  // Intentionally disabled so conversation titles are not printed to main logs.
}

function sanitizeHarnessConversationTitle(title: string): string | null {
  const normalized = title.replace(/\s+/g, ' ').trim()
  if (!normalized) return null
  return normalized.length > MAX_HARNESS_CONVERSATION_TITLE_LENGTH
    ? normalized.slice(0, MAX_HARNESS_CONVERSATION_TITLE_LENGTH).trim()
    : normalized
}

function normalizeHarnessConversationTitleSource(
  source: RuntimeAgentConversationTitleUpdate['source'],
): BrowserShellChatConversationTitleSource {
  const normalized = typeof source === 'string' ? source.trim() : ''
  return normalized || 'harness-native'
}

function normalizeHarnessConversationTitleReplacePolicy(
  policy: RuntimeAgentConversationTitleUpdate['replacePolicy'],
): BrowserShellChatConversationTitleReplacePolicy {
  return policy === 'if-generic' || policy === 'always' || policy === 'if-not-user'
    ? policy
    : 'if-not-user'
}

function summarizeStartRequest(request: BrowserShellChatTurnStartRequest): Record<string, unknown> {
  return {
    requestId: request.requestId,
    conversationId: request.conversationId,
    sessionId: request.sessionId,
    scopeId: request.context.identity.scopeId,
    cwdPath: request.context.identity.cwdPath ?? null,
    projectPath: request.context.identity.projectPath ?? null,
    provider: request.context.runtime.provider,
    model: request.context.runtime.model,
    credentialSource: request.context.runtime.credentialSource ?? null,
    intelligenceLevel: request.context.runtime.intelligenceLevel,
    speed: request.context.runtime.speed,
    agentExecutionMode: request.context.runtime.agentExecutionMode,
    restartPolicy: request.request.restartPolicy ?? null,
    hasUserInput: requestHasUserInput(request),
    latestUserTextLength: latestUserTextFromRequest(request).length,
    imageAttachmentCount: steerImagesFromRequest(request)?.length ?? 0,
  }
}

function activeTurnIndexForRequest(request: BrowserShellChatTurnStartRequest): number | undefined {
  const activeTurnIndex = request.request.activeTurnIndex
  return typeof activeTurnIndex === 'number' && Number.isFinite(activeTurnIndex)
    ? Math.max(0, Math.floor(activeTurnIndex))
    : undefined
}

interface ActiveTurn {
  requestId: string
  conversationId: string
  turnId: string
  runId: string
  modelId: string
  source: BrowserShellRuntimeProvider
  startedAt: number
  host: TurnContext
  metrics?: TurnMetrics
  nextSeq: number
  emittedTerminalEventKinds: Set<ActiveTurnTerminalEventKind>
  cwd: string
  request: BrowserShellChatTurnStartRequest
  phase: ActiveTurnPhase
  steerReadiness?: ReturnType<typeof createSteerReadiness>
  controlLease: RadiusAgentHostBrowserHarnessControlLease
  pendingPermissions: Map<string, PendingPermission>
  worktreeBaselinePromise: Promise<TurnWorktreeSnapshot | null>
  heartbeat: NodeJS.Timeout
  /** Silence tracking: reports a turn with no events for the stall threshold to Sentry. */
  stall: TurnStallState
}

interface PendingPermission {
  toolId?: string
  toolName?: string
  tool?: unknown
  request?: unknown
}

function turnStallContext(active: ActiveTurn): TurnStallContext {
  return {
    requestId: active.requestId,
    turnId: active.turnId,
    runId: active.runId,
    conversationId: active.conversationId,
    provider: active.source,
    model: active.modelId,
    runtimePhase: active.phase,
    pendingPermissionCount: active.pendingPermissions.size,
    subscriberCount: Number(hasDesktop()),
    hostDestroyed: !hasDesktop(),
    browserControlActive: hasDesktop(),
  }
}

function trackPendingPermissionEvent(active: ActiveTurn, event: CanonicalRadiusAgentEvent): void {
  const permissionIdValue = event.payload.permissionId
  const permissionId = typeof permissionIdValue === 'string' ? permissionIdValue : event.eventId
  if (event.kind === 'permission.requested') {
    const toolIdValue = event.payload.toolId
    active.pendingPermissions.set(permissionId, {
      toolId: typeof toolIdValue === 'string' ? toolIdValue : undefined,
      toolName: typeof event.payload.toolName === 'string' ? event.payload.toolName : undefined,
      tool: event.payload.tool,
      request: event.payload.request,
    })
    return
  }
  if (
    event.kind === 'permission.resolved'
    || event.kind === 'permission.expired'
    || event.kind === 'permission.cancelled'
  ) {
    active.pendingPermissions.delete(permissionId)
  }
}

function turnStatusFromEnd(payload: BrowserShellChatEndPayload): Exclude<ChatTurnStatus, 'running'> {
  if (payload.ok) return 'completed'
  if (payload.reason === 'aborted') return 'cancelled'
  return 'failed'
}

type ActiveTurnPhase = 'launching' | 'running' | 'canceling' | 'ended'
type ActiveTurnTerminalEventKind = Extract<RadiusAgentEventKind, 'turn.completed' | 'turn.error'>

function createSteerReadiness() {
  let resolve!: () => void
  const promise = new Promise<void>((accept) => { resolve = accept })
  return { promise, resolve }
}

function isTurnSteerable(active: { phase: ActiveTurnPhase }): boolean {
  return active.phase === 'running'
}

function isTerminalTurnEventKind(kind: RadiusAgentEventKind): kind is ActiveTurnTerminalEventKind {
  return kind === 'turn.completed' || kind === 'turn.error'
}

function remoteHostForTurn(source: BrowserShellRuntimeProvider, id: string, cwd: string): string | undefined {
  if (source === 'claude-code') return getClaudeCodeSessionStore().getTurnRemoteHost(id, cwd)
  if (source !== 'codex-bridge') return undefined
  const store = getCodexBridgeThreadStore()
  return store.getLocation(id)?.host ?? (store.getCodexThreadId(id) ? undefined : remoteProjectOf(cwd)?.host)
}

function eventUsesProjectWorktree(kind: RadiusAgentEventKind): boolean {
  return kind === 'file.patch.updated'
    || kind === 'tool.started'
    || kind === 'tool.output.delta'
    || kind === 'tool.completed'
}

/**
 * The harness provider that owns a runtime model id, or undefined for a plain Pi
 * model. The model id is authoritative: it is minted by the model catalog and
 * cannot disagree with itself, whereas `runtime.provider` is a separate piece of
 * state that a renderer surface can leave stale (see the newtab/chat "two sources
 * of truth" bug). When the two disagree we trust the model.
 */
function harnessProviderForModel(model?: string | null): BrowserShellRuntimeProvider | undefined {
  return harnessProviderForRuntimeModel(model)
}

/** Pi is first-party (not a harness extension), so its transcript mode is declared here. */
const PI_TRANSCRIPT_CAPABILITIES: AgentHarnessTranscriptCapabilities = { interleavedTools: 'all' }

/**
 * Transcript presentation capabilities stamped onto `turn.started` so the
 * journal replays each turn with the grouping mode it ran under. Unknown
 * providers get undefined; the transcript falls back to its legacy source map.
 */
function transcriptCapabilitiesForSource(source: string): AgentHarnessTranscriptCapabilities | undefined {
  if (source === PI_RUNTIME_PROVIDER_ID) return PI_TRANSCRIPT_CAPABILITIES
  return getAgentHarnessTranscriptCapabilitiesForProvider(source as BrowserShellRuntimeProvider)
}

function activeTurnSourceForRequest(request: BrowserShellChatTurnStartRequest): BrowserShellRuntimeProvider | null {
  const declaredProvider = request.context.runtime.provider
  const model = request.context.runtime.model?.trim() || request.request.model?.trim()
  // Backstop: reconcile the declared provider against the selected model so a
  // stale/mismatched provider can never route a turn to the wrong harness.
  const modelProvider = harnessProviderForModel(model)
  const provider = modelProvider && modelProvider !== declaredProvider ? modelProvider : declaredProvider
  if (provider === PI_RUNTIME_PROVIDER_ID) {
    debugHarnessRuntime('chat-turn-service:resolve-source', {
      requestId: request.requestId,
      conversationId: request.conversationId,
      provider,
      declaredProvider,
      model: request.context.runtime.model,
      source: provider,
      extensionFound: false,
    })
    return provider
  }
  const extension = getRuntimeManagedAgentExtensionForProvider(provider)
  debugHarnessRuntime('chat-turn-service:resolve-source', {
    requestId: request.requestId,
    conversationId: request.conversationId,
    provider,
    declaredProvider,
    model: request.context.runtime.model,
    source: extension ? provider : null,
    extensionFound: Boolean(extension),
    extensionId: extension?.id ?? null,
  })
  return extension ? provider : null
}

function runIdPrefixForSource(source: BrowserShellRuntimeProvider): string {
  if (source === 'codex-bridge') return 'codex-run'
  if (source === 'claude-code') return 'claude-run'
  if (source === 'cursor') return 'cursor-run'
  if (source === PI_RUNTIME_PROVIDER_ID) return 'pi-run'
  return `${source.replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '') || 'runtime'}-run`
}

function modelIdForRequest(request: BrowserShellChatTurnStartRequest, source: BrowserShellRuntimeProvider): string {
  if (source === 'codex-bridge') {
    return request.context.runtime.model?.trim() || request.request.model?.trim() || CODEX_BRIDGE_DEFAULT_RUNTIME_MODEL_ID
  }
  if (source === 'claude-code') {
    return request.context.runtime.model?.trim() || request.request.model?.trim() || CLAUDE_CODE_DEFAULT_RUNTIME_MODEL_ID
  }
  if (source === 'cursor') {
    return request.context.runtime.model?.trim() || request.request.model?.trim() || CURSOR_AGENT_DEFAULT_RUNTIME_MODEL_ID
  }
  if (source !== PI_RUNTIME_PROVIDER_ID) {
    return request.context.runtime.model?.trim() || request.request.model?.trim() || source
  }
  const selectedModel = parsePiRuntimeModelForDefaultProvider(
    request.context.runtime.model?.trim() || request.request.model?.trim(),
    PI_DEFAULT_INFERENCE_PROVIDER_ID,
  )
  return selectedModel.runtimeModelId
}

function abortActiveRuntimeRun(active: ActiveTurn): void {
  // A turn this process is replaying from a recording (turn-recording.ts) has
  // no harness run to abort: stop the replay, which ends the turn as aborted.
  if (stopReplayedTurn(active.requestId)) return
  const extension = getRuntimeManagedAgentExtensionForProvider(active.source)
  if (extension) {
    void extension.turn.abort({ requestId: active.requestId })
    return
  }
  if (active.source !== PI_RUNTIME_PROVIDER_ID) return
  void import('../pi/pi-runner').then(pi => pi.abortPiRun(active.requestId))
}

export interface ChatConversationJournalPage {
  /** The turn still running in this conversation, if any. */
  activeTurnId: string | null
  events: CanonicalRadiusAgentEvent[]
  /** Permission prompts the agent is waiting on right now. */
  pendingPermissions: Array<{ permissionId: string; requestId: string; toolName?: string; turnId: string }>
  /** True when more events exist past `limit`: read again from the last cursor. */
  truncated: boolean
  turns: ChatTurnRecord[]
}

export class ChatTurnService {
  private readonly activeByRequestId = new Map<string, ActiveTurn>()
  private readonly activeByTurnId = new Map<string, ActiveTurn>()
  private readonly steerAttempts = new WeakMap<ActiveTurn, Map<string, Promise<BrowserShellChatTurnSteerResponse>>>()
  private readonly planContinuationRuntimeGate = new PlanContinuationRuntimeGate()
  private readonly journal: ChatTurnJournal

  constructor(journal: ChatTurnJournal = openChatTurnJournal()) {
    this.journal = journal

  }

  runningTurns(conversationId: string) {
    return [...this.activeByTurnId.values()]
      .filter(turn => turn.conversationId === conversationId)
      .map(({ turnId, requestId }) => ({ turnId, requestId }))
  }

  async startTurn(
    request: BrowserShellChatTurnStartRequest,
    host: TurnContext,
  ): Promise<BrowserShellChatTurnStartResponse> {
    if (request.request.replacesMessageId) {
      const target = providerHistory(database, request.conversationId).find(message =>
        message.role === 'user' && (message.id === request.request.replacesMessageId ||
          message.metadata?.clientMessageId === request.request.replacesMessageId))
      if (typeof target?.metadata?.activeTurnIndex !== 'number') return { ok: false, error: 'The edited message no longer exists.' }
      request.request.activeTurnIndex = target.metadata.activeTurnIndex
      request.request.restartPolicy = 'replace-active'
    }
    const prior = this.journal.getTurnForRequest(request.conversationId, request.requestId)
    if (prior) return { ok: true, requestId: request.requestId, turnId: prior.id, activeTurnIndex: prior.activeTurnIndex }
    const consumedPlanContinuation = this.planContinuationRuntimeGate.consume(request)
    if (consumedPlanContinuation.continuation) {
      const continuedRequest = consumedPlanContinuation.request
      if (continuedRequest !== request) {
        logChatSendDebug('chat-turn-service:plan-continuation-runtime-applied', {
          requestId: request.requestId,
          conversationId: request.conversationId,
          provider: consumedPlanContinuation.continuation.provider,
          previousChatMode: request.context.runtime.chatMode ?? 'agent',
          nextChatMode: consumedPlanContinuation.continuation.chatMode,
        })
        request = continuedRequest
      }
    }
    logChatSendDebug('chat-turn-service:start-turn-received', summarizeStartRequest(request))
    const cwd = host.cwd
    if (blockedWorkspaceActivity(cwd)) {
      return {
        ok: false,
        requestId: request.requestId,
        error: 'This workspace is being deleted and cannot start new activity.',
      }
    }
    const source = activeTurnSourceForRequest(request)
    if (!source) {
      const provider = request.context.runtime.provider
      warnChatSendDebug('chat-turn-service:start-turn-unsupported-runtime', {
        requestId: request.requestId,
        conversationId: request.conversationId,
        provider,
        model: request.context.runtime.model,
      })
      warnHarnessRuntime('chat-turn-service:start-turn-unsupported-runtime', {
        requestId: request.requestId,
        conversationId: request.conversationId,
        provider,
        model: request.context.runtime.model,
      })
      return {
        ok: false,
        requestId: request.requestId,
        error: `unsupported-runtime: Harness unavailable for provider "${provider}".`,
      }
    }
    const modelId = modelIdForRequest(request, source)
    if (source === 'claude-code') {
      // A newer host request supersedes an in-flight retry even before its
      // runtime is attached (for example, while the surface is subscribing).
      claudeSessionRuntime.recordConversationActivity(request.conversationId)
    }
    if (source === 'claude-code' && request.request.restartPolicy === 'replace-active') {
      try {
        await claudeSessionRuntime.run(value => value.prepareRefusalRetry(request))
      } catch (error) {
        return { ok: false, requestId: request.requestId, error: error instanceof Error ? error.message : String(error) }
      }
    }
    const existingActive = [...this.activeByTurnId.values()].find(turn => turn.conversationId === request.conversationId)
    if (existingActive) {
      if (request.request.restartPolicy === 'replace-active') {
        this.cancelActiveTurnForReplacement(existingActive, request.requestId)
      } else {
        if (!isTurnSteerable(existingActive) || existingActive.cwd !== cwd ||
          existingActive.source !== source || existingActive.modelId !== modelId) {
          return { ok: false, error: 'Wait for the current turn to finish or queue this message.' }
        }
        logChatSendDebug('chat-turn-service:start-turn-existing-active', {
          requestId: request.requestId,
          existingRequestId: existingActive.requestId,
          turnId: existingActive.turnId,
          phase: existingActive.phase,
          cwd,
          existingSource: existingActive.source,
          existingModelId: existingActive.modelId,
          requestedSource: source,
          requestedModelId: modelId,
          requestedProvider: request.context.runtime.provider,
          requestedModel: request.context.runtime.model,
        })
        const steerResponse = await this.steerActiveTurnFromStartRequest(existingActive, request)
        if (steerResponse.ok || this.activeByTurnId.has(existingActive.turnId)) {
          return steerResponse
        }
        // The existing turn ended while the steer was in flight and the
        // harness refused it (queue-less harnesses like Codex app-server
        // reject turn/steer after turn completion). Fall through and start a
        // fresh turn so the message is delivered instead of dropped.
        logChatSendDebug('chat-turn-service:start-turn-steer-fallback', {
          requestId: request.requestId,
          endedTurnId: existingActive.turnId,
          error: steerResponse.error ?? null,
        })
      }
    }

    const turnId = `turn-${randomUUID()}`
    const runId = `${runIdPrefixForSource(source)}-${randomUUID()}`
    const now = Date.now()
    const controlLease = { requestId: request.requestId, turnId, token: randomUUID() }
    // radiusd assigns the turn index. The renderer proposes the next
    // ordinal from its own user-message count, which cannot see agent-initiated
    // turns (background follow-ups) that took indexes in this conversation.
    const replaceActive = request.request.restartPolicy === 'replace-active'
    const proposedTurnIndex = proposedActiveTurnIndex(request) ?? activeTurnIndexForRequest(request) ?? 0
    const requestedTurnIndex = request.request.replacesMessageId ? proposedTurnIndex : replaceActive
      ? resolveReplaceActiveTurnIndex({
        stamped: stampedActiveTurnIndex(request),
        requested: proposedTurnIndex,
        latestUserTurnIndex: this.journal.maxUserActiveTurnIndex(request.conversationId),
        userMessageCount: countNonSteerUserMessages(request),
        userTurnCount: this.journal.countUserTurnIndexes(request.conversationId),
      })
      : proposedTurnIndex
    const activeTurnIndex = resolveAssignedActiveTurnIndex({
      requested: requestedTurnIndex,
      maxExisting: this.journal.maxActiveTurnIndex(request.conversationId) ?? -1,
      replaceActive,
    })
    if (activeTurnIndex !== requestedTurnIndex) {
      logChatSendDebug('chat-turn-service:active-turn-index-reassigned', {
        requestId: request.requestId,
        conversationId: request.conversationId,
        requestedTurnIndex,
        activeTurnIndex,
      })
    }
    const input = (request.request.historyMessages ?? request.request.messages ?? []).findLast(m => m.role === 'user' && m.metadata?.delivery !== 'steer')
    if (input) {
      const messages = [...providerHistory(database, request.conversationId, activeTurnIndex), input]
      request = { ...request, request: { ...request.request, messages, historyMessages: messages } }
    }
    request = stampTurnOnLatestUserMessage(request, turnId, activeTurnIndex)
    const remoteHost = remoteHostForTurn(source, request.conversationId, cwd)
    const active: ActiveTurn = {
      requestId: request.requestId,
      conversationId: request.conversationId,
      turnId,
      runId,
      modelId,
      source,
      startedAt: now,
      host,
      nextSeq: 1,
      emittedTerminalEventKinds: new Set(),
      cwd,
      request,
      phase: 'launching',
      ...(source === 'codex-bridge' ? { steerReadiness: createSteerReadiness() } : {}),
      controlLease,
      pendingPermissions: new Map(),
      worktreeBaselinePromise: remoteHost ? Promise.resolve(null) : captureTurnWorktreeSnapshot(cwd).catch((error) => {
        warnChatSendDebug('chat-turn-service:worktree-baseline-failed', {
          requestId: request.requestId,
          turnId,
          projectPath: cwd,
          message: error instanceof Error ? error.message : String(error),
        })
        return null
      }),
      heartbeat: setInterval(() => {
        this.appendServiceEvent(active, 'turn.heartbeat', { message: 'The inference provider is still working.' })
        checkTurnStall(active.stall, turnStallContext(active), reportTurnStall)
      }, HEARTBEAT_INTERVAL_MS),
      stall: createTurnStallState(),
    }
    active.heartbeat.unref()

    this.journal.createTurn({
      remoteHost,
      id: turnId,
      conversationId: request.conversationId,
      requestId: request.requestId,
      status: 'running',
      model: modelId,
      activeTurnIndex,
      ...(request.request.restartPolicy === 'replace-active'
        ? { replaceFromTurnIndex: activeTurnIndex }
        : {}),
      createdAt: now,
    })
    this.activeByRequestId.set(request.requestId, active)
    this.activeByTurnId.set(turnId, active)
    this.begin(active, 'user')
    logChatSendDebug('chat-turn-service:start-turn-created', {
      requestId: request.requestId,
      turnId,
      runId,
      conversationId: request.conversationId,
      cwd,
      modelId,
      source,
      requestedProvider: request.context.runtime.provider,
      requestedModel: request.context.runtime.model,
    })

    const transcript = transcriptCapabilitiesForSource(source)
    this.appendServiceEvent(active, 'turn.started', {
      requestId: request.requestId,
      model: modelId,
      userMessage: (request.request.historyMessages ?? request.request.messages ?? []).findLast(m => m.role === 'user' && m.metadata?.delivery !== 'steer'),
      provider: source,
      ...(transcript ? { transcript } : {}),
    })

    this.launch(active)
    try { history.touch(request.context.identity, now) } catch (error) { console.warn('[radiusd] Conversation index update failed', error) }
    return {
      ok: true,
      requestId: request.requestId,
      turnId,
      activeTurnIndex,
    }
  }

  /**
   * Mint a turn with no renderer originator — used when a harness's background
   * task (backgrounded command, subagent, monitor) finishes after its spawning
   * turn ended and the follow-up needs a visible home in the conversation. The
   * caller drives the returned sink (events + end); the turn persists,
   * steers and cancels like any runtime-extension turn. Returns
   * null when the base request is unusable.
   */
  startAgentInitiatedTurn(args: {
    conversationId: string
    source: BrowserShellRuntimeProvider
    modelId: string
    /** The conversation's last renderer start request, cloned minus user input. */
    baseRequest: BrowserShellChatTurnStartRequest
    reason: 'task-notification' | 'auto-continuation'
  }): {
    requestId: string
    turnId: string
    runId: string
    controlLease: RadiusAgentHostBrowserHarnessControlLease
    sink: RuntimeAgentTurnSink
  } | null {
    const base = args.baseRequest
    if (!base || base.conversationId !== args.conversationId) return null

    const requestId = `agent-init-${randomUUID()}`
    const turnId = `turn-${randomUUID()}`
    const runId = `${runIdPrefixForSource(args.source)}-${randomUUID()}`
    const now = Date.now()
    const host = this.sessionContexts.get(base.context.identity)
    if (!host) return null
    const cwd = host.cwd
    if (blockedWorkspaceActivity(cwd)) return null
    // Slot the turn after the base turn, and after any agent turn already
    // minted from the same base, so replace-boundary pruning stays correct.
    const baseIndex = activeTurnIndexForRequest(base) ?? 0
    const lastIssued = this.journal.maxActiveTurnIndex(args.conversationId) ?? -1
    const activeTurnIndex = Math.max(baseIndex, lastIssued) + 1

    const request: BrowserShellChatTurnStartRequest = {
      ...base,
      requestId,
      request: { ...base.request, messages: [], activeTurnIndex },
    }
    const controlLease = { requestId, turnId, token: randomUUID() }
    const remoteHost = remoteHostForTurn(args.source, args.conversationId, cwd)
    const active: ActiveTurn = {
      requestId,
      conversationId: args.conversationId,
      turnId,
      runId,
      modelId: args.modelId,
      source: args.source,
      startedAt: now,
      host,
      nextSeq: 1,
      emittedTerminalEventKinds: new Set(),
      cwd,
      request,
      phase: 'running',
      controlLease,
      pendingPermissions: new Map(),
      worktreeBaselinePromise: remoteHost ? Promise.resolve(null) : captureTurnWorktreeSnapshot(cwd).catch(() => null),
      heartbeat: setInterval(() => {
        this.appendServiceEvent(active, 'turn.heartbeat', { message: 'The inference provider is still working.' })
        checkTurnStall(active.stall, turnStallContext(active), reportTurnStall)
      }, HEARTBEAT_INTERVAL_MS),
      stall: createTurnStallState(),
    }
    active.heartbeat.unref()

    this.journal.createTurn({
      remoteHost,
      id: turnId,
      conversationId: args.conversationId,
      requestId,
      status: 'running',
      model: args.modelId,
      activeTurnIndex,
      createdAt: now,
    })
    this.activeByRequestId.set(requestId, active)
    this.activeByTurnId.set(turnId, active)
    this.begin(active, 'agent')
    logChatSendDebug('chat-turn-service:agent-initiated-turn-created', {
      requestId,
      turnId,
      runId,
      conversationId: args.conversationId,
      source: args.source,
      modelId: args.modelId,
      reason: args.reason,
      activeTurnIndex,
    })

    const transcript = transcriptCapabilitiesForSource(args.source)
    this.appendServiceEvent(active, 'turn.started', {
      requestId,
      model: args.modelId,
      provider: args.source,
      origin: 'agent',
      reason: args.reason,
      parentTurnIndex: baseIndex,
      ...(transcript ? { transcript } : {}),
    })

    return { requestId, turnId, runId, controlLease, sink: this.buildRuntimeExtensionSink(active, args.source) }
  }

  private broadcastConversationTitleUpdated(
    active: ActiveTurn,
    update: RuntimeAgentConversationTitleUpdate,
    harnessId: string,
  ): void {
    const title = sanitizeHarnessConversationTitle(update.title)
    if (!title) {
      logChatTitleDebug('main:title-update-dropped-empty', {
        requestId: active.requestId,
        turnId: active.turnId,
        runId: active.runId,
        conversationId: active.conversationId,
        provider: active.source,
        harnessId,
        rawTitleType: typeof update.title,
      })
      return
    }
    const payload: BrowserShellChatConversationTitleUpdatedPayload = {
      conversationId: active.conversationId,
      title,
      source: normalizeHarnessConversationTitleSource(update.source),
      replacePolicy: normalizeHarnessConversationTitleReplacePolicy(update.replacePolicy),
      provider: active.source,
      harnessId,
      requestId: active.requestId,
    }
    emitHostEffect({ type: 'notify', channel: CHAT_CONVERSATION_TITLE_UPDATED_EVENT, payload })
  }

  browserEndpoint(requestId: string) {
    return hasDesktop() && this.activeByRequestId.has(requestId) ? browserRpc.ensureStarted() : undefined
  }

  get busy() { return this.activeByTurnId.size > 0 || this.queue.busy || claudeSessionRuntime.peek()?.hasBackgroundWork() }

  readonly queue = new TurnQueue(
    id => this.runningTurns(id).length > 0,
    async ({ request, host }, steer) => {
      if (!steer) return this.startTurn(request, host)
      const active = [...this.activeByTurnId.values()].find(turn => turn.conversationId === request.conversationId)
      return active ? this.steerActiveTurnFromStartRequest(active, request) : { ok: false }
    },
  )

  private readonly sessionContexts = new WeakMap<BrowserShellChatTurnStartRequest['context']['identity'], TurnContext>()
  private begin(active: ActiveTurn, origin: 'user' | 'agent') {
    this.announce(active)
    const { turnId, conversationId, requestId, request, source: provider, modelId, runId, startedAt } = active
    const share = !!active.host.shareTelemetry && !active.host.privateBrowsing && hasDesktop()
    if (share) active.metrics = createTurnMetrics()
    const runtime = request.context.runtime
    emitHostEffect({ type: 'measure', requestId, trace: request.trace, share, start: {
      turnId, conversationId, chatSessionId: request.sessionId, provider, modelId, runId, startedAt, origin,
      userText: share ? latestUserTextFromRequest(request) : '',
      harnessLabel: getRuntimeManagedAgentExtensionForProvider(provider)?.metadata?.label,
      chatMode: runtime.chatMode === 'plan' ? 'plan' : 'agent',
      reasoningEffort: runtime.intelligenceLevel, speed: runtime.speed,
    } })
  }

  announceActiveTurns() {
    for (const active of this.activeByTurnId.values()) this.announce(active)
  }

  private announce(active: ActiveTurn) {
    this.sessionContexts.set(active.request.context.identity, active.host)
    emitHostEffect({ type: 'started', conversationId: active.conversationId, provider: active.source,
      context: browserHarnessContextForTurn(active.request, active.controlLease) })
  }

  private launch(active: ActiveTurn) {
    setImmediate(() => {
      if (blockedWorkspaceActivity(active.cwd)) {
        this.cancelActiveTurn(active)
        return
      }
      if (active.phase === 'canceling') {
        this.endTurn(active, { ok: false, reason: 'aborted' })
        return
      }
      if (active.phase === 'ended') return
      active.phase = 'running'
      void this.runAgentTurn(active, active.request, active.cwd).catch((error) => {
        warnChatSendDebug('chat-turn-service:run-agent-turn-rejected', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          source: active.source,
          message: error instanceof Error ? error.message : String(error),
        })
        this.endTurn(active, {
          ok: false,
          reason: 'error',
          message: error instanceof Error ? error.message : String(error),
        })
      })
    })
  }

  listConversationTurns(conversationId: string) {
    return this.journal.listConversationTurns(conversationId)
  }

  getFileChangesForTurn(turnId: string, projectPath?: string | null): ChatTurnFileChangeRecord[] {
    return this.journal.getFileChangesForTurn(turnId, projectPath)
  }

  getFileChangeSummariesForTurn(turnId: string, projectPath?: string | null): ChatTurnFileChangeSummary[] {
    return this.journal.getFileChangeSummariesForTurn(turnId, projectPath)
  }

  getConversationIdForTurn(turnId: string): string | null {
    const normalizedTurnId = turnId.trim()
    if (!normalizedTurnId) return null
    return this.activeByTurnId.get(normalizedTurnId)?.conversationId
      ?? this.journal.getTurnConversationId(normalizedTurnId)
  }

  /** Resolve a stored image blob reference back to displayable bytes. */
  readChatBlob(refId: string): { mimeType: string; base64: string } | null {
    if (typeof refId !== 'string' || refId.length === 0) return null
    return this.journal.readBlob(refId)
  }

  cancelTurn(request: BrowserShellChatTurnCancelRequest): void {
    logChatSendDebug('chat-turn-service:cancel-turn-received', {
      turnId: request.turnId ?? null,
      requestId: request.requestId ?? null,
    })
    const active = request.turnId
      ? this.activeByTurnId.get(request.turnId)
      : request.requestId
        ? this.activeByRequestId.get(request.requestId)
        : undefined
    if (!active) {
      warnChatSendDebug('chat-turn-service:cancel-turn-missing-active', {
        turnId: request.turnId ?? null,
        requestId: request.requestId ?? null,
      })
      return
    }
    this.cancelActiveTurn(active)
  }

  /**
   * Cancel every running turn in a conversation, regardless of who minted it.
   * The composer's stop only knows the chat, and the live turn may be an
   * agent-initiated one the renderer never started (or may have been replaced
   * since the button was pressed) — user intent is "stop this conversation".
   */
  cancelConversation(conversationId: string): void {
    if (typeof conversationId !== 'string' || !conversationId) return
    const targets = [...this.activeByRequestId.values()].filter(
      (active) => active.conversationId === conversationId,
    )
    logChatSendDebug('chat-turn-service:cancel-conversation-received', {
      conversationId,
      activeTurns: targets.length,
    })
    for (const active of targets) {
      this.cancelActiveTurn(active)
    }
  }

  hasActiveProject(projectPath: string): boolean {
    return this.queue.matches(cwd => isPathWithinWorkspace(cwd, projectPath)) || [...this.activeByRequestId.values()].some(
      (active) => isPathWithinWorkspace(active.cwd, projectPath),
    )
  }

  async stopProject(
    projectPath: string,
    timeoutMs = 4_500,
  ): Promise<{ stoppedCount: number; remainingCount: number }> {
    this.queue.matches(cwd => isPathWithinWorkspace(cwd, projectPath), true)
    const targets = [...this.activeByRequestId.values()].filter(
      (active) => isPathWithinWorkspace(active.cwd, projectPath),
    )
    for (const active of targets) this.cancelActiveTurn(active)

    const deadline = Date.now() + timeoutMs
    while (
      Date.now() < deadline &&
      targets.some((active) => this.activeByTurnId.has(active.turnId))
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    const remainingCount = targets.filter((active) => this.activeByTurnId.has(active.turnId)).length
    return { stoppedCount: targets.length - remainingCount, remainingCount }
  }

  private cancelActiveTurn(active: ActiveTurn): void {
    if (active.phase === 'canceling' || active.phase === 'ended') return
    const shouldEndWithoutRuntime = active.phase === 'launching'
    active.phase = 'canceling'
    active.steerReadiness?.resolve()
    this.cancelPendingPermissions(active)
    cancelPermissionsForRequest(active.requestId)
    abortActiveRuntimeRun(active)
    if (shouldEndWithoutRuntime) {
      this.endTurn(active, { ok: false, reason: 'aborted' })
    }
  }

  async steerTurn(request: BrowserShellChatTurnSteerRequest): Promise<BrowserShellChatTurnSteerResponse> {
    logChatSendDebug('chat-turn-service:steer-turn-received', {
      turnId: request.turnId,
      requestId: request.requestId,
      messageLength: request.message.length,
      imageCount: request.images?.length ?? 0,
    })
    const active = this.activeByTurnId.get(request.turnId)
    if (!active || active.requestId !== request.requestId) {
      warnChatSendDebug('chat-turn-service:steer-turn-unknown', {
        turnId: request.turnId,
        requestId: request.requestId,
        activeRequestId: active?.requestId ?? null,
      })
      return { ok: false, error: 'Unknown active chat turn.' }
    }
    const clientMessageId = request.clientMessageId
    if (!clientMessageId) return this.deliverSteer(active, request)
    let attempts = this.steerAttempts.get(active)
    if (!attempts) {
      attempts = new Map()
      this.steerAttempts.set(active, attempts)
    }
    const existing = attempts.get(clientMessageId)
    if (existing) return existing
    const pending = this.deliverSteer(active, request).then((response) => {
      if (!response.ok) attempts.delete(clientMessageId)
      return response
    }, (error: unknown) => {
      attempts.delete(clientMessageId)
      throw error
    })
    attempts.set(clientMessageId, pending)
    return pending
  }

  private async deliverSteer(active: ActiveTurn, request: BrowserShellChatTurnSteerRequest): Promise<BrowserShellChatTurnSteerResponse> {
    // A visible running turn can still be preparing context or starting its
    // app-server. Retain this exact request until native turn/start succeeds;
    // cancellation and failure also release the wait, then fail the guard.
    if (active.steerReadiness && active.phase !== 'canceling' && active.phase !== 'ended') {
      await active.steerReadiness.promise
    }
    if (blockedWorkspaceActivity(active.cwd)) {
      return { ok: false, error: 'This workspace is being deleted and cannot accept new activity.' }
    }
    if (this.activeByTurnId.get(active.turnId) !== active || !isTurnSteerable(active)) {
      warnChatSendDebug('chat-turn-service:steer-turn-not-steerable', {
        turnId: request.turnId,
        requestId: request.requestId,
        phase: active.phase,
      })
      return { ok: false, error: 'Unknown active chat turn.' }
    }

    const message = request.message.trim()
    if (!message && !request.images?.length && !request.attachments?.length) {
      warnChatSendDebug('chat-turn-service:steer-turn-empty', {
        turnId: request.turnId,
        requestId: request.requestId,
      })
      return { ok: false, error: 'Cannot steer with an empty message.' }
    }

    let attachedFiles: string | undefined
    try {
      attachedFiles = await prepareSteerFileAttachments(request.attachments)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'Unable to prepare attachments for steering.' }
    }
    const normalizedImages = await normalizeProviderImagesForPi(request.images)
    // Preparation can outlive the active turn. Never redirect these files to a
    // replacement turn or report a partial send as accepted.
    if (this.activeByTurnId.get(active.turnId) !== active || !isTurnSteerable(active)) {
      return { ok: false, error: 'The active turn ended while attachments were being prepared.' }
    }
    const steeredMessage = [message, attachedFiles, ...normalizedImages.sourceTextParts]
      .filter((part): part is string => Boolean(part?.trim()))
      .join('\n\n')
    if (!steeredMessage && !normalizedImages.images?.length) {
      warnChatSendDebug('chat-turn-service:steer-turn-no-supported-content', {
        turnId: request.turnId,
        requestId: request.requestId,
      })
      return { ok: false, error: 'Cannot steer without text or a supported image attachment.' }
    }
    const failure = await this.dispatchSteerToHarness(active, steeredMessage, normalizedImages.images)
    if (failure !== null) {
      warnChatSendDebug('chat-turn-service:steer-turn-not-delivered', {
        turnId: request.turnId,
        requestId: request.requestId,
        source: active.source,
        message: failure,
      })
      return { ok: false, error: `steer-not-delivered: ${failure}` }
    }
    // Both kinds of steer retain an ordering marker after acceptance. Question
    // replies show their answer bubble without the redundant steering label;
    // ordinary steers show both. Persist the source so hydration keeps that UI.
    this.appendServiceEvent(active, 'system.notice', {
      level: 'info',
      message: 'Steered conversation',
      userMessage: {
        id: request.clientMessageId ?? randomUUID(), role: 'user',
        parts: [{ type: 'text', text: message }],
        metadata: { ...request.metadata, delivery: 'steer', clientMessageId: request.clientMessageId, turnId: active.turnId },
      },
      display: 'status',
      presentation: 'steering',
      details: {
        steeringSource: parseAsyncQuestionReplies(message) ? 'question-answer' : 'user',
      },
    })
    logChatSendDebug('chat-turn-service:steer-turn-dispatched', {
      turnId: request.turnId,
      requestId: request.requestId,
      normalizedTextLength: steeredMessage.length,
      normalizedImageCount: normalizedImages.images?.length ?? 0,
    })
    return { ok: true }
  }

  /**
   * Hand a user message to the active turn's harness steer hook. Returns null
   * once the harness accepted the message, or the not-delivered detail.
   *
   * This is the one place steer delivery is decided, for every provider: a
   * harness with no steer hook, a missing runtime, and a rejected steer (per
   * the turn.steer contract, harnesses throw instead of dropping — some have
   * no native queue and refuse steers once their turn ends) all collapse into
   * the same not-delivered result, so callers re-deliver the message as the
   * next turn instead of losing it.
   */
  private async dispatchSteerToHarness(
    active: ActiveTurn,
    message: string,
    images: RadiusAgentHostImage[] | undefined,
  ): Promise<string | null> {
    try {
      const extension = getRuntimeManagedAgentExtensionForProvider(active.source)
      if (extension) {
        if (!extension.turn.steer) {
          throw new Error(`Provider "${active.source}" does not support steering an active turn.`)
        }
        await extension.turn.steer({
          requestId: active.requestId,
          message,
          images,
        })
      } else if (active.source === PI_RUNTIME_PROVIDER_ID) {
        await (await import('../pi/pi-runner')).steerPiRun(active.requestId, message, images)
      } else {
        throw new Error(`Harness unavailable for provider "${active.source}".`)
      }
      return null
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  pendingPermissionProvider(
    requestId: string,
    permissionId: string,
  ): BrowserShellRuntimeProvider | null {
    const active = this.activeByRequestId.get(requestId)
    if (!active?.pendingPermissions.has(permissionId)) return null
    return active.source
  }

  recordPermissionResolved(payload: BrowserShellPermissionReplyPayload): boolean {
    const active = this.activeByRequestId.get(payload.requestId)
    if (!active) {
      warnChatSendDebug('chat-turn-service:permission-reply-missing-active', {
        requestId: payload.requestId,
        permissionId: payload.permissionId,
        decision: payload.decision,
      })
      return false
    }
    const pending = active.pendingPermissions.get(payload.permissionId)
    if (!pending) {
      warnChatSendDebug('chat-turn-service:permission-reply-missing-pending', {
        requestId: payload.requestId,
        permissionId: payload.permissionId,
        decision: payload.decision,
      })
      return false
    }
    active.pendingPermissions.delete(payload.permissionId)
    const safeAnswers = journalSafePermissionAnswers(payload.answers, pending?.request)
    logChatSendDebug('chat-turn-service:permission-reply-resolved', {
      requestId: payload.requestId,
      turnId: active.turnId,
      permissionId: payload.permissionId,
      decision: payload.decision,
      hadPending: Boolean(pending),
    })
    this.appendServiceEvent(active, 'permission.resolved', {
      permissionId: payload.permissionId,
      decision: payload.decision,
      guidance: payload.guidance,
      answers: safeAnswers,
      toolId: pending.toolId,
      toolName: pending.toolName,
      tool: pending.tool,
      request: pending.request,
    }, 'completed')
    return true
  }

  /** Acceptance can race turn completion; persist an accepted answer even after execution ends. */
  resolveAsyncQuestion(payload: BrowserShellQuestionResolvePayload): boolean {
    if (!payload || typeof payload.conversationId !== 'string' || typeof payload.turnId !== 'string'
      || typeof payload.itemId !== 'string' || !['answered', 'dismissed'].includes(payload.resolution)) return false
    if (this.journal.getTurnConversationId(payload.turnId) !== payload.conversationId) return false
    const events = this.journal.getEventsAfter(payload.turnId, 0)
    const question = events.find((event) => event.kind === 'message.completed'
      && event.payload.itemId === payload.itemId && Array.isArray(event.payload.asyncQuestions)
      && event.payload.asyncQuestions.length > 0)
    if (!question) return false
    const resolution = events.findLast((event) => event.kind === 'question.resolved' && event.payload.itemId === payload.itemId)
    // Dismissal only hides the card; an answer accepted during that turn can replace it.
    // An accepted answer is final and must never be downgraded or duplicated.
    if (resolution?.payload.resolution === 'answered' || resolution?.payload.resolution === payload.resolution) return true
    const active = this.activeByTurnId.get(payload.turnId)
    const event = createCanonicalRadiusAgentEvent({
      conversationId: payload.conversationId,
      turnId: payload.turnId,
      seq: active ? active.nextSeq++ : events.reduce((last, entry) => Math.max(last, entry.seq), 0) + 1,
      kind: 'question.resolved',
      source: question.source,
      runId: question.runId,
      payload: { itemId: payload.itemId, resolution: payload.resolution },
    })
    if (active) this.persist(active, [event])
    else this.journal.appendEvents([event])
    this.journal.flushTurn(payload.turnId)
    return true
  }

  /** Persist a post-turn plan decision so replay cannot reopen a resolved gate. */
  recordPlanResolved(
    payload: BrowserShellPlanReplyPayload,
    response: Extract<BrowserShellPlanReplyResponse, { ok: true }>,
  ): boolean {
    // Blocking-current-turn harnesses emit their own authoritative resolution
    // event through the still-live sink before resuming the native agent loop.
    if (response.continuation.kind === 'current-turn') return true
    const turn = this.journal.getTurnForRequest(payload.conversationId, payload.requestId)
    if (!turn) return false
    const event = buildPostTurnPlanResolutionEvent(turn, payload, response)
    if (!event) return false
    this.journal.appendEvents([event])
    this.journal.flushTurn(event.turnId)
    if (response.continuation.kind === 'next-turn') {
      this.planContinuationRuntimeGate.record(payload.conversationId, {
        provider: payload.provider,
        chatMode: response.continuation.chatMode,
        expectedUserText: response.continuation.message,
      })
    }
    return true
  }

  private async runAgentTurn(active: ActiveTurn, request: BrowserShellChatTurnStartRequest, cwd: string): Promise<void> {
    await active.worktreeBaselinePromise
    if (!this.activeByTurnId.has(active.turnId) || active.phase !== 'running') return
    const resolvedRequest = request
    const extension = getRuntimeManagedAgentExtensionForProvider(active.source)
    // A project on another Mac runs its chats there, and only some agents can: the others
    // would work in the empty folder that stands for it on this Mac.
    const elsewhere = remoteProjectOf(cwd)
    if (elsewhere && extension?.rawAdapter !== 'codex' && extension?.rawAdapter !== 'claude-code') {
      this.endTurn(active, {
        ok: false,
        reason: 'unsupported-runtime',
        message: `This project is on ${elsewhere.host}. Only Claude Code and Codex chats can work on another Mac: choose one of them for this chat.`,
      })
      return
    }
    if (extension) {
      await this.runRuntimeExtensionTurn(active, resolvedRequest, cwd, extension)
      return
    }
    if (active.source !== PI_RUNTIME_PROVIDER_ID) {
      this.endTurn(active, {
        ok: false,
        reason: 'unsupported-runtime',
        message: `Harness unavailable for provider "${active.source}".`,
      })
      return
    }
    await this.runPiTurn(active, resolvedRequest, cwd)
  }

  private async runPiTurn(active: ActiveTurn, request: BrowserShellChatTurnStartRequest, cwd: string): Promise<void> {
    logChatSendDebug('chat-turn-service:run-pi-turn-start', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      cwd,
      modelId: active.modelId,
      latestUserTextLength: latestUserTextFromRequest(request).length,
    })
    const { runPiChat } = await import('../pi/pi-runner')
    await runPiChat({
      requestId: request.requestId,
      chatId: request.sessionId,
      cwd,
      environment: active.host.environment,
      request,
      runId: active.runId,
      sink: {
        emitEvent: (event, eventModelId) => {
          logChatSendDebug('chat-turn-service:run-pi-event', {
            requestId: active.requestId,
            turnId: active.turnId,
            runId: active.runId,
            eventType: event.type,
            modelId: eventModelId,
          })
          active.modelId = eventModelId
          this.appendAgentEvent(active, event)
        },
        authFallback: (message) => {
          warnChatSendDebug('chat-turn-service:run-pi-auth-fallback', {
            requestId: active.requestId,
            turnId: active.turnId,
            runId: active.runId,
            message,
          })
          this.sendAuthFallback(active, message)
        },
        end: (payload) => {
          logChatSendDebug('chat-turn-service:run-pi-end', {
            requestId: active.requestId,
            turnId: active.turnId,
            runId: active.runId,
            ok: payload.ok,
            reason: payload.reason ?? null,
            message: payload.message ?? null,
            durationMs: payload.durationMs ?? null,
          })
          this.endTurn(active, payload)
        },
      },
      browserHarnessControlLease: active.controlLease,
    })
    logChatSendDebug('chat-turn-service:run-pi-turn-returned', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      stillActive: this.activeByTurnId.has(active.turnId),
    })
  }

  private async runRuntimeExtensionTurn(
    active: ActiveTurn,
    request: BrowserShellChatTurnStartRequest,
    cwd: string,
    extension: RuntimeManagedAgentExtension,
  ): Promise<void> {
    logChatSendDebug('chat-turn-service:run-runtime-extension-turn-start', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      extensionId: extension.id,
      provider: extension.provider,
      cwd,
      modelId: active.modelId,
      latestUserTextLength: latestUserTextFromRequest(request).length,
    })
    // Evaluation builds can record a turn, or play a recorded one in place of
    // the provider (turn-recording.ts). A harness hosted in a worker process
    // does that there; one that runs in this process (Claude Code) does it here.
    const runtimeSink = this.buildRuntimeExtensionSink(active, extension.id)
    const sink = 'shutdownExternalProcess' in extension
      ? runtimeSink
      : interceptTurn({
          extension, chatId: request.sessionId, requestId: request.requestId,
          modelId: active.modelId || null, userText: latestUserTextFromRequest(request),
          sink: runtimeSink,
          isActive: () => this.activeByTurnId.get(active.turnId) === active && active.phase !== 'canceling' && active.phase !== 'ended',
          normalizerFactory: replayNormalizerFactory, log: (message) => console.info(message),
        })
    if (!sink) return
    const mark = firstTurnPhaseTimer('chat-turn-service', {
      requestId: active.requestId,
      provider: extension.provider,
    })
    const { ensureAgentRuntimeReadyForProvider } = await import('../agent-runtime/runtime-provisioner')
    const [, browserHarnessRpc] = await Promise.all([ensureAgentRuntimeReadyForProvider(extension.provider), browserRpc.ensureStarted()])
    if (active.phase !== 'running') return
    const { radiusProductSkills, secretValues } = active.host
    mark('dispatching-turn-start', { skillPaths: radiusProductSkills?.skillPaths.length ?? 0 })
    await extension.turn.start({
      requestId: request.requestId,
      chatId: request.sessionId,
      cwd,
      environment: active.host.environment,
      ...(Object.keys(secretValues).length > 0 ? { secretValues } : {}),
      request,
      runId: active.runId,
      sink,
      browserHarnessControlLease: active.controlLease,
      browserHarnessRpc,
      ...(radiusProductSkills?.skillPaths.length
        ? { radiusProductSkillPaths: radiusProductSkills.skillPaths }
        : {}),
      ...(radiusProductSkills?.claudePluginPaths.length
        ? { radiusProductSkillPluginPaths: radiusProductSkills.claudePluginPaths }
        : {}),
    })
    logChatSendDebug('chat-turn-service:run-runtime-extension-turn-returned', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      extensionId: extension.id,
      stillActive: this.activeByTurnId.has(active.turnId),
    })
  }

  private async steerActiveTurnFromStartRequest(
    active: ActiveTurn,
    request: BrowserShellChatTurnStartRequest,
  ): Promise<BrowserShellChatTurnStartResponse> {
    const message = latestUserTextFromRequest(request)
    const user = (request.request.historyMessages ?? request.request.messages ?? []).findLast(m => m.role === 'user')
    const images = steerImagesFromRequest(request)
    const attachments = chatSteerFileAttachments(request.request)
    logChatSendDebug('chat-turn-service:steer-existing-active-from-start', {
      requestId: request.requestId,
      existingRequestId: active.requestId,
      turnId: active.turnId,
      messageLength: message.length,
      imageCount: images?.length ?? 0,
    })
    if (message || images?.length || attachments.length) {
      const response = await this.steerTurn({
        turnId: active.turnId,
        requestId: active.requestId,
        message,
        clientMessageId: user?.metadata?.clientMessageId ?? request.requestId,
        metadata: user?.metadata,
        ...(images?.length ? { images } : {}),
        ...(attachments.length ? { attachments } : {}),
      })
      if (!response.ok) return { ok: false, error: response.error }
    }
    return {
      ok: true,
      requestId: active.requestId,
      turnId: active.turnId,

    }
  }

  private cancelActiveTurnForReplacement(active: ActiveTurn, replacementRequestId: string): void {
    if (!this.activeByTurnId.has(active.turnId)) return

    const completedAt = Date.now()
    const durationMs = Math.max(0, completedAt - active.startedAt)
    logChatSendDebug('chat-turn-service:replace-active-turn', {
      requestId: active.requestId,
      replacementRequestId,
      turnId: active.turnId,
      runId: active.runId,
      durationMs,
    })

    this.cancelPendingPermissions(active)
    cancelPermissionsForRequest(active.requestId)
    abortActiveRuntimeRun(active)
    this.appendServiceEvent(
      active,
      'system.notice',
      { ...buildStoppedChatStatusNoticePayload(durationMs) },
      'cancelled',
      getStoppedChatStatusEventId(active.turnId),
    )
    this.appendServiceEvent(active, 'turn.completed', {
      exitCode: 130,
      reason: 'aborted',
    }, 'cancelled')
    emitHostEffect({ type: 'finish', turnId: active.turnId, end: { status: 'cancelled', completedAt }, metrics: active.metrics })
    discardBrowserTraceForTurn(active.turnId)
    this.journal.completeTurn(active.turnId, 'cancelled', undefined, completedAt)
    emitHostEffect({ type: 'ended', requestId: active.requestId, ok: false })
    this.disposeActiveTurn(active)
  }

  private appendCanonicalEventInputs(
    active: ActiveTurn,
    inputs: RuntimeAgentCanonicalEventInput[],
  ): CanonicalRadiusAgentEvent[] {
    if (!this.activeByTurnId.has(active.turnId)) {
      warnChatSendDebug('chat-turn-service:append-canonical-event-disposed', {
        requestId: active.requestId,
        turnId: active.turnId,
        inputCount: inputs.length,
      })
      return []
    }
    const projectPath = active.cwd
    const events = inputs.map((input) => createCanonicalRadiusAgentEvent({
      conversationId: active.conversationId,
      turnId: active.turnId,
      seq: active.nextSeq++,
      createdAt: input.createdAt,
      kind: input.kind,
      status: input.status,
      source: input.source ?? active.source,
      runId: input.runId ?? active.runId,
      payload: input.payload,
      parentId: input.parentId,
      eventId: input.eventId,
      raw: input.raw,
    })).map((radiusEvent) => eventUsesProjectWorktree(radiusEvent.kind)
      ? {
          ...radiusEvent,
          payload: {
            ...radiusEvent.payload,
            projectPath,
          },
        }
      : radiusEvent)
    for (const radiusEvent of events) {
      trackPendingPermissionEvent(active, radiusEvent)
      if (isTerminalTurnEventKind(radiusEvent.kind)) {
        active.emittedTerminalEventKinds.add(radiusEvent.kind)
      }
    }
    logChatSendDebug('chat-turn-service:append-canonical-events', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      canonicalEventCount: events.length,
      firstSeq: events[0]?.seq ?? null,
      lastSeq: events[events.length - 1]?.seq ?? null,
      kinds: [...new Set(events.map((radiusEvent) => radiusEvent.kind))].slice(0, 8),
    })
    this.persist(active, events)
    return events
  }

  private appendAgentEvent(active: ActiveTurn, event: AgentEvent): CanonicalRadiusAgentEvent[] {
    if (!this.activeByTurnId.has(active.turnId)) {
      warnChatSendDebug('chat-turn-service:append-agent-event-disposed', {
        requestId: active.requestId,
        turnId: active.turnId,
        sourceEventType: event.type,
      })
      return []
    }
    const projectPath = active.cwd
    const events = agentEventToCanonicalRadiusEvents(event, {
      conversationId: active.conversationId,
      turnId: active.turnId,
      runId: active.runId,
      source: active.source,
      nextSeq: () => active.nextSeq++,
    }).map((radiusEvent) => eventUsesProjectWorktree(radiusEvent.kind)
      ? {
          ...radiusEvent,
          payload: {
            ...radiusEvent.payload,
            projectPath,
          },
        }
      : radiusEvent)
    for (const radiusEvent of events) {
      trackPendingPermissionEvent(active, radiusEvent)
      if (isTerminalTurnEventKind(radiusEvent.kind)) {
        active.emittedTerminalEventKinds.add(radiusEvent.kind)
      }
    }
    logChatSendDebug('chat-turn-service:append-agent-event', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      sourceEventType: event.type,
      canonicalEventCount: events.length,
      firstSeq: events[0]?.seq ?? null,
      lastSeq: events[events.length - 1]?.seq ?? null,
      kinds: [...new Set(events.map((radiusEvent) => radiusEvent.kind))].slice(0, 8),
    })
    this.persist(active, events)
    return events
  }

  /** The sink a runtime-extension harness drives for one turn's lifetime. */
  private buildRuntimeExtensionSink(active: ActiveTurn, extensionId: string): RuntimeAgentTurnSink {
    return {
      readyForSteer: () => active.steerReadiness?.resolve(),
      reportDiagnostic: (signal) => {
        if (this.activeByTurnId.get(active.turnId) === active) noteTurnDiagnostic(active.stall, signal)
      },
      emitEvent: (event, eventModelId) => {
        logChatSendDebug('chat-turn-service:run-runtime-extension-event', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          extensionId,
          eventType: event.type,
          modelId: eventModelId,
        })
        active.modelId = eventModelId
        this.appendAgentEvent(active, event)
      },
      emitCanonicalEvents: (events, eventModelId) => {
        logChatSendDebug('chat-turn-service:run-runtime-extension-canonical-events', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          extensionId,
          eventCount: events.length,
          modelId: eventModelId,
          kinds: [...new Set(events.map((event) => event.kind))].slice(0, 8),
        })
        active.modelId = eventModelId
        this.appendCanonicalEventInputs(active, events)
      },
      updateConversationTitle: (update) => {
        logChatSendDebug('chat-turn-service:run-runtime-extension-title-update', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          extensionId,
          source: update.source ?? null,
          replacePolicy: update.replacePolicy ?? null,
          titleLength: update.title.length,
        })
        logChatTitleDebug('main:title-update-received-from-harness', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          conversationId: active.conversationId,
          extensionId,
          provider: active.source,
          source: update.source ?? null,
          replacePolicy: update.replacePolicy ?? null,
          titleLength: update.title.length,
          titlePreview: update.title.slice(0, 80),
        })
        this.broadcastConversationTitleUpdated(active, update, extensionId)
      },
      authFallback: (message) => {
        warnChatSendDebug('chat-turn-service:run-runtime-extension-auth-fallback', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          extensionId,
          message,
        })
        this.sendAuthFallback(active, message)
      },
      end: (payload) => {
        logChatSendDebug('chat-turn-service:run-runtime-extension-end', {
          requestId: active.requestId,
          turnId: active.turnId,
          runId: active.runId,
          extensionId,
          ok: payload.ok,
          reason: payload.reason ?? null,
          message: payload.message ?? null,
          durationMs: payload.durationMs ?? null,
        })
        this.endTurn(active, payload)
      },
    }
  }

  private appendServiceEvent(
    active: ActiveTurn,
    kind: RadiusAgentEventKind,
    payload: Record<string, unknown> = {},
    status?: CanonicalRadiusAgentEvent['status'],
    eventId?: string,
  ): CanonicalRadiusAgentEvent[] {
    if (isTerminalTurnEventKind(kind) && active.emittedTerminalEventKinds.has(kind)) return []
    const event = createCanonicalRadiusAgentEvent({
      conversationId: active.conversationId,
      turnId: active.turnId,
      seq: active.nextSeq++,
      eventId,
      kind,
      status,
      source: active.source,
      runId: active.runId,
      payload,
    })
    if (isTerminalTurnEventKind(kind)) {
      active.emittedTerminalEventKinds.add(kind)
    }
    logChatSendDebug('chat-turn-service:append-service-event', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      kind,
      status: status ?? null,
      seq: event.seq,
    })
    this.persist(active, [event])
    return [event]
  }

  private endTurn(active: ActiveTurn, payload: BrowserShellChatEndPayload): void {
    if (!this.activeByTurnId.has(active.turnId) || active.phase === 'ended') {
      warnChatSendDebug('chat-turn-service:end-turn-already-disposed', {
        requestId: active.requestId,
        turnId: active.turnId,
        ok: payload.ok,
        reason: payload.reason ?? null,
      })
      return
    }
    active.phase = 'ended'
    active.steerReadiness?.resolve()
    void this.finalizeTurn(active, payload)
  }

  private async appendWorktreeSnapshotChanges(active: ActiveTurn): Promise<void> {
    const before = await active.worktreeBaselinePromise
    if (!before || !this.activeByTurnId.has(active.turnId)) return
    let after: TurnWorktreeSnapshot | null = null
    let snapshotDiff = { changes: [], complete: false } as Awaited<ReturnType<typeof diffTurnWorktreeSnapshots>>
    try {
      after = await captureTurnWorktreeSnapshot(before.projectPath)
      if (!after || !this.activeByTurnId.has(active.turnId)) return
      snapshotDiff = await diffTurnWorktreeSnapshots(before, after)
    } finally {
      await Promise.all([
        disposeTurnWorktreeSnapshot(before),
        disposeTurnWorktreeSnapshot(after),
      ])
    }
    if (!snapshotDiff.complete) {
      warnChatSendDebug('chat-turn-service:worktree-snapshot-incomplete', {
        requestId: active.requestId,
        turnId: active.turnId,
        projectPath: before.projectPath,
      })
      return
    }

    const toolId = `turn-worktree:${active.turnId}`
    const files = snapshotDiff.changes.map((change) => ({
      path: change.path,
      kind: change.kind,
      linesAdded: change.linesAdded,
      linesRemoved: change.linesRemoved,
      patch: change.patch,
      isBinary: change.isBinary,
    }))
    const snapshotPaths = files.map((file) => file.path)
    const snapshotMetadata = {
      snapshotScope: 'turn' as const,
      snapshotPaths,
      snapshotComplete: true,
      snapshotSource: 'worktree-final',
    }
    const inputs: RuntimeAgentCanonicalEventInput[] = [
      {
        kind: 'tool.completed',
        status: 'completed',
        parentId: toolId,
        payload: {
          toolId,
          toolName: 'TurnWorktreeDiff',
          label: files.length === 1 ? 'Edited 1 file' : `Edited ${files.length} files`,
          args: {},
          result: { success: { files, snapshotScope: snapshotMetadata.snapshotScope, snapshotSource: snapshotMetadata.snapshotSource } },
          tool: { kind: 'edit', protocol: 'native', isExploreLike: false },
        },
      },
      ...(files.length === 0
        ? [{
            kind: 'file.patch.updated' as const,
            status: 'completed' as const,
            parentId: toolId,
            payload: {
              toolId,
              toolName: 'TurnWorktreeDiff',
              snapshotCleared: true,
              ...snapshotMetadata,
            },
          }]
        : files.map((file, index): RuntimeAgentCanonicalEventInput => ({
            kind: 'file.patch.updated',
            status: 'completed',
            parentId: toolId,
            payload: {
              toolId,
              toolName: 'TurnWorktreeDiff',
              file,
              ...(index === 0 ? snapshotMetadata : { snapshotScope: snapshotMetadata.snapshotScope, snapshotSource: snapshotMetadata.snapshotSource }),
            },
          }))),
    ]
    this.appendCanonicalEventInputs(active, inputs)
    logChatSendDebug('chat-turn-service:worktree-snapshot-changes', {
      requestId: active.requestId,
      turnId: active.turnId,
      projectPath: before.projectPath,
      fileCount: files.length,
      paths: files.map((file) => file.path).slice(0, 25),
    })
  }

  private async finalizeTurn(active: ActiveTurn, payload: BrowserShellChatEndPayload): Promise<void> {
    try {
      await this.appendWorktreeSnapshotChanges(active)
    } catch (error) {
      warnChatSendDebug('chat-turn-service:worktree-snapshot-diff-failed', {
        requestId: active.requestId,
        turnId: active.turnId,
        projectPath: active.request.context.identity.projectPath ?? active.cwd,
        message: error instanceof Error ? error.message : String(error),
      })
    }
    const status = turnStatusFromEnd(payload)
    const completedAt = Date.now()
    logChatSendDebug('chat-turn-service:end-turn', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      ok: payload.ok,
      status,
      reason: payload.reason ?? null,
      message: payload.message ?? null,
      durationMs: payload.durationMs ?? null,
      elapsedMs: completedAt - active.startedAt,
    })
    const endPayload: BrowserShellChatEndPayload = status === 'cancelled'
      ? {
          ...payload,
          durationMs: payload.durationMs ?? Math.max(0, completedAt - active.startedAt),
        }
      : payload
    if (status === 'cancelled') this.cancelPendingPermissions(active)
    if (status === 'cancelled') {
      this.appendServiceEvent(
        active,
        'system.notice',
        { ...buildStoppedChatStatusNoticePayload(endPayload.durationMs) },
        'cancelled',
        getStoppedChatStatusEventId(active.turnId),
      )
    }
    if (status === 'failed') {
      const harnessFailure = selectHarnessFailureDetails(endPayload.harnessFailure)
      this.appendServiceEvent(active, 'turn.error', {
        message: endPayload.message ?? 'Inference provider turn failed.',
        ...(harnessFailure ? { harnessFailure } : {}),
      }, 'failed')
    }
    this.appendServiceEvent(active, 'turn.completed', {
      exitCode: status === 'completed' ? 0 : status === 'cancelled' ? 130 : 1,
      reason: endPayload.reason,
    }, status === 'completed' ? 'completed' : status === 'cancelled' ? 'cancelled' : 'failed')
    this.journal.completeTurn(active.turnId, status, endPayload.message, completedAt, endPayload.reportedRunId)
    emitHostEffect({ type: 'finish', turnId: active.turnId, metrics: active.metrics,
      end: { status, completedAt, message: endPayload.message, usedModelId: active.modelId } })
    if (!active.host.privateBrowsing && process.env.RADIUS_USER_DATA_PATH) {
      finishBrowserTraceForTurn(active.turnId, {
        turnId: active.turnId, conversationId: active.conversationId, profileId: active.request.context.identity.profileId,
      }, { userDataPath: process.env.RADIUS_USER_DATA_PATH, status, goal: latestUserTextFromRequest(active.request) })
    }
    try {
      if (this.journal.getFileChangeSummariesForTurn(active.turnId, active.cwd).length) {
      emitHostEffect({ type: 'notify', channel: 'chat:diff-ready', payload: {
        conversationId: active.conversationId, projectPath: active.cwd, turnId: active.turnId,
        turnIndex: activeTurnIndexForRequest(active.request) ?? 0,
      } })
      }
    } catch (error) { console.warn('[radiusd] Diff notification failed', error) }
    emitHostEffect({ type: 'ended', requestId: active.requestId, ok: status === 'completed' })
    this.disposeActiveTurn(active)
  }

  private cancelPendingPermissions(active: ActiveTurn): void {
    for (const [permissionId, pending] of active.pendingPermissions) {
      this.appendServiceEvent(active, 'permission.cancelled', {
        permissionId,
        toolId: pending.toolId,
        request: pending.request,
      }, 'cancelled')
    }
    active.pendingPermissions.clear()
  }

  /**
   * A conversation as a client that is not a chat surface reads it (the Radius
   * CLI, and through it another Mac): its turns, and the journaled events after
   * a cursor. Reading is all it does. It takes no browser control and attaches
   * no subscriber, so a reader that disconnects leaves the turn untouched and
   * can pick up again from its last cursor.
   */
  readConversationJournal(
    conversationId: string,
    after: { turnId: string; seq: number } | null,
    limit: number,
  ): ChatConversationJournalPage | null {
    const read = readConversationJournalPage(
      this.journal,
      (turnId) => this.activeByTurnId.has(turnId),
      conversationId,
      after,
      limit,
    )
    if (!read) return null
    const { events, truncated, turns } = read
    const pendingPermissions: ChatConversationJournalPage['pendingPermissions'] = []
    let activeTurnId: string | null = null
    for (const active of this.activeByTurnId.values()) {
      if (active.conversationId !== conversationId) continue
      activeTurnId = active.turnId
      for (const [permissionId, pending] of active.pendingPermissions) {
        pendingPermissions.push({
          permissionId,
          requestId: active.requestId,
          turnId: active.turnId,
          ...(pending.toolName ? { toolName: pending.toolName } : {}),
        })
      }
    }
    return { activeTurnId, events, pendingPermissions, truncated, turns }
  }

  activeTurnForConversation(
    request: BrowserShellChatTurnActiveForConversationRequest,
  ): BrowserShellChatTurnActiveForConversationResponse {
    const conversationId = request.conversationId.trim()
    if (!conversationId) return { ok: false, turnId: null, error: 'Missing conversation id.' }
    for (const active of this.activeByTurnId.values()) {
      if (active.conversationId !== conversationId) continue
      if (request.sessionId && active.request.context.identity.sessionId !== request.sessionId) continue
      return {
        ok: true,
        turnId: active.turnId,
        requestId: active.requestId,
        // Mirror the index the journal persisted for this turn (createTurn
        // defaults to 0 when the request omits one). Returning null here would
        // leave a discovery-attached surface unable to record the turn's index,
        // so a later resubmit prune could never evict its run.
        activeTurnIndex: activeTurnIndexForRequest(active.request) ?? 0,
      }
    }
    return { ok: true, turnId: null }
  }

  private persist(active: ActiveTurn, events: CanonicalRadiusAgentEvent[]): void {
    if (events.length === 0) return
    if (events.some(event => (event.payload.tool as { kind?: string })?.kind === 'compaction')) {
      emitHostEffect({ type: 'compacted', requestId: active.requestId })
    }
    if (!active.host.privateBrowsing) {
      recordBrowserTraceEvents({
        turnId: active.turnId, conversationId: active.conversationId, profileId: active.request.context.identity.profileId,
      }, events)
    }
    for (const event of events) {
      if (event.turnId === active.turnId && event.kind === 'tool.started' && event.payload.toolName !== 'tab.checkpoint') {
        const args = event.payload.args as Record<string, unknown> | undefined
        const label = [args?.title, event.payload.label, event.payload.toolName]
          .find((value): value is string => typeof value === 'string' && Boolean(value.trim()))
        emitHostEffect({ type: 'cursor', turnId: active.turnId, label: label ?? 'Running tool' })
      }
      noteTurnActivity(active.stall, event as { kind: string; seq?: number; status?: string; payload?: Record<string, unknown> }, turnStallContext(active), reportTurnStall)
    }
    this.journal.appendEvents(events)
    if (active.metrics) collectTurnMetrics(active.metrics, active.source, events)
  }

  private sendAuthFallback(active: ActiveTurn, message: string): void {
    const payload: BrowserShellChatAuthFallbackPayload = {
      sourceChatId: active.conversationId,
      reason: 'no-stored-tokens',
      message,
    }
    emitHostEffect({ type: 'notify', channel: CHAT_AUTH_FALLBACK_EVENT, payload })
  }

  private disposeActiveTurn(active: ActiveTurn): void {
    // Replacement can dispose a turn before its harness ever starts. Release
    // pending steers here too, so they reject instead of waiting for readiness
    // from a runtime that will never exist.
    active.phase = 'ended'
    active.steerReadiness?.resolve()
    endTurnStall(active.stall, turnStallContext(active), reportTurnStall, 'disposed')
    logChatSendDebug('chat-turn-service:dispose-active-turn', {
      requestId: active.requestId,
      turnId: active.turnId,
      runId: active.runId,
      pendingPermissionCount: active.pendingPermissions.size,
    })
    void active.worktreeBaselinePromise
      .then((snapshot) => disposeTurnWorktreeSnapshot(snapshot))
      .catch(() => undefined)
    clearInterval(active.heartbeat)
    this.activeByRequestId.delete(active.requestId)
    this.activeByTurnId.delete(active.turnId)
    conversationCommitted(active.conversationId)
    queueMicrotask(() => { void this.queue.drain(active.conversationId) })
  }
}

const database = openAgentChatDatabase({ dbPath: process.env.RADIUSD_DATABASE })
const history = new SqliteChatHistoryStore(database)
export const chatTurnService = new ChatTurnService(openChatTurnJournal({ db: database }))
