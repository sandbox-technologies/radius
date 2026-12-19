import type {
  AgentEventItem,
  InterleavedExploreItem,
} from '@inspector/chat-core'

function isValidInterleavedChild(child: InterleavedExploreItem['items'][number]): boolean {
  return Boolean(child && (
    child.kind === 'tool'
    || (child.kind === 'thinking-segment' && typeof child.text === 'string')
  ))
}

// The work group owns its trailing activity. Splitting off reasoning would
// change the group key and remount its disclosure on every tool transition.
export function normalizeInterleavedWork(item: AgentEventItem): AgentEventItem {
  if (item.kind !== 'interleaved-explore' || item.items.every(isValidInterleavedChild)) return item
  return { ...item, items: item.items.filter(isValidInterleavedChild) }
}
