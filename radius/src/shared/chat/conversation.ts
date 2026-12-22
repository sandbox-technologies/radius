import type { ChatPageQueuedMessageSnapshot } from '../internal-pages/contracts/chat'
import type { AgentRunEntry, RadiusReducedPlanProgress } from '@inspector/chat-core'
import type { ChatMessage } from '@inspector/contracts'

/** The durable revision belongs to an attempt, never to its reusable display index. */
export interface ConversationTurn {
  /** Legacy replies are carried once, as message parts, rather than as reduced runs. */
  legacyMessages?: true
  id: string
  index: number
  seq: number
  /** Present only while committed sequence numbers have gaps. */
  sparseCount?: number
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  error?: string
  messages: ChatMessage[]
  runs: AgentRunEntry[]
  plans: RadiusReducedPlanProgress[]
}

export function turnRevision(turn: Pick<ConversationTurn, 'seq' | 'status' | 'sparseCount'>) {
  return turn.seq + '/' + turn.status + (turn.sparseCount === undefined ? '' : '/' + turn.sparseCount)
}

type RowItem = AgentRunEntry['items'][number]
type ItemChange = [number, RowItem, number?]

function singleTool(item: RowItem) {
  if (item.kind === 'tool') return item
  if (item.kind === 'interleaved-explore' && item.items.length === 1 && item.items[0].kind === 'tool') return item.items[0]
  return undefined
}

function output(row: RowItem) {
  const item = singleTool(row)
  if (!item?.payload || typeof item.payload !== 'object' || Array.isArray(item.payload)) return
  const value = (item.payload as { streamingOutput?: unknown }).streamingOutput
  return typeof value === 'string' ? value : undefined
}

function withOutput(row: RowItem, streamingOutput: string): RowItem {
  const tool = singleTool(row)
  if (!tool) throw Error('A streaming output suffix requires one tool item')
  const next = { ...tool, payload: { ...tool.payload as object, streamingOutput } }
  return row.kind === 'interleaved-explore' ? { ...row, items: [next] } : next
}

/** The optional third field is the exact UTF-16 prefix length in the base
 * revision. Edits, truncations and tool snapshots fall back to replacement. */
export function itemChange(index: number, prior: RowItem, item: RowItem,
  suffixOf?: (prior: unknown, next: unknown) => string | undefined): ItemChange {
  if (prior.key === item.key && prior.runId === item.runId) {
    if (item.kind === 'assistant' && prior.kind === 'assistant' && prior.text && item.text.startsWith(prior.text)) {
      return [index, { ...item, text: item.text.slice(prior.text.length) }, prior.text.length]
    }
    const previousTool = singleTool(prior)
    const tool = singleTool(item)
    if (item.kind === prior.kind && previousTool && tool && previousTool.key === tool.key) {
      const prefix = output(prior)
      const next = output(item)
      const suffix = suffixOf?.(previousTool.payload, tool.payload)
      if (prefix && suffix !== undefined && next?.length === prefix.length + suffix.length) {
        return [index, withOutput(item, suffix), prefix.length]
      }
      if (prefix && next?.startsWith(prefix)) {
        return [index, withOutput(item, next.slice(prefix.length)), prefix.length]
      }
    }
  }
  return [index, item]
}

export interface ConversationItemPatch {
  base: string
  turn: Omit<ConversationTurn, 'runs'>
  run: Omit<AgentRunEntry, 'items'>
  size: number
  items: ItemChange[]
}

export function applyItemPatch(prior: ConversationTurn | undefined, patch: ConversationItemPatch): ConversationTurn | undefined {
  return patchRun(prior, patch, false)
}

/** Only the first patch reads a shared base. Later patches may reuse its
 * private item array; no intermediate turn escapes, even on a bad suffix. */
export function applyItemPatchChain(prior: ConversationTurn, patches: readonly ConversationItemPatch[]): ConversationTurn | undefined {
  let current = prior
  for (const patch of patches) {
    const next = patchRun(current, patch, current !== prior)
    if (!next) return
    current = next
  }
  return current
}

function patchRun(prior: ConversationTurn | undefined, patch: ConversationItemPatch, ownsItems: boolean): ConversationTurn | undefined {
  if (!prior || prior.status !== 'running' || prior.id !== patch.turn.id || turnRevision(prior) !== patch.base ||
      prior.runs.length !== 1 || prior.runs[0].key !== patch.run.key || prior.runs[0].items.length !== patch.size) return
  const items = ownsItems ? prior.runs[0].items : prior.runs[0].items.slice()
  for (const [index, item, length] of patch.items) {
    const base = items[index]
    if (!base && index === items.length && length === undefined) {
      items.push(item)
      continue
    }
    if (!base) return
    if (length === undefined) items[index] = item
    else if (base.key !== item.key || base.runId !== item.runId) return
    else if (item.kind === 'assistant' && base.kind === 'assistant' && base.text.length === length) {
      items[index] = { ...item, text: base.text + item.text }
    } else if (item.kind === base.kind && singleTool(item)?.key === singleTool(base)?.key) {
      const prefix = output(base)
      const suffix = output(item)
      if (prefix === undefined || prefix.length !== length || suffix === undefined) return
      items[index] = withOutput(item, prefix + suffix)
    } else return
  }
  return { ...patch.turn, runs: [{ ...patch.run, items }] }
}

export interface ConversationUpdate {
  itemPatches?: ConversationItemPatch[]
  metadata?: Pick<import('./history-contracts').BrowserShellChatConversationIndexEntry,
    'label' | 'updatedAt' | 'lastMessageAt' | 'userTitle' | 'runtime'>
  queued?: ChatPageQueuedMessageSnapshot[]
  /** Negotiated per subscription. Reuse its last queue; [] explicitly clears it. */
  queueUnchanged?: true
  /** The command target belongs to the conversation, even in a second window. */
  active?: { turnId: string; requestId: string } | null
  conversationId: string
  order: string[]
  changed: ConversationTurn[]
  hasEarlier: boolean
}

export const CONVERSATION_ATTACH = 'radius:conversation:attach'
export const CONVERSATION_DETACH = 'radius:conversation:detach'
export const conversationChannel = (id: string) => 'radius:conversation:' + id
export const CONVERSATION_PAGE_SIZE = 8
/** How long radiusd may take to answer, such as a steer waiting for a provider to start. */
export const RADIUSD_CALL_TIMEOUT_MS = 120_000

// Keep the transcript opaque through Electron, preload and the surface bridge.
// Only the receiving document consumes the rows. The host uses routing fields.
export type ConversationFrame = Omit<ConversationUpdate, 'changed' | 'itemPatches'> & {
  itemPatches?: string[]
  changed: string[]
  /** A single opaque full replacement, not a delta. Absent for multi-row frames. */
  changedTurnId?: string
}

export function decodeConversation(frame: ConversationFrame): ConversationUpdate {
  const { itemPatches, ...rest } = frame
  return { ...rest, changed: frame.changed.map(row => JSON.parse(row) as ConversationTurn),
    ...(itemPatches ? { itemPatches: itemPatches.map(row => JSON.parse(row) as ConversationItemPatch) } : {}) }
}
