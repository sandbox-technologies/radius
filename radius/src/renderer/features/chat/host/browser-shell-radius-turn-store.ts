import {
  type AgentRunEntry,
  type CanonicalRadiusAgentEvent,
  type RadiusAgentEventReducerState,
} from '@inspector/chat-core'
import * as canonicalRadiusEventsModule from '../../../../../../packages/chat-core/src/agent/canonical-radius-events.ts'
import * as radiusEventReducerModule from '../../../../../../packages/chat-core/src/agent/radius-event-reducer.ts'
import type { BrowserShellChatEndPayload } from '@shared/chat/contracts'
import { scheduleCoalesced, type CoalescedSchedule } from '../lib/coalesced-schedule'
import {
  buildStoppedChatStatusNoticePayload,
  getStoppedChatStatusEventId,
} from '@shared/chat/stopped-turn'

function resolveModuleNamespace<T extends object>(module: T): T {
  const moduleExports = Reflect.get(module, 'module.exports')
  if (moduleExports && typeof moduleExports === 'object') return moduleExports as T
  const defaultExport = Reflect.get(module, 'default')
  if (defaultExport && typeof defaultExport === 'object') return defaultExport as T
  return module
}

const { createCanonicalRadiusAgentEvent } = resolveModuleNamespace(canonicalRadiusEventsModule)
const { createRadiusAgentEventReducerState, RadiusAgentEventReducer } = resolveModuleNamespace(radiusEventReducerModule)

type Listener = () => void
type TurnCompletedListener = (completion: BrowserShellRadiusTurnCompletion) => void

export interface RadiusChatLatencyMetrics {
  sendStartedAt: number | null
  turnStartedAt: number | null
  firstAssistantEventAt: number | null
  lastEventReceivedAt: number | null
  lastReduceDurationMs: number
  eventsReceived: number
}

export type RadiusTurnSchedulerState = 'idle' | 'starting' | 'running' | 'stopping' | 'error'

export interface RadiusQueuedTurn {
  id: string
  text: string
  html?: string
  queuedAtMs: number
}

export interface RadiusActiveTurn {
  turnId: string
  requestId: string
  turnIndex: number
  startedAtMs: number
}

export interface RadiusChatSessionSnapshot {
  version: number
  scopeId: string
  sessionId: string
  activeTurnId: string | null
  activeRequestId: string | null
  activeTurnIndex: number | null
  activeTurnHydrated: boolean
  isStreaming: boolean
  state: RadiusAgentEventReducerState
  agentRuns: AgentRunEntry[]
  metrics: RadiusChatLatencyMetrics
  end: BrowserShellChatEndPayload | null
}

export type BrowserShellRadiusTurnMetrics = RadiusChatLatencyMetrics
export type BrowserShellRadiusTurnSnapshot = RadiusChatSessionSnapshot

export interface BrowserShellRadiusTurnCompletion {
  scopeId: string
  sessionId: string
  conversationId: string
  projectPath: string | null
  turnId: string
  turnIndex: number
  events: CanonicalRadiusAgentEvent[]
}

// Free an idle conversation's retained reducer state (events[], agentItems[],
// agentRuns[] — base64 + large text) shortly after its surface unmounts, so a
// long browsing session of many conversations does not ratchet renderer memory
// (the V8 cage-exhaustion driver). Re-opening a conversation re-hydrates from
// disk. A short grace delay survives quick conversation flips / re-renders.
const SESSION_EVICT_DELAY_MS = 30_000
// Hard backstop: never retain more than this many conversation reducers at once
// (evicting only idle, non-streaming ones — subscribed/streaming are kept).
const MAX_RETAINED_SESSIONS = 8

interface SessionStore {
  scopeId: string
  sessionId: string
  reducer: radiusEventReducerModule.RadiusAgentEventReducer
  listeners: Set<Listener>
  publishTimer: CoalescedSchedule | null
  publishPending: boolean
  evictTimer: ReturnType<typeof setTimeout> | null
  turnIndexByTurnId: Map<string, number>
  turnContextByTurnId: Map<string, { conversationId: string; projectPath: string | null }>
  version: number
  activeTurnId: string | null
  activeRequestId: string | null
  activeTurnHydrated: boolean
  isStreaming: boolean
  metrics: BrowserShellRadiusTurnMetrics
  end: BrowserShellChatEndPayload | null
  snapshot: BrowserShellRadiusTurnSnapshot
}

export interface BeginBrowserShellRadiusTurnInput {
  scopeId: string
  sessionId: string
  turnId: string
  requestId: string
  activeTurnIndex: number
  sendStartedAt: number
  conversationId: string
  projectPath: string | null
}

export interface ApplyBrowserShellRadiusTurnEventsInput {
  scopeId: string
  sessionId: string
  turnId: string
  events: CanonicalRadiusAgentEvent[]
  isStreaming: boolean
}

export interface EndBrowserShellRadiusTurnInput {
  scopeId: string
  sessionId: string
  turnId: string
  end: BrowserShellChatEndPayload
}

export interface HydrateBrowserShellRadiusTurnInput {
  scopeId: string
  sessionId: string
  conversationId: string
  projectPath: string | null
  turns: Array<{
    turnId: string
    requestId: string
    status: 'running' | 'completed' | 'failed' | 'cancelled'
    events: CanonicalRadiusAgentEvent[]
    end?: BrowserShellChatEndPayload
    activeTurnIndex: number
  }>
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

function createMetrics(): BrowserShellRadiusTurnMetrics {
  return {
    sendStartedAt: null,
    turnStartedAt: null,
    firstAssistantEventAt: null,
    lastEventReceivedAt: null,
    lastReduceDurationMs: 0,
    eventsReceived: 0,
  }
}

function createSnapshot(
  session: Pick<
    SessionStore,
    | 'scopeId'
    | 'sessionId'
    | 'version'
    | 'activeTurnId'
    | 'activeRequestId'
    | 'activeTurnHydrated'
    | 'isStreaming'
    | 'metrics'
    | 'end'
    | 'reducer'
    | 'turnIndexByTurnId'
  >,
): BrowserShellRadiusTurnSnapshot {
  const state = session.reducer.getState()
  const agentRuns = state.agentRuns.map((run) => {
    const metadata = session.reducer.getRunMetadata(run.runId, session.turnIndexByTurnId)
    return {
      ...run,
      turnIndex: metadata?.turnIndex ?? run.turnIndex,
      turnId: metadata?.turnId ?? run.turnId,
      ...(metadata?.parentTurnIndex !== undefined
        ? { origin: 'agent' as const, parentTurnIndex: metadata.parentTurnIndex }
        : {}),
      items: run.items.slice(),
    }
  }).sort((left, right) => (
    (left.turnIndex ?? Number.MAX_SAFE_INTEGER) - (right.turnIndex ?? Number.MAX_SAFE_INTEGER)
  ))
  const activeTurnIndex = session.activeTurnId
    ? session.turnIndexByTurnId.get(session.activeTurnId) ?? null
    : null

  return {
    version: session.version,
    scopeId: session.scopeId,
    sessionId: session.sessionId,
    activeTurnId: session.activeTurnId,
    activeRequestId: session.activeRequestId,
    activeTurnIndex,
    activeTurnHydrated: session.activeTurnHydrated,
    isStreaming: session.isStreaming,
    state,
    agentRuns,
    metrics: { ...session.metrics },
    end: session.end,
  }
}

function createEmptySnapshot(scopeId: string, sessionId: string): BrowserShellRadiusTurnSnapshot {
  return {
    version: 0,
    scopeId,
    sessionId,
    activeTurnId: null,
    activeRequestId: null,
    activeTurnIndex: null,
    activeTurnHydrated: false,
    isStreaming: false,
    state: createRadiusAgentEventReducerState(),
    agentRuns: [],
    metrics: createMetrics(),
    end: null,
  }
}

class BrowserShellRadiusTurnStore {
  private readonly sessions = new Map<string, SessionStore>()
  private readonly emptySnapshots = new Map<string, BrowserShellRadiusTurnSnapshot>()
  private readonly turnCompletedListeners = new Set<TurnCompletedListener>()

  subscribeTurnCompleted(listener: TurnCompletedListener): () => void {
    this.turnCompletedListeners.add(listener)
    return () => this.turnCompletedListeners.delete(listener)
  }

  subscribe(scopeId: string, sessionId: string, listener: Listener): () => void {
    const session = this.getOrCreateSession(scopeId, sessionId)
    // A live subscriber means the surface is mounted again — cancel any pending
    // eviction so we keep its hydrated state.
    if (session.evictTimer) {
      clearTimeout(session.evictTimer)
      session.evictTimer = null
    }
    session.listeners.add(listener)
    return () => {
      session.listeners.delete(listener)
      if (session.listeners.size === 0) this.scheduleEviction(session)
    }
  }

  getSnapshot(scopeId: string, sessionId: string): BrowserShellRadiusTurnSnapshot {
    const key = this.getKey(scopeId, sessionId)
    const session = this.sessions.get(key)
    if (session) return session.snapshot
    let empty = this.emptySnapshots.get(key)
    if (!empty) {
      empty = createEmptySnapshot(scopeId, sessionId)
      this.emptySnapshots.set(key, empty)
    }
    return empty
  }

  beginTurn(input: BeginBrowserShellRadiusTurnInput): void {
    const session = this.getOrCreateSession(input.scopeId, input.sessionId)
    this.pruneFromTurnIndex(session, input.activeTurnIndex)
    session.turnIndexByTurnId.set(input.turnId, input.activeTurnIndex)
    session.turnContextByTurnId.set(input.turnId, {
      conversationId: input.conversationId,
      projectPath: input.projectPath,
    })
    session.activeTurnId = input.turnId
    session.activeRequestId = input.requestId
    session.activeTurnHydrated = false
    session.isStreaming = true
    session.end = null
    session.metrics = {
      ...session.metrics,
      sendStartedAt: input.sendStartedAt,
      turnStartedAt: nowMs(),
      firstAssistantEventAt: null,
      lastEventReceivedAt: null,
      lastReduceDurationMs: 0,
    }
    this.publish(session, { immediate: true })
  }

  applyEvents(input: ApplyBrowserShellRadiusTurnEventsInput): void {
    if (input.events.length === 0) return
    const session = this.getOrCreateSession(input.scopeId, input.sessionId)
    session.turnIndexByTurnId.set(
      input.turnId,
      session.turnIndexByTurnId.get(input.turnId) ?? Math.max(0, session.turnIndexByTurnId.size),
    )
    session.activeTurnId = input.turnId
    session.isStreaming = input.isStreaming
    session.metrics.lastEventReceivedAt = nowMs()
    session.metrics.eventsReceived += input.events.length
    if (
      session.metrics.firstAssistantEventAt === null &&
      input.events.some((event) => event.kind === 'message.delta' || event.kind === 'message.completed')
    ) {
      session.metrics.firstAssistantEventAt = session.metrics.lastEventReceivedAt
    }

    const reduceStartedAt = nowMs()
    session.reducer.applyRetained(input.events, { isStreaming: input.isStreaming })
    session.metrics.lastReduceDurationMs = Math.max(0, nowMs() - reduceStartedAt)
    this.publish(session)
  }

  endTurn(input: EndBrowserShellRadiusTurnInput): void {
    const session = this.getOrCreateSession(input.scopeId, input.sessionId)
    if (session.activeTurnId === input.turnId) {
      session.activeTurnId = null
      session.activeRequestId = null
      session.isStreaming = false
      session.activeTurnHydrated = false
      session.end = input.end
      this.publish(session, { immediate: true })
      this.emitTurnCompleted(session, input.turnId)
    }
  }

  markActiveTurnStopped(scopeId: string, sessionId: string): void {
    const session = this.sessions.get(this.getKey(scopeId, sessionId))
    if (!session || !session.activeTurnId || !session.isStreaming) return
    const activeTurnId = session.activeTurnId
    const state = session.reducer.getState()
    const activeTurnEvents = state.events.filter((event) => event.turnId === activeTurnId)
    const lastSeq = activeTurnEvents.reduce((max, event) => Math.max(max, event.seq), 0)
    const runId = activeTurnEvents[0]?.runId ?? activeTurnId
    const durationMs = session.metrics.turnStartedAt === null
      ? undefined
      : Math.max(0, Math.round(nowMs() - session.metrics.turnStartedAt))

    session.reducer.apply([
      createCanonicalRadiusAgentEvent({
        conversationId: activeTurnEvents[0]?.conversationId ?? session.sessionId,
        turnId: activeTurnId,
        seq: lastSeq === 0 ? 2 : lastSeq + 1,
        eventId: getStoppedChatStatusEventId(activeTurnId),
        kind: 'system.notice',
        status: 'cancelled',
        source: 'pi',
        runId,
        payload: { ...buildStoppedChatStatusNoticePayload(durationMs) },
      }),
    ], { isStreaming: false })
    session.activeTurnId = null
    session.activeRequestId = null
    session.isStreaming = false
    session.activeTurnHydrated = false
    session.end = {
      ok: false,
      reason: 'aborted',
      ...(durationMs !== undefined ? { durationMs } : {}),
    }
    this.publish(session, { immediate: true })
    this.emitTurnCompleted(session, activeTurnId)
  }

  resetSession(scopeId: string, sessionId: string): void {
    const session = this.sessions.get(this.getKey(scopeId, sessionId))
    if (!session) return
    session.reducer.reset()
    session.turnIndexByTurnId.clear()
    session.turnContextByTurnId.clear()
    session.activeTurnId = null
    session.activeRequestId = null
    session.activeTurnHydrated = false
    session.isStreaming = false
    session.end = null
    session.metrics = createMetrics()
    this.publish(session, { immediate: true })
  }

  hydrateSession(input: HydrateBrowserShellRadiusTurnInput): void {
    const session = this.getOrCreateSession(input.scopeId, input.sessionId)
    if (session.isStreaming) return

    session.reducer.reset()
    session.turnIndexByTurnId.clear()
    session.turnContextByTurnId.clear()
    session.activeTurnId = null
    session.activeRequestId = null
    session.activeTurnHydrated = false
    session.isStreaming = false
    session.end = null
    session.metrics = createMetrics()

    const events: CanonicalRadiusAgentEvent[] = []
    let runningTurn: { turnId: string; requestId: string } | null = null
    for (const turn of input.turns) {
      const activeTurnIndex = Math.max(0, Math.floor(turn.activeTurnIndex))
      session.turnIndexByTurnId.set(turn.turnId, activeTurnIndex)
      session.turnContextByTurnId.set(turn.turnId, {
        conversationId: input.conversationId,
        projectPath: input.projectPath,
      })
      events.push(...turn.events)
      if (turn.status === 'running' && !turn.end) {
        runningTurn = { turnId: turn.turnId, requestId: turn.requestId }
      } else if (turn.end) {
        session.end = turn.end
      }
    }
    if (runningTurn) {
      session.activeTurnId = runningTurn.turnId
      session.activeRequestId = runningTurn.requestId
      session.activeTurnHydrated = true
      session.isStreaming = true
      session.end = null
    }
    if (events.length > 0) {
      session.reducer.applyRetained(events, { isStreaming: Boolean(runningTurn) })
      session.metrics.eventsReceived = events.length
      session.metrics.lastEventReceivedAt = nowMs()
    }
    this.publish(session, { immediate: true })
  }

  /** Merge one older bounded page without resetting the recent page. */
  mergeHydratedSession(input: HydrateBrowserShellRadiusTurnInput): void {
    const session = this.getOrCreateSession(input.scopeId, input.sessionId)
    if (session.isStreaming) return

    const events: CanonicalRadiusAgentEvent[] = []
    for (const turn of input.turns) {
      const activeTurnIndex = Math.max(0, Math.floor(turn.activeTurnIndex))
      session.turnIndexByTurnId.set(turn.turnId, activeTurnIndex)
      session.turnContextByTurnId.set(turn.turnId, {
        conversationId: input.conversationId,
        projectPath: input.projectPath,
      })
      events.push(...turn.events)
    }
    if (events.length === 0) return
    session.reducer.applyRetained(events, { isStreaming: false })
    session.metrics.eventsReceived += events.length
    session.metrics.lastEventReceivedAt = nowMs()
    this.publish(session, { immediate: true })
  }

  private getKey(scopeId: string, sessionId: string): string {
    return `${scopeId}::${sessionId}`
  }

  private getOrCreateSession(scopeId: string, sessionId: string): SessionStore {
    const key = this.getKey(scopeId, sessionId)
    let session = this.sessions.get(key)
    if (session) return session
    const reducer = new RadiusAgentEventReducer()
    session = {
      scopeId,
      sessionId,
      reducer,
      listeners: new Set(),
      publishTimer: null,
      publishPending: false,
      evictTimer: null,
      turnIndexByTurnId: new Map(),
      turnContextByTurnId: new Map(),
      version: 0,
      activeTurnId: null,
      activeRequestId: null,
      activeTurnHydrated: false,
      isStreaming: false,
      metrics: createMetrics(),
      end: null,
      snapshot: createEmptySnapshot(scopeId, sessionId),
    }
    this.sessions.set(key, session)
    this.emptySnapshots.delete(key)
    this.enforceSessionCap(session)
    return session
  }

  private scheduleEviction(session: SessionStore): void {
    if (session.evictTimer) clearTimeout(session.evictTimer)
    session.evictTimer = setTimeout(() => {
      session.evictTimer = null
      // Only evict if still nobody is watching and no turn is streaming.
      if (session.listeners.size === 0 && !session.isStreaming) {
        this.disposeSession(session)
      }
    }, SESSION_EVICT_DELAY_MS)
  }

  private disposeSession(session: SessionStore): void {
    this.cancelScheduledPublish(session)
    if (session.evictTimer) {
      clearTimeout(session.evictTimer)
      session.evictTimer = null
    }
    session.reducer.reset()
    session.turnIndexByTurnId.clear()
    session.turnContextByTurnId.clear()
    session.listeners.clear()
    this.sessions.delete(this.getKey(session.scopeId, session.sessionId))
  }

  private enforceSessionCap(protectedSession: SessionStore): void {
    if (this.sessions.size <= MAX_RETAINED_SESSIONS) return
    // Map iterates in insertion order — evict the oldest idle sessions first.
    for (const session of this.sessions.values()) {
      if (this.sessions.size <= MAX_RETAINED_SESSIONS) break
      if (session === protectedSession) continue
      if (session.listeners.size === 0 && !session.isStreaming) {
        this.disposeSession(session)
      }
    }
  }

  private pruneFromTurnIndex(session: SessionStore, activeTurnIndex: number): void {
    const state = session.reducer.getState()
    if (state.events.length === 0) return
    const retainedEvents = state.events.filter((event) => {
      const eventTurnIndex = session.turnIndexByTurnId.get(event.turnId)
      return eventTurnIndex === undefined || eventTurnIndex < activeTurnIndex
    })
    if (retainedEvents.length === state.events.length) return

    const retainedTurnIds = new Set(retainedEvents.map((event) => event.turnId))
    for (const turnId of session.turnIndexByTurnId.keys()) {
      if (retainedTurnIds.has(turnId)) continue
      session.turnIndexByTurnId.delete(turnId)
      session.turnContextByTurnId.delete(turnId)
    }
    session.reducer.reset()
    if (retainedEvents.length > 0) {
      session.reducer.applyRetained(retainedEvents, { isStreaming: false })
    }
  }

  private publish(session: SessionStore, options: { immediate?: boolean } = {}): void {
    if (options.immediate) {
      this.cancelScheduledPublish(session)
      this.flushPublish(session)
      return
    }
    if (session.publishPending) return
    session.publishPending = true
    // Paint-independent scheduling: a streamed turn must keep publishing to
    // subscribers even when this document is not painting (hidden/occluded, or
    // a host shell whose visible content lives in a separate contentview).
    // rAF alone would starve in those cases; scheduleCoalesced guarantees a
    // timer-backed flush while still coalescing per-frame when visible.
    session.publishTimer = scheduleCoalesced(() => {
      session.publishTimer = null
      session.publishPending = false
      this.flushPublish(session)
    })
  }

  private cancelScheduledPublish(session: SessionStore): void {
    if (!session.publishPending) return
    session.publishTimer?.cancel()
    session.publishTimer = null
    session.publishPending = false
  }

  private flushPublish(session: SessionStore): void {
    session.version += 1
    session.snapshot = createSnapshot(session)
    for (const listener of session.listeners) listener()
  }

  private emitTurnCompleted(session: SessionStore, turnId: string): void {
    const turnIndex = session.turnIndexByTurnId.get(turnId)
    const context = session.turnContextByTurnId.get(turnId)
    if (turnIndex === undefined || !context) return
    const events = session.snapshot.state.events.filter((event) => event.turnId === turnId)
    const completion: BrowserShellRadiusTurnCompletion = {
      scopeId: session.scopeId,
      sessionId: session.sessionId,
      conversationId: context.conversationId,
      projectPath: context.projectPath,
      turnId,
      turnIndex,
      events,
    }
    for (const listener of this.turnCompletedListeners) {
      try {
        listener(completion)
      } catch (error) {
        console.warn(
          '[browser-shell:radius-turn-store] completed-turn listener failed:',
          error instanceof Error ? error.message : String(error),
        )
      }
    }
  }
}

export const browserShellRadiusTurnStore = new BrowserShellRadiusTurnStore()
