import type { AgentEvent } from './types'
import type { AgentEventItem, AgentRunEntry } from './output-types'
import type { ContextWindowState } from '../context/types'
import type { InterleavedToolGrouping } from './legacy-harness-compat'
import { normalizePlanStepStatus, type PlanStepStatus } from './plan-step-status'
import { IncrementalAgentProcessor } from '../IncrementalAgentProcessor'
import {
  projectCanonicalRadiusEventToAgentEvents,
  visibleCanonicalRadiusEvents,
  type CanonicalRadiusAgentEvent,
} from './canonical-radius-events'

export interface RadiusAgentEventReducerState {
  turnId: string | null
  lastSeq: number
  agentItems: AgentEventItem[]
  agentRuns: AgentRunEntry[]
  planProgress: RadiusReducedPlanProgress[]
  fileChanges: RadiusReducedFileChange[]
  fileChangeSummary: RadiusReducedFileChangeSummary
  contextState: ContextWindowState | null
  terminalStatus: 'idle' | 'running' | 'completed' | 'failed' | 'cancelled'
}

export type RadiusReducedPlanStepStatus = PlanStepStatus

export interface RadiusReducedPlanStep {
  id: string
  content: string
  status: RadiusReducedPlanStepStatus
}

export interface RadiusReducedPlanProgress {
  turnId: string
  key: string
  /** Tool calls whose applied mutations are represented by this plan. */
  contributingToolIds: string[]
  steps: RadiusReducedPlanStep[]
  totalCount: number
  completedCount: number
  currentStepIndex: number
  lastSeq: number
}

export interface RadiusReducedFileChange {
  eventId: string
  turnId: string
  toolId?: string
  snapshotScope: 'item' | 'turn'
  path: string
  kind: string
  linesAdded: number
  linesRemoved: number
  patch?: string
  seq: number
}

export interface RadiusReducedFileChangeSummary {
  filesChanged: number
  linesAdded: number
  linesRemoved: number
}

export function createRadiusAgentEventReducerState(): RadiusAgentEventReducerState {
  return {
    turnId: null,
    lastSeq: 0,
    agentItems: [],
    agentRuns: [],
    planProgress: [],
    fileChanges: [],
    fileChangeSummary: {
      filesChanged: 0,
      linesAdded: 0,
      linesRemoved: 0,
    },
    contextState: null,
    terminalStatus: 'idle',
  }
}

// Durable streams already have a journal. A transient child stream needs
// its own ordered input only so it can replay a refusal or moderated reply.
function transientJournal() {
  const inputs = new Map<string, CanonicalRadiusAgentEvent>()
  return (events: CanonicalRadiusAgentEvent[]) => {
    for (const event of events) inputs.set(event.eventId, event)
    return () => Array.from(inputs.values()).sort(compareCanonicalEvents)
  }
}

export class RadiusAgentEventReducer {
  private readonly processor = new IncrementalAgentProcessor()
  private readonly seen = new Set<string>()
  private readonly retractions: CanonicalRadiusAgentEvent[] = []
  private readonly grouping: Record<string, InterleavedToolGrouping> = Object.create(null)
  private state = createRadiusAgentEventReducerState()
  private last?: Pick<CanonicalRadiusAgentEvent, 'conversationId' | 'turnId' | 'createdAt' | 'seq'>
  private journal = transientJournal()
  private readonly planProgressByTurnId = new Map<string, RadiusReducedPlanProgress>()
  private readonly fileChangesByKey = new Map<string, RadiusReducedFileChange>()
  private readonly turnsWithTurnSnapshots = new Set<string>()
  private latestContextState: ContextWindowState | null = null
  private latestTurnId: string | null = null
  private readonly lastSeqByTurnId = new Map<string, number>()
  private terminalStatus: RadiusAgentEventReducerState['terminalStatus'] = 'idle'
  private planProgressDirty = false
  private fileChangesDirty = false

  getState(): RadiusAgentEventReducerState {
    return this.state
  }

  reset() {
    this.seen.clear()
    this.last = undefined
    this.retractions.length = 0
    this.journal = transientJournal()
    this.processor.reset()
    this.planProgressByTurnId.clear()
    this.fileChangesByKey.clear()
    this.turnsWithTurnSnapshots.clear()
    this.lastSeqByTurnId.clear()
    this.latestContextState = this.latestTurnId = null
    this.terminalStatus = 'idle'
    for (const id in this.grouping) delete this.grouping[id]
    this.state = createRadiusAgentEventReducerState()
  }

  apply(events: CanonicalRadiusAgentEvent[], options: {
    isStreaming?: boolean
    readJournal?: () => CanonicalRadiusAgentEvent[]
  } = {}): RadiusAgentEventReducerState {
    const batch = events.filter(event => {
      if (this.seen.has(event.eventId)) return false
      this.seen.add(event.eventId)
      return true
    }).sort(compareCanonicalEvents)
    if (!batch.length) return this.state
    const read = options.readJournal ?? this.journal(batch)
    if (this.last && (compareCanonicalEvents(this.last, batch[0]) > 0 ||
        batch.some(event => event.kind === 'transcript.retracted'))) {
      const all = read()
      this.reset()
      return this.apply(all, options)
    }
    const { conversationId, turnId, createdAt, seq } = batch[batch.length - 1]
    this.last = { conversationId, turnId, createdAt, seq }
    const projected: AgentEvent[] = []
    const visible = visibleCanonicalRadiusEvents(this.retractions.length ? [...this.retractions, ...batch] : batch)
    for (const event of visible) {
      if (event.kind === 'transcript.retracted') continue
      for (const item of projectCanonicalRadiusEventToAgentEvents(event)) projected.push(item)
      this.applyReducedEvent(event)
    }
    for (const event of batch) {
      if (event.kind === 'transcript.retracted') this.retractions.push(event)
      this.lastSeqByTurnId.set(event.turnId, Math.max(this.lastSeqByTurnId.get(event.turnId) ?? 0, event.seq))
    }
    const processed = this.processor.appendEvents(projected, {
      isStreaming: options.isStreaming ?? false,
      interleavedToolGroupingByRunId: this.grouping,
    })
    let { planProgress, fileChanges, fileChangeSummary } = this.state
    if (this.planProgressDirty) {
      planProgress = Array.from(this.planProgressByTurnId.values()).sort((a, b) => a.lastSeq - b.lastSeq)
      this.planProgressDirty = false
    }
    if (this.fileChangesDirty) {
      const allFileChanges = Array.from(this.fileChangesByKey.values()).sort((a, b) => a.seq - b.seq)
      fileChanges = allFileChanges.filter((file) => (
        file.snapshotScope === 'turn' || !this.turnsWithTurnSnapshots.has(file.turnId)
      ))
      fileChangeSummary = summarizeFileChanges(fileChanges)
      this.fileChangesDirty = false
    }
    const latestTurnId = this.latestTurnId

    this.state = {
      turnId: latestTurnId,
      lastSeq: latestTurnId ? this.lastSeqByTurnId.get(latestTurnId) ?? 0 : 0,
      agentItems: processed.items,
      agentRuns: processed.runs,
      planProgress, fileChanges, fileChangeSummary,
      contextState: this.latestContextState,
      terminalStatus: this.terminalStatus,
    }
    return this.state
  }

  private applyReducedEvent(event: CanonicalRadiusAgentEvent): void {
    if (this.latestTurnId !== event.turnId) {
      this.latestTurnId = event.turnId
      this.terminalStatus = 'running'
    } else if (this.terminalStatus === 'idle') {
      this.terminalStatus = 'running'
    }
    this.lastSeqByTurnId.set(
      event.turnId,
      Math.max(this.lastSeqByTurnId.get(event.turnId) ?? 0, event.seq),
    )

    // Exhaustive over RadiusAgentEventKind: a new event kind must be classified
    // here (even as an explicit no-op) or it is a compile error — no kind can be
    // silently dropped from the reduced state.
    switch (event.kind) {
      case 'question.resolved':
      case 'transcript.retracted':
        // The item processor carries the durable question resolution.
        return
      case 'message.delta':
      case 'message.completed':
        return
      case 'context.updated':
        this.latestContextState = contextStateFromEvent(event)
        return
      case 'permission.requested':
      case 'permission.resolved':
      case 'permission.expired':
      case 'permission.cancelled':
        return
      case 'tool.started':
      case 'tool.output.delta':
      case 'tool.completed':
        this.applyPlanProgressEvent(event)
        return
      case 'file.patch.updated': {
        const snapshotScope = event.payload.snapshotScope === 'turn' ? 'turn' : 'item'
        if (snapshotScope === 'turn') this.turnsWithTurnSnapshots.add(event.turnId)
        const toolId = stringValue(event.payload.toolId, event.parentId)
        const scopeKey = snapshotScope === 'turn'
          ? `turn:${event.turnId}`
          : toolId
            ? `tool:${toolId}`
            : `event:${event.eventId}`
        const snapshotPaths = Array.isArray(event.payload.snapshotPaths)
          ? new Set(event.payload.snapshotPaths.filter((path): path is string => typeof path === 'string'))
          : null
        if (snapshotPaths) {
          for (const [key, existing] of this.fileChangesByKey) {
            if (key.startsWith(`${scopeKey}\0`) && !snapshotPaths.has(existing.path)) {
              this.fileChangesByKey.delete(key)
            }
          }
        }
        const fileChange = reduceFileChangeEvent(event)
        if (fileChange) {
          const key = `${scopeKey}\0${fileChange.path}`
          this.fileChangesByKey.set(key, fileChange)
        }
        this.fileChangesDirty = true
        return
      }
      case 'turn.completed':
      case 'turn.error':
        this.terminalStatus = terminalStatusFromEvent(event)
        return
      // Intentionally not tracked in the reduced state (no-ops, but explicit so
      // the exhaustiveness check holds): lifecycle/heartbeat, message/reasoning
      // start markers, and reasoning/system rows handled by the processor layer.
      case 'turn.started': {
        const transcript = (event.payload as { transcript?: { interleavedTools?: unknown } } | undefined)?.transcript
        const mode = transcript?.interleavedTools
        if (mode === 'all' || mode === 'explore-and-edits') {
          this.grouping[event.runId] = mode
        }
        return
      }
      case 'turn.heartbeat':
      case 'message.started':
      case 'reasoning.started':
      case 'reasoning.delta':
      case 'reasoning.completed':
      case 'system.notice':
        return
      default: {
        const _exhaustive: never = event.kind
        void _exhaustive
        return
      }
    }
  }

  private applyPlanProgressEvent(event: CanonicalRadiusAgentEvent): void {
    const snapshot = planSnapshotFromEvent(event)
    if (snapshot) {
      const toolId = stringValue(event.payload.toolId, event.parentId ?? event.eventId)
      const existing = this.planProgressByTurnId.get(event.turnId)
      this.planProgressByTurnId.set(event.turnId, buildPlanProgress({
        turnId: event.turnId,
        key: toolId,
        contributingToolIds: appendUnique(existing?.contributingToolIds ?? [], toolId),
        steps: snapshot.steps,
        totalCount: snapshot.totalCount,
        lastSeq: event.seq,
      }))
      this.planProgressDirty = true
    }

    const mutation = planMutationFromEvent(event)
    if (!mutation) return

    const existing = this.planProgressByTurnId.get(event.turnId)
    const toolId = stringValue(event.payload.toolId, event.parentId ?? event.eventId)
    const steps = existing?.steps.map((step) => ({ ...step })) ?? []
    const stepIndex = steps.findIndex((step) => step.id === mutation.id)

    if (mutation.operation === 'remove') {
      if (stepIndex < 0) return
      steps.splice(stepIndex, 1)
    } else if (stepIndex >= 0) {
      const current = steps[stepIndex]
      steps[stepIndex] = {
        ...current,
        ...(mutation.content ? { content: mutation.content } : {}),
        ...(mutation.status ? { status: mutation.status } : {}),
      }
    } else {
      if (!mutation.content) return
      steps.push({
        id: mutation.id,
        content: mutation.content,
        status: mutation.status ?? 'pending',
      })
    }

    if (steps.length === 0) {
      this.planProgressByTurnId.delete(event.turnId)
      this.planProgressDirty = true
      return
    }

    this.planProgressByTurnId.set(event.turnId, buildPlanProgress({
      turnId: event.turnId,
      key: existing?.key ?? `plan:${event.turnId}`,
      contributingToolIds: appendUnique(existing?.contributingToolIds ?? [], toolId),
      steps,
      totalCount: mutation.operation === 'remove'
        ? steps.length
        : existing
          ? Math.max(existing.totalCount, steps.length)
          : steps.length,
      lastSeq: event.seq,
    }))
    this.planProgressDirty = true
  }

}

function compareCanonicalEvents(a: Pick<CanonicalRadiusAgentEvent, 'conversationId' | 'turnId' | 'createdAt' | 'seq'>, b: CanonicalRadiusAgentEvent): number {
  if (a.conversationId !== b.conversationId) return a.conversationId.localeCompare(b.conversationId)
  if (a.turnId === b.turnId) return a.seq - b.seq
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
  return a.turnId.localeCompare(b.turnId)
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function planStepContent(value: Record<string, unknown>): string {
  for (const candidate of [value.content, value.step, value.subject]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  return ''
}

function planSnapshotFromEvent(event: CanonicalRadiusAgentEvent): {
  steps: RadiusReducedPlanStep[]
  totalCount: number
} | null {
  const args = objectValue(event.payload.args)
  const result = objectValue(event.payload.result)
  const success = objectValue(result?.success)
  const todos = Array.isArray(success?.todos)
    ? success.todos
    : Array.isArray(args?.todos)
      ? args.todos
      : null
  if (!todos || todos.length === 0) return null

  const toolName = stringValue(event.payload.toolName).toLowerCase()
  const tool = objectValue(event.payload.tool)
  const isPlanTool = tool?.kind === 'todos'
    || toolName === 'codexplan'
    || toolName === 'todowrite'
    || toolName === 'todoread'
  if (!isPlanTool) return null

  const steps = todos.flatMap<RadiusReducedPlanStep>((value, index) => {
    const record = objectValue(value)
    if (!record) return []
    const content = planStepContent(record)
    if (!content) return []
    return [{
      id: stringValue(record.id, `${stringValue(event.payload.toolId, event.eventId)}-step-${index}`),
      content,
      status: normalizePlanStepStatus(record.status),
    }]
  })
  if (steps.length === 0) return null

  const explicitTotal = Number(success?.totalCount ?? args?.totalCount)
  return {
    steps,
    totalCount: Number.isFinite(explicitTotal) && explicitTotal > 0
      ? Math.max(steps.length, explicitTotal)
      : steps.length,
  }
}

function planMutationFromEvent(event: CanonicalRadiusAgentEvent): {
  operation: 'upsert' | 'remove'
  id: string
  content?: string
  status?: RadiusReducedPlanStepStatus
} | null {
  // Incremental mutations describe confirmed provider state. Never apply
  // speculative starts or terminal failures, even if an adapter accidentally
  // attached a mutation payload to them.
  if (
    event.kind !== 'tool.completed'
    || event.status === 'failed'
    || event.status === 'cancelled'
  ) {
    return null
  }
  const mutation = objectValue(event.payload.planMutation)
  if (!mutation) return null
  const id = stringValue(mutation.id)
  if (!id) return null
  const operation = mutation.operation === 'remove' ? 'remove' : 'upsert'
  const content = typeof mutation.content === 'string' && mutation.content.trim()
    ? mutation.content.trim()
    : undefined
  const status = typeof mutation.status === 'string'
    ? normalizePlanStepStatus(mutation.status)
    : undefined
  return { operation, id, content, status }
}

function buildPlanProgress(args: {
  turnId: string
  key: string
  contributingToolIds: string[]
  steps: RadiusReducedPlanStep[]
  totalCount: number
  lastSeq: number
}): RadiusReducedPlanProgress {
  const completedCount = args.steps.filter((step) => step.status === 'completed').length
  const inProgressIndex = args.steps.findIndex((step) => step.status === 'in_progress')
  const nextPendingIndex = args.steps.findIndex((step) => step.status === 'pending')
  const currentStepIndex = inProgressIndex >= 0
    ? inProgressIndex
    : nextPendingIndex >= 0
      ? nextPendingIndex
      : args.steps.length - 1
  return {
    turnId: args.turnId,
    key: args.key,
    contributingToolIds: args.contributingToolIds,
    steps: args.steps,
    totalCount: args.totalCount,
    completedCount,
    currentStepIndex,
    lastSeq: args.lastSeq,
  }
}

function appendUnique(values: string[], value: string): string[] {
  return values.includes(value) ? values.slice() : [...values, value]
}

function contextStateFromEvent(event: CanonicalRadiusAgentEvent): ContextWindowState {
  const usedTokens = numberValue(event.payload.usedTokens)
  const maxTokens = numberValue(event.payload.maxTokens)
  return {
    tokensUsed: usedTokens,
    tokenLimit: maxTokens,
    percentageRemaining: maxTokens > 0
      ? Math.max(0, 100 - (usedTokens / maxTokens) * 100)
      : 100,
    inputTokens: typeof event.payload.inputTokens === 'number' ? event.payload.inputTokens : undefined,
    outputTokens: typeof event.payload.outputTokens === 'number' ? event.payload.outputTokens : undefined,
    cachedTokens: typeof event.payload.cachedTokens === 'number' ? event.payload.cachedTokens : undefined,
    source: 'provider',
    updatedAtMs: event.createdAt,
    messagesToCompact: 0,
  }
}

function terminalStatusFromEvent(event: CanonicalRadiusAgentEvent): RadiusAgentEventReducerState['terminalStatus'] {
  if (event.kind === 'turn.error' || event.status === 'failed') return 'failed'
  if (event.status === 'cancelled') return 'cancelled'
  return 'completed'
}

function reduceFileChangeEvent(event: CanonicalRadiusAgentEvent): RadiusReducedFileChange | null {
  const file = objectValue(event.payload.file)
  const path = stringValue(file?.sourcePath, stringValue(file?.path, stringValue(event.payload.path, '')))
  if (!path) return null
  const patch = typeof file?.patch === 'string'
    ? file.patch
    : typeof event.payload.patch === 'string'
      ? event.payload.patch
      : undefined
  return {
    eventId: event.eventId,
    turnId: event.turnId,
    toolId: stringValue(event.payload.toolId, event.parentId),
    snapshotScope: event.payload.snapshotScope === 'turn' ? 'turn' : 'item',
    path,
    kind: stringValue(file?.kind, stringValue(event.payload.kind, 'modify')),
    linesAdded: numberValue(file?.linesAdded, numberValue(event.payload.linesAdded)),
    linesRemoved: numberValue(file?.linesRemoved, numberValue(event.payload.linesRemoved)),
    patch,
    seq: event.seq,
  }
}

function summarizeFileChanges(fileChanges: RadiusReducedFileChange[]): RadiusReducedFileChangeSummary {
  const paths = new Set<string>()
  let linesAdded = 0
  let linesRemoved = 0
  for (const file of fileChanges) {
    paths.add(file.path)
    linesAdded += file.linesAdded
    linesRemoved += file.linesRemoved
  }
  return {
    filesChanged: paths.size,
    linesAdded,
    linesRemoved,
  }
}
