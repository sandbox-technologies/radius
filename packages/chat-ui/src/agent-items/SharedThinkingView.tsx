import * as React from 'react'
import type { ExploreItem, ThinkingChildItem, ToolItem } from '@inspector/chat-core'

import type { SharedToolRenderOptions } from './SharedStreamingAgentItemRenderer'

// Reasoning is surfaced ONLY as a generic "Thinking" shimmer while it is
// streaming — the actual reasoning text is never rendered. The moment the
// reasoning completes the shimmer vanishes, leaving the next tool-call header or
// top-level update to take its place (codex-style hand-off).
//
// Note: top-level updates (assistant commentary/preambles) are NOT reasoning;
// they flow through the assistant-text path and are unaffected by this view.

export interface SharedThinkingViewProps {
  text?: string
  isActive: boolean
  startedAtMs?: number
  completedAtMs?: number
  durationLabel?: string
  runId?: string
  children?: ThinkingChildItem[]
  isLastItem?: boolean
  isGlobalStreaming?: boolean
  renderTool: (item: ToolItem, isStreaming: boolean, options?: SharedToolRenderOptions) => React.ReactNode
  renderExplore?: (item: ExploreItem, isStreaming: boolean) => React.ReactNode
}

function ThinkingChildRenderer({
  item,
  isActive,
  toolRenderer,
  exploreRenderer,
}: {
  item: ThinkingChildItem
  isActive: boolean
  toolRenderer: (item: ToolItem, isStreaming: boolean, options?: SharedToolRenderOptions) => React.ReactNode
  exploreRenderer?: (item: ExploreItem, isStreaming: boolean) => React.ReactNode
}) {
  if (item.kind === 'tool') {
    return <>{toolRenderer(item, isActive, { nestedInSharedHeading: true })}</>
  }
  if (item.kind === 'explore' && exploreRenderer) return <>{exploreRenderer(item, isActive)}</>
  return null
}

export function SharedThinkingView({
  isActive,
  children: childItems,
  renderTool,
  renderExplore,
}: SharedThinkingViewProps) {
  const hasChildren = Boolean(childItems && childItems.length > 0)

  // Once reasoning is no longer active the shimmer is gone — reasoning never
  // persists in the transcript. Nested tool/explore children (if any) are not
  // reasoning prose and keep rendering as their own collapsed headers.
  if (!isActive && !hasChildren) return null

  return (
    <div
      data-streaming-style-part="thinking-inline"
      className="space-y-1 text-sm leading-5 text-(--chat-message-text)"
    >
      {hasChildren && childItems!.map((childItem) => (
        <ThinkingChildRenderer
          key={childItem.key}
          item={childItem}
          isActive={isActive}
          toolRenderer={renderTool}
          exploreRenderer={renderExplore}
        />
      ))}
      {isActive && (
        <div className="flex w-fit max-w-full items-center gap-1 text-left text-sm leading-5 text-neutral-400 dark:text-neutral-500">
          <span data-streaming-style-part="thinking-shimmer" className="shimmer-text min-w-0 select-none truncate font-normal">
            Thinking
          </span>
        </div>
      )}
    </div>
  )
}
