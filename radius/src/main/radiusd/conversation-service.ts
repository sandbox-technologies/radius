import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import * as reducerModule from '../../../../packages/chat-core/src/agent/radius-event-reducer.ts'
import type { ChatMessage } from '@inspector/contracts'
import type { ConversationTurn, ConversationFrame } from '@shared/chat/conversation'
import type { SqliteDatabaseLike } from '../lib/persistence/sqlite-database'
import { unwrapModuleNamespace } from '../lib/module-interop'

const { RadiusAgentEventReducer } = unwrapModuleNamespace(reducerModule) as typeof reducerModule

interface Row {
  id: string
  idx: number
  error: string | null
  status: ConversationTurn['status']
  seq: number
}

interface Entry {
  revision: string
  encoded: string
  live?: {
    seq: number
    messages: ChatMessage[]
    reducer: reducerModule.RadiusAgentEventReducer
    parent?: number
  }
}

function reduce(
  row: Row,
  events: CanonicalRadiusAgentEvent[],
  readJournal: () => CanonicalRadiusAgentEvent[],
  before?: Entry['live'],
): Entry {
  const reducer = before?.reducer ?? new RadiusAgentEventReducer()
  const streaming = row.status === 'running'
  const state = reducer.apply(events, { isStreaming: streaming, readJournal })
  const messages = before?.messages.slice() ?? []
  let parent = before?.parent
  for (const { kind, payload } of events) {
    if (kind === 'turn.started' && payload.origin === 'agent' && typeof payload.parentTurnIndex === 'number') {
      parent = payload.parentTurnIndex
    }
    if (kind !== 'turn.started' && kind !== 'system.notice') continue
    const input = payload.userMessage as ChatMessage | undefined
    if (input?.role === 'user' && Array.isArray(input.parts)) {
      messages.push({ ...input, metadata: { ...input.metadata, turnId: row.id, activeTurnIndex: row.idx } })
    }
  }

  const runs = state.agentRuns.map((run) => ({
    ...run,
    turnId: row.id,
    turnIndex: row.idx,
    ...(parent === undefined ? {} : { origin: 'agent' as const, parentTurnIndex: parent }),
  }))
  // This is the only retained representation of a settled turn. All
  // observers receive the same bytes, including after a socket reconnect.
  const turn: ConversationTurn = {
    id: row.id, index: row.idx, seq: row.seq, status: row.status,
    ...(row.status === 'failed' && row.error ? { error: row.error } : {}),
    messages, runs, plans: state.planProgress,
  }
  return {
    revision: row.seq + '/' + row.status,
    encoded: JSON.stringify(turn),
    live: streaming ? { seq: row.seq, messages, reducer, parent } : undefined,
  }
}

export interface Subscription {
  opening?: boolean
  conversationId: string
  limit: number
  initial?: boolean
  activeId?: string
  queue?: object
  revisions: Map<string, string>
}

/** All reads in an update share one SQLite snapshot. Each observer has its
 * own cursor, but all observers of a turn share one incremental reduction. */
export class ConversationService {
  private readonly turns = new Map<string, Entry>()
  private readonly list
  private readonly after

  constructor(private readonly db: Pick<SqliteDatabaseLike, 'prepare' | 'exec'>) {
    this.list = db.prepare(`
      SELECT id, active_turn_index AS idx, status, error,
        (SELECT max(seq) FROM events WHERE turn_id = turns.id) AS seq
      FROM turns WHERE conversation_id = ?
      ORDER BY active_turn_index DESC, created_at DESC, id DESC LIMIT ?`)
    this.after = db.prepare('SELECT payload_json FROM events WHERE turn_id = ? AND seq > ? ORDER BY seq')
  }

  read(sub: Subscription, active: ReadonlySet<string>): ConversationFrame | undefined {
    this.db.exec('BEGIN')
    try {
      const rows = this.list.all(sub.conversationId, sub.limit + 1) as Row[]
      const changed: string[] = []
      const revisions = new Map<string, string>()
      for (const row of rows.slice(0, sub.limit).reverse()) {
        if (row.seq == null) continue
        if (row.status === 'running' && !active.has(row.id)) row.status = 'interrupted'
        const revision = row.seq + '/' + row.status
        revisions.set(row.id, revision)
        if (sub.revisions.get(row.id) === revision) continue
        const cached = this.turns.get(row.id)
        let entry = cached
        if (cached?.revision !== revision) {
          // If a late event changes a settled turn, rebuild that turn alone.
          const previous = cached?.live && row.seq > cached.live.seq ? cached.live : undefined
          const readAfter = (seq: number) =>
            this.after
              .all(row.id, seq)
              .map((raw) => JSON.parse((raw as { payload_json: string }).payload_json) as CanonicalRadiusAgentEvent)
          const events = readAfter(previous?.seq ?? -1)
          entry = reduce(row, events, () => readAfter(-1), previous)
        }
        if (entry) {
          this.turns.set(row.id, entry)
          changed.push(entry.encoded)
        }
      }
      this.db.exec('COMMIT')
      if (!sub.initial && !changed.length && revisions.size === sub.revisions.size && sub.revisions.size > 0) return
      sub.initial = false
      sub.revisions = revisions
      return {
        conversationId: sub.conversationId,
        changed,
        order: [...revisions.keys()],
        hasEarlier: rows.length > sub.limit,
      }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  retain(subscriptions: Iterable<Subscription>): void {
    const visible = new Set<string>()
    for (const sub of subscriptions) for (const id of sub.revisions.keys()) visible.add(id)
    for (const id of this.turns.keys()) if (!visible.has(id)) this.turns.delete(id)
  }
}
