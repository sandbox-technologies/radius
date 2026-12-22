import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'
import * as canonical from '@inspector/chat-core/agent/canonical-radius-events'
import * as reducerModule from '@inspector/chat-core'
import * as appendModule from '../../../../packages/chat-core/src/agent/tool-output-append.ts'
import type { ChatMessage } from '@inspector/contracts'
import { itemChange, turnRevision, type ConversationItemPatch, type ConversationTurn, type ConversationFrame } from '@shared/chat/conversation'
import type { SqliteDatabaseLike } from '../lib/persistence/sqlite-database'
import { unwrapModuleNamespace } from '../lib/module-interop'
import { hasLegacyMessages, legacyWindow, mixedPrompts, type LegacyGroupCache } from './legacy-window'

const { RadiusAgentEventReducer } = unwrapModuleNamespace(reducerModule)
const { appendedSuffix } = unwrapModuleNamespace(appendModule)
const { isCanonicalRadiusAgentEvent } = unwrapModuleNamespace(canonical)

class InvalidRow extends Error {}

function decodeEvent(json: string, turnId: string, conversationId: string, seq: number) {
  let event: unknown
  try { event = JSON.parse(json) } catch { throw new InvalidRow() }
  if (!isCanonicalRadiusAgentEvent(event) || event.turnId !== turnId ||
      event.conversationId !== conversationId || event.seq !== seq) throw new InvalidRow()
  return event
}

interface Row {
  sparseCount?: number
  id: string
  idx: number
  error: string | null
  status: ConversationTurn['status']
  seq: number
}

interface Entry {
  sparseCount?: number
  revision: string
  encoded?: string
  patch?: { base: string; encoded: string }
  live?: {
    turn: ConversationTurn
    seq: number
    messages: ChatMessage[]
    reducer: reducerModule.RadiusAgentEventReducer
    parent?: number
  }
}

function reduce(
  row: Row,
  payloads: Iterable<{ json: string; seq: number }>,
  conversationId: string,
  readJournal: (through: number) => CanonicalRadiusAgentEvent[],
  prompts: ReturnType<typeof mixedPrompts>,
  before?: Entry['live'],
): Entry {
  const reducer = before?.reducer ?? new RadiusAgentEventReducer()
  const streaming = row.status === 'running'
  const messages = before?.messages.slice() ?? []
  let parent = before?.parent
  let count = before?.seq ?? 0
  let events: CanonicalRadiusAgentEvent[] = []
  let bytes = 0
  // Intermediate batches must not finalize tools or publish partial rows.
  // A retraction can request a replay, but only through the current cursor.
  const apply = (isStreaming: boolean) => reducer.apply(events, {
    isStreaming,
    readJournal: () => readJournal(events.at(-1)?.seq ?? row.seq),
  })
  for (const { json, seq } of payloads) {
    const size = Buffer.byteLength(json)
    if (events.length && (events.length >= 512 || bytes + size > 1024 * 1024)) {
      apply(true)
      events = []
      bytes = 0
    }
    const event = decodeEvent(json, row.id, conversationId, seq)
    events.push(event)
    bytes += size
    count++
    const { kind, payload } = event
    if (kind === 'turn.started' && payload.origin === 'agent' && typeof payload.parentTurnIndex === 'number') {
      parent = payload.parentTurnIndex
    }
    if (kind !== 'turn.started' && kind !== 'system.notice') continue
    const input = payload.userMessage as ChatMessage | undefined
    if (input?.role === 'user' && Array.isArray(input.parts)) {
      messages.push({ ...input, metadata: { ...input.metadata, turnId: row.id, activeTurnIndex: row.idx } })
    }
  }

  const state = apply(streaming)
  if (count !== row.seq) row.sparseCount = count
  if (!streaming && !messages.length && parent === undefined) messages.push(...prompts(row.id, row.idx))
  const runs = state.agentRuns.map((run) => ({
    ...run,
    // The processor snapshots dirty batches; preserve unchanged identities.
    turnId: row.id,
    turnIndex: row.idx,
    ...(parent === undefined ? {} : { origin: 'agent' as const, parentTurnIndex: parent }),
  }))
  // This is the only retained representation of a settled turn. All
  // observers receive the same bytes, including after a socket reconnect.
  const turn: ConversationTurn = {
    id: row.id, index: row.idx, seq: row.seq, status: row.status,
    ...(row.sparseCount === undefined ? {} : { sparseCount: row.sparseCount }),
    ...(row.status === 'failed' && row.error ? { error: row.error } : {}),
    messages, runs, plans: state.planProgress,
  }
  const entry: Entry = {
    sparseCount: row.sparseCount,
    revision: turnRevision(row),
    live: streaming ? { turn, seq: row.seq, messages, reducer, parent } : undefined,
  }
  const old = before?.turn.runs
  if (streaming && before && !row.sparseCount && old?.length === 1 && runs.length === 1 &&
      old[0].key === runs[0].key && old[0].items.length <= runs[0].items.length) {
    const { runs: [current], ...header } = turn
    const { items, ...run } = current
    const changes: ConversationItemPatch['items'] = []
    for (let i = 0; i < items.length; i++) {
      const prior = old[0].items[i]
      if (!prior) changes.push([i, items[i]])
      else if (items[i] !== prior) changes.push(itemChange(i, prior, items[i], appendedSuffix))
    }
    if (changes.length < items.length || changes.some(change => change[2] !== undefined)) {
      const base = turnRevision(before.turn)
      const patch: ConversationItemPatch = { base, turn: header, run, size: old[0].items.length, items: changes }
      entry.patch = { base, encoded: JSON.stringify(patch) }
    }
  }
  if (!entry.patch) entry.encoded = JSON.stringify(turn)
  return entry
}

export interface Subscription {
  warmed?: Set<string>
  itemPatches?: boolean
  opening?: boolean
  conversationId: string
  limit: number
  initial?: boolean
  metadata?: string
  activeId?: string
  /** Set only after reading a full canonical page with a known older row. */
  appendHead?: string
  queue?: object
  queueDeltas?: boolean
  tailRevisions?: boolean
  revisions: Map<string, string>
}

/** All reads in an update share one SQLite snapshot. Each observer has its
 * own cursor, but all observers of a turn share one incremental reduction. */
export class ConversationService {
  private readonly turns = new Map<string, Entry>()
  private readonly list
  private readonly after
  private readonly count
  private readonly warmCount
  private readonly warmBytes
  private readonly legacy
  private readonly legacyGroups = new Map<string, LegacyGroupCache>()

  constructor(private readonly db: Pick<SqliteDatabaseLike, 'prepare' | 'exec'>) {
    this.legacy = hasLegacyMessages(db)
    this.count = db.prepare('SELECT count(*) AS n FROM events WHERE turn_id = ?')
    this.warmCount = db.prepare('SELECT count(*) AS n FROM (SELECT seq FROM events WHERE turn_id = ? LIMIT ?)')
    this.warmBytes = db.prepare('SELECT sum(octet_length(payload_json)) AS bytes FROM events WHERE turn_id = ?')
    this.list = db.prepare(`
      SELECT id, active_turn_index AS idx, status, error,
        (SELECT max(seq) FROM events WHERE turn_id = turns.id) AS seq
      FROM turns WHERE conversation_id = ?
      ORDER BY active_turn_index DESC, created_at DESC, id DESC LIMIT ?`)
    this.after = db.prepare('SELECT payload_json, seq FROM events WHERE turn_id = ? AND seq > ? ORDER BY seq', { preferArrayRows: true })
  }

  read(sub: Subscription, active: ReadonlySet<string>, appendedTurn?: string): ConversationFrame | undefined {
    return this.window(sub, active, false, appendedTurn)
  }

  /** Navigation may speculate, but never publish a partial page or consume
   * the document's revision cursor. Visible attaches use the complete read. */
  prewarm(sub: Subscription, active: ReadonlySet<string>): void {
    sub.warmed = new Set()
    this.window(sub, active, true)
  }

  // Let the socket finish draining already-arrived navigation commands.
  // A superseding attach/detach can cancel before any SQLite work begins.
  schedulePrewarm(sub: Subscription, active: () => ReadonlySet<string> | undefined, fail: (error: Error) => void) {
    const task = setImmediate(() => {
      try {
        const current = active()
        if (current) this.prewarm(sub, current)
      } catch (error) {
        fail(error as Error)
      }
    })
    return () => clearImmediate(task)
  }

  private appendedRow(sub: Subscription, active: ReadonlySet<string>, id: string): Row | undefined {
    if (sub.initial || sub.appendHead !== id || sub.revisions.size !== sub.limit ||
        active.size !== 1 || !active.has(id)) return
    const entry = this.turns.get(id)
    if (!entry?.live || entry.sparseCount !== undefined) return
    // Recheck ordering and status in this snapshot; never trust the notification alone.
    const row = this.list.get(sub.conversationId, 1) as Row | undefined
    if (row?.id === id && row.status === 'running' && row.idx === entry.live.turn.index &&
        row.seq >= entry.live.seq && sub.revisions.get(id) !== turnRevision(row)) return row
    return undefined
  }

  private window(sub: Subscription, active: ReadonlySet<string>, opening: boolean, appendedTurn?: string): ConversationFrame | undefined {
    this.db.exec('BEGIN')
    try {
      let remainingEvents = 20_000
      let remainingBytes = 64 * 1024 * 1024
      const head = appendedTurn && this.appendedRow(sub, active, appendedTurn)
      const rows = head ? [head] : this.list.all(sub.conversationId, sub.limit + 1) as Row[]
      const cache = this.legacy && !head ? this.legacyGroups.get(sub.conversationId) ?? {} : undefined
      const legacy = !opening && cache && rows.length <= sub.limit
        ? legacyWindow(this.db, sub.conversationId, sub.limit - rows.length, sub.revisions, { cache })
        : undefined
      if (legacy && cache) this.legacyGroups.set(sub.conversationId, cache)
      const changed: string[] = legacy?.changed ?? []
      const revisions = legacy?.revisions ?? new Map<string, string>()
      let changedTurnId: string | undefined
      let patch: string | undefined
      const prompts = mixedPrompts(this.db, sub.conversationId)
      const page = rows.slice(0, sub.limit)
      for (const row of opening ? page : page.reverse()) {
        if (row.seq == null) continue
        if (row.status === 'running' && !active.has(row.id)) row.status = 'interrupted'
        const cached = this.turns.get(row.id)
        const known = sub.revisions.get(row.id)
        // Only sparse revisions need an index count. Normal streams use
        // the max(seq) lookup and detect gaps from the decoded suffix.
        if (cached?.sparseCount !== undefined || (!cached && known?.split('/').length === 3)) {
          const count = (this.count.get(row.id) as { n: number }).n
          if (count !== row.seq) row.sparseCount = count
        }
        const revision = turnRevision(row)
        revisions.set(row.id, revision)
        if (known === revision) continue
        let entry = cached
        if (cached?.revision !== revision) {
          if (opening) {
            if (row.status === 'running' || !remainingEvents || !remainingBytes) continue
            const { n } = this.warmCount.get(row.id, remainingEvents + 1) as { n: number }
            if (n > remainingEvents) continue
            const { bytes } = this.warmBytes.get(row.id) as { bytes: number }
            if (bytes > remainingBytes) continue
            remainingEvents -= n
            remainingBytes -= bytes
          }
          // If a late event changes a settled turn, rebuild that turn alone.
          const previous = cached?.live && cached.sparseCount === undefined && row.seq > cached.live.seq ? cached.live : undefined
          try {
            entry = reduce(row, this.payloads(row.id, previous?.seq ?? -1), sub.conversationId,
              through => this.replayThrough(row.id, sub.conversationId, through), prompts, previous)
          } catch (error) {
            if (!(error instanceof InvalidRow)) throw error
            this.turns.delete(row.id)
            if (opening) continue
            // Do not publish partial output or break every other subscription
            // on the socket. A later read may retry after repair.
            const failed: ConversationTurn = { id: row.id, index: row.idx, seq: row.seq, status: 'failed',
              error: 'This turn could not be read from chat history.', messages: prompts(row.id, row.idx), runs: [], plans: [] }
            revisions.set(row.id, 'unreadable')
            if (known !== 'unreadable') changed.push(JSON.stringify(failed))
            continue
          }
        }
        if (entry) {
          this.turns.set(row.id, entry)
          revisions.set(row.id, entry.revision)
          if (opening) {
            sub.warmed?.add(row.id)
            continue
          }
          if (sub.itemPatches && !sub.initial && entry.patch && entry.patch.base === known && !patch) {
            patch = entry.patch.encoded
          } else {
            if (!entry.encoded) {
              if (!entry.live) throw new Error('Missing cached conversation turn')
              entry.encoded = JSON.stringify(entry.live.turn)
            }
            changed.push(entry.encoded)
          }
          changedTurnId = row.id
        }
      }
      this.db.exec('COMMIT')
      if (opening) return
      // An append cannot release a row. Keep insertion order and advance the
      // one cursor only after commit, including when returning an item patch.
      if (head) {
        for (const [id, revision] of revisions) sub.revisions.set(id, revision)
        if (head.sparseCount !== undefined || !this.turns.has(head.id)) sub.appendHead = undefined
      } else {
        sub.appendHead = rows.length > sub.limit && revisions.size === sub.limit &&
          rows[0].status === 'running' && active.size === 1 && active.has(rows[0].id) &&
          page.every(row => row.sparseCount === undefined && revisions.get(row.id) !== 'unreadable')
          ? rows[0].id : undefined
      }
      if (!sub.initial && !changed.length && !patch && revisions.size === sub.revisions.size && sub.revisions.size > 0) return
      sub.initial = false
      if (!head) sub.revisions = revisions
      return {
        conversationId: sub.conversationId,
        changed,
        ...(patch ? { itemPatches: [patch] } : {}),
        ...(changed.length + Number(!!patch) === 1 && changedTurnId ? { changedTurnId } : {}),
        order: [...sub.revisions.keys()],
        hasEarlier: !!head || (legacy?.hasEarlier ?? rows.length > sub.limit),
      }
    } catch (error) {
      // An in-place incremental reducer may already have consumed a batch.
      this.turns.clear()
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private replayThrough(id: string, conversationId: string, through: number): CanonicalRadiusAgentEvent[] {
    // A nested replay must not reset the still-active outer SQLite iterator.
    const read = this.db.prepare('SELECT payload_json, seq FROM events WHERE turn_id = ? AND seq <= ? ORDER BY seq',
      { preferArrayRows: true })
    return Array.from(read.iterate?.(id, through) ?? read.all(id, through), raw => {
      const json = Array.isArray(raw) ? raw[0] : (raw as { payload_json: string }).payload_json
      return decodeEvent(json, id, conversationId, Array.isArray(raw) ? raw[1] : (raw as { seq: number }).seq)
    })
  }

  private *payloads(id: string, seq: number) {
    for (const raw of this.after.iterate?.(id, seq) ?? this.after.all(id, seq)) {
      if (Array.isArray(raw)) yield { json: raw[0] as string, seq: raw[1] as number }
      else {
        const row = raw as { payload_json: string; seq: number }
        yield { json: row.payload_json, seq: row.seq }
      }
    }
  }

  // A suffix update can replace cached data but cannot orphan any turn.
  // Only reconcile all observers when a window actually releases rows.
  retainAfterUpdate(before: ReadonlyMap<string, string>, sub: Subscription, observers: Iterable<Subscription>): void {
    if (before === sub.revisions) return
    for (const id of before.keys()) {
      if (!sub.revisions.has(id)) {
        this.retain(observers)
        return
      }
    }
  }

  retain(subscriptions: Iterable<Subscription>): void {
    const visible = new Set<string>()
    const attached = new Set<string>()
    for (const sub of subscriptions) {
      attached.add(sub.conversationId)
      for (const id of sub.revisions.keys()) visible.add(id)
      if (sub.warmed) for (const id of sub.warmed) visible.add(id)
    }
    for (const id of this.legacyGroups.keys()) if (!attached.has(id)) this.legacyGroups.delete(id)
    for (const id of this.turns.keys()) if (!visible.has(id)) this.turns.delete(id)
  }
}
