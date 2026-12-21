import * as React from 'react'
import clsx from 'clsx'
import { Redo2 } from 'lucide-react'
import type { AgentEventItem, AgentRunEntry, ToolItem } from '@inspector/chat-core'
import { ContextCompactionDivider } from '../agent-items/ContextCompactionDivider'
import { AgentEventPayloadWrapper } from '../agent-items/AgentEventPayloadWrapper'
import { extractPlanDocumentPayload } from '../tools/PlanDocument/payload'
import { isCompactionTool } from '../tools/helpers'
import { useAsyncQuestionControls } from '../tools/AsyncQuestionChip'
import { isQuestionAnswerSteering } from './chatTurnSteeringPresentation'
import { CopyAgentResponseButton } from './CopyAgentResponseButton'
import { PlanningTransition } from '../agent-items/PlanningTransition'
import { isInterleavedToolVisible } from '../agent-items/interleavedToolVisibility'
import { AgentStreamingContext } from '../contexts/AgentStreamingContext'
import { ChatVirtualRowGeometryContext } from '../contexts/ChatVirtualRowGeometryContext'
import type { ChatTranscriptUserEntry } from '../contexts/ChatTranscriptUserEntry'
import { normalizeInterleavedWork } from './interleavedWorkOrder'
import { CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX } from './chatTurnVirtualization'
import {
  collectChatFileChanges,
  fileChangeSummaryDebugDetails,
  FileChangesSummaryCard,
  isReviewDebugEnabled,
  logChatReviewDiffTranscript,
  type ChatFileChangeSummaryActionContext,
  type ChatFileChangeSummaryFile,
} from './ChatFileChangesSummary'
import { type ChatScrollableTranscriptUserMessageRenderArgs } from './ChatScrollableTranscript'
import { type WorkDisclosureSegment, WorkedActivityDisclosure } from './WorkedActivityDisclosure'

// ----------------------------------------------------------------------------
// AgentRunContent — wraps an agent run and shows the hover Copy button.
// ----------------------------------------------------------------------------

const AgentRunCopyButton: React.FC<{
  itemKey: string
  responseText: readonly string[]
  dimmedClasses: string
  dimmedStyle?: React.CSSProperties
  visualStyle: 'default' | 'inline-start'
  timeLabel?: string | null
  suppressCopyResponseButton?: boolean
}> = ({
  itemKey,
  responseText,
  dimmedClasses,
  dimmedStyle,
  visualStyle,
  timeLabel,
  suppressCopyResponseButton = false,
}) => {
  const { isAwaitingAgentEvent, isCompacting, isStreaming, lastAgentRunKey } =
    React.useContext(AgentStreamingContext)

  const isPendingPlaceholder = itemKey === 'agent-pending-agent-run'
  const isMostRecentMessage = lastAgentRunKey === itemKey && !isPendingPlaceholder
  const isActiveMostRecentMessage = isMostRecentMessage && (isAwaitingAgentEvent || isCompacting || isStreaming)
  const showCopyButton = !isPendingPlaceholder && !isActiveMostRecentMessage && responseText.length > 0

  if (suppressCopyResponseButton) return null

  return (
    <div
      data-chat-agent-run-actions="true"
      data-chat-agent-run-actions-current={isMostRecentMessage ? 'true' : undefined}
      className={clsx(
        visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2',
        'pb-2 pt-1 flex items-center justify-start gap-1.5 text-xs text-neutral-400 transition-opacity duration-150 dark:text-neutral-500',
        dimmedClasses,
        {
          'opacity-100 pointer-events-auto': showCopyButton && isMostRecentMessage,
          'opacity-0 pointer-events-none group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100':
            showCopyButton && !isMostRecentMessage,
          'opacity-0 pointer-events-none': !showCopyButton,
        },
      )}
      style={{ ...dimmedStyle, minHeight: CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX }}
    >
      <CopyAgentResponseButton text={responseText} />
      {timeLabel ? (
        <span
          data-chat-agent-run-time="true"
          className="max-w-0 overflow-hidden whitespace-nowrap text-[13.5px] opacity-0 transition-[max-width,opacity] duration-150 group-hover:max-w-[5rem] group-hover:opacity-100 group-focus-within:max-w-[5rem] group-focus-within:opacity-100"
        >
          {timeLabel}
        </span>
      ) : null}
    </div>
  )
}

const AgentRunContent: React.FC<{
  itemKey: string
  responseText: readonly string[]
  children: React.ReactNode
  dimmedClasses: string
  dimmedStyle?: React.CSSProperties
  visualStyle: 'default' | 'inline-start'
  timeLabel?: string | null
  suppressCopyResponseButton?: boolean
  renderTrailingCopyButton?: boolean
}> = ({
  itemKey,
  responseText,
  children,
  dimmedClasses,
  dimmedStyle,
  visualStyle,
  timeLabel,
  suppressCopyResponseButton = false,
  renderTrailingCopyButton = true,
}) => {
  return (
    <div className="group">
      {children}
      {renderTrailingCopyButton ? (
        <AgentRunCopyButton
          itemKey={itemKey}
          responseText={responseText}
          dimmedClasses={dimmedClasses}
          dimmedStyle={dimmedStyle}
          visualStyle={visualStyle}
          timeLabel={timeLabel}
          suppressCopyResponseButton={suppressCopyResponseButton}
        />
      ) : null}
    </div>
  )
}

function hasRenderableAgentItemSurface(item: AgentEventItem): boolean {

  switch (item.kind) {
    case 'assistant':
      return Boolean(item.asyncQuestions?.length) || item.text.trim().length > 0
    case 'thinking':
      return item.text.trim().length > 0 || Boolean(item.children?.some(hasRenderableAgentItemSurface))
    case 'interleaved-explore':
      return item.items.some((interleavedItem) =>
        interleavedItem.kind !== 'thinking-segment' && hasRenderableAgentItemSurface(interleavedItem),
      )
    case 'explore':
      return item.items.some(hasRenderableAgentItemSurface)
    case 'system':
      return item.message.trim().length > 0
    case 'error':
      return item.message.trim().length > 0
    case 'log':
      return item.text.trim().length > 0
    case 'tool':
      return item.toolName?.toLowerCase() !== 'toolsearch'
  }
}

/**
 * Compaction tool rows (Pi's PiCompaction, Claude Code's Compaction) are
 * context markers, not work: like the ContextCompactionDivider they stay
 * visible in the transcript instead of collapsing into "Worked for Xs".
 */
function isCompactionToolItem(item: AgentEventItem): item is ToolItem {
  return item.kind === 'tool' && isCompactionTool(item)
}

function isContextCompactionItem(item: AgentEventItem): boolean {
  if (item.kind !== 'system') return false
  const normalizedMessage = item.message.trim().toLowerCase()
  return (
    normalizedMessage === '[compacting]' ||
    normalizedMessage === '[compacted]' ||
    normalizedMessage === 'automatically compacting context' ||
    normalizedMessage === 'context automatically compacted'
  )
}

function isTranscriptStatusItem(item: AgentEventItem): boolean {
  return item.kind === 'system' && item.display === 'status'
}

function isSteeringTranscriptStatusItem(item: AgentEventItem): boolean {
  return (
    isTranscriptStatusItem(item) &&
    item.kind === 'system' &&
    (item.presentation === 'steering' || item.message.trim() === 'Steered conversation')
  )
}

function isReconnectTranscriptStatusItem(item: AgentEventItem): boolean {
  return (
    isTranscriptStatusItem(item) &&
    item.kind === 'system' &&
    item.presentation === 'reconnecting'
  )
}

/**
 * Plan documents (plan-mode proposals) are turn results, not work activity:
 * they must stay visible after the run completes instead of collapsing into
 * the "Worked for Xs" disclosure alongside tool calls.
 */
function isPlanDocumentItem(item: AgentEventItem): boolean {
  return item.kind === 'tool' && extractPlanDocumentPayload(item) !== null
}

function isLiveToolStatus(status: ToolItem['status']): boolean {
  return status === 'started' || status === 'streaming'
}

/**
 * True while the item contains a tool that is still running — e.g. a
 * background subagent row that outlives the text streamed after it. A block
 * holding such a tool must not read "Worked"/collapse, whatever its position.
 */
function workItemHasLiveTool(item: AgentEventItem): boolean {
  if (item.kind === 'tool') return isLiveToolStatus(item.status)
  if (item.kind === 'explore' || item.kind === 'interleaved-explore') {
    return item.items.some((child) => child.kind === 'tool' && isLiveToolStatus(child.status))
  }
  return false
}

function isChronologicalAssistantProse(
  item: AgentEventItem,
): item is Extract<AgentEventItem, { kind: 'assistant' }> {
  return (
    item.kind === 'assistant' &&
    !item.asyncQuestions?.length &&
    item.delivery !== 'async' &&
    item.text.trim().length > 0
  )
}

function hasPendingTool(item: AgentEventItem): boolean {
  if (item.kind === 'tool') return item.status === 'pending'
  if (item.kind === 'explore' || item.kind === 'interleaved-explore') {
    return item.items.some((child) => child.kind === 'tool' && child.status === 'pending')
  }
  if (item.kind === 'thinking') {
    return Boolean(item.children?.some(hasPendingTool))
  }
  return false
}

function isVisibleRunningTailItem(item: AgentEventItem): boolean {
  if (item.kind === 'tool') {
    return item.toolName?.toLowerCase() !== 'toolsearch' && isLiveToolStatus(item.status)
  }
  if (item.kind === 'interleaved-explore') {
    return item.items.some(
      (child) =>
        child.kind === 'tool' &&
        isLiveToolStatus(child.status) &&
        isInterleavedToolVisible(child),
    )
  }
  if (item.kind === 'explore') {
    return item.items.some((child) => child.kind === 'tool' && isLiveToolStatus(child.status))
  }
  if (item.kind === 'thinking') {
    return Boolean(
      item.children?.some(
        (child) =>
          (child.kind === 'tool' && isLiveToolStatus(child.status)) ||
          (child.kind === 'explore' &&
            child.items.some((tool) => tool.kind === 'tool' && isLiveToolStatus(tool.status))),
      ),
    )
  }
  return false
}

function isMeaningfulTailCandidate(item: AgentEventItem): boolean {
  if (item.kind === 'tool' && item.toolName?.toLowerCase() === 'toolsearch') return false
  if (item.kind === 'assistant') {
    return Boolean(item.asyncQuestions?.length) || item.text.trim().length > 0
  }
  if (item.kind === 'thinking') {
    return item.text.trim().length > 0 || Boolean(item.children?.length)
  }
  if (item.kind === 'interleaved-explore') {
    return item.items.some((child) =>
      child.kind === 'thinking-segment'
        ? child.text.trim().length > 0
        : isMeaningfulTailCandidate(child),
    )
  }
  if (item.kind === 'explore') return item.items.some(isMeaningfulTailCandidate)
  if (item.kind === 'system' || item.kind === 'error') return item.message.trim().length > 0
  if (item.kind === 'log') return item.text.trim().length > 0
  return true
}

// ----------------------------------------------------------------------------
// AgentMessageContent — render an agent run with planning transition.
// ----------------------------------------------------------------------------

interface AgentItemContentShellProps {
  agentItem: AgentEventItem
  isLast: boolean
  allowOffscreenCulling: boolean
  largeAnswerPart: boolean
  visualStyle: 'default' | 'inline-start'
  dimmedClasses: string
  dimmedStyle?: React.CSSProperties
  renderAgentItem: (item: AgentEventItem, isLast: boolean) => React.ReactNode
}

// Distance (px) outside the viewport within which an agent item stays mounted.
// Generous so normal scrolling never reveals a culled placeholder, while a
// single very long turn (hundreds of assistant/tool items — the byte-heavy,
// turn-light crash profile) still unmounts the items the user has scrolled far
// past, freeing their DOM/V8 footprint.
const AGENT_ITEM_CULL_ROOT_MARGIN_PX = 1200
// Below this measured height culling is not worth the remount churn.
const AGENT_ITEM_CULL_MIN_HEIGHT_PX = 24

/**
 * Item-level off-screen culling.
 *
 * `content-visibility` (turn-group level) skips layout/paint for off-screen
 * turns but keeps their DOM and retained JS allocations resident. A single turn
 * with hundreds of items is one on-screen turn group, so that mechanism never
 * helps it. This hook unmounts an individual item once it scrolls far past the
 * viewport, replacing it with a fixed-height spacer, and remounts it when the
 * user scrolls back — true item-level virtualization.
 *
 * It only culls an item *after* it has been measured while on-screen, so the
 * reserved height is always exact and remounting never shifts the scroll
 * position. Items that have never been on-screen (and the live last item) are
 * left mounted.
 */
function useAgentItemOffscreenCulling(isLast: boolean, enabled: boolean): {
  ref: React.RefObject<HTMLDivElement | null>
  isMounted: boolean
  culledHeight: number | null
} {
  const ref = React.useRef<HTMLDivElement | null>(null)
  const measuredHeightRef = React.useRef(0)
  const [isMounted, setIsMounted] = React.useState(true)
  const [culledHeight, setCulledHeight] = React.useState<number | null>(null)

  // Only a cullable row needs a spacer. Measure synchronously on the
  // transition to eligible, before installing its intersection observer.
  React.useLayoutEffect(() => {
    if (!isMounted || isLast || !enabled || typeof IntersectionObserver === 'undefined') return undefined
    const element = ref.current
    if (!element) return undefined
    const measure = () => {
      const height = element.offsetHeight
      if (height > 0) measuredHeightRef.current = height
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const resizeObserver = new ResizeObserver(measure)
    resizeObserver.observe(element)
    return () => resizeObserver.disconnect()
  }, [isMounted, isLast, enabled])

  // The live last item is always changing and on-screen; never cull it. Final
  // responses and other top-level transcript primitives are already protected
  // by turn-row virtualization, so applying a second asynchronous observer to
  // them creates a visible blank frame when their row enters the viewport.
  React.useEffect(() => {
    if (isLast || !enabled) {
      setIsMounted(true)
      setCulledHeight(null)
      return undefined
    }
    const element = ref.current
    if (!element || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setIsMounted(true)
          } else if (measuredHeightRef.current >= AGENT_ITEM_CULL_MIN_HEIGHT_PX) {
            setCulledHeight(measuredHeightRef.current)
            setIsMounted(false)
          }
        }
      },
      {
        rootMargin: `${AGENT_ITEM_CULL_ROOT_MARGIN_PX}px 0px ${AGENT_ITEM_CULL_ROOT_MARGIN_PX}px 0px`,
      },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [enabled, isLast])

  return {
    ref,
    isMounted: enabled ? isMounted : true,
    culledHeight: enabled ? culledHeight : null,
  }
}

const AgentItemContentShell = React.memo(function AgentItemContentShell({
  agentItem,
  isLast,
  allowOffscreenCulling,
  largeAnswerPart,
  visualStyle,
  dimmedClasses,
  dimmedStyle,
  renderAgentItem,
}: AgentItemContentShellProps) {
  const virtualRowGeometry = React.useContext(ChatVirtualRowGeometryContext)
  const cullingEnabled = allowOffscreenCulling && !virtualRowGeometry?.cullingSuspended
  const { ref, isMounted, culledHeight } = useAgentItemOffscreenCulling(
    isLast,
    cullingEnabled,
  )
  const rendered = isMounted ? renderAgentItem(agentItem, isLast) : null
  // Only bail out (render nothing) when mounted and there is genuinely nothing
  // to show. While culled we always render the height-reserving spacer.
  if (isMounted && !rendered) return null
  // Reconnect boundaries get their spacing from the disclosure segment so the
  // first row has the same inset below the divider as subsequent rows.
  // Other work items use bottom-only padding so the
  // gap between any two items (paired with the container's space-y-1) is
  // consistent. Block events previously used symmetric py-1.5, which left a
  // visibly larger gap after a collapsed tool row than after text.
  const itemClassName = clsx(
    visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2',
    !isReconnectTranscriptStatusItem(agentItem) && 'pb-1',
    dimmedClasses,
  )

  return (
    <div
      ref={ref}
      data-chat-agent-item-key={(agentItem as { key?: string }).key}
      data-chat-agent-item-culled={isMounted ? undefined : 'true'}
      data-chat-large-answer-part={largeAnswerPart || undefined}
      className={itemClassName}
      style={isMounted ? dimmedStyle : { ...dimmedStyle, height: culledHeight ?? undefined }}
    >
      {isMounted ? (
        <AgentEventPayloadWrapper item={agentItem}>
          {rendered}
        </AgentEventPayloadWrapper>
      ) : null}
    </div>
  )
})

export function AgentMessageContent<TUser extends ChatTranscriptUserEntry>({
  item,
  lastRunFileChanges,
  dimmedClasses,
  dimmedStyle,
  visualStyle,
  onUndoFileChanges,
  onReviewFileChanges,
  fileChangeSummaryActionsDisabled,
  renderAgentItem,
  intraTurnUserEntries,
  renderUserMessage,
  userMessageIndex,
  userMessageDimmed,
  userMessageDimOpacity,
  timeLabel,
  suppressCopyResponseButton = false,
}: {
  item: { kind: 'agent'; entry: AgentRunEntry }
  lastRunFileChanges?: ChatFileChangeSummaryFile[]
  dimmedClasses: string
  dimmedStyle?: React.CSSProperties
  visualStyle: 'default' | 'inline-start'
  onUndoFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  onReviewFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  fileChangeSummaryActionsDisabled?: boolean
  renderAgentItem: (item: AgentEventItem, isLast: boolean) => React.ReactNode
  intraTurnUserEntries: readonly TUser[]
  renderUserMessage: (entry: TUser, args: ChatScrollableTranscriptUserMessageRenderArgs) => React.ReactNode
  userMessageIndex: number
  userMessageDimmed: boolean
  userMessageDimOpacity: number
  timeLabel?: string | null
  suppressCopyResponseButton?: boolean
}) {
  const { isAwaitingAgentEvent, isCompacting, isStreaming, lastAgentRunKey } = React.useContext(AgentStreamingContext)
  const asyncQuestionControls = useAsyncQuestionControls()

  const itemCount = item.entry.items.length
  const itemKey = `agent-${item.entry.key}`
  const isLastAgentRun = lastAgentRunKey === itemKey
  // A single settled answer can span megabytes in hundreds of segments.
  // Only consider long runs of completed text, not a large tool history
  // followed by one answer. Never scan the active run on each token.
  const largeAnswerStart = React.useMemo(() => {
    if (itemCount < 40 || (isStreaming && isLastAgentRun)) return itemCount
    let start = itemCount
    let chars = 0
    while (start > 0) {
      const part = item.entry.items[start - 1]
      if (part.kind !== 'assistant' || !part.isFinal || part.asyncQuestions?.length || part.delivery === 'async') break
      chars += part.text.length
      start--
    }
    return itemCount - start >= 40 && chars >= 256 * 1024 ? start : itemCount
  }, [item.entry.items, itemCount, isStreaming, isLastAgentRun])
  const workShellClassName = clsx(
    visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2',
    'pb-2',
    dimmedClasses,
  )
  // Contract: the `isLast` flag we pass to `renderAgentItem` is gated on
  // `isStreaming` here so callers can safely forward it as their own
  // `isStreaming` prop without re-anding it (and without taking a dep on
  // `isStreaming` in their `useCallback`). Browser-shell's `chat-surface.tsx`
  // relies on this — if you change this gating, audit consumers of
  // `renderAgentItem` for code shaped like `isStreaming={isLast}`.
  const renderedEntries: Array<{
    key: string | number
    content: React.ReactElement
    agentItem: AgentEventItem
    isWorkItem: boolean
  }> = []

  const normalizedItems = item.entry.items.map(normalizeInterleavedWork)
  const classifiedItems: Array<{
    originalIdx: number
    agentItem: AgentEventItem
    isCompaction: boolean
    isAssistantProse: boolean
    isWorkItem: boolean
  }> = []
  let lastWorkRenderedIdx = -1

  for (let originalIdx = 0; originalIdx < normalizedItems.length; originalIdx += 1) {
    const agentItem = normalizedItems[originalIdx]
    if (!hasRenderableAgentItemSurface(agentItem)) continue

    if (isContextCompactionItem(agentItem)) {
      classifiedItems.push({
        originalIdx,
        agentItem,
        isCompaction: true,
        isAssistantProse: false,
        isWorkItem: false,
      })
      continue
    }

    // Chronological ACP rendering: user-facing assistant prose always renders
    // in place at top level in arrival order and never enters WorkedActivityDisclosure.
    const isPendingAsyncQuestion =
      agentItem.kind === 'assistant' &&
      Boolean(agentItem.asyncQuestions?.length) &&
      asyncQuestionControls?.state(agentItem) === 'pending'
    const isAssistantProse = isChronologicalAssistantProse(agentItem)
    const isWorkItem =
      !isAssistantProse &&
      // Only the recovery action stays outside work. Open and answered
      // questions are normal activity, not permanent transcript badges.
      !isPendingAsyncQuestion &&
      !isPlanDocumentItem(agentItem) &&
      !isCompactionToolItem(agentItem) &&
      // Steering and reconnect notices belong to the active work region;
      // other status notices (stopped, provider-backoff) stay top-level.
      (!isTranscriptStatusItem(agentItem) ||
        isSteeringTranscriptStatusItem(agentItem) ||
        isReconnectTranscriptStatusItem(agentItem))

    if (isWorkItem) {
      lastWorkRenderedIdx = classifiedItems.length
    }
    classifiedItems.push({
      originalIdx,
      agentItem,
      isCompaction: false,
      isAssistantProse,
      isWorkItem,
    })
  }

  for (let renderedIdx = 0; renderedIdx < classifiedItems.length; renderedIdx += 1) {
    const { originalIdx, agentItem, isCompaction, isAssistantProse, isWorkItem } =
      classifiedItems[renderedIdx]

    if (isCompaction) {
      const hasLaterVisibleActivity = classifiedItems
        .slice(renderedIdx + 1)
        .some((laterItem) => !laterItem.isCompaction)
      const isActiveCompaction =
        isLastAgentRun &&
        (isCompacting || (isStreaming && !hasLaterVisibleActivity))
      const itemReactKey = (agentItem as { key?: string }).key ?? originalIdx
      const content = (
        <div
          key={itemReactKey}
          className={clsx(
            visualStyle === 'inline-start' ? 'px-0 py-4' : 'px-2 py-3',
            dimmedClasses,
          )}
          style={dimmedStyle}
        >
          <ContextCompactionDivider state={isActiveCompaction ? 'active' : 'completed'} />
        </div>
      )

      renderedEntries.push({
        key: itemReactKey,
        content,
        agentItem,
        isWorkItem: false,
      })
      continue
    }

    // Keep chronological placement outside WorkedActivityDisclosure while
    // preserving item-level offscreen culling for older completed commentary
    // (prose before later work, or explicit commentary before later items).
    // Trailing final responses stay non-cullable so virtual rows never flash blank.
    const isCullableCommentaryProse =
      isAssistantProse &&
      agentItem.kind === 'assistant' &&
      agentItem.phase !== 'partial_answer' &&
      (agentItem.isFinal || !(isStreaming && isLastAgentRun)) &&
      (renderedIdx < lastWorkRenderedIdx ||
        (agentItem.phase === 'commentary' && renderedIdx < classifiedItems.length - 1))
    const itemReactKey = (agentItem as { key?: string }).key ?? originalIdx
    const content = (
      <AgentItemContentShell
        key={itemReactKey}
        agentItem={agentItem}
        isLast={isStreaming && isLastAgentRun && originalIdx === itemCount - 1}
        allowOffscreenCulling={isWorkItem || isCullableCommentaryProse}
        largeAnswerPart={isAssistantProse && originalIdx >= largeAnswerStart}
        visualStyle={visualStyle}
        dimmedClasses={dimmedClasses}
        dimmedStyle={dimmedStyle}
        renderAgentItem={renderAgentItem}
      />
    )

    renderedEntries.push({
      key: itemReactKey,
      content,
      agentItem,
      isWorkItem,
    })
  }

  const workEntries = renderedEntries.filter((entry) => entry.isWorkItem && !isSteeringTranscriptStatusItem(entry.agentItem))
  const finalEntries = renderedEntries.filter((entry) => !entry.isWorkItem)
  const finalAgentResponseParts: string[] = []
  let tailPostWorkProse: Extract<AgentEventItem, { kind: 'assistant' }> | null = null
  for (let idx = 0; idx < renderedEntries.length; idx += 1) {
    const entry = renderedEntries[idx]
    if (entry.isWorkItem || !isChronologicalAssistantProse(entry.agentItem)) continue
    const isPartial = entry.agentItem.phase === 'partial_answer'
    const isAfterLastWork = idx > lastWorkRenderedIdx
    if (!isPartial && !isAfterLastWork) continue
    finalAgentResponseParts.push(entry.agentItem.text.trim())
    if (isAfterLastWork) {
      tailPostWorkProse = entry.agentItem
    }
  }
  const hasFinalText =
    finalAgentResponseParts.length > 0 &&
    (!(isStreaming && isLastAgentRun) || tailPostWorkProse?.phase === 'final_answer')
  const hasErrorWorkItem = workEntries.some((entry) => entry.agentItem.kind === 'error')
  const hasCompactionBoundary = finalEntries.some(
    (entry) => isContextCompactionItem(entry.agentItem) || isCompactionToolItem(entry.agentItem),
  )
  const fileChanges = React.useMemo(
    () => lastRunFileChanges ?? collectChatFileChanges(item.entry.items, item.entry.fileDeltas, item.entry.fileDeltaRoot),
    [lastRunFileChanges, item.entry.items, item.entry.fileDeltas, item.entry.fileDeltaRoot],
  )
  const reviewSummaryAvailable = hasFinalText && fileChanges.length > 0

  React.useEffect(() => {
    if (!isReviewDebugEnabled() || (!isLastAgentRun && fileChanges.length === 0)) return
    const hasReviewHandler = isLastAgentRun && Boolean(onReviewFileChanges)
    logChatReviewDiffTranscript('review-summary-state', {
      runId: item.entry.runId,
      turnId: item.entry.turnId ?? null,
      itemKey,
      isLastAgentRun,
      isStreaming,
      hasFinalText,
      ...fileChangeSummaryDebugDetails(fileChanges),
      available: reviewSummaryAvailable,
      enabled: reviewSummaryAvailable && hasReviewHandler && !fileChangeSummaryActionsDisabled,
      hasReviewHandler,
      actionsDisabled: Boolean(fileChangeSummaryActionsDisabled),
      hiddenReason: reviewSummaryAvailable
        ? null
        : !hasFinalText
          ? 'waiting-for-final-text'
          : 'no-file-changes',
    })
  }, [
    fileChangeSummaryActionsDisabled,
    fileChanges,
    hasFinalText,
    isLastAgentRun,
    isStreaming,
    item.entry.runId,
    item.entry.turnId,
    itemKey,
    onReviewFileChanges,
    reviewSummaryAvailable,
  ])

  const fileChangeSummary = reviewSummaryAvailable
    ? (
        <div
          key={`${itemKey}-files-changed`}
          className={clsx(
            visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2',
            'pb-3 pt-1',
            dimmedClasses,
          )}
          style={dimmedStyle}
        >
          <FileChangesSummaryCard
            run={item.entry}
            files={fileChanges}
            onUndoFileChanges={isLastAgentRun ? onUndoFileChanges : undefined}
            onReviewFileChanges={isLastAgentRun ? onReviewFileChanges : undefined}
            actionsDisabled={fileChangeSummaryActionsDisabled}
          />
        </div>
      )
    : null

  const renderedItems: React.ReactNode[] = []
  type PendingWorkSegment =
    | { kind: 'work'; entry: (typeof renderedEntries)[number] }
    | { kind: 'pinned'; key: string; node: React.ReactNode }
    | { kind: 'boundary'; entry: (typeof renderedEntries)[number] }
  const pendingSegments: PendingWorkSegment[] = []
  let workBlockIndex = 0
  let nextIntraTurnUserEntryIndex = 0
  let lastRenderedContentKind: 'agent' | 'intra-turn-user' | null = null

  const flushWorkEntries = (
    hasFollowingContent: boolean,
    flushedByFollowingItem: boolean,
    closingStartedAtMs?: number,
  ) => {
    if (pendingSegments.length === 0) return
    const segs = pendingSegments.splice(0, pendingSegments.length)
    const workEntriesInBlock = segs.flatMap((seg) =>
      seg.kind === 'work' || seg.kind === 'boundary' ? [seg.entry] : [])

    if (workEntriesInBlock.length === 0) {
      // Only pinned transition content accumulated (no work yet) — render top-level.
      for (const seg of segs) {
        if (seg.kind === 'pinned') {
          renderedItems.push(seg.node)
          lastRenderedContentKind = 'intra-turn-user'
        }
      }
      return
    }

    // Chronological active rule: a work block flushed by a following top-level
    // item (e.g. assistant prose or plan document) settles immediately unless
    // it still contains a live tool (such as a background subagent) or an open
    // async question awaiting user input. The trailing work block remains active
    // while the turn is streaming so tool-to-tool reasoning gaps do not collapse
    // and reopen the drawer.
    // A pending tool is waiting on a permission or question card rendered
    // inside the drawer; collapsing it would hide the prompt the agent awaits.
    const blockHasLiveToolChild = workEntriesInBlock.some((entry) =>
      workItemHasLiveTool(entry.agentItem) || hasPendingTool(entry.agentItem))
    const blockHasLiveAsyncQuestion = workEntriesInBlock.some(
      (entry) =>
        entry.agentItem.kind === 'assistant' &&
        Boolean(entry.agentItem.asyncQuestions?.length) &&
        asyncQuestionControls?.state(entry.agentItem) === 'open',
    )
    const isActiveWorkBlock = isStreaming && isLastAgentRun &&
      (!flushedByFollowingItem || blockHasLiveToolChild || blockHasLiveAsyncQuestion)

    // Coalesce consecutive work entries into one collapsible body; pinned
    // transition content breaks the body run but keeps one shared header/toggle.
    const disclosureSegments: WorkDisclosureSegment[] = []
    let workRun: typeof workEntriesInBlock = []
    const flushWorkRun = () => {
      if (workRun.length === 0) return
      disclosureSegments.push({
        kind: 'work',
        key: `work-${workRun[0].key}`,
        node: workRun.map((entry) => entry.content),
      })
      workRun = []
    }
    for (const seg of segs) {
      if (seg.kind === 'work') {
        workRun.push(seg.entry)
      } else {
        flushWorkRun()
        disclosureSegments.push(seg.kind === 'boundary'
          ? {
              kind: 'pinned',
              key: `boundary-${seg.entry.key}`,
              node: seg.entry.content,
              isCompaction: isContextCompactionItem(seg.entry.agentItem) || isCompactionToolItem(seg.entry.agentItem),
              // The disclosure shell already supplies the transcript inset;
              // cancel the boundary item's nested AgentItemContentShell inset.
              className: clsx(
                visualStyle === 'inline-start' ? '-ml-3.5 -mr-2' : '-mx-2',
                isReconnectTranscriptStatusItem(seg.entry.agentItem) && 'pt-2',
              ),
            }
          : { kind: 'pinned', key: seg.key, node: seg.node })
      }
    }
    flushWorkRun()

    renderedItems.push(
      <div
        key={`${itemKey}-worked-${workBlockIndex++}`}
        className={workShellClassName}
        style={dimmedStyle}
      >
        <WorkedActivityDisclosure
          workItems={workEntriesInBlock.map((entry) => entry.agentItem)}
          finalAnswerStartedAtMs={closingStartedAtMs}
          isActive={isActiveWorkBlock}
          defaultOpen={isActiveWorkBlock}
          hasError={hasErrorWorkItem}
          hasFollowingContent={hasFollowingContent}
          bodyClassName={visualStyle === 'inline-start' ? '-ml-3.5 -mr-2' : '-mx-2'}
          segments={disclosureSegments}
        />
      </div>,
    )
    lastRenderedContentKind = 'agent'
  }

  const renderIntraTurnUserEntry = (entry: TUser, showSteerIntent = false): React.ReactNode => (
    <div
      key={`user-${entry.key}`}
      data-message-key={`user-${entry.key}`}
      className={clsx(
        visualStyle === 'inline-start' ? 'pl-2 pr-0.5 pb-2 pt-1' : 'px-1 pb-2',
        dimmedClasses,
      )}
      style={dimmedStyle}
    >
      {showSteerIntent && entry.delivery === 'steer' && !isQuestionAnswerSteering(undefined, entry) ? (
        <div data-chat-steer-intent className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Redo2 size={12} aria-hidden="true" />
          <span>Steer</span>
        </div>
      ) : null}
      {renderUserMessage(entry, {
        index: userMessageIndex,
        isDimmed: userMessageDimmed,
        dimOpacity: userMessageDimOpacity,
        visualStyle,
      })}
    </div>
  )

  const renderNextIntraTurnUserEntry = () => {
    const entry = intraTurnUserEntries[nextIntraTurnUserEntryIndex]
    if (!entry) return
    nextIntraTurnUserEntryIndex += 1
    renderedItems.push(renderIntraTurnUserEntry(entry, true))
    lastRenderedContentKind = 'intra-turn-user'
  }

  const takeNextIntraTurnUserEntry = (): TUser | null => {
    const entry = intraTurnUserEntries[nextIntraTurnUserEntryIndex]
    if (!entry) return null
    nextIntraTurnUserEntryIndex += 1
    return entry
  }

  // Pin status rows that mark an in-progress transition inside one continuous
  // work region. Steering additionally pins its user bubble; reconnecting stays
  // visible while the surrounding tool activity shares one Working/Worked
  // header and timer.
  for (const entry of renderedEntries) {
    // Compaction is a visible context marker, not the end of this turn's
    // activity. Pin it without flushing the shared header/timer. A standalone
    // /compact still stays top-level and must not manufacture a work drawer.
    if ((isContextCompactionItem(entry.agentItem) || isCompactionToolItem(entry.agentItem))
      && pendingSegments.some((segment) => segment.kind === 'work' || segment.kind === 'boundary')) {
      pendingSegments.push({ kind: 'boundary', entry })
      continue
    }
    if (entry.isWorkItem) {
      if (isSteeringTranscriptStatusItem(entry.agentItem)) {
        const bubble = takeNextIntraTurnUserEntry()
        if (bubble) {
          pendingSegments.push({
            kind: 'pinned',
            key: `user-${bubble.key}`,
            node: renderIntraTurnUserEntry(bubble),
          })
        }
        // Question replies retain their bubble and ordering without a redundant
        // steering label. Ordinary steering keeps its confirmation visible.
        const steeringSource = entry.agentItem.kind === 'system' ? entry.agentItem.details?.steeringSource : undefined
        const isQuestionAnswer = isQuestionAnswerSteering(steeringSource, bubble)
        if (!isQuestionAnswer) {
          pendingSegments.push({ kind: 'boundary', entry })
        }
        continue
      }
      if (isReconnectTranscriptStatusItem(entry.agentItem)) {
        pendingSegments.push({ kind: 'boundary', entry })
        continue
      }
      pendingSegments.push({ kind: 'work', entry })
      continue
    }

    const closingStartedAtMs =
      isChronologicalAssistantProse(entry.agentItem) ? entry.agentItem.startedAtMs : undefined
    flushWorkEntries(true, true, closingStartedAtMs)
    renderedItems.push(entry.content)
    lastRenderedContentKind = 'agent'
  }

  flushWorkEntries(Boolean(fileChangeSummary), false)
  // Steer bubbles whose "Steered conversation" notice has not arrived yet
  // (optimistic, pre-round-trip) render top-level at the tail.
  while (nextIntraTurnUserEntryIndex < intraTurnUserEntries.length) {
    renderNextIntraTurnUserEntry()
  }
  if (fileChangeSummary) {
    renderedItems.push(fileChangeSummary)
    lastRenderedContentKind = 'agent'
  }

  const hasIntraTurnUserEntries = intraTurnUserEntries.length > 0
  if (hasIntraTurnUserEntries && lastRenderedContentKind === 'agent') {
    renderedItems.push(
      <AgentRunCopyButton
        key={`${itemKey}-copy-response`}
        itemKey={itemKey}
        responseText={finalAgentResponseParts}
        dimmedClasses={dimmedClasses}
        dimmedStyle={dimmedStyle}
        visualStyle={visualStyle}
        timeLabel={timeLabel}
        suppressCopyResponseButton={suppressCopyResponseButton}
      />,
    )
  }

  // Single-source turn-tail "Thinking" / compaction status:
  // Shown only for the active turn when no pending user input is blocking and
  // the tail item is neither streaming text nor a visible running tool.
  const hasPendingToolInput = normalizedItems.some(hasPendingTool)
  let tailItem: AgentEventItem | undefined
  for (let idx = normalizedItems.length - 1; idx >= 0; idx -= 1) {
    if (isMeaningfulTailCandidate(normalizedItems[idx])) {
      tailItem = normalizedItems[idx]
      break
    }
  }
  const isActiveTurn = isLastAgentRun && (isStreaming || isAwaitingAgentEvent || isCompacting)
  const tailIsActiveCompaction =
    tailItem !== undefined &&
    (isContextCompactionItem(tailItem) ||
      (isCompactionToolItem(tailItem) && isLiveToolStatus(tailItem.status)))
  const tailIsStreamingOrFinalProse =
    tailItem !== undefined &&
    isChronologicalAssistantProse(tailItem) &&
    (!tailItem.isFinal || tailItem.phase === 'final_answer')
  const tailSuppressesThinking =
    tailItem !== undefined &&
    (tailIsActiveCompaction ||
      tailIsStreamingOrFinalProse ||
      isVisibleRunningTailItem(tailItem) ||
      tailItem.kind === 'error' ||
      isReconnectTranscriptStatusItem(tailItem))
  const showPlanningDuringGap =
    isActiveTurn &&
    !hasPendingToolInput &&
    (isCompacting
      ? !hasCompactionBoundary
      : !tailSuppressesThinking)

  return (
    <AgentRunContent
      itemKey={itemKey}
      responseText={finalAgentResponseParts}
      dimmedClasses={dimmedClasses}
      dimmedStyle={dimmedStyle}
      visualStyle={visualStyle}
      timeLabel={timeLabel}
      suppressCopyResponseButton={suppressCopyResponseButton}
      renderTrailingCopyButton={!hasIntraTurnUserEntries}
    >
      <PlanningTransition
        hasContent={renderedItems.length > 0}
        isAwaitingMore={showPlanningDuringGap}
        planningShellClassName={workShellClassName}
        planningShellStyle={dimmedStyle}
      >
        {renderedItems}
      </PlanningTransition>
    </AgentRunContent>
  )
}
