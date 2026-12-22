import { flushSync } from 'react-dom'
import { applyItemPatch, applyItemPatchChain, CONVERSATION_PAGE_SIZE, turnRevision, type ConversationTurn, type ConversationUpdate } from '@shared/chat/conversation'
import { buildHistoricalMessageAgentRuns } from './historical-agent-runs'

export type WatchConversation = (limit: number, receive: (update: ConversationUpdate) => void, known: [string, string][]) => () => void

function snapshot(turns: ConversationTurn[], hasEarlier: boolean, attached = true, queued: ConversationUpdate['queued'] = []) {
  const latest = turns.findLast(turn => turn.messages.length > 0)
  const active = turns.findLast(turn => turn.status === 'running')
  return {
    turns, attached, queued,
    lastTurnEnd: !latest || latest.status === 'running' ? null : {
      ok: latest.status === 'completed', message: latest.error,
    },
    hasEarlier,
    activeTurnId: active?.id,
    activeTurnIndex: active?.index,
    isStreaming: !!active,
    messages: turns.flatMap(turn => turn.messages),
    agentRuns: turns.flatMap(turn => turn.runs).sort((a, b) =>
      (a.parentTurnIndex ?? a.turnIndex) - (b.parentTurnIndex ?? b.turnIndex)),
    planProgress: turns.flatMap(turn => turn.plans),
  }
}

/** One attached window per conversation in this document. Visibility changes
 * do not affect the subscription, the stream status, or any mounted rows. */
export class ConversationStore {
  private readonly listeners = new Set<() => void>()
  private value = snapshot([], false, false)
  private generation = 0
  private limit = CONVERSATION_PAGE_SIZE
  private loading = false
  private off?: () => void

  // Keep one current patch base, not a queue of frames. The mounted UI
  // remains on its published rows until this document becomes visible.
  private hiddenTurns?: ConversationTurn[]

  constructor(
    readonly id: string | null,
    private readonly watch: WatchConversation,
    private readonly page?: EventTarget & { readonly hidden: boolean },
  ) {}

  private reveal = () => {
    const turns = this.hiddenTurns
    if (!this.page?.hidden && turns) {
      // One commit on reveal, before the first frame can show stale output.
      flushSync(() => this.publish(turns, this.value.hasEarlier))
    }
  }

  private publish(turns: ConversationTurn[], hasEarlier: boolean, queued = this.value.queued) {
    this.hiddenTurns = undefined
    const next = snapshot(turns, hasEarlier, true, queued)
    if (next.messages.length === this.value.messages.length && next.messages.every((m, i) => m === this.value.messages[i])) {
      next.messages = this.value.messages
    }
    this.value = next
    for (const listener of this.listeners) listener()
  }

  getSnapshot = () => this.value

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1 && this.id) {
      this.page?.addEventListener('visibilitychange', this.reveal)
      this.connect()
    }
    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size) {
        ++this.generation
        this.page?.removeEventListener('visibilitychange', this.reveal)
        this.hiddenTurns = undefined
        this.off?.()
        this.off = undefined
      }
    }
  }

  loadEarlier = ({ prefetchTurnIndexes }: { prefetchTurnIndexes: readonly number[] }) => {
    const first = this.value.turns[0]
    if (!this.loading && first && this.value.hasEarlier && prefetchTurnIndexes.some(i => i <= first.index)) {
      this.limit += CONVERSATION_PAGE_SIZE
      this.connect()
    }
  }

  /** Keep the current queue's identity unless an entry really changed. */
  private queueFrom(update: ConversationUpdate) {
    if (update.queueUnchanged) return this.value.queued
    const queued = update.queued ?? []
    return JSON.stringify(queued) === JSON.stringify(this.value.queued) ? this.value.queued : queued
  }

  // Ordinary text/tool suffixes replace only the final run. Verify the
  // transmitted ordering (not just its size) before sharing projections.
  private patchTail(update: ConversationUpdate): boolean {
    const patches = update.itemPatches
    if (this.loading || (this.hiddenTurns && !this.page?.hidden) ||
        !patches?.length || update.changed.length || this.queueFrom(update) !== this.value.queued ||
        update.hasEarlier !== this.value.hasEarlier) return false
    const previous = this.hiddenTurns ?? this.value.turns
    const prior = previous.at(-1)
    if (!prior || prior.id !== this.value.activeTurnId || prior.status !== 'running' ||
        prior.sparseCount !== undefined || prior.plans.length || prior.runs.length !== 1 ||
        prior.runs[0].parentTurnIndex != null || prior.runs[0].turnIndex !== prior.index ||
        this.value.agentRuns.at(-1) !== this.value.turns.at(-1)?.runs[0] ||
        update.order.length !== previous.length || !update.order.every((id, i) => previous[i].id === id)) return false
    let seq = prior.seq
    for (const patch of patches) {
      const { turn, run } = patch
      if (turn.status !== 'running' || turn.sparseCount !== undefined || turn.seq <= seq || turn.index !== prior.index ||
          turn.plans.length || turn.messages.length !== prior.messages.length ||
          run.parentTurnIndex != null || run.turnIndex !== prior.index) return false
      seq = turn.seq
    }
    const current = patches.length === 1 ? applyItemPatch(prior, patches[0]) : applyItemPatchChain(prior, patches)
    if (!current) return false // Normal reconciliation handles a missing base.
    current.messages = prior.messages
    const turns = previous.slice()
    turns[turns.length - 1] = current
    if (this.page?.hidden) {
      this.hiddenTurns = turns
    } else {
      this.hiddenTurns = undefined
      const agentRuns = this.value.agentRuns.slice()
      agentRuns[agentRuns.length - 1] = current.runs[0]
      this.value = { ...this.value, turns, agentRuns }
      for (const listener of this.listeners) listener()
    }
    return true
  }

  private connect(resync = false) {
    this.loading = true
    const generation = ++this.generation
    // Installing a larger page crosses the async surface bridge. Detaching
    // before the first response can evict the daemon's running reducer and
    // force a full journal replay. Only the new generation can publish.
    let old = this.off
    const retire = () => {
      const prior = old
      old = undefined
      prior?.()
    }
    // Reserve cleanup before watch: a synchronous initial snapshot may
    // itself cause another extension or unmount the page.
    let closed = false
    let stop: (() => void) | undefined
    this.off = () => {
      if (closed) return
      closed = true
      retire()
      stop?.()
    }
    const known = resync ? [] : this.value.turns.map((t): [string, string] => [t.id, turnRevision(t)])
    stop = this.watch(this.limit, update => {
      if (generation !== this.generation || update.conversationId !== this.id) return
      retire()
      if (this.patchTail(update)) return
      const previous = this.hiddenTurns ?? this.value.turns
      const rows = new Map(previous.map(turn => [turn.id, turn]))
      for (const turn of update.changed) {
        const prior = rows.get(turn.id)
        // A terminal commit may only change the status. Do not undo it when
        // an older in-flight running frame has the same sequence number.
        if (prior && prior.seq === turn.seq && turn.status === 'running' &&
            (prior.status === 'completed' || prior.status === 'cancelled' || prior.status === 'failed')) continue
        if (prior && (turn.seq < prior.seq || turnRevision(turn) === turnRevision(prior)
          || (turn.seq === prior.seq && (turn.sparseCount ?? turn.seq) < (prior.sparseCount ?? prior.seq)))) continue
        if (turn.legacyMessages) {
          // A restored snapshot may have edited messages at the same length.
          // Never borrow the previous revision's parts. Project only changed
          // legacy rows, not every settled row on each live revision.
          rows.set(turn.id, { ...turn, runs: buildHistoricalMessageAgentRuns(turn.messages, false) })
        } else {
          if (prior?.messages.length === turn.messages.length && prior.sparseCount === undefined) turn.messages = prior.messages
          rows.set(turn.id, turn)
        }
      }
      for (const patch of update.itemPatches ?? []) {
        const prior = rows.get(patch.turn.id)
        const next = applyItemPatch(prior, patch)
        if (!next) {
          // An interrupted delivery must never splice into the wrong row.
          queueMicrotask(() => { if (generation === this.generation) this.connect(true) })
          return
        }
        if (prior && prior.messages.length === next.messages.length) next.messages = prior.messages
        rows.set(next.id, next)
      }
      const turns: ConversationTurn[] = []
      for (const id of update.order) {
        const turn = rows.get(id)
        if (!turn) return
        turns.push(turn)
      }
      this.loading = false
      const queued = this.queueFrom(update)
      if (this.value.attached && queued === this.value.queued && turns.length === this.value.turns.length && turns.every((t, i) => t === this.value.turns[i])
        && update.hasEarlier === this.value.hasEarlier) return
      const active = this.value.activeTurnId
      if (active && this.page?.hidden && queued === this.value.queued &&
          update.hasEarlier === this.value.hasEarlier && turns.length === this.value.turns.length &&
          turns.every((turn, i) => turn === this.value.turns[i] ||
            (turn.id === active && turn.status === 'running' && turn.messages === this.value.turns[i].messages))) {
        this.hiddenTurns = turns
        return
      }
      this.publish(turns, update.hasEarlier, queued)
    }, known)
    if (closed) stop()
  }
}

// All page bindings, including native route reuse, enter here. Host metadata
// changes and visibility changes leave the existing observer untouched.
const empty = new ConversationStore(null, () => () => {})
let current = empty
let release: (() => void) | undefined
const bindings = new Set<() => void>()

export function subscribeBinding(listener: () => void) {
  bindings.add(listener)
  return () => { bindings.delete(listener) }
}

export function boundConversation(id: string | null) {
  return current.id === id ? current : empty
}

export function bindConversation(id: string | null) {
  if (current.id === id) return
  release?.()
  current = id ? new ConversationStore(id, (limit, receive, known) => {
    const agent = (window as Window & {
      chrome?: { corona?: { agent?: { onConversation?: WatchConversation } } }
    }).chrome?.corona?.agent
    return agent?.onConversation?.(limit, receive, known) ?? (() => {})
  }, window.document) : empty
  release = current.subscribe(() => {})
  for (const listener of bindings) listener()
}
