import {
  type AgentRunEntry,
  type CanonicalRadiusAgentEvent,
} from '@inspector/chat-core'
import * as canonicalRadiusEventsModule from '../../../../../../packages/chat-core/src/agent/canonical-radius-events.ts'
import * as radiusEventReducerModule from '../../../../../../packages/chat-core/src/agent/radius-event-reducer.ts'
import type { BrowserShellChatEndPayload } from '@shared/chat/contracts'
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
const { RadiusAgentEventReducer } = resolveModuleNamespace(radiusEventReducerModule)

type Listener = () => void
type TurnCompletedListener = (completion: BrowserShellRadiusTurnCompletion) => void

export interface BrowserShellRadiusTurnSnapshot {
  version: number
  scopeId: string
  sessionId: string
  activeTurnId: string | null
  activeRequestId: string | null
  activeTurnIndex: number | null
  activeTurnHydrated: boolean
  isStreaming: boolean
  end: BrowserShellChatEndPayload | null
}

export interface BrowserShellRadiusTurnCompletion {
  scopeId: string
  sessionId: string
  conversationId: string
  projectPath: string | null
  turnId: string
  turnIndex: number
  events: CanonicalRadiusAgentEvent[]
}

// A current page owns reduction. Keep only the active turn's raw events for
// completion listeners and a possible late legacy subscriber, then release them.
interface StoredTurn {
  conversationId: string
  projectPath: string | null
  index: number
  events: Map<string, CanonicalRadiusAgentEvent>
  lastSeq: number
}

interface SessionStore {
  snapshot: BrowserShellRadiusTurnSnapshot
  listeners: Map<Listener, () => boolean>
  turns: Map<string, StoredTurn>
  startedAt: number | null
}

export interface BeginBrowserShellRadiusTurnInput {
  scopeId: string
  sessionId: string
  turnId: string
  requestId: string
  activeTurnIndex: number
  conversationId: string
  projectPath: string | null
}

export interface ApplyBrowserShellRadiusTurnEventsInput {
  scopeId: string
  sessionId: string
  turnId: string
  events: CanonicalRadiusAgentEvent[]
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

function appendEvents(turn: StoredTurn, events: CanonicalRadiusAgentEvent[]) {
  for (const event of events) {
    if (turn.events.has(event.eventId)) continue
    turn.events.set(event.eventId, event)
    turn.lastSeq = Math.max(turn.lastSeq, event.seq)
  }
}

function needsHistory(session: SessionStore) {
  for (const requested of session.listeners.values()) if (requested()) return true
  return false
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
    end: null,
  }
}

class BrowserShellRadiusTurnStore {
  private readonly sessions = new Map<string, SessionStore>()
  private readonly turnCompletedListeners = new Set<TurnCompletedListener>()

  subscribeTurnCompleted(listener: TurnCompletedListener): () => void {
    this.turnCompletedListeners.add(listener)
    return () => this.turnCompletedListeners.delete(listener)
  }

  subscribe(scopeId: string, sessionId: string, listener: Listener, needsLegacyRuns = () => false): () => void {
    const session = this.getOrCreateSession(scopeId, sessionId)
    session.listeners.set(listener, needsLegacyRuns)
    return () => {
      session.listeners.delete(listener)
      this.releaseHistory(session)
    }
  }

  getSnapshot(scopeId: string, sessionId: string): BrowserShellRadiusTurnSnapshot {
    return this.sessions.get(this.getKey(scopeId, sessionId))?.snapshot ?? createEmptySnapshot(scopeId, sessionId)
  }

  // Only an older document requests a host reduction. The current page
  // consumes events directly and never needs a second run graph in chrome.
  getLegacyAgentRuns(scopeId: string, sessionId: string): AgentRunEntry[] {
    const session = this.sessions.get(this.getKey(scopeId, sessionId))
    if (!session?.turns.size) return []
    const indexes = new Map<string, number>()
    const events: CanonicalRadiusAgentEvent[] = []
    for (const [id, turn] of session.turns) {
      indexes.set(id, turn.index)
      for (const event of turn.events.values()) events.push(event)
    }
    const reducer = new RadiusAgentEventReducer()
    const state = reducer.applyRetained(events, { isStreaming: session.snapshot.isStreaming })
    return state.agentRuns.map(run => {
      const metadata = reducer.getRunMetadata(run.runId, indexes)
      return {
        ...run,
        turnIndex: metadata?.turnIndex ?? run.turnIndex,
        turnId: metadata?.turnId ?? run.turnId,
        ...(metadata?.parentTurnIndex !== undefined
          ? { origin: 'agent' as const, parentTurnIndex: metadata.parentTurnIndex }
          : {}),
      }
    }).sort((left, right) => (
      (left.turnIndex ?? Number.MAX_SAFE_INTEGER) - (right.turnIndex ?? Number.MAX_SAFE_INTEGER)
    ))
  }

  lastSequence(scopeId: string, sessionId: string, turnId: string): number {
    return this.sessions.get(this.getKey(scopeId, sessionId))?.turns.get(turnId)?.lastSeq ?? 0
  }

  hasHistory(scopeId: string, sessionId: string): boolean {
    return !!this.sessions.get(this.getKey(scopeId, sessionId))?.turns.size
  }

  beginTurn(input: BeginBrowserShellRadiusTurnInput): void {
    const session = this.getOrCreateSession(input.scopeId, input.sessionId)
    for (const [id, turn] of session.turns) {
      if (turn.index >= input.activeTurnIndex) session.turns.delete(id)
    }
    session.turns.set(input.turnId, {
      conversationId: input.conversationId, projectPath: input.projectPath,
      index: input.activeTurnIndex, events: new Map(), lastSeq: 0,
    })
    session.startedAt = nowMs()
    this.publish(session, {
      activeTurnId: input.turnId, activeRequestId: input.requestId, activeTurnIndex: input.activeTurnIndex,
      activeTurnHydrated: false, isStreaming: true, end: null,
    })
  }

  applyEvents(input: ApplyBrowserShellRadiusTurnEventsInput): void {
    const session = this.sessions.get(this.getKey(input.scopeId, input.sessionId))
    if (session?.snapshot.activeTurnId !== input.turnId) return
    const turn = session.turns.get(input.turnId)
    if (turn) appendEvents(turn, input.events)
  }

  endTurn(input: EndBrowserShellRadiusTurnInput): void {
    const { scopeId, sessionId, turnId, end } = input
    const session = this.sessions.get(this.getKey(scopeId, sessionId))
    if (session?.snapshot.activeTurnId !== turnId) return
    const turn = session.turns.get(turnId)
    this.publish(session, {
      activeTurnId: null, activeRequestId: null, activeTurnIndex: null,
      activeTurnHydrated: false, isStreaming: false, end,
    })
    this.releaseHistory(session)
    if (!turn || !this.turnCompletedListeners.size) return
    const completion = {
      scopeId, sessionId, turnId, conversationId: turn.conversationId, projectPath: turn.projectPath,
      turnIndex: turn.index, events: [...turn.events.values()].sort((a, b) => a.seq - b.seq),
    }
    for (const listener of this.turnCompletedListeners) {
      try {
        listener(completion)
      } catch (error) {
        console.warn('[browser-shell:radius-turn-store] completed-turn listener failed:',
          error instanceof Error ? error.message : String(error))
      }
    }
  }

  markActiveTurnStopped(scopeId: string, sessionId: string): void {
    const session = this.sessions.get(this.getKey(scopeId, sessionId))
    const turnId = session?.snapshot.activeTurnId
    if (!session || !turnId) return
    const turn = session.turns.get(turnId)
    const durationMs = session.startedAt === null ? undefined : Math.max(0, Math.round(nowMs() - session.startedAt))
    if (turn) {
      appendEvents(turn, [createCanonicalRadiusAgentEvent({
        conversationId: turn.conversationId, turnId, seq: Math.max(2, turn.lastSeq + 1),
        eventId: getStoppedChatStatusEventId(turnId), kind: 'system.notice', status: 'cancelled',
        source: 'pi', runId: turn.events.values().next().value?.runId ?? turnId,
        payload: { ...buildStoppedChatStatusNoticePayload(durationMs) },
      })])
    }
    this.endTurn({ scopeId, sessionId, turnId, end: {
      ok: false, reason: 'aborted', ...(durationMs !== undefined ? { durationMs } : {}),
    } })
  }

  resetSession(scopeId: string, sessionId: string): void {
    const session = this.sessions.get(this.getKey(scopeId, sessionId))
    if (!session) return
    session.turns.clear()
    this.publish(session, createEmptySnapshot(scopeId, sessionId))
    this.releaseHistory(session)
  }

  hydrateSession(input: HydrateBrowserShellRadiusTurnInput): void {
    const { scopeId, sessionId } = input
    const session = this.sessions.get(this.getKey(scopeId, sessionId))
    if (!session || session.snapshot.isStreaming || !needsHistory(session)) return
    const snapshot = createEmptySnapshot(scopeId, sessionId)
    session.turns.clear()
    session.startedAt = null
    for (const turn of input.turns) {
      const activeTurnIndex = Math.max(0, Math.floor(turn.activeTurnIndex))
      const stored: StoredTurn = {
        conversationId: input.conversationId, projectPath: input.projectPath,
        index: activeTurnIndex, events: new Map(), lastSeq: 0,
      }
      appendEvents(stored, turn.events)
      session.turns.set(turn.turnId, stored)
      if (turn.status === 'running' && !turn.end) {
        snapshot.activeTurnId = turn.turnId
        snapshot.activeRequestId = turn.requestId
        snapshot.activeTurnIndex = activeTurnIndex
        snapshot.activeTurnHydrated = true
        snapshot.isStreaming = true
        snapshot.end = null
      } else if (turn.end && !snapshot.isStreaming) snapshot.end = turn.end
    }
    this.publish(session, snapshot)
  }

  private getKey(scopeId: string, sessionId: string): string {
    return JSON.stringify([scopeId, sessionId])
  }

  private getOrCreateSession(scopeId: string, sessionId: string): SessionStore {
    const key = this.getKey(scopeId, sessionId)
    let session = this.sessions.get(key)
    if (!session) {
      session = { snapshot: createEmptySnapshot(scopeId, sessionId), turns: new Map(), listeners: new Map(), startedAt: null }
      this.sessions.set(key, session)
    }
    return session
  }

  private releaseHistory(session: SessionStore): void {
    const { activeTurnId, scopeId, sessionId } = session.snapshot
    if (!needsHistory(session)) {
      for (const id of session.turns.keys()) if (id !== activeTurnId) session.turns.delete(id)
    }
    // Transport streams survive view changes. A recovered legacy stream
    // has no transport and its last observer owns its lifetime.
    if (!session.listeners.size && (!activeTurnId || session.snapshot.activeTurnHydrated)) {
      const key = this.getKey(scopeId, sessionId)
      if (this.sessions.get(key) === session) this.sessions.delete(key)
    }
  }

  private publish(session: SessionStore, update: Partial<BrowserShellRadiusTurnSnapshot>): void {
    session.snapshot = { ...session.snapshot, ...update, version: session.snapshot.version + 1 }
    for (const listener of session.listeners.keys()) listener()
  }
}

export const browserShellRadiusTurnStore = new BrowserShellRadiusTurnStore()
