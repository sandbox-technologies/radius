import type { AgentEvent } from './types'
import type { AgentEventItem, AgentRunEntry, FileDelta } from './output-types'
import type { InterleavedToolGrouping } from './legacy-harness-compat'
import { normalizePlanStepStatus, type PlanStepStatus } from './plan-step-status'
import { IncrementalAgentProcessor } from '../IncrementalAgentProcessor'
import {
  filePatchFromPayload,
  fileDelta,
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

export interface RadiusReducedFileChange extends FileDelta {
  eventId: string
  turnId: string
  toolId?: string
  snapshotScope: 'item' | 'turn'
  seq: number
}

export function createRadiusAgentEventReducerState(): RadiusAgentEventReducerState {
  return {
    turnId: null,
    lastSeq: 0,
    agentItems: [],
    agentRuns: [],
    planProgress: [],
    fileChanges: [],
    terminalStatus: 'idle',
  }
}

export class RadiusAgentEventReducer {
  private readonly processor = new IncrementalAgentProcessor()
  private readonly retracted = new Set<string>()
  private readonly grouping: Record<string, InterleavedToolGrouping> = Object.create(null)
  private state = createRadiusAgentEventReducerState()
  private last?: Pick<CanonicalRadiusAgentEvent, 'conversationId' | 'turnId' | 'createdAt' | 'seq'>
  private readonly planProgressByTurnId = new Map<string, RadiusReducedPlanProgress>()
  // A turn snapshot replaces all item changes, even when it is empty.
  private readonly changes = new Map<string, { scope: 'turn' | 'item'; root?: string; files: Map<string, RadiusReducedFileChange> }>()

  getState(): RadiusAgentEventReducerState {
    return this.state
  }

  reset() {
    this.last = undefined
    this.retracted.clear()
    this.processor.reset()
    this.planProgressByTurnId.clear()
    this.changes.clear()
    for (const id in this.grouping) delete this.grouping[id]
    this.state = createRadiusAgentEventReducerState()
  }

  apply(events: CanonicalRadiusAgentEvent[], options: {
    isStreaming?: boolean
    readJournal?: () => CanonicalRadiusAgentEvent[]
  } = {}): RadiusAgentEventReducerState {
    if (!events.length) return this.state
    // Both the database and child streams assign a unique increasing sequence.
    // Rebuild from the owning journal only when earlier rows become invalid.
    const batch = options.readJournal || events.length === 1 ? events
      : [...new Map(events.map(event => [event.eventId, event])).values()].sort(compareCanonicalEvents)
    if (this.last && (compareCanonicalEvents(this.last, batch[0]) >= 0 ||
        batch.some(event => event.kind === 'transcript.retracted'))) {
      if (!options.readJournal) throw Error('Replaying an earlier event requires the source journal')
      const all = options.readJournal()
      this.reset()
      return this.apply(all, options)
    }
    const { conversationId, turnId, createdAt, seq } = batch[batch.length - 1]
    this.last = { conversationId, turnId, createdAt, seq }
    const projected: AgentEvent[] = []
    const visible = visibleCanonicalRadiusEvents(batch, this.retracted)
    let { planProgress, fileChanges } = this.state
    let changedPlans = false
    let changedFiles = false
    let { terminalStatus } = this.state
    let currentTurn = this.state.turnId
    for (const event of visible) {
      if (event.kind === 'transcript.retracted') continue
      // Older journals stored a synthetic tool after the final reply, usually
      // followed by the same canonical file rows. Rendering that tool as new
      // work hides the answer. Fold it into the same per-path map instead.
      if (event.kind === 'tool.completed' && event.payload.toolName === 'TurnWorktreeDiff') {
        const snapshot = objectValue(objectValue(event.payload.result)?.success)
        if (snapshot?.snapshotScope === 'turn' && snapshot.snapshotSource === 'worktree-final' &&
            Array.isArray(snapshot.files)) {
          this.changes.delete(event.turnId)
          for (const file of snapshot.files) {
            this.applyFileChange({ ...event, kind: 'file.patch.updated',
              payload: { snapshotScope: 'turn', toolId: event.payload.toolId, file } })
          }
          if (!snapshot.files.length) this.changes.set(event.turnId, { scope: 'turn', files: new Map() })
          changedFiles = true
          continue
        }
      }
      const items = projectCanonicalRadiusEventToAgentEvents(event)
      if (currentTurn !== event.turnId) {
        currentTurn = event.turnId
        terminalStatus = 'running'
      }
      if (event.kind === 'turn.completed' || event.kind === 'turn.error') terminalStatus = terminalStatusFromEvent(event)
      if (event.kind === 'turn.started') {
        const mode = objectValue(event.payload.transcript)?.interleavedTools
        if (mode === 'all' || mode === 'explore-and-edits') this.grouping[event.runId] = mode
      } else if (event.kind === 'file.patch.updated') {
        this.applyFileChange(event)
        if (event.payload.snapshotScope === 'turn') {
          const files = this.changes.get(event.turnId)!.files
          let linesAdded = 0, linesRemoved = 0
          for (const change of files.values()) {
            linesAdded += change.linesAdded
            linesRemoved += change.linesRemoved
          }
          const path = files.size === 1 ? files.values().next().value?.path : undefined
          for (const item of items) {
            if (item.type === 'tool_call') item.changeTotals = { count: files.size, linesAdded, linesRemoved, path }
          }
        }
        changedFiles = true
      } else if (event.kind === 'tool.started' || event.kind === 'tool.completed' || event.kind === 'tool.output.delta') {
        const before = this.planProgressByTurnId.get(event.turnId)
        this.applyPlanProgressEvent(event)
        changedPlans ||= before !== this.planProgressByTurnId.get(event.turnId)
      }
      projected.push(...items)
    }
    const processed = this.processor.appendEvents(projected, {
      isStreaming: options.isStreaming ?? false,
      interleavedToolGroupingByRunId: this.grouping,
    })
    if (changedPlans) planProgress = [...this.planProgressByTurnId.values()].sort((a, b) => a.lastSeq - b.lastSeq)
    if (changedFiles) fileChanges = [...this.changes.values()].flatMap(turn => [...turn.files.values()]).sort((a, b) => a.seq - b.seq)
    this.state = {
      turnId, lastSeq: seq,
      agentItems: processed.items,
      agentRuns: processed.runs.map((run, index, runs) => {
        if (index !== runs.length - 1 && (runs[index + 1].turnId ?? turnId) === (run.turnId ?? turnId)) return run
        const changes = this.changes.get(run.turnId ?? turnId)
        if (changes?.scope !== 'turn') return run
        return {
          ...run,
          fileDeltaRoot: changes.root,
          fileDeltas: Array.from(changes.files.values(), fileDelta),
        }
      }),
      planProgress, fileChanges,
      terminalStatus,
    }
    return this.state
  }

  private applyFileChange(event: CanonicalRadiusAgentEvent) {
    const scope = event.payload.snapshotScope === 'turn' ? 'turn' : 'item'
    let turn = this.changes.get(event.turnId)
    if (turn?.scope === 'turn' && scope === 'item') return
    if (!turn || turn.scope !== scope) {
      turn = { scope, files: new Map() }
      this.changes.set(event.turnId, turn)
    }
    if (typeof event.payload.projectPath === 'string') turn.root = event.payload.projectPath
    const owner = scope === 'turn' ? '' : stringValue(event.payload.toolId, event.parentId ?? event.eventId)
    if (Array.isArray(event.payload.snapshotPaths)) {
      const retained = new Set(event.payload.snapshotPaths)
      for (const [key, file] of turn.files) {
        if (key.startsWith(owner + '\0') && !retained.has(file.path)) turn.files.delete(key)
      }
    }
    const file = reduceFileChangeEvent(event)
    if (file) turn.files.set(owner + '\0' + file.path, file)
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

  if (objectValue(event.payload.tool)?.kind !== 'todos') return null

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

function terminalStatusFromEvent(event: CanonicalRadiusAgentEvent): RadiusAgentEventReducerState['terminalStatus'] {
  if (event.kind === 'turn.error' || event.status === 'failed') return 'failed'
  if (event.status === 'cancelled') return 'cancelled'
  return 'completed'
}

function reduceFileChangeEvent(event: CanonicalRadiusAgentEvent): RadiusReducedFileChange | null {
  const file = filePatchFromPayload(objectValue(event.payload.file) ?? event.payload)
  if (!file) return null
  return {
    ...fileDelta(file),
    path: file.sourcePath ?? file.path,
    eventId: event.eventId,
    turnId: event.turnId,
    toolId: stringValue(event.payload.toolId, event.parentId),
    snapshotScope: event.payload.snapshotScope === 'turn' ? 'turn' : 'item',
    seq: event.seq,
  }
}
