import type { ChatPageQueuedMessageSnapshot } from '../internal-pages/contracts/chat'
import type { AgentRunEntry, RadiusReducedPlanProgress } from '@inspector/chat-core'
import type { ChatMessage } from '@inspector/contracts'

/** The durable revision belongs to an attempt, never to its reusable display index. */
export interface ConversationTurn {
  id: string
  index: number
  seq: number
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  error?: string
  messages: ChatMessage[]
  runs: AgentRunEntry[]
  plans: RadiusReducedPlanProgress[]
}

// The ordered list includes unchanged rows. A reconnect can safely replace a
// subscription without invalidating a single unchanged React child.
export interface ConversationUpdate {
  metadata?: Pick<import('./history-contracts').BrowserShellChatConversationIndexEntry,
    'label' | 'updatedAt' | 'lastMessageAt' | 'userTitle' | 'runtime'>
  queued?: ChatPageQueuedMessageSnapshot[]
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

// Keep the transcript opaque through Electron, preload and the surface bridge.
// Only the receiving document consumes the rows. The host uses routing fields.
export type ConversationFrame = Omit<ConversationUpdate, 'changed'> & { changed: string[] }

export function decodeConversation(frame: ConversationFrame): ConversationUpdate {
  return { ...frame, changed: frame.changed.map(row => JSON.parse(row) as ConversationTurn) }
}
