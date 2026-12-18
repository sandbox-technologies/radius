import type { AgentEventItem, AgentRunEntry } from '@inspector/chat-core'
import { resolveChatTurnSteeringPresentation } from './chatTurnSteeringPresentation'
import {
  getCachedChatUserMessageHeight,
  getCachedChatTurnLayoutPlan,
} from './chatTurnDeterministicLayout'
import type { ChatTranscriptUserEntry } from '../contexts/ChatTranscriptUserEntry'

export interface TurnGroup<TUser extends ChatTranscriptUserEntry> {
  userEntry: TUser
  agentItem?: { kind: 'agent'; entry: AgentRunEntry }
  intraTurnUserEntries: readonly TUser[]
}

export const MIN_MEASURED_TURN_GROUP_HEIGHT_PX = 1

export function estimateAgentHeight<TUser extends ChatTranscriptUserEntry>(
  group: TurnGroup<TUser>,
  viewportWidth: number,
  includeAgentRunActions: boolean,
): number | undefined {
  const steeringHeight = group.intraTurnUserEntries.reduce(
    (height, entry) => height + getCachedChatUserMessageHeight(entry, viewportWidth, { intraTurn: true }),
    0,
  )
  if (!group.agentItem) return undefined
  return getCachedChatTurnLayoutPlan(
    [group.agentItem.entry],
    Math.max(320, viewportWidth || 760),
    { includeAgentRunActions },
  ).height + steeringHeight
}

export function estimateTurnGroupHeight<TUser extends ChatTranscriptUserEntry>(
  group: TurnGroup<TUser>,
  viewportWidth: number,
  hasModelChangeDivider: boolean,
  includeAgentRunActions: boolean,
): number {
  const safeWidth = Math.max(320, viewportWidth || 760)
  let height = getCachedChatUserMessageHeight(group.userEntry, safeWidth)

  if (group.agentItem) {
    height += estimateAgentHeight(group, safeWidth, includeAgentRunActions) ?? 0
  }
  if (hasModelChangeDivider) height += 52
  return group.agentItem
    ? Math.max(120, Math.ceil(height))
    : Math.max(MIN_MEASURED_TURN_GROUP_HEIGHT_PX, Math.ceil(height))
}

export function agentItemMeasurementIdentity(item: AgentEventItem): string {
  switch (item.kind) {
    case 'assistant':
      return `${item.kind}:${item.key}:${item.isFinal ? item.text.length : 'streaming'}`
    case 'thinking':
      return `${item.kind}:${item.key}:${item.isComplete ? item.text.length : 'streaming'}:${item.children?.length ?? 0}`
    case 'tool':
      return `${item.kind}:${item.key}:${item.status}:${item.streamingContent?.length ?? 0}:${item.contentHistory?.length ?? 0}`
    case 'explore':
      return `${item.kind}:${item.key}:${item.items.length}:${item.optimisticActive ? 1 : 0}`
    case 'interleaved-explore':
      return `${item.kind}:${item.key}:${item.items.length}:${item.isActive ? 1 : 0}`
    case 'system': {
      return `${item.kind}:${item.key}:${item.message.length}:${item.display ?? ''}:${item.details?.steeringSource ?? ''}`
    }
    case 'error':
      return `${item.kind}:${item.key}:${item.message.length}`
    case 'log':
      return `${item.kind}:${item.key}:${item.text.length}`
  }
}

export function turnGroupMeasurementIdentity<TUser extends ChatTranscriptUserEntry>(
  group: TurnGroup<TUser>,
  hasModelChangeDivider: boolean,
): string {
  return [
    group.userEntry.key,
    group.userEntry.text.length,
    hasModelChangeDivider ? 1 : 0,
    ...group.intraTurnUserEntries.map((entry) => `${entry.key}:${entry.text.length}`),
    ...(group.agentItem?.entry.items.map(agentItemMeasurementIdentity) ?? []),
  ].join('|')
}

export function prepareTurnGroup<TUser extends ChatTranscriptUserEntry>(
  group: TurnGroup<TUser>,
): TurnGroup<TUser> {
  const agent = group.agentItem
  if (!agent || !agent.entry.items.some(item => item.kind === 'system')) return group
  const entry = resolveChatTurnSteeringPresentation(agent.entry, group.intraTurnUserEntries)
  if (entry === agent.entry) return group
  return { ...group, agentItem: { kind: 'agent', entry } }
}

export function mergeAgentRunIntoTurn(
  existing: { kind: 'agent'; entry: AgentRunEntry } | undefined,
  next: { kind: 'agent'; entry: AgentRunEntry },
): { kind: 'agent'; entry: AgentRunEntry } {
  if (!existing) return { kind: 'agent', entry: next.entry }

  const turnId = next.entry.turnId ?? existing.entry.turnId
  return {
    kind: 'agent',
    entry: {
      ...existing.entry,
      ...next.entry,
      ...(turnId ? { turnId } : {}),
      items: [...existing.entry.items, ...next.entry.items],
    },
  }
}
