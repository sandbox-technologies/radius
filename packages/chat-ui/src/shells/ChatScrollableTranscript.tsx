/**
 * ChatScrollableTranscript - host-agnostic scrollable chat transcript.
 *
 * Lifted from `inspector/app/.../ChatMessageList.tsx` so both the desktop
 * Start Page chat and the browser-shell fullscreen chat can share the same
 * dim-undo / planning-gap / scroll-anchored layout.
 *
 * The host plugs in its own `UserMessage` and agent-item renderers via
 * render-prop slots; the transcript owns the rest.
 */
import * as React from 'react'

import clsx from 'clsx'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { ArrowUpRight, Box, ChevronDown, FileDiff, ChevronRight, Redo2 } from 'lucide-react'

import type {
  AgentEventItem,
  AgentRunEntry,
  ChatTurnRenderManifest,
  ChatTurnRenderSource,
  InterleavedItem,
  ToolItem,
} from '@inspector/chat-core'

import { withTurnFilePatchSnapshot } from '@inspector/chat-core'
import { useTranscriptRuns } from '../hooks/useTranscriptRuns'
import { useAgentItemAnimationState } from '../hooks/useAgentItemAnimationState'
import { TranscriptLayoutAnimationContext } from '../contexts/TranscriptLayoutAnimationContext'
import { TranscriptPlaybackContext } from '../contexts/TranscriptPlaybackContext'
import { ContextCompactionDivider } from '../agent-items/ContextCompactionDivider'
import { AgentEventPayloadWrapper } from '../agent-items/AgentEventPayloadWrapper'
import { RollingDiffStats } from '../components/RollingDiffStats'
import { ProjectionTextSkeleton } from '../components/ProjectionTextSkeleton'
import { extractPlanDocumentPayload } from '../tools/PlanDocument/payload'
import { isCompactionTool, isQuestionTool } from '../tools/helpers'
import { useAsyncQuestionControls } from '../tools/AsyncQuestionChip'
import { ChatEmptyState } from './ChatEmptyState'
import { isQuestionAnswerSteering, resolveChatTurnSteeringPresentation } from './chatTurnSteeringPresentation'
import { CopyAgentResponseButton } from './CopyAgentResponseButton'
import { PlanningTransition } from '../agent-items/PlanningTransition'
import {
  CHAT_FILE_SUMMARY_VISIBLE_LIMIT,
  getCachedChatUserMessageHeight,
  getCachedChatTurnLayoutPlan,
  getCachedChatTurnLayoutPlanFromSource,
  CHAT_TURN_LAYOUT_PLAN_VERSION,
  invalidateChatTurnLayoutCaches,
  type ChatTurnLayoutPlan,
} from './chatTurnDeterministicLayout'
import {
  AgentStreamingContext,
  type AgentStreamingContextValue,
} from '../contexts/AgentStreamingContext'
import {
  ChatMessageEditingContext,
  type ChatMessageEditingState,
} from '../contexts/ChatMessageEditingContext'
import {
  ChatVirtualRowGeometryContext,
  type ChatVirtualRowGeometry,
} from '../contexts/ChatVirtualRowGeometryContext'
import { UndoBaselineContext, type UndoBaseline } from '../contexts/UndoBaselineContext'
import {
  UserMessageEditingStateContext,
  type UserMessageEditingState,
} from '../contexts/UserMessageEditingStateContext'
import type { ChatTranscriptUserEntry } from '../contexts/ChatTranscriptUserEntry'
import { computePlanningStatusOverride } from '../helpers/computePlanningStatusOverride'
import { formatDurationShort } from '../helpers/streamingTextUtils'
import { fileContentFromToolContent, mergeToolResultDetails, toolContentToString } from '../helpers/toolViewUtils'
import type { SessionLifecycleLike } from '../UserMessage/UserMessage.types'
import { buildChatHistoryString } from './copyChatHistory'
import { setUserMessageEditingState } from './chatEditingStateCache'
import { expandInterleavedWorkInArrivalOrder } from './interleavedWorkOrder'
import { createTranscriptDisplayTurns } from './transcriptDisplayTurn'
import {
  CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX,
  computeChatVirtualOffsets,
  DEFAULT_CHAT_TURN_OVERSCAN_PX,
  dropStaleChatVirtualMeasurements,
  estimateChatTurnRenderManifestHeight,
  estimateWrappedTextLineCount,
  findChatVirtualPrefetchRange,
  findChatVirtualVisibleRange,
  resolveChatVirtualAnchorScrollTop,
  type ChatVirtualLayoutSnapshot,
  type ChatVirtualMeasuredHeightSnapshot,
  type ChatVirtualMeasurementSnapshot,
  type ChatVirtualRow,
} from './chatTurnVirtualization'

type ChatReviewDiffDebugWindow = Window & {
  browserShell?: {
    debugLog?: (payload: {
      runId: string
      hypothesisId: string
      location: string
      message: string
      data: Record<string, unknown>
    }) => Promise<boolean>
  }
  __BROWSER_SHELL_CHAT_REVIEW_DIFF_DEBUG_ENABLED__?: boolean
}

const CHAT_REVIEW_DIFF_DEBUG_RUN_ID = 'chat-review-diff-v1'
const CHAT_REVIEW_DIFF_DEBUG_HYPOTHESIS_ID = 'review-last-turn-diff'

function logChatReviewDiffTranscript(stage: string, detail: Record<string, unknown> = {}): void {
  if (typeof window === 'undefined') return
  const debugWindow = window as ChatReviewDiffDebugWindow
  if (debugWindow.__BROWSER_SHELL_CHAT_REVIEW_DIFF_DEBUG_ENABLED__ !== true) return
  console.info('[browser-shell:chat-review-diff-debug]', stage, detail)
  const debugLog = debugWindow.browserShell?.debugLog
  if (typeof debugLog !== 'function') return
  void debugLog({
    runId: CHAT_REVIEW_DIFF_DEBUG_RUN_ID,
    hypothesisId: CHAT_REVIEW_DIFF_DEBUG_HYPOTHESIS_ID,
    location: `transcript:${stage}`,
    message: stage,
    data: {
      level: 'info',
      ...detail,
    },
  }).catch(() => {})
}

function fileChangeSummaryDebugDetails(files: ChatFileChangeSummaryFile[]): {
  fileCount: number
  filePaths: string[]
  additions: number
  deletions: number
} {
  return {
    fileCount: files.length,
    filePaths: files.map((file) => file.path).slice(0, 25),
    additions: files.reduce((total, file) => total + file.additions, 0),
    deletions: files.reduce((total, file) => total + file.deletions, 0),
  }
}

// ----------------------------------------------------------------------------
// Public API
// ----------------------------------------------------------------------------

export interface ChatScrollableTranscriptUserMessageRenderArgs {
  index: number
  isDimmed: boolean
  dimOpacity: number
  visualStyle: 'default' | 'inline-start'
  copyText?: string
  getCopyText?: () => string | undefined
}

export interface ChatTranscriptModelChangeEvent {
  key: string
  beforeUserMessageKey: string
  fromModelLabel: string
  toModelLabel: string
}

export interface ChatVirtualTurnRangeIntent {
  /** Exact viewport rows, excluding mounted and data-only overscan. */
  visibleTurnIndexes: readonly number[]
  /** Directional data runway to prepare; this is not the mounted DOM window. */
  prefetchTurnIndexes: readonly number[]
  direction: 'up' | 'down' | 'idle'
  isScrolling: boolean
  layoutWidth: number
  includeAgentRunActions: boolean
}

export interface ChatFileChangeSummaryFile {
  path: string
  projectPath?: string
  additions: number
  deletions: number
  displayDiffContent?: string
  diffContent?: string
  firstChangedLine?: number
}

export interface ChatFileChangeSummaryActionContext {
  run: AgentRunEntry
  turnId?: string
  files: ChatFileChangeSummaryFile[]
  additions: number
  deletions: number
  selectedFile?: ChatFileChangeSummaryFile
  selectedFilePath?: string
}

export interface ChatScrollableTranscriptProps<TUser extends ChatTranscriptUserEntry = ChatTranscriptUserEntry> {
  userMessageEntries: TUser[]
  agentRunEntries: AgentRunEntry[]
  modelChangeEvents?: readonly ChatTranscriptModelChangeEvent[]
  /** Render the host-specific UserMessage for one entry. */
  renderUserMessage: (entry: TUser, args: ChatScrollableTranscriptUserMessageRenderArgs) => React.ReactNode
  /** Render one agent item (tool, assistant text, thinking, system, etc.). */
  renderAgentItem: (item: AgentEventItem, isLast: boolean) => React.ReactNode
  /** Optional override for the empty state. Defaults to `<ChatEmptyState />`. */
  renderEmptyState?: () => React.ReactNode

  suppressEmptyState?: boolean
  visualStyle?: 'default' | 'inline-start'
  isAwaitingAgentEvent?: boolean
  isStreaming?: boolean
  isCompacting?: boolean
  sessionLifecycle?: SessionLifecycleLike
  scrollToBottomOnMount?: boolean
  onUndoFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  onReviewFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  fileChangeSummaryActionsDisabled?: boolean
  suppressAgentRunCopyButton?: boolean
  /**
   * Render only the most recent turn groups. Intended for hidden/background
   * chat surfaces where state should stay fresh but historical markdown/tool
   * rows should not keep reconciling on every stream tick.
   */
  renderWindow?: {
    maxTurnGroups: number
    label?: string
  }
  /**
   * Mount recent turn bodies first, then progressively mount older agent
   * bodies in small idle batches. This preserves the transcript structure
   * while keeping long visible chats from parsing all historical markdown
   * during the first paint.
   */
  deferHistoricalAgentContent?: {
    initialTailTurnGroups: number
    batchSize?: number
    batchDelayMs?: number
    placeholderMinHeight?: string
  }
  /**
   * Apply `content-visibility: auto` to historical turn groups. Keep this on
   * for large/background transcripts, but disable it for a foreground window
   * that is already bounded by hydration: estimated heights otherwise change
   * under the user's scroll gesture as agent bodies become visible.
   */
  containOffscreenTurnGroups?: boolean
  /**
   * Mount only turn groups inside the viewport overscan window. Unlike CSS
   * containment this releases off-screen React/DOM subtrees while preserving
   * their measured height and the reader's exact logical scroll anchor.
   */
  virtualizeTurnGroups?: {
    overscanPx?: number
    /**
     * Reports the transcript turn indexes intersecting the viewport. Callers
     * can hydrate rich historical primitives for those rows (and optionally
     * prefetch their neighbors) without retaining the full event journal.
     */
    onVisibleTurnIndexesChange?: (intent: ChatVirtualTurnRangeIntent) => void
  }
  /**
   * Keep turn structure mounted while replacing agent bodies with cheap
   * placeholders. Intended for hidden/background chat surfaces: state can keep
   * updating, but hidden panes do not parse streaming markdown on every tick.
   */
  suspendAgentContent?: {
    placeholderMinHeight?: string
  }
}

// ----------------------------------------------------------------------------
// Internal types
// ----------------------------------------------------------------------------

interface TurnGroup<TUser extends ChatTranscriptUserEntry> {
  userEntry: TUser
  agentItem?: { kind: 'agent'; entry: AgentRunEntry }
  intraTurnUserEntries: readonly TUser[]
}

type TranscriptScrollAnchor =
  | { kind: 'bottom' }
  | { kind: 'turn'; key: string; offsetTop: number }

interface TranscriptLayoutContinuityState {
  renderWindowTurnCount: number | null
  hiddenDeferredAgentCount: number
  agentContentSuspended: boolean
}

const EMPTY_MODEL_CHANGE_EVENTS: readonly ChatTranscriptModelChangeEvent[] = []
const EMPTY_INTRA_TURN_USER_ENTRIES: readonly never[] = []
const MIN_RENDER_WINDOW_TURN_GROUPS = 1
const OFFSCREEN_TURN_GROUP_INTRINSIC_SIZE = 'auto 28rem'
const OFFSCREEN_TURN_GROUP_FALLBACK_HEIGHT_PX = 448
const MIN_MEASURED_TURN_GROUP_HEIGHT_PX = 1
const MIN_DEFERRED_AGENT_TAIL_TURN_GROUPS = 1
const DEFAULT_DEFERRED_AGENT_BATCH_SIZE = 4
const DEFAULT_DEFERRED_AGENT_BATCH_DELAY_MS = 80
const DEFAULT_DEFERRED_AGENT_PLACEHOLDER_MIN_HEIGHT = '18rem'
const DEFAULT_SUSPENDED_AGENT_PLACEHOLDER_MIN_HEIGHT = '10rem'

type ChatVirtualViewport = {
  scrollTop: number
  height: number
  width: number
}

type ChatVirtualScrollActivity = {
  direction: ChatVirtualTurnRangeIntent['direction']
  isScrolling: boolean
  /** Number of viewport lengths to prepare in the active direction. */
  runwayViewports: number
}

const CHAT_VIRTUAL_SCROLL_SETTLE_MS = 120
const CHAT_VIRTUAL_MIN_RUNWAY_VIEWPORTS = 3
const CHAT_VIRTUAL_MAX_RUNWAY_VIEWPORTS = 8
const CHAT_VIRTUAL_TRAILING_RUNWAY_VIEWPORTS = 1
const CHAT_VIRTUAL_IDLE_RUNWAY_VIEWPORTS = 2
const CHAT_VIRTUAL_DISCLOSURE_LAYOUT_SETTLE_MS = 650
const WORKED_DISCLOSURE_ANCHOR_MS = 250

// Matches the largest visible gap between the last line and the composer
// (MAX_VISUAL_BOTTOM_ZONE_PX is the cap; the fullscreen layout measures ~32).
const TAIL_URGENT_GROWTH_PX = 32

type ChatVirtualRowMeasureOptions = {
  measurementIdentity: string
  urgent?: boolean
}

function ChatVirtualMeasuredRow({
  rowKey,
  reservedHeight,
  projectionPlaceholderHeight,
  projectionPlaceholderContentHeight,
  measurementIdentity,
  allowOverflow = false,
  anchorToBottom = false,
  isTail = false,
  onDisclosureToggle,
  onMeasure,
  children,
}: {
  rowKey: string
  reservedHeight: number
  projectionPlaceholderHeight?: number
  projectionPlaceholderContentHeight?: number
  measurementIdentity: string
  allowOverflow?: boolean
  anchorToBottom?: boolean
  isTail?: boolean
  onDisclosureToggle: (element: HTMLElement) => void
  onMeasure: (key: string, height: number, options: ChatVirtualRowMeasureOptions) => void
  children: React.ReactNode
}) {
  const rowRef = React.useRef<HTMLDivElement | null>(null)
  const measurementRef = React.useRef<HTMLDivElement | null>(null)
  const disclosureLayoutUrgentUntilRef = React.useRef(0)
  const disclosureSettleTimerRef = React.useRef<number | null>(null)
  const [cullingSuspended, setCullingSuspended] = React.useState(false)
  const isTailRef = React.useRef(isTail)
  isTailRef.current = isTail

  const beginDisclosureTransition = React.useCallback(() => {
    disclosureLayoutUrgentUntilRef.current = Date.now() + CHAT_VIRTUAL_DISCLOSURE_LAYOUT_SETTLE_MS
    setCullingSuspended(true)
    if (disclosureSettleTimerRef.current !== null) {
      window.clearTimeout(disclosureSettleTimerRef.current)
    }
    disclosureSettleTimerRef.current = window.setTimeout(() => {
      disclosureSettleTimerRef.current = null
      setCullingSuspended(false)
    }, CHAT_VIRTUAL_DISCLOSURE_LAYOUT_SETTLE_MS)
  }, [])

  React.useEffect(() => () => {
    if (disclosureSettleTimerRef.current !== null) {
      window.clearTimeout(disclosureSettleTimerRef.current)
    }
  }, [])

  const geometry = React.useMemo<ChatVirtualRowGeometry>(() => ({
    beginDisclosureTransition,
    syncDisclosureState(disclosure) {
      // The disclosure body may animate for several frames. Keep the row's
      // item subtree mounted and let ResizeObserver publish the real animated
      // height instead of clipping directly to the final semantic height.
      beginDisclosureTransition()
      onDisclosureToggle(disclosure)
    },
    cullingSuspended,
    projectionPlaceholderHeight,
    projectionPlaceholderContentHeight,
  }), [beginDisclosureTransition, cullingSuspended, onDisclosureToggle, projectionPlaceholderHeight, projectionPlaceholderContentHeight])

  React.useLayoutEffect(() => {
    const row = rowRef.current
    const element = measurementRef.current
    if (!row || !element) return undefined
    const measure = (urgent = false, observedHeight?: number) => {
      const height = observedHeight
        ?? Math.max(element.offsetHeight, element.getBoundingClientRect().height)
      if (height <= 0) return
      // The tail growing past its reservation (a turn ending flushes every
      // buffered line at once) must be reserved before paint, like a
      // disclosure: a deferred React commit paints one frame with the new
      // lines overflowing behind the composer before the follow snap lands.
      // Ordinary streamed lines fit in the visible gap above the composer and
      // keep easing; only a jump larger than that gap takes this path.
      if (
        !urgent
        && isTailRef.current
        && height - row.getBoundingClientRect().height > TAIL_URGENT_GROWTH_PX
      ) {
        urgent = true
      }
      if (urgent) {
        // Reserve the animated height before paint. The scroll owner applies
        // the matching correction synchronously, without forcing a React
        // reconciliation of the transcript from inside ResizeObserver.
        row.style.height = `${Math.ceil(height)}px`
        onMeasure(rowKey, height, { measurementIdentity, urgent })
        return
      }
      onMeasure(rowKey, height, { measurementIdentity, urgent })
    }
    const isDisclosureLayoutUrgent = () => (
      Date.now() <= disclosureLayoutUrgentUntilRef.current
    )

    measure()
    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver((entries) => {
        const entry = entries[0]
        const height = entry?.borderBoxSize?.[0]?.blockSize
          ?? Math.max(element.offsetHeight, element.getBoundingClientRect().height)
        measure(isDisclosureLayoutUrgent(), height)
      })
    resizeObserver?.observe(element)

    return () => {
      resizeObserver?.disconnect()
    }
  }, [measurementIdentity, onMeasure, rowKey])

  // A replacement subtree can be taller than its reservation for the one
  // frame before ResizeObserver commits the new measured height. Clip that
  // transient mismatch so it can never paint over the next logical row.
  return (
    <div
      ref={rowRef}
      data-chat-virtual-row="true"
      data-chat-virtual-row-key={rowKey}
      data-chat-virtual-row-overflow={allowOverflow ? 'visible' : 'clip'}
      data-chat-virtual-row-culling-suspended={cullingSuspended ? 'true' : undefined}
      style={{
        height: reservedHeight,
        overflow: allowOverflow ? 'visible' : 'clip',
        // The reservation is rounded, while the drawer inside it animates
        // through fractional heights.
        // When following the bottom, put that rounding remainder above the
        // content: its bottom then moves exactly with the scroll correction.
        // Keep overflowing replacements top-aligned until they are measured.
        display: 'flex',
        flexDirection: 'column',
        justifyContent: anchorToBottom ? 'safe flex-end' : 'flex-start',
      } as React.CSSProperties}
    >
      <ChatVirtualRowGeometryContext.Provider value={geometry}>
        <div ref={measurementRef} data-chat-virtual-row-measurement="true" style={{ flexShrink: 0 }}>
          {children}
        </div>
      </ChatVirtualRowGeometryContext.Provider>
    </div>
  )
}

function estimateAgentItemHeight(
  item: AgentEventItem,
  charactersPerLine: number,
  includeAgentRunActions = true,
): number {
  switch (item.kind) {
    case 'assistant':
      if (item.asyncQuestions?.length) return 40
      return 24 + estimateWrappedTextLineCount(item.text, charactersPerLine) * 24
    case 'thinking':
      return item.isComplete ? 44 : 52 + Math.min(8, estimateWrappedTextLineCount(item.text, charactersPerLine)) * 20
    case 'tool':
      return 38
    case 'explore':
    case 'interleaved-explore':
      return 44
    case 'system': {
      if (item.details?.projectionPending === true) {
        const layoutPlan = item.details.projectionPendingLayoutPlan as ChatTurnLayoutPlan | undefined
        if (layoutPlan?.version === CHAT_TURN_LAYOUT_PLAN_VERSION) return layoutPlan.height
        const manifestHeight = estimateChatTurnRenderManifestHeight(
          item.details.projectionPendingRenderManifest,
          charactersPerLine,
          { includeAgentRunActions },
        )
        if (manifestHeight !== undefined) return manifestHeight
        const characterCount = Number(item.details.projectionPendingCharacterCount)
        const explicitLineCount = Number(item.details.projectionPendingLineCount)
        const wrappedLineCount = Number.isFinite(characterCount) && characterCount > 0
          ? Math.ceil(characterCount / Math.max(1, charactersPerLine))
          : 1
        const lineCount = Math.max(
          2,
          wrappedLineCount,
          Number.isFinite(explicitLineCount) ? Math.floor(explicitLineCount) : 1,
        )
        // The skeleton is inside an item shell (pb-1) and a response with
        // an action row, even while its copy button is invisible.
        return 24 + lineCount * 22 + 4 + (includeAgentRunActions ? CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX : 0)
      }
      return 24 + estimateWrappedTextLineCount(item.message, charactersPerLine) * 22
    }
    case 'error':
      return 32 + estimateWrappedTextLineCount(item.message, charactersPerLine) * 22
    case 'log':
      return 24 + Math.min(12, estimateWrappedTextLineCount(item.text, charactersPerLine)) * 20
  }
}

function estimateProjectionPlaceholderHeight<TUser extends ChatTranscriptUserEntry>(
  group: TurnGroup<TUser>,
  viewportWidth: number,
  includeAgentRunActions: boolean,
): number | undefined {
  const steeringHeight = group.intraTurnUserEntries.reduce(
    (height, entry) => height + getCachedChatUserMessageHeight(entry, viewportWidth, { intraTurn: true }),
    0,
  )
  const pendingItem = group.agentItem?.entry.items.find((item) => (
    item.kind === 'system' && item.details?.projectionPending === true
  ))
  if (!pendingItem) {
    if (!group.agentItem) return undefined
    return getCachedChatTurnLayoutPlan(
      [group.agentItem.entry],
      Math.max(320, viewportWidth || 760),
      { includeAgentRunActions },
    ).height + steeringHeight
  }
  const safeWidth = Math.max(320, viewportWidth || 760)
  const agentCharactersPerLine = Math.max(32, Math.floor((safeWidth - 48) / 8))
  const pendingLayoutPlan = pendingItem?.kind === 'system'
    ? pendingItem.details?.projectionPendingLayoutPlan as ChatTurnLayoutPlan | undefined
    : undefined
  if (pendingLayoutPlan?.version === CHAT_TURN_LAYOUT_PLAN_VERSION) {
    return pendingLayoutPlan.height + steeringHeight
  }
  return estimateAgentItemHeight(pendingItem, agentCharactersPerLine, includeAgentRunActions) + steeringHeight
}

function estimateTurnGroupHeight<TUser extends ChatTranscriptUserEntry>(
  group: TurnGroup<TUser>,
  viewportWidth: number,
  hasModelChangeDivider: boolean,
  includeAgentRunActions: boolean,
): number {
  const safeWidth = Math.max(320, viewportWidth || 760)
  let height = getCachedChatUserMessageHeight(group.userEntry, safeWidth)

  if (group.agentItem) {
    height += estimateProjectionPlaceholderHeight(group, safeWidth, includeAgentRunActions) ?? 0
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
      const pendingLayoutPlan = item.details?.projectionPendingLayoutPlan as ChatTurnLayoutPlan | undefined
      const layoutIdentity = pendingLayoutPlan?.version === CHAT_TURN_LAYOUT_PLAN_VERSION
        ? `${pendingLayoutPlan.version}:${pendingLayoutPlan.width}:${pendingLayoutPlan.height}:${pendingLayoutPlan.includeAgentRunActions ? 1 : 0}`
        : 'no-layout'
      return `${item.kind}:${item.key}:${item.message.length}:${item.display ?? ''}:${item.details?.steeringSource ?? ''}:${layoutIdentity}`
    }
    case 'error':
      return `${item.kind}:${item.key}:${item.message.length}`
    case 'log':
      return `${item.kind}:${item.key}:${item.text.length}`
  }
}

function turnGroupMeasurementIdentity<TUser extends ChatTranscriptUserEntry>(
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

function ModelChangeDivider({
  event,
  visualStyle,
}: {
  event: ChatTranscriptModelChangeEvent
  visualStyle: 'default' | 'inline-start'
}) {
  return (
    <div
      data-chat-model-change-event="true"
      className={clsx(
        visualStyle === 'inline-start' ? 'px-0 py-4' : 'px-2 py-3',
        'flex items-center gap-3 text-[13px] leading-none text-neutral-500 dark:text-neutral-400',
      )}
      aria-label={`Model changed from ${event.fromModelLabel} to ${event.toModelLabel}`}
    >
      <div className="h-px min-w-0 flex-1 bg-neutral-200 dark:bg-neutral-800" />
      <div className="flex shrink-0 items-center gap-1.5">
        <Box className="size-4" strokeWidth={1.75} aria-hidden="true" />
        <span>
          Model changed from {event.fromModelLabel} to {event.toModelLabel}.
        </span>
      </div>
      <div className="h-px min-w-0 flex-1 bg-neutral-200 dark:bg-neutral-800" />
    </div>
  )
}

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (value instanceof Date) {
    const timestampMs = value.getTime()
    return Number.isFinite(timestampMs) ? timestampMs : undefined
  }
  if (typeof value === 'string') {
    const timestampMs = Date.parse(value)
    return Number.isFinite(timestampMs) ? timestampMs : undefined
  }
  return undefined
}

function maxTimestampMs(current: number | undefined, ...values: unknown[]): number | undefined {
  let next = current
  for (const value of values) {
    const timestampMs = parseTimestampMs(value)
    if (timestampMs === undefined) continue
    next = next === undefined ? timestampMs : Math.max(next, timestampMs)
  }
  return next
}

function getAgentItemLatestTimestampMs(item: AgentEventItem | InterleavedItem): number | undefined {
  let latest = maxTimestampMs(
    undefined,
    (item as { startedAtMs?: unknown }).startedAtMs,
    (item as { completedAtMs?: unknown }).completedAtMs,
  )

  if (item.kind === 'thinking') {
    for (const child of item.children ?? []) {
      latest = maxTimestampMs(latest, getAgentItemLatestTimestampMs(child))
    }
  } else if (item.kind === 'explore' || item.kind === 'interleaved-explore') {
    for (const child of item.items) {
      latest = maxTimestampMs(latest, getAgentItemLatestTimestampMs(child))
    }
  } else if (item.kind === 'tool') {
    for (const content of item.contentHistory ?? []) {
      latest = maxTimestampMs(latest, content.startedAtMs, content.completedAtMs)
    }
  }

  return latest
}

function getAgentRunLatestTimestampMs(run: AgentRunEntry): number | undefined {
  return run.items.reduce<number | undefined>(
    (latest, item) => maxTimestampMs(latest, getAgentItemLatestTimestampMs(item)),
    undefined,
  )
}

function getUserEntrySentAtMs(entry: ChatTranscriptUserEntry): number | undefined {
  return parseTimestampMs((entry as { sentAt?: unknown }).sentAt)
}

function formatTranscriptTime(timestampMs: number | undefined): string | null {
  if (timestampMs === undefined) return null
  return new Date(timestampMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function clampPositiveInteger(value: unknown, fallback: number, minimum = 1): number {
  const parsed = Math.floor(Number(value))
  if (!Number.isFinite(parsed) || parsed < minimum) return fallback
  return parsed
}

function scheduleDeferredAgentContentBatch(callback: () => void, delayMs: number): () => void {
  if (typeof window === 'undefined') return () => {}
  const scheduler = window as typeof window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number
    cancelIdleCallback?: (id: number) => void
  }

  if (typeof scheduler.requestIdleCallback === 'function') {
    const idleId = scheduler.requestIdleCallback(callback, { timeout: Math.max(delayMs, 120) })
    return () => scheduler.cancelIdleCallback?.(idleId)
  }

  const timer = window.setTimeout(callback, delayMs)
  return () => window.clearTimeout(timer)
}

interface DeferredAgentContentMountState {
  key: string
  hiddenCount: number
}

interface DeferredAgentContentWindowOptions {
  enabled: boolean
  candidateCount: number
  firstUserEntryKey: string | undefined
  tailTurnGroups: number
  batchSize: number
  batchDelayMs: number
}

function buildDeferredAgentContentKey({
  enabled,
  candidateCount,
  firstUserEntryKey,
  tailTurnGroups,
  batchSize,
  batchDelayMs,
}: DeferredAgentContentWindowOptions): string {
  if (!enabled || candidateCount <= 0) return ''
  return [
    firstUserEntryKey ?? '',
    tailTurnGroups,
    batchSize,
    batchDelayMs,
  ].join(':')
}

function useDeferredAgentContentHiddenCount({
  enabled,
  candidateCount,
  firstUserEntryKey,
  tailTurnGroups,
  batchSize,
  batchDelayMs,
}: DeferredAgentContentWindowOptions): number {
  const deferredAgentKey = React.useMemo(() => buildDeferredAgentContentKey({
    enabled,
    candidateCount,
    firstUserEntryKey,
    tailTurnGroups,
    batchSize,
    batchDelayMs,
  }), [
    batchDelayMs,
    batchSize,
    candidateCount,
    enabled,
    firstUserEntryKey,
    tailTurnGroups,
  ])
  const [mountState, setMountState] = React.useState<DeferredAgentContentMountState>({
    key: '',
    hiddenCount: 0,
  })
  const resolvedMountState = deferredAgentKey
    ? mountState.key === deferredAgentKey
      ? {
          key: deferredAgentKey,
          hiddenCount: Math.min(candidateCount, mountState.hiddenCount),
        }
      : {
          key: deferredAgentKey,
          hiddenCount: candidateCount,
        }
    : mountState
  const hiddenCount = deferredAgentKey ? resolvedMountState.hiddenCount : 0

  if (
    deferredAgentKey &&
    (mountState.key !== resolvedMountState.key || mountState.hiddenCount !== resolvedMountState.hiddenCount)
  ) {
    setMountState(resolvedMountState)
  }

  React.useEffect(() => {
    if (!deferredAgentKey || hiddenCount <= 0) return undefined
    return scheduleDeferredAgentContentBatch(() => {
      setMountState((current) => {
        if (current.key !== deferredAgentKey) return current
        const currentHiddenCount = Math.min(candidateCount, current.hiddenCount)
        const nextHiddenCount = Math.max(0, currentHiddenCount - batchSize)
        return nextHiddenCount === currentHiddenCount
          ? current
          : { key: current.key, hiddenCount: nextHiddenCount }
      })
    }, batchDelayMs)
  }, [
    batchDelayMs,
    batchSize,
    candidateCount,
    deferredAgentKey,
    hiddenCount,
  ])

  return hiddenCount
}

function resolveRenderWindowTurnCount(renderWindow: ChatScrollableTranscriptProps['renderWindow']): number | null {
  const maxTurnGroups = Math.floor(Number(renderWindow?.maxTurnGroups))
  if (!Number.isFinite(maxTurnGroups) || maxTurnGroups < MIN_RENDER_WINDOW_TURN_GROUPS) {
    return null
  }
  return maxTurnGroups
}

// ----------------------------------------------------------------------------
// AgentRunContent — wraps an agent run and shows the hover Copy button.
// ----------------------------------------------------------------------------

const AgentRunCopyButton: React.FC<{
  itemKey: string
  responseText: string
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
  responseText: string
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

function getAgentItemStartedAtMs(item: AgentEventItem): number | undefined {
  if (
    (item.kind === 'thinking' || item.kind === 'interleaved-explore' || item.kind === 'tool' || item.kind === 'assistant') &&
    typeof item.startedAtMs === 'number'
  ) {
    return item.startedAtMs
  }
  return undefined
}

function getAgentItemCompletedAtMs(item: AgentEventItem): number | undefined {
  if (
    (item.kind === 'thinking' || item.kind === 'interleaved-explore' || item.kind === 'tool') &&
    typeof item.completedAtMs === 'number'
  ) {
    return item.completedAtMs
  }
  return undefined
}

function getWorkTiming(items: AgentEventItem[], isActive: boolean, finalAnswerStartedAtMs?: number): {
  startedAtMs?: number
  completedAtMs?: number
} {
  let startedAtMs: number | undefined
  let completedAtMs: number | undefined

  const visitItem = (item: AgentEventItem): void => {
    if (item.kind === 'tool' && isTurnWorktreeDiffTool(item)) return
    const itemStartedAtMs = getAgentItemStartedAtMs(item)
    const itemCompletedAtMs = getAgentItemCompletedAtMs(item)
    if (itemStartedAtMs !== undefined) {
      startedAtMs = startedAtMs === undefined ? itemStartedAtMs : Math.min(startedAtMs, itemStartedAtMs)
    }
    if (itemCompletedAtMs !== undefined) {
      completedAtMs = completedAtMs === undefined ? itemCompletedAtMs : Math.max(completedAtMs, itemCompletedAtMs)
    }
    // Assistant text closes a group's interval before its background tools
    // necessarily finish. Include their own timestamps when work settles.
    if (item.kind === 'thinking') {
      item.children?.forEach(visitItem)
    } else if (item.kind === 'explore' || item.kind === 'interleaved-explore') {
      for (const child of item.items) {
        if (child.kind === 'tool') visitItem(child)
      }
    }
  }
  items.forEach(visitItem)

  if (isActive && startedAtMs !== undefined) {
    completedAtMs = undefined
  } else if (finalAnswerStartedAtMs !== undefined) {
    // A tool can outlive the answer; otherwise the answer's start closes the
    // work interval, independently of provider hooks and turn finalization.
    completedAtMs = Math.max(completedAtMs ?? finalAnswerStartedAtMs, finalAnswerStartedAtMs)
  }

  return { startedAtMs, completedAtMs }
}

const TURN_WORKTREE_DIFF_TOOL_NAME = 'turnworktreediff'

function isTurnWorktreeDiffTool(item: ToolItem): boolean {
  return item.toolName?.trim().toLowerCase() === TURN_WORKTREE_DIFF_TOOL_NAME
}

/**
 * TurnWorktreeDiff is turn-finalization metadata used to build the file summary.
 * It arrives after the model's final assistant message, so rendering it as later
 * work would demote that message into the collapsed "Worked" disclosure.
 */
function isTurnWorktreeDiffSnapshotSurface(item: AgentEventItem): boolean {
  if (item.kind === 'tool') return isTurnWorktreeDiffTool(item)

  if (item.kind === 'explore') {
    return item.items.length > 0 && item.items.every(isTurnWorktreeDiffTool)
  }

  if (item.kind === 'interleaved-explore') {
    let hasSnapshotTool = false
    for (const child of item.items) {
      if (child.kind === 'thinking-segment') {
        if (child.text.trim()) return false
        continue
      }
      if (!isTurnWorktreeDiffTool(child)) return false
      hasSnapshotTool = true
    }
    return hasSnapshotTool
  }

  return false
}

function hasRenderableAgentItemSurface(item: AgentEventItem): boolean {
  if (isTurnWorktreeDiffSnapshotSurface(item)) return false

  switch (item.kind) {
    case 'assistant':
      return Boolean(item.asyncQuestions?.length) || item.text.trim().length > 0
    case 'thinking':
      return item.text.trim().length > 0 || Boolean(item.children?.some(hasRenderableAgentItemSurface))
    case 'interleaved-explore':
      return item.items.some((interleavedItem) => {
        if (interleavedItem.kind === 'thinking-segment') {
          return interleavedItem.text.trim().length > 0
        }
        return hasRenderableAgentItemSurface(interleavedItem)
      })
    case 'explore':
      return item.items.some(hasRenderableAgentItemSurface)
    case 'system':
      return item.message.trim().length > 0
    case 'error':
      return item.message.trim().length > 0
    case 'log':
      return item.text.trim().length > 0
    case 'tool':
      return true
  }
}

/**
 * Compaction tool rows (Pi's PiCompaction, Claude Code's Compaction) are
 * context markers, not work: like the ContextCompactionDivider they stay
 * visible in the transcript instead of collapsing into "Worked for Xs".
 */
function isCompactionToolItem(item: AgentEventItem): boolean {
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

function prepareTurnGroup<TUser extends ChatTranscriptUserEntry>(
  group: TurnGroup<TUser>,
  width: number,
  includeAgentRunActions: boolean,
): TurnGroup<TUser> {
  const agent = group.agentItem
  if (!agent || !agent.entry.items.some(item => item.kind === 'system')) return group
  // Classify legacy steering replies before compiling pending geometry.
  const entry = resolveChatTurnSteeringPresentation(agent.entry, group.intraTurnUserEntries)
  let items: AgentEventItem[] | undefined
  entry.items.forEach((item, index) => {
    if (item.kind !== 'system' || item.details?.projectionPending !== true) return
    const source = item.details.projectionPendingRenderSource as ChatTurnRenderSource | undefined
    if (!source) return
    const plan = getCachedChatTurnLayoutPlanFromSource(source, Math.max(320, width || 760), {
      includeAgentRunActions,
    })
    items ??= entry.items.slice()
    items[index] = { ...item, details: { ...item.details, projectionPendingLayoutPlan: plan } }
  })
  if (!items && entry === agent.entry) return group
  return { ...group, agentItem: { kind: 'agent', entry: items ? { ...entry, items } : entry } }
}

function mergeAgentRunIntoTurn(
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

function hasRenderableWorkSurface(item: AgentEventItem): boolean {
  // Transition notices stay in the collapsible work region alongside tool calls.
  if (isSteeringTranscriptStatusItem(item) || isReconnectTranscriptStatusItem(item)) return true
  return (
    hasRenderableAgentItemSurface(item) &&
    !isTranscriptStatusItem(item) &&
    !isContextCompactionItem(item) &&
    !isCompactionToolItem(item) &&
    !isPlanDocumentItem(item) &&
    item.kind !== 'assistant'
  )
}

function hasLaterRenderableWorkItem(
  items: AgentEventItem[],
  originalIdx: number,
  orderedIdx: number,
  orderedAgentItems: AgentEventItem[],
): boolean {
  for (let idx = orderedIdx + 1; idx < orderedAgentItems.length; idx += 1) {
    if (hasRenderableWorkSurface(orderedAgentItems[idx])) return true
  }

  for (let idx = originalIdx + 1; idx < items.length; idx += 1) {
    const laterItems = expandInterleavedWorkInArrivalOrder(items[idx])
    if (laterItems.some(hasRenderableWorkSurface)) return true
  }

  return false
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function extractToolPayload(item: ToolItem): {
  args: Record<string, unknown>
  success: Record<string, unknown>
  projectPath?: string
  streamingOutput?: string
} {
  const payload = isPlainObject(item.payload) ? item.payload : {}
  const result = isPlainObject(payload.result) ? payload.result : {}
  const mergedSuccess = mergeToolResultDetails(result.success)
  return {
    args: isPlainObject(payload.args) ? payload.args : {},
    success: isPlainObject(mergedSuccess) ? mergedSuccess : {},
    projectPath: typeof payload.projectPath === 'string' && payload.projectPath.trim()
      ? payload.projectPath.trim()
      : isPlainObject(mergedSuccess) && typeof mergedSuccess.projectPath === 'string' && mergedSuccess.projectPath.trim()
        ? mergedSuccess.projectPath.trim()
        : undefined,
    streamingOutput: typeof payload.streamingOutput === 'string' ? payload.streamingOutput : undefined,
  }
}

function isFileChangeTool(item: ToolItem): boolean {
  const payload = isPlainObject(item.payload) ? item.payload : {}
  const result = isPlainObject(payload.result) ? payload.result : {}
  // Canonical failed tool completions are projected as completed ToolItems
  // with result.error. Their write arguments are attempted paths, not diffs.
  if (result.error !== undefined && result.error !== null) return false

  const toolName = item.toolName?.toLowerCase() ?? ''
  return (
    item.tool?.kind === 'edit' ||
    item.tool?.kind === 'write' ||
    /(?:^|_)(write|create|edit|patch|applypatch|filechange)(?:$|_)/.test(toolName) ||
    toolName === 'str_replace' ||
    toolName === 'str_replace_editor' ||
    toolName === 'apply_diff'
  )
}

function countPatchLines(patch: string | undefined, prefix: '+' | '-'): number {
  if (!patch) return 0
  let count = 0
  for (const line of patch.split('\n')) {
    if (!line || line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue
    if (line.startsWith(prefix)) count += 1
  }
  return count
}

function getFileChangePath(args: Record<string, unknown>, success: Record<string, unknown>, index: number): string {
  const value =
    success.path ??
    args.path ??
    args.file_path ??
    args.filePath ??
    args.target_file ??
    args.targetFile
  return typeof value === 'string' && value.trim() ? value : `file-${index + 1}`
}

function contentLines(content: string): string[] {
  return (content.endsWith('\n') ? content.slice(0, -1) : content).split('\n')
}

function getFileChangeDiff(
  success: Record<string, unknown>,
  args: Record<string, unknown>,
  streamingOutput?: string,
): string | undefined {
  const explicitDiff =
    toolContentToString(success.patch) ||
    toolContentToString(success.diffString) ||
    toolContentToString(success.diff)
  if (explicitDiff) return explicitDiff

  const beforeContent = toolContentToString(success.beforeFullFileContent)
  const afterContent =
    toolContentToString(success.afterFullFileContent) ||
    fileContentFromToolContent(success.content) ||
    (success.newFile === true ? toolContentToString(args.content) : '')

  if (beforeContent && !afterContent) return contentLines(beforeContent).map((line) => `-${line}`).join('\n')
  if (!beforeContent && afterContent) return contentLines(afterContent).map((line) => `+${line}`).join('\n')
  return streamingOutput
}

function getFileChangeDisplayDiff(success: Record<string, unknown>): string | undefined {
  return toolContentToString(success.diff) ||
    toolContentToString(success.diffString) ||
    undefined
}

function getFileChangeLines(
  success: Record<string, unknown>,
  diff: string | undefined,
): { additions: number; deletions: number } {
  return {
    additions: typeof success.linesAdded === 'number'
      ? success.linesAdded
      : typeof success.additions === 'number'
        ? success.additions
        : countPatchLines(diff, '+'),
    deletions: typeof success.linesRemoved === 'number'
      ? success.linesRemoved
      : typeof success.deletions === 'number'
        ? success.deletions
        : countPatchLines(diff, '-'),
  }
}

function collectFileChangeTools(items: AgentEventItem[]): ToolItem[] {
  const tools: ToolItem[] = []

  const visit = (item: AgentEventItem | ToolItem): void => {
    if (item.kind === 'tool') {
      if (isFileChangeTool(item)) tools.push(item)
      return
    }

    if (item.kind === 'thinking') {
      for (const child of item.children ?? []) visit(child)
      return
    }

    if (item.kind === 'explore') {
      for (const child of item.items) visit(child)
      return
    }

    if (item.kind === 'interleaved-explore') {
      for (const child of item.items) {
        if (child.kind === 'tool') visit(child)
      }
    }
  }

  for (const item of items) visit(item)
  return tools
}

function normalizeChatFileChangePath(path: string, projectPath?: string): string | null {
  let normalized = path.trim().replace(/\\/g, '/')
  const isAbsolutePath = normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)
  const normalizedProjectPath = projectPath?.trim().replace(/\\/g, '/').replace(/\/+$/, '') ?? ''
  if (normalizedProjectPath) {
    const comparablePath = normalized.replace(/^\/+/, '')
    const comparableProjectPath = normalizedProjectPath.replace(/^\/+/, '')
    if (comparablePath === comparableProjectPath || comparablePath.startsWith(`${comparableProjectPath}/`)) {
      normalized = comparablePath.slice(comparableProjectPath.length).replace(/^\/+/, '')
    } else if (isAbsolutePath) {
      return null
    }
  }
  return normalized || null
}

export function collectChatFileChanges(items: AgentEventItem[]): ChatFileChangeSummaryFile[] {
  const byPath = new Map<string, { file: ChatFileChangeSummaryFile; authoritative: boolean }>()

  const addFile = (file: ChatFileChangeSummaryFile, authoritative: boolean) => {
    const normalizedPath = normalizeChatFileChangePath(file.path, file.projectPath)
    if (!normalizedPath) return
    const normalizedFile = {
      ...file,
      path: normalizedPath,
    }
    const identity = `${normalizedFile.projectPath ?? ''}\0${normalizedFile.path}`
    const current = byPath.get(identity)
    if (!current || authoritative) {
      byPath.set(identity, { file: normalizedFile, authoritative })
      return
    }
    if (current.authoritative) return

    byPath.set(identity, {
      authoritative: false,
      file: {
        path: current.file.path,
        ...(current.file.projectPath ? { projectPath: current.file.projectPath } : {}),
        additions: current.file.additions + normalizedFile.additions,
        deletions: current.file.deletions + normalizedFile.deletions,
        displayDiffContent: [current.file.displayDiffContent, normalizedFile.displayDiffContent].filter(Boolean).join('\n'),
        diffContent: [current.file.diffContent, normalizedFile.diffContent].filter(Boolean).join('\n'),
        firstChangedLine: current.file.firstChangedLine ?? normalizedFile.firstChangedLine,
      },
    })
  }

  const fileChangeTools = collectFileChangeTools(items).map(withTurnFilePatchSnapshot)
  const turnSnapshotTools = fileChangeTools.filter((tool) => {
    const { success } = extractToolPayload(tool)
    return success.snapshotScope === 'turn'
  })
  const summaryTools = turnSnapshotTools.length > 0
    ? [turnSnapshotTools[turnSnapshotTools.length - 1]]
    : fileChangeTools

  summaryTools.forEach((tool, toolIndex) => {
    const { args, success, projectPath, streamingOutput } = extractToolPayload(tool)
    const authoritative = isTurnWorktreeDiffTool(tool) || success.snapshotScope === 'turn'
    const files = Array.isArray(success.files)
      ? success.files.filter(isPlainObject)
      : []

    if (files.length > 0) {
      files.forEach((fileSuccess, fileIndex) => {
        const path = getFileChangePath(args, fileSuccess, fileIndex)
        const diffContent = getFileChangeDiff(fileSuccess, args, streamingOutput)
        const displayDiffContent = getFileChangeDisplayDiff(fileSuccess)
        const { additions, deletions } = getFileChangeLines(fileSuccess, diffContent)
        const firstChangedLine = typeof fileSuccess.firstChangedLine === 'number' ? fileSuccess.firstChangedLine : undefined
        addFile({
          path,
          ...(projectPath ? { projectPath } : {}),
          additions,
          deletions,
          displayDiffContent,
          diffContent,
          firstChangedLine,
        }, authoritative)
      })
      return
    }

    if (Array.isArray(success.files)) return

    const path = getFileChangePath(args, success, toolIndex)
    const diffContent = getFileChangeDiff(success, args, streamingOutput)
    const displayDiffContent = getFileChangeDisplayDiff(success)
    const { additions, deletions } = getFileChangeLines(success, diffContent)
    const firstChangedLine = typeof success.firstChangedLine === 'number' ? success.firstChangedLine : undefined
    addFile({
      path,
      ...(projectPath ? { projectPath } : {}),
      additions,
      deletions,
      displayDiffContent,
      diffContent,
      firstChangedLine,
    }, authoritative)
  })

  return Array.from(byPath.values(), ({ file }) => file).filter((file) => file.path.trim().length > 0)
}

function pluralFiles(count: number): string {
  return `${count} ${count === 1 ? 'file' : 'files'}`
}

const FILE_CHANGE_SUMMARY_EXPAND_TRANSITION = { duration: 0.15, ease: 'easeOut' } as const

const FileDeltaText: React.FC<{ additions?: number; deletions?: number }> = ({ additions = 0, deletions = 0 }) => (
  <RollingDiffStats linesAdded={additions} linesRemoved={deletions} className="font-normal" />
)

const FileChangesSummaryCard: React.FC<{
  run: AgentRunEntry
  files: ChatFileChangeSummaryFile[]
  onUndoFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  onReviewFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  actionsDisabled?: boolean
}> = ({ run, files, onReviewFileChanges, actionsDisabled = false }) => {
  const [isFileListExpanded, setIsFileListExpanded] = React.useState(false)
  const overflowListId = React.useId()
  const additions = React.useMemo(() => files.reduce((total, file) => total + file.additions, 0), [files])
  const deletions = React.useMemo(() => files.reduce((total, file) => total + file.deletions, 0), [files])
  const reviewDisabled = actionsDisabled || !onReviewFileChanges
  const reviewDisabledReason = actionsDisabled
    ? 'actions-disabled'
    : !onReviewFileChanges
      ? 'missing-review-handler'
      : null
  const actionContext = React.useMemo<ChatFileChangeSummaryActionContext>(
    () => ({ run, turnId: run.turnId, files, additions, deletions }),
    [additions, deletions, files, run],
  )

  React.useEffect(() => {
    logChatReviewDiffTranscript('review-button-state', {
      runId: run.runId,
      turnId: run.turnId ?? null,
      ...fileChangeSummaryDebugDetails(files),
      hasReviewHandler: Boolean(onReviewFileChanges),
      actionsDisabled,
      disabled: reviewDisabled,
      disabledReason: reviewDisabledReason,
      buttonCount: files.length + 2,
    })
  }, [
    actionsDisabled,
    files,
    onReviewFileChanges,
    reviewDisabled,
    reviewDisabledReason,
    run.runId,
    run.turnId,
  ])

  const handleReview = React.useCallback(() => {
    logChatReviewDiffTranscript('review-button-click', {
      source: 'summary',
      runId: run.runId,
      turnId: run.turnId ?? null,
      ...fileChangeSummaryDebugDetails(files),
      disabled: reviewDisabled,
      disabledReason: reviewDisabledReason,
    })
    void onReviewFileChanges?.(actionContext)
  }, [actionContext, files, onReviewFileChanges, reviewDisabled, reviewDisabledReason, run.runId, run.turnId])

  const handleReviewFile = React.useCallback((file: ChatFileChangeSummaryFile) => {
    logChatReviewDiffTranscript('review-button-click', {
      source: 'file-row',
      runId: run.runId,
      turnId: run.turnId ?? null,
      selectedFilePath: file.path,
      selectedFileAdditions: file.additions,
      selectedFileDeletions: file.deletions,
      ...fileChangeSummaryDebugDetails(files),
      disabled: reviewDisabled,
      disabledReason: reviewDisabledReason,
    })
    void onReviewFileChanges?.({
      ...actionContext,
      selectedFile: file,
      selectedFilePath: file.path,
    })
  }, [actionContext, files, onReviewFileChanges, reviewDisabled, reviewDisabledReason, run.runId, run.turnId])

  if (files.length === 0) return null

  const totalLabel = `Edited ${pluralFiles(files.length)}`
  const visibleFiles = files.slice(0, CHAT_FILE_SUMMARY_VISIBLE_LIMIT)
  const overflowFiles = files.slice(CHAT_FILE_SUMMARY_VISIBLE_LIMIT)
  const hiddenFileCount = overflowFiles.length
  const hasOverflowFiles = hiddenFileCount > 0

  const renderFileRow = (file: ChatFileChangeSummaryFile, showDivider: boolean) => (
    <div
      key={`${file.projectPath ?? ''}\0${file.path}`}
      className={clsx(showDivider && 'border-b border-neutral-200 dark:border-neutral-800')}
    >
      <button
        type="button"
        data-streaming-style-part="files-changed-row"
        className="flex min-h-9 w-full min-w-0 items-center justify-between gap-3 border-none bg-transparent px-3 text-left text-sm leading-5 text-neutral-900 transition-colors hover:bg-neutral-50 disabled:cursor-default disabled:hover:bg-transparent dark:text-neutral-100 dark:hover:bg-white/5"
        disabled={reviewDisabled}
        onClick={() => handleReviewFile(file)}
        aria-label={`Review changes in ${file.path}`}
      >
        <span data-streaming-style-part="files-changed-file" className="min-w-0 truncate">
          {file.path}
        </span>
        <FileDeltaText additions={file.additions} deletions={file.deletions} />
      </button>
    </div>
  )

  const moreFilesLabel = `Show ${hiddenFileCount} more ${hiddenFileCount === 1 ? 'file' : 'files'}`
  const toggleLabel = isFileListExpanded ? 'Collapse files' : moreFilesLabel

  return (
    <div
      data-streaming-style-part="files-changed-summary"
      className="overflow-hidden rounded-lg border border-neutral-200 bg-white text-sm leading-5 text-neutral-900 dark:border-neutral-800 dark:bg-neutral-950 dark:text-neutral-100"
    >
      <div
        data-streaming-style-part="files-changed-summary-header"
        className="group/files-changed-header flex min-h-14 cursor-default select-none items-center justify-between gap-3 border-b border-neutral-200 px-3 py-2 transition-colors hover:bg-neutral-50 dark:border-neutral-800 dark:hover:bg-white/5"
      >
        <button
          type="button"
          data-streaming-style-part="files-changed-summary-trigger"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 border-none bg-transparent p-0 text-left text-current disabled:cursor-default"
          disabled={reviewDisabled}
          onClick={handleReview}
          aria-label="Review file changes"
        >
          <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-neutral-50 text-neutral-600 dark:bg-neutral-900 dark:text-neutral-300">
            <FileDiff className="size-5" strokeWidth={1.8} />
          </div>
          <div className="min-w-0">
            <div data-streaming-style-part="files-changed-summary-total" className="truncate text-sm font-medium leading-5 text-neutral-900 dark:text-neutral-50">
              {totalLabel}
            </div>
            <div className="text-sm leading-5">
              {onReviewFileChanges ? (
                <>
                  <span className="group-hover/files-changed-header:hidden">
                    <FileDeltaText additions={additions} deletions={deletions} />
                  </span>
                  <span className="hidden items-center gap-1 text-neutral-500 group-hover/files-changed-header:inline-flex dark:text-neutral-400">
                    <span>Review changes</span>
                    <ArrowUpRight className="size-3.5" strokeWidth={1.8} />
                  </span>
                </>
              ) : (
                <FileDeltaText additions={additions} deletions={deletions} />
              )}
            </div>
          </div>
        </button>
        <div className="flex shrink-0 items-center gap-4 text-neutral-900 dark:text-neutral-100">
          <button
            type="button"
            data-streaming-style-part="files-changed-review"
            className="inline-flex min-h-7 items-center rounded-lg border border-neutral-200 bg-white px-2.5 text-sm leading-5 text-current shadow-[0_1px_1px_rgba(0,0,0,0.03)] transition-colors hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-35 dark:border-neutral-800 dark:bg-neutral-950 dark:hover:bg-neutral-900"
            disabled={reviewDisabled}
            onClick={handleReview}
            aria-label="Review file changes"
          >
            <span>Review</span>
          </button>
        </div>
      </div>

      <div>
        {visibleFiles.map((file, index) => (
          renderFileRow(file, hasOverflowFiles || index < visibleFiles.length - 1)
        ))}
        {isFileListExpanded && hasOverflowFiles ? (
          <motion.div
            id={overflowListId}
            data-streaming-style-part="files-changed-overflow"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            transition={FILE_CHANGE_SUMMARY_EXPAND_TRANSITION}
            style={{ overflow: 'hidden' }}
          >
            {overflowFiles.map((file) => renderFileRow(file, true))}
          </motion.div>
        ) : null}
        {hasOverflowFiles ? (
          <div>
            <button
              type="button"
              data-streaming-style-part="files-changed-more-toggle"
              aria-expanded={isFileListExpanded}
              aria-controls={isFileListExpanded ? overflowListId : undefined}
              className="flex min-h-9 w-full min-w-0 items-center gap-2 border-none bg-transparent px-3 text-left text-sm leading-5 text-neutral-600 transition-colors hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-neutral-300 dark:text-neutral-300 dark:hover:bg-white/5 dark:focus-visible:ring-neutral-700"
              onClick={() => setIsFileListExpanded((previous) => !previous)}
            >
              <span className="min-w-0 truncate">
                {toggleLabel}
              </span>
              <ChevronDown
                className={clsx(
                  'size-4 shrink-0 opacity-70 transition-transform duration-150',
                  isFileListExpanded && 'rotate-180',
                )}
                strokeWidth={1.8}
                aria-hidden="true"
              />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

type WorkDisclosureSegment =
  | { kind: 'work'; key: string; node: React.ReactNode }
  | { kind: 'pinned'; key: string; node: React.ReactNode; className?: string; isCompaction?: boolean }

const WorkedActivityDisclosure: React.FC<{
  workItems: AgentEventItem[]
  durationMsOverride?: number
  finalAnswerStartedAtMs?: number
  isActive: boolean
  defaultOpen: boolean
  hasError: boolean
  hasFollowingContent: boolean
  bodyClassName?: string
  segments: WorkDisclosureSegment[]
}> = ({
  workItems,
  durationMsOverride,
  finalAnswerStartedAtMs,
  isActive,
  defaultOpen,
  hasError,
  hasFollowingContent,
  bodyClassName,
  segments,
}) => {
  const [open, setOpen] = React.useState(defaultOpen)
  const playback = React.useContext(TranscriptPlaybackContext)
  const [settledClosed, setSettledClosed] = React.useState(false)
  const [presenceGeneration, setPresenceGeneration] = React.useState(0)
  const reducedMotion = useReducedMotion()
  const openRef = React.useRef(defaultOpen)
  const settledClosedRef = React.useRef(false)
  const collapsePendingRef = React.useRef(false)
  const collapseFrameIdsRef = React.useRef<number[]>([])
  const [activeNowMs, setActiveNowMs] = React.useState<number | undefined>(() => (isActive ? Date.now() : undefined))
  const virtualRowGeometry = React.useContext(ChatVirtualRowGeometryContext)
  const beginDisclosureTransitionRef = React.useRef(virtualRowGeometry?.beginDisclosureTransition)
  beginDisclosureTransitionRef.current = virtualRowGeometry?.beginDisclosureTransition
  const cancelPendingCollapseFrames = React.useCallback(() => {
    for (const frameId of collapseFrameIdsRef.current) cancelAnimationFrame(frameId)
    collapseFrameIdsRef.current = []
  }, [])
  const clearSettledClosed = React.useCallback(() => {
    if (!settledClosedRef.current) return
    settledClosedRef.current = false
    setSettledClosed(false)
  }, [])
  const setOpenForTransition = React.useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      collapsePendingRef.current = false
      clearSettledClosed()
    } else if (openRef.current) {
      collapsePendingRef.current = true
    }
    if (openRef.current === nextOpen) return
    openRef.current = nextOpen
    beginDisclosureTransitionRef.current?.()
    setOpen(nextOpen)
  }, [clearSettledClosed])
  // A hidden document runs no animation frames, so an armed or in-flight
  // collapse would otherwise resume on the first frame after tab return.
  // Remount AnimatePresence under a new generation for this closed state
  // instead of merely asking Framer for a zero-duration exit: discarding
  // the old presence makes the exiting body unmount in the same hidden
  // render, while the fresh empty presence stays mounted so the next
  // visible reopen is a post-mount insertion and keeps its enter animation.
  const settleClosedNow = React.useCallback(() => {
    cancelPendingCollapseFrames()
    const wasCollapsePending = collapsePendingRef.current
    collapsePendingRef.current = false
    if (openRef.current) {
      openRef.current = false
      beginDisclosureTransitionRef.current?.()
      setOpen(false)
    } else if (wasCollapsePending) {
      beginDisclosureTransitionRef.current?.()
    }
    setPresenceGeneration((generation) => generation + 1)
    if (!settledClosedRef.current) {
      settledClosedRef.current = true
      setSettledClosed(true)
    }
  }, [cancelPendingCollapseFrames])

  // Active work stays expanded. A final answer can settle this disclosure
  // before the provider finishes its hooks and ends the actual turn.
  const wasActiveRef = React.useRef(isActive)
  React.useEffect(() => {
    const wasActive = wasActiveRef.current
    wasActiveRef.current = isActive

    if (isActive || hasError) {
      cancelPendingCollapseFrames()
      setOpenForTransition(true)
      return
    }

    if (wasActive) {
      if (isDocumentHidden()) {
        collapsePendingRef.current = true
        settleClosedNow()
        return
      }

      // active -> done. The parent has, in this same render, reorganized the run
      // (the final answer is split out into its own block below this one). If we
      // collapse now, the reorg and the height animation land in the same frame
      // and framer never gets a painted expanded frame to animate *from*, so it
      // just snaps shut. Hold the work detail open for one painted frame so the
      // reorganized-but-still-expanded layout settles, then animate the drawer
      // closed on the next frame.
      setOpenForTransition(true)
      collapsePendingRef.current = true
      cancelPendingCollapseFrames()
      const forgetCollapseFrame = (frameId: number) => {
        collapseFrameIdsRef.current = collapseFrameIdsRef.current.filter(
          (candidate) => candidate !== frameId,
        )
      }
      const firstRaf = requestAnimationFrame(() => {
        forgetCollapseFrame(firstRaf)
        const secondRaf = requestAnimationFrame(() => {
          forgetCollapseFrame(secondRaf)
          setOpenForTransition(false)
        })
        collapseFrameIdsRef.current.push(secondRaf)
      })
      collapseFrameIdsRef.current.push(firstRaf)
      return cancelPendingCollapseFrames
    }

    setOpenForTransition(false)
    return undefined
  }, [cancelPendingCollapseFrames, hasError, isActive, setOpenForTransition, settleClosedNow])

  React.useEffect(() => {
    if (isActive || hasError || typeof document === 'undefined') return undefined
    const handleVisibilityChange = () => {
      if (!isDocumentHidden()) return
      if (collapsePendingRef.current || !openRef.current) settleClosedNow()
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [hasError, isActive, settleClosedNow])

  React.useEffect(() => {
    if (!isActive || playback) return
    setActiveNowMs(Date.now())
    const timer = window.setInterval(() => setActiveNowMs(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isActive, playback])

  const { startedAtMs, completedAtMs } = React.useMemo(
    () => getWorkTiming(workItems, isActive, finalAnswerStartedAtMs),
    [finalAnswerStartedAtMs, isActive, workItems],
  )
  const resolvedCompletedAtMs = completedAtMs ?? activeNowMs
  const measuredDurationMs =
    startedAtMs !== undefined && resolvedCompletedAtMs !== undefined
      ? Math.max(0, resolvedCompletedAtMs - startedAtMs)
      : undefined
  const durationMs = playback?.elapsedMs ?? durationMsOverride ?? measuredDurationMs
  const isWorking = isActive && !completedAtMs
  const labelPrefix = isWorking ? 'Working' : hasError ? 'Failed' : 'Worked'
  let label = labelPrefix
  const displayDurationMs = isWorking ? Math.max(durationMs ?? 0, 1000) : durationMs
  if (displayDurationMs !== undefined && displayDurationMs >= 1000) {
    // Active turns still show a duration immediately, but use the same rounded
    // value completed turns will show so the label never steps backward.
    label = `${labelPrefix} for ${formatDurationShort(displayDurationMs)}`
  }

  // Active turns render a static, non-collapsible status header (no chevron).
  // Completed turns expose a re-expandable disclosure toggle instead.
  const isInteractive = !isActive
  const bodyVisible = isActive || open
  const lastVisibleSegment = [...segments].reverse()
    .find(segment => bodyVisible || segment.kind === 'pinned')
  // Pinned compaction already supplies the boundary while later work is hidden.
  const endsWithCompaction = lastVisibleSegment?.kind === 'pinned' && lastVisibleSegment.isCompaction
  const showFooter = !isActive && hasFollowingContent && !endsWithCompaction

  return (
    <div
      data-streaming-style-part="worked-disclosure"
      className={clsx('pb-1', showFooter && 'border-b border-neutral-200/80 dark:border-neutral-800/80')}
    >
      {isInteractive ? (
        <button
          type="button"
          data-streaming-style-part="worked-disclosure-button"
          aria-expanded={open}
          className="group/work inline-flex max-w-full cursor-pointer cursor-interaction items-center gap-1 text-left text-[15px] leading-6 text-neutral-500 transition-colors hover:text-neutral-800 focus-visible:outline-none dark:text-neutral-500 dark:hover:text-neutral-100"
          onClick={(event) => {
            const nextOpen = !open
            cancelPendingCollapseFrames()
            collapsePendingRef.current = !nextOpen && openRef.current
            if (nextOpen) clearSettledClosed()
            virtualRowGeometry?.syncDisclosureState(event.currentTarget.parentElement ?? event.currentTarget, nextOpen)
            openRef.current = nextOpen
            setOpen(nextOpen)
          }}
        >
          <span data-streaming-style-part="worked-disclosure-title" className="min-w-0 truncate font-normal">
            {label}
          </span>
          <ChevronRight
            className={clsx(
              'size-4 shrink-0 text-current opacity-70',
              settledClosed ? 'transition-none' : 'transition-transform duration-200',
              open && 'rotate-90',
            )}
            strokeWidth={1.8}
          />
        </button>
      ) : (
        <div
          data-streaming-style-part="worked-disclosure-status"
          className="inline-flex max-w-full items-center gap-1 text-[15px] leading-6 text-neutral-500 dark:text-neutral-500"
        >
          <span data-streaming-style-part="worked-disclosure-title" className="min-w-0 truncate font-normal">
            {label}
          </span>
        </div>
      )}

      {/* One header, multiple body segments. Work segments collapse as a drawer
          (shared toggle); pinned reply bubbles stay visible in arrival order. */}
      {segments.map((segment) =>
        segment.kind === 'pinned' ? (
          <div
            key={segment.key}
            data-streaming-style-part="worked-disclosure-pinned"
            className={segment.className}
          >
            {segment.node}
          </div>
        ) : playback ? (
          <div key={segment.key} data-streaming-style-part="worked-disclosure-body"
            style={{ display: 'grid', gridTemplateRows: `${playback.disclosureOpenFraction}fr`,
              opacity: playback.disclosureOpenFraction }}>
            <div style={{ minHeight: 0, overflow: 'hidden' }}>
              <div className={clsx('mt-2', bodyClassName)}>
                <div className="space-y-1">{segment.node}</div>
              </div>
            </div>
          </div>
        ) : (
          <AnimatePresence
            key={`${segment.key}:${presenceGeneration}`}
            initial={false}
            onExitComplete={() => { collapsePendingRef.current = false }}
          >
            {bodyVisible && (
              <motion.div
                key="body"
                data-streaming-style-part="worked-disclosure-body"
                initial={{ height: reducedMotion ? 'auto' : 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{
                  height: reducedMotion ? 'auto' : 0,
                  opacity: 0,
                  transition: { duration: reducedMotion ? 0 : 0.15, ease: [0.33, 1, 0.68, 1] },
                }}
                transition={{ duration: reducedMotion ? 0 : 0.22, ease: [0.33, 1, 0.68, 1] }}
                style={{ overflow: 'hidden' }}
              >
                <div className={clsx('mt-2', bodyClassName)}>
                  <div className="space-y-1">{segment.node}</div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        ),
      )}
    </div>
  )
}

function ProjectionPendingSkeletonBlock({
  minHeight,
  compact = false,
}: {
  minHeight: number
  compact?: boolean
}) {
  return (
    <div
      data-chat-projection-pending-block="true"
      aria-hidden="true"
      className="relative animate-pulse overflow-hidden"
      style={{ height: minHeight, minHeight }}
    >
      <ProjectionTextSkeleton minHeight={minHeight} compact={compact} />
    </div>
  )
}

function projectionPendingManifest(item: AgentRunEntry): ChatTurnRenderManifest | null {
  const pending = item.items.find((candidate) => (
    candidate.kind === 'system' && candidate.details?.projectionPending === true
  ))
  const manifest = pending?.kind === 'system'
    ? pending.details?.projectionPendingRenderManifest as ChatTurnRenderManifest | undefined
    : undefined
  return manifest?.version === 2 && Array.isArray(manifest.orderedBlocks) ? manifest : null
}

function projectionPendingLayoutPlan(item: AgentRunEntry): ChatTurnLayoutPlan | null {
  const pending = item.items.find((candidate) => (
    candidate.kind === 'system' && candidate.details?.projectionPending === true
  ))
  const layoutPlan = pending?.kind === 'system'
    ? pending.details?.projectionPendingLayoutPlan as ChatTurnLayoutPlan | undefined
    : undefined
  return layoutPlan?.version === CHAT_TURN_LAYOUT_PLAN_VERSION ? layoutPlan : null
}

// ----------------------------------------------------------------------------
// AgentMessageContent — render an agent run with planning transition.
// ----------------------------------------------------------------------------

interface AgentItemContentShellProps {
  agentItem: AgentEventItem
  isLast: boolean
  allowOffscreenCulling: boolean
  visualStyle: 'default' | 'inline-start'
  dimmedClasses: string
  dimmedStyle?: React.CSSProperties
  renderAgentItem: (item: AgentEventItem, isLast: boolean) => React.ReactNode
}

type AgentContentPlaceholderKind = 'deferred' | 'suspended'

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

  // Measure the rendered height while mounted so we can reserve it on cull.
  React.useLayoutEffect(() => {
    if (!isMounted) return undefined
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
  }, [isMounted])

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

function AgentContentPlaceholder({
  kind,
  visualStyle,
  minHeight,
}: {
  kind: AgentContentPlaceholderKind
  visualStyle: 'default' | 'inline-start'
  minHeight: string
}) {
  return (
    <div
      data-chat-deferred-agent-content={kind === 'deferred' ? 'true' : undefined}
      data-chat-suspended-agent-content={kind === 'suspended' ? 'true' : undefined}
      aria-hidden="true"
      className={clsx(
        visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2',
        'pb-2',
      )}
      style={{ minHeight }}
    />
  )
}

function AgentMessageContent<TUser extends ChatTranscriptUserEntry>({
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
  const workShellClassName = clsx(
    visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2',
    'pb-2',
    dimmedClasses,
  )
  const lastAssistantTextIndex = React.useMemo(() => {
    for (let idx = item.entry.items.length - 1; idx >= 0; idx -= 1) {
      const agentItem = item.entry.items[idx]
      if (agentItem.kind === 'assistant' && agentItem.text.trim().length > 0) return idx
    }
    return -1
  }, [item.entry.items])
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

  for (let originalIdx = 0; originalIdx < item.entry.items.length; originalIdx += 1) {
    const agentItem = item.entry.items[originalIdx]
    if (!hasRenderableAgentItemSurface(agentItem)) continue

    if (isContextCompactionItem(agentItem)) {
      const hasLaterVisibleActivity = item.entry.items
        .slice(originalIdx + 1)
        .some((laterItem) => !isContextCompactionItem(laterItem) && hasRenderableAgentItemSurface(laterItem))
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

    const orderedAgentItems = expandInterleavedWorkInArrivalOrder(agentItem)

    for (let orderedIdx = 0; orderedIdx < orderedAgentItems.length; orderedIdx += 1) {
      const orderedAgentItem = orderedAgentItems[orderedIdx]
      if (!hasRenderableAgentItemSurface(orderedAgentItem)) continue

      const isLastOrderedItem = originalIdx === itemCount - 1 && orderedIdx === orderedAgentItems.length - 1

      // Only an explicit provider final-answer phase can settle live work.
      // isFinal means this text segment completed, which is also true for
      // commentary. Untagged messages retain the completed-turn fallback.
      const isFinalAssistantText =
        orderedAgentItem.kind === 'assistant' &&
        !orderedAgentItem.asyncQuestions?.length &&
        orderedAgentItem.delivery !== 'async' &&
        orderedAgentItem.text.trim().length > 0 &&
        (orderedAgentItem.isFinal || originalIdx === lastAssistantTextIndex) &&
        !hasLaterRenderableWorkItem(item.entry.items, originalIdx, orderedIdx, orderedAgentItems) &&
        (!(isStreaming && isLastAgentRun) ||
          (orderedAgentItem.phase === 'final_answer' && originalIdx === lastAssistantTextIndex))
      const isWorkItem =
        !isFinalAssistantText &&
        !(orderedAgentItem.kind === 'assistant' && orderedAgentItem.phase === 'partial_answer'
          && orderedAgentItem.delivery !== 'async' && !orderedAgentItem.asyncQuestions?.length
          && orderedAgentItem.text.trim().length > 0) &&
        // Only the recovery action stays outside work. Open and answered
        // questions are normal activity, not permanent transcript badges.
        !(orderedAgentItem.kind === 'assistant' && orderedAgentItem.asyncQuestions?.length
          && asyncQuestionControls?.state(orderedAgentItem) === 'pending') &&
        !isPlanDocumentItem(orderedAgentItem) &&
        !isCompactionToolItem(orderedAgentItem) &&
        // Steering and reconnect notices belong to the active work region;
        // other status notices (stopped, provider-backoff) stay top-level.
        (!isTranscriptStatusItem(orderedAgentItem) ||
          isSteeringTranscriptStatusItem(orderedAgentItem) ||
          isReconnectTranscriptStatusItem(orderedAgentItem))
      const itemReactKey = (orderedAgentItem as { key?: string }).key ?? `${originalIdx}-${orderedIdx}`
      const content = (
        <AgentItemContentShell
          key={itemReactKey}
          agentItem={orderedAgentItem}
          isLast={isStreaming && isLastAgentRun && isLastOrderedItem}
          allowOffscreenCulling={isWorkItem}
          visualStyle={visualStyle}
          dimmedClasses={dimmedClasses}
          dimmedStyle={dimmedStyle}
          renderAgentItem={renderAgentItem}
        />
      )

      renderedEntries.push({
        key: itemReactKey,
        content,
        agentItem: orderedAgentItem,
        isWorkItem,
      })
    }
  }

  const workEntries = renderedEntries.filter((entry) => entry.isWorkItem && !isSteeringTranscriptStatusItem(entry.agentItem))
  const finalEntries = renderedEntries.filter((entry) => !entry.isWorkItem)
  const finalAgentResponseParts: string[] = []
  let finalAnswerStartedAtMs: number | undefined
  let hasFinalText = false
  for (const entry of finalEntries) {
    if (entry.agentItem.kind !== 'assistant' || entry.agentItem.asyncQuestions?.length || entry.agentItem.delivery === 'async') continue
    const responsePart = entry.agentItem.text.trim()
    if (responsePart) {
      finalAgentResponseParts.push(responsePart)
      // A visible partial answer contributes to copy/review, but must not stop
      // the live work timer or collapse the following tool activity.
      if (entry.agentItem.phase !== 'partial_answer' || !(isStreaming && isLastAgentRun)) {
        hasFinalText = true
        if (entry.agentItem.phase !== 'partial_answer') {
          finalAnswerStartedAtMs = entry.agentItem.startedAtMs ?? finalAnswerStartedAtMs
        }
      }
    }
  }
  const finalAgentResponseText = finalAgentResponseParts.join('\n\n')
  const hasErrorWorkItem = workEntries.some((entry) => entry.agentItem.kind === 'error')
  const hasCompactionBoundary = finalEntries.some(
    (entry) => isContextCompactionItem(entry.agentItem) || isCompactionToolItem(entry.agentItem),
  )
  const fileChanges = React.useMemo(
    () => lastRunFileChanges ?? collectChatFileChanges(item.entry.items),
    [lastRunFileChanges, item.entry.items],
  )
  const reviewSummaryAvailable = hasFinalText && fileChanges.length > 0

  React.useEffect(() => {
    if (!isLastAgentRun && fileChanges.length === 0) return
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

  const lastWorkEntry = workEntries.length > 0 ? workEntries[workEntries.length - 1] : undefined

  const flushWorkEntries = (hasFollowingContent: boolean) => {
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

    // A known final answer settles the last work block before hooks finish.
    // Commentary and async questions cannot settle it. Earlier blocks superseded by later work do
    // collapse once their successor block exists — unless they still contain a
    // live tool (a background subagent keeps its block "Working" from a prior
    // position within the current run). Only the last run can be active: a
    // background row left 'started' by a cancelled turn must not re-expand its
    // block whenever a later turn streams. The isStreaming gate protects
    // against stuck-started items on history rehydration.
    const containsLastWorkEntry = lastWorkEntry !== undefined && workEntriesInBlock.includes(lastWorkEntry)
    const blockHasLiveToolChild = workEntriesInBlock.some((entry) => workItemHasLiveTool(entry.agentItem))
    const isActiveWorkBlock = isStreaming && isLastAgentRun &&
      ((containsLastWorkEntry && !hasFinalText) || blockHasLiveToolChild)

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
          finalAnswerStartedAtMs={containsLastWorkEntry ? finalAnswerStartedAtMs : undefined}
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

    flushWorkEntries(true)
    renderedItems.push(entry.content)
    lastRenderedContentKind = 'agent'
  }

  flushWorkEntries(Boolean(fileChangeSummary))
  // Steer bubbles whose "Steered conversation" notice has not arrived yet
  // (optimistic, pre-round-trip) render top-level at the tail.
  while (nextIntraTurnUserEntryIndex < intraTurnUserEntries.length) {
    renderNextIntraTurnUserEntry()
  }
  if (fileChangeSummary) {
    renderedItems.push(fileChangeSummary)
    lastRenderedContentKind = 'agent'
  }

  const pendingManifest = projectionPendingManifest(item.entry)
  const pendingLayoutPlan = projectionPendingLayoutPlan(item.entry)
  if (pendingManifest) {
    // A prepared response has one geometry owner. Do not reconstruct Worked,
    // reconnect, or file-card UI during loading: its wrappers/minimum heights
    // create a second layout that can disagree with the prepared reservation.
    const pendingItems: React.ReactNode[] = []
    const usedSteerOrdinals = new Set<number>()
    let nextPendingSteerOrdinal = 0
    const contentHeight = Math.max(0, pendingLayoutPlan
      ? pendingLayoutPlan.height - (pendingLayoutPlan.includeAgentRunActions ? CHAT_AGENT_RUN_ACTIONS_HEIGHT_PX : 0)
      : estimateChatTurnRenderManifestHeight(pendingManifest, 72, { includeAgentRunActions: false }) ?? 56)
    let skeletonStart = 0
    let blockTop = 0
    const appendSkeletonThrough = (offset: number) => {
      const end = Math.min(contentHeight, Math.max(skeletonStart, offset))
      if (end > skeletonStart) {
        pendingItems.push(<ProjectionPendingSkeletonBlock key={`skeleton-${pendingItems.length}`}
          minHeight={end - skeletonStart} compact={end - skeletonStart <= 64} />)
      }
      skeletonStart = end
    }
    pendingManifest.orderedBlocks.forEach((blockRef, orderedIndex) => {
      const layoutBlock = pendingLayoutPlan?.blocks[orderedIndex]
      if (blockRef.kind === 'work') {
        const block = pendingManifest.workBlocks[blockRef.blockIndex]
        let segmentTop = blockTop + 24
        const workCount = block?.segments.filter((segment) => segment.kind === 'work').length ?? 0
        block?.segments.forEach((segment, segmentIndex) => {
          if (segment.kind === 'steering') {
            // A pending continuation can start after hydrated parent steers.
            // Keep their bubbles before this run's skeleton and reply instead
            // of moving them to the unmatched-reply tail below.
            while (nextPendingSteerOrdinal < Math.min(segment.steerOrdinal, intraTurnUserEntries.length)) {
              const preceding = intraTurnUserEntries[nextPendingSteerOrdinal]
              if (preceding) pendingItems.push(renderIntraTurnUserEntry(preceding))
              usedSteerOrdinals.add(nextPendingSteerOrdinal++)
            }
            const bubble = intraTurnUserEntries[segment.steerOrdinal]
            if (bubble && !usedSteerOrdinals.has(segment.steerOrdinal)) {
              appendSkeletonThrough(segmentTop)
              usedSteerOrdinals.add(segment.steerOrdinal)
              pendingItems.push(renderIntraTurnUserEntry(bubble))
            }
            nextPendingSteerOrdinal = Math.max(nextPendingSteerOrdinal, segment.steerOrdinal + 1)
          }
          if (segment.kind === 'work') {
            if (block.hasError) segmentTop += (8 + (layoutBlock?.workBodyHeight ?? 0)) / Math.max(1, workCount)
          } else {
            segmentTop += layoutBlock?.workSegmentHeights?.[segmentIndex] ?? 28
          }
        })
      }
      blockTop += layoutBlock?.height ?? 0
    })
    appendSkeletonThrough(contentHeight)
    intraTurnUserEntries.forEach((entry, steerOrdinal) => {
      if (!usedSteerOrdinals.has(steerOrdinal)) pendingItems.push(renderIntraTurnUserEntry(entry, true))
    })
    // Contain the absolute sr-only label in its row so it cannot add overflow
    // to the outer transcript wrapper and create a second scrollbar.
    renderedItems.splice(0, renderedItems.length,
      <div key="projection-pending" data-chat-projection-pending="true" role="status"
        aria-label="Loading earlier response…"
        className={clsx('relative', visualStyle === 'inline-start' ? 'pl-3.5 pr-2' : 'px-2', dimmedClasses)}
        style={dimmedStyle}>
        {pendingItems}
        <span className="sr-only">Loading earlier response…</span>
      </div>,
    )
    lastRenderedContentKind = 'agent'
  }

  const hasIntraTurnUserEntries = intraTurnUserEntries.length > 0
  if (hasIntraTurnUserEntries && lastRenderedContentKind === 'agent') {
    renderedItems.push(
      <AgentRunCopyButton
        key={`${itemKey}-copy-response`}
        itemKey={itemKey}
        responseText={finalAgentResponseText}
        dimmedClasses={dimmedClasses}
        dimmedStyle={dimmedStyle}
        visualStyle={visualStyle}
        timeLabel={timeLabel}
        suppressCopyResponseButton={suppressCopyResponseButton}
      />,
    )
  }

  const hasPendingQuestion = workEntries.some(({ agentItem }) =>
    agentItem.kind === 'tool' && agentItem.status === 'pending' && isQuestionTool(agentItem))
  const showPlanningDuringGap = isLastAgentRun && (isAwaitingAgentEvent || isCompacting) && !hasCompactionBoundary && !hasPendingQuestion

  return (
    <AgentRunContent
      itemKey={itemKey}
      responseText={finalAgentResponseText}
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

// ----------------------------------------------------------------------------
// TurnGroupContent — user message + agent run with dim/undo cascade.
// ----------------------------------------------------------------------------

interface TurnGroupContentProps<TUser extends ChatTranscriptUserEntry> {
  group: TurnGroup<TUser>
  measurementIdentity: string
  lastRunFileChanges?: ChatFileChangeSummaryFile[]
  index: number
  editingIndex: number | null
  undoBaseline: UndoBaseline | null
  visualStyle: 'default' | 'inline-start'
  isLastGroup: boolean
  containOffscreenTurnGroups: boolean
  measuredIntrinsicHeight?: number
  agentContentPlaceholderKind: AgentContentPlaceholderKind | null
  agentContentPlaceholderMinHeight: string
  animateUserMessageEntrance: boolean
  onUndoFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  onReviewFileChanges?: (context: ChatFileChangeSummaryActionContext) => void | Promise<void>
  fileChangeSummaryActionsDisabled?: boolean
  suppressAgentRunCopyButton: boolean
  onTurnGroupMeasuredHeightChange: (key: string, height: number, measurementIdentity: string) => void
  renderUserMessage: (entry: TUser, args: ChatScrollableTranscriptUserMessageRenderArgs) => React.ReactNode
  renderAgentItem: (item: AgentEventItem, isLast: boolean) => React.ReactNode
}

function resolveTurnGroupIntrinsicSize(measuredHeight: number | undefined): string {
  if (
    measuredHeight !== undefined &&
    Number.isFinite(measuredHeight) &&
    measuredHeight >= MIN_MEASURED_TURN_GROUP_HEIGHT_PX
  ) {
    return `auto ${Math.ceil(measuredHeight)}px`
  }
  return OFFSCREEN_TURN_GROUP_INTRINSIC_SIZE
}

/**
 * When a turn body is replaced by a suspended placeholder we must keep the turn
 * group occupying the same vertical space it had with real content, otherwise
 * the transcript collapses, the browser clamps `scrollTop`, and the saved scroll
 * anchor is corrupted on the next visibility flip.
 *
 * `containIntrinsicSize` (from `containOffscreen`) only reserves height while the
 * element is *off-screen*; `content-visibility: auto` lays the element out
 * normally once it is at/near the viewport — which is precisely where the user's
 * anchor sits. A real `min-height` reserves the measured height on-screen too, so
 * suspending is height-stable regardless of scroll position.
 */
function resolveSuspendedReservedHeight(measuredHeight: number | undefined): number | undefined {
  if (
    measuredHeight !== undefined &&
    Number.isFinite(measuredHeight) &&
    measuredHeight >= MIN_MEASURED_TURN_GROUP_HEIGHT_PX
  ) {
    return Math.ceil(measuredHeight)
  }
  return undefined
}

function measureTurnGroupElementHeight(element: HTMLElement): number {
  return Math.max(
    element.offsetHeight,
    element.getBoundingClientRect().height,
  )
}

function buildTurnGroupStyle(
  minHeight: number | undefined,
  containOffscreen: boolean,
  measuredIntrinsicHeight: number | undefined,
): React.CSSProperties | undefined {
  if (!minHeight && !containOffscreen) return undefined
  return {
    ...(minHeight ? { minHeight } : {}),
    ...(containOffscreen
      ? {
          contentVisibility: 'auto',
          containIntrinsicSize: resolveTurnGroupIntrinsicSize(measuredIntrinsicHeight),
        }
      : {}),
  }
}

function TurnGroupContent<TUser extends ChatTranscriptUserEntry>({
  group,
  measurementIdentity,
  lastRunFileChanges,
  index,
  editingIndex,
  undoBaseline,
  visualStyle,
  isLastGroup,
  containOffscreenTurnGroups,
  measuredIntrinsicHeight,
  agentContentPlaceholderKind,
  agentContentPlaceholderMinHeight,
  animateUserMessageEntrance,
  onUndoFileChanges,
  onReviewFileChanges,
  fileChangeSummaryActionsDisabled,
  suppressAgentRunCopyButton,
  onTurnGroupMeasuredHeightChange,
  renderUserMessage,
  renderAgentItem,
}: TurnGroupContentProps<TUser>) {
  const turnGroupRef = React.useRef<HTMLDivElement | null>(null)

  const isBelowEditing = editingIndex !== null && index > editingIndex
  const isBelowUndoBaseline =
    undoBaseline !== null &&
    (group.userEntry.turnIndex > undoBaseline.turnIndex ||
      (group.userEntry.turnIndex === undoBaseline.turnIndex && index > undoBaseline.listIndex))
  const isAgentContentAtUndoBaseline =
    undoBaseline !== null &&
    group.userEntry.turnIndex === undoBaseline.turnIndex &&
    index === undoBaseline.listIndex &&
    Boolean(group.agentItem)

  const isUserDimmed = isBelowEditing || isBelowUndoBaseline
  const isAgentDimmed = isBelowEditing || isBelowUndoBaseline || isAgentContentAtUndoBaseline
  const userDimmedOpacity = isBelowUndoBaseline ? 0.22 : isBelowEditing ? 0.4 : 1
  const agentDimmedOpacity =
    isBelowUndoBaseline || isAgentContentAtUndoBaseline ? 0.22 : isBelowEditing ? 0.4 : 1

  const userDimmedClasses = clsx('transition-opacity duration-150', {
    'pointer-events-none': isUserDimmed,
  })
  const userDimmedStyle = isUserDimmed ? { opacity: userDimmedOpacity } : undefined
  const agentDimmedClasses = clsx('transition-opacity duration-150', {
    'pointer-events-none': isAgentDimmed,
  })
  const agentDimmedStyle = isAgentDimmed ? { opacity: agentDimmedOpacity } : undefined

  const itemKey = `user-${group.userEntry.key}`
  const getTurnCopyText = React.useCallback(() => {
    return buildChatHistoryString(
      [group.userEntry],
      group.agentItem ? [group.agentItem.entry] : [],
    ) ?? undefined
  }, [group.agentItem, group.userEntry])
  const agentRunTimeLabel = React.useMemo(() => {
    if (!group.agentItem) return null
    return formatTranscriptTime(
      maxTimestampMs(
        getAgentRunLatestTimestampMs(group.agentItem.entry),
        getUserEntrySentAtMs(group.userEntry),
      ),
    )
  }, [group.agentItem, group.userEntry])
  const containOffscreen = containOffscreenTurnGroups && !isLastGroup
  // A placeholder body (suspended/deferred) does not reflect the turn's real
  // height, so it must never overwrite the measured height the layout relies on.
  const isAgentContentPlaceheld = agentContentPlaceholderKind !== null
  const suspendedReservedHeight =
    agentContentPlaceholderKind === 'suspended'
      ? resolveSuspendedReservedHeight(measuredIntrinsicHeight)
      : undefined
  const turnGroupStyle = React.useMemo(
    () => buildTurnGroupStyle(suspendedReservedHeight, containOffscreen, measuredIntrinsicHeight),
    [containOffscreen, suspendedReservedHeight, measuredIntrinsicHeight],
  )

  const reportTurnGroupHeight = React.useCallback((element: HTMLElement) => {
    const measuredHeight = measureTurnGroupElementHeight(element)
    if (measuredHeight >= MIN_MEASURED_TURN_GROUP_HEIGHT_PX) {
      onTurnGroupMeasuredHeightChange(group.userEntry.key, measuredHeight, measurementIdentity)
    }
  }, [group.userEntry.key, measurementIdentity, onTurnGroupMeasuredHeightChange])

  React.useLayoutEffect(() => {
    if (containOffscreen || isAgentContentPlaceheld) return undefined
    const element = turnGroupRef.current
    if (!element) return undefined

    reportTurnGroupHeight(element)

    if (typeof ResizeObserver === 'undefined') return undefined
    const resizeObserver = new ResizeObserver(() => reportTurnGroupHeight(element))
    resizeObserver.observe(element)
    return () => resizeObserver.disconnect()
  }, [
    containOffscreen,
    isAgentContentPlaceheld,
    reportTurnGroupHeight,
  ])

  return (
    <div
      ref={turnGroupRef}
      data-message-key={itemKey}
      data-chat-turn-group="true"
      data-chat-turn-measurement-identity={measurementIdentity}
      data-chat-turn-offscreen-contained={containOffscreen ? 'true' : undefined}
      style={turnGroupStyle}
    >
      <div
        className={clsx(
          visualStyle === 'inline-start' ? 'pl-2 pr-0.5 pb-1 pt-1.5' : 'px-1 pb-2',
          userDimmedClasses,
        )}
        style={userDimmedStyle}
      >
        <div
          data-first-user-message-entrance={animateUserMessageEntrance ? '' : undefined}
        >
          {renderUserMessage(group.userEntry, {
            index,
            isDimmed: isUserDimmed,
            dimOpacity: userDimmedOpacity,
            visualStyle,
            getCopyText: getTurnCopyText,
          })}
        </div>
      </div>

      {/* Keep this frame mounted while the pending run becomes a real run, so
          its first-submit reveal shares the user message's original timeline. */}
      <div data-chat-agent-response="" className="contents">
        {group.agentItem && agentContentPlaceholderKind ? (
          <AgentContentPlaceholder
            kind={agentContentPlaceholderKind}
            visualStyle={visualStyle}
            minHeight={agentContentPlaceholderMinHeight}
          />
        ) : group.agentItem ? (
          <AgentMessageContent
            item={group.agentItem}
            lastRunFileChanges={lastRunFileChanges}
            dimmedClasses={agentDimmedClasses}
            dimmedStyle={agentDimmedStyle}
            visualStyle={visualStyle}
            onUndoFileChanges={onUndoFileChanges}
            onReviewFileChanges={onReviewFileChanges}
            fileChangeSummaryActionsDisabled={fileChangeSummaryActionsDisabled}
            renderAgentItem={renderAgentItem}
            intraTurnUserEntries={group.intraTurnUserEntries}
            renderUserMessage={renderUserMessage}
            userMessageIndex={index}
            userMessageDimmed={isAgentDimmed}
            userMessageDimOpacity={agentDimmedOpacity}
            timeLabel={agentRunTimeLabel}
            suppressCopyResponseButton={suppressAgentRunCopyButton}
          />
        ) : null}
      </div>
    </div>
  )
}

function areTranscriptEntriesShallowEqual<TUser extends object>(
  left: TUser,
  right: TUser,
): boolean {
  if (left === right) return true
  const leftKeys = Object.keys(left) as Array<keyof TUser>
  const rightKeys = Object.keys(right) as Array<keyof TUser>
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key) => Object.is(left[key], right[key]))
}

function areTranscriptEntryListsEqual<TUser extends object>(
  left: readonly TUser[],
  right: readonly TUser[],
): boolean {
  return left === right
    || (
      left.length === right.length
      && left.every((entry, index) => areTranscriptEntriesShallowEqual(entry, right[index]!))
    )
}

function areTurnGroupContentPropsEqual<TUser extends ChatTranscriptUserEntry>(
  prev: TurnGroupContentProps<TUser>,
  next: TurnGroupContentProps<TUser>,
): boolean {
  const agentEntryEqual =
    prev.group.agentItem?.entry === next.group.agentItem?.entry ||
    (
      prev.agentContentPlaceholderKind === 'suspended' &&
      next.agentContentPlaceholderKind === 'suspended' &&
      Boolean(prev.group.agentItem) === Boolean(next.group.agentItem)
    )

  return (
    areTranscriptEntriesShallowEqual(prev.group.userEntry, next.group.userEntry) &&
    prev.measurementIdentity === next.measurementIdentity &&
    agentEntryEqual &&
    areTranscriptEntryListsEqual(prev.lastRunFileChanges ?? [], next.lastRunFileChanges ?? []) &&
    areTranscriptEntryListsEqual(
      prev.group.intraTurnUserEntries,
      next.group.intraTurnUserEntries,
    ) &&
    prev.index === next.index &&
    prev.editingIndex === next.editingIndex &&
    prev.undoBaseline === next.undoBaseline &&
    prev.visualStyle === next.visualStyle &&
    prev.isLastGroup === next.isLastGroup &&
    prev.containOffscreenTurnGroups === next.containOffscreenTurnGroups &&
    prev.measuredIntrinsicHeight === next.measuredIntrinsicHeight &&
    prev.agentContentPlaceholderKind === next.agentContentPlaceholderKind &&
    prev.agentContentPlaceholderMinHeight === next.agentContentPlaceholderMinHeight &&
    prev.animateUserMessageEntrance === next.animateUserMessageEntrance &&
    prev.onUndoFileChanges === next.onUndoFileChanges &&
    prev.onReviewFileChanges === next.onReviewFileChanges &&
    prev.fileChangeSummaryActionsDisabled === next.fileChangeSummaryActionsDisabled &&
    prev.suppressAgentRunCopyButton === next.suppressAgentRunCopyButton &&
    prev.onTurnGroupMeasuredHeightChange === next.onTurnGroupMeasuredHeightChange &&
    prev.renderUserMessage === next.renderUserMessage &&
    prev.renderAgentItem === next.renderAgentItem
  )
}

const MemoizedTurnGroupContent = React.memo(
  TurnGroupContent,
  areTurnGroupContentPropsEqual,
) as typeof TurnGroupContent

// ----------------------------------------------------------------------------
// Scroll helpers
// ----------------------------------------------------------------------------

/** At (or within sub-pixel rounding of) the true scroll end: always rejoin. */
const HARD_BOTTOM_PX = 2
/** Upper bound for the visual-bottom zone, whatever the layout reports. */
const MAX_VISUAL_BOTTOM_ZONE_PX = 64
/**
 * Downward travel since follow mode broke that counts as a deliberate return
 * to the bottom. Keeps trackpad jitter (a 1px settle after scrolling up) from
 * re-arming follow mode while the user is still reading the tail.
 */
const REJOIN_MIN_DOWNWARD_TRAVEL_PX = 16

function isAtBottom(container: HTMLElement): boolean {
  const threshold = 50
  return container.scrollHeight - container.scrollTop - container.clientHeight <= threshold
}

function getDistanceFromBottom(container: HTMLElement): number {
  return container.scrollHeight - container.scrollTop - container.clientHeight
}

/**
 * How far above the true scroll end the transcript still *looks* scrolled to
 * the bottom. The host reserves `--chat-transcript-bottom-inset` of bottom
 * padding and, when the composer floats over the transcript, publishes how much
 * of that padding it covers as `--chat-transcript-bottom-occlusion`. Whatever
 * padding remains visible is breathing room: anywhere inside it the last line
 * still sits fully above the composer, so the user reads it as "the bottom".
 */
function getVisualBottomZonePx(container: HTMLElement): number {
  if (typeof window === 'undefined') return HARD_BOTTOM_PX
  const style = window.getComputedStyle(container)
  const paddingBottom = Number.parseFloat(style.paddingBottom)
  if (!Number.isFinite(paddingBottom)) return HARD_BOTTOM_PX
  const occlusion = Number.parseFloat(style.getPropertyValue('--chat-transcript-bottom-occlusion'))
  const visiblePadding = paddingBottom - (Number.isFinite(occlusion) ? occlusion : 0)
  return Math.min(MAX_VISUAL_BOTTOM_ZONE_PX, Math.max(HARD_BOTTOM_PX, visiblePadding))
}

/**
 * Pin the transcript to its maximum scroll offset without first reading
 * `scrollHeight`.
 *
 * Historical turn groups use `content-visibility: auto`. During a deferred
 * history batch, Blink can have a dirty descendant behind that display lock;
 * reading the outer container's `scrollHeight` from the mutation observer's
 * animation frame then forces a full subtree layout and trips
 * LayoutObject::AssertSubtreeIsLaidOut in DCHECK builds. The scrollTop setter
 * clamps an oversized finite value to the same bottom offset without the
 * eager CSSOM layout read.
 */
function scrollTranscriptToBottom(container: HTMLElement): void {
  container.scrollTop = Number.MAX_SAFE_INTEGER
}

function getTurnGroupKeyFromElement(element: HTMLElement): string | null {
  const messageKey = element.dataset.messageKey
  return messageKey?.startsWith('user-') ? messageKey.slice('user-'.length) : null
}

function getTurnGroupElementTop(container: HTMLElement, element: HTMLElement): number {
  const containerRect = container.getBoundingClientRect()
  const elementRect = element.getBoundingClientRect()
  return elementRect.top - containerRect.top + container.scrollTop
}

function readTranscriptScrollAnchor(container: HTMLElement): TranscriptScrollAnchor | null {
  if (isAtBottom(container)) return { kind: 'bottom' }

  const containerRect = container.getBoundingClientRect()
  let closestBeforeViewport: { key: string; top: number } | null = null

  for (const element of container.querySelectorAll<HTMLElement>('[data-chat-turn-group="true"]')) {
    const key = getTurnGroupKeyFromElement(element)
    if (!key) continue

    const elementRect = element.getBoundingClientRect()
    if (elementRect.bottom < containerRect.top) {
      closestBeforeViewport = {
        key,
        top: elementRect.top,
      }
      continue
    }

    return {
      kind: 'turn',
      key,
      offsetTop: elementRect.top - containerRect.top,
    }
  }

  return closestBeforeViewport
    ? {
        kind: 'turn',
        key: closestBeforeViewport.key,
        offsetTop: closestBeforeViewport.top - containerRect.top,
      }
    : null
}

function restoreTranscriptScrollAnchor(
  container: HTMLElement,
  anchor: TranscriptScrollAnchor,
): boolean {
  if (anchor.kind === 'bottom') {
    scrollTranscriptToBottom(container)
    return true
  }

  const selectorKey = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(`user-${anchor.key}`)
    : `user-${anchor.key}`.replace(/"/g, '\\"')
  const element = container.querySelector<HTMLElement>(`[data-message-key="${selectorKey}"]`)
  if (!element) {
    return false
  }

  container.scrollTop = getTurnGroupElementTop(container, element) - anchor.offsetTop
  return true
}

function shouldRestoreTranscriptLayoutContinuity(
  previous: TranscriptLayoutContinuityState | null,
  next: TranscriptLayoutContinuityState,
): boolean {
  if (!previous) return false
  return previous.renderWindowTurnCount !== next.renderWindowTurnCount ||
    previous.hiddenDeferredAgentCount !== next.hiddenDeferredAgentCount ||
    previous.agentContentSuspended !== next.agentContentSuspended
}

function captureTranscriptScrollAnchor(
  container: HTMLElement,
  anchorRef: React.MutableRefObject<TranscriptScrollAnchor | null>,
  shouldAutoScrollRef: React.MutableRefObject<boolean>,
): void {
  const anchor = readTranscriptScrollAnchor(container)
  anchorRef.current = anchor
  shouldAutoScrollRef.current = anchor?.kind === 'bottom'
}

// ----------------------------------------------------------------------------
// Main component
// ----------------------------------------------------------------------------

export function ChatScrollableTranscript<TUser extends ChatTranscriptUserEntry = ChatTranscriptUserEntry>({
  userMessageEntries,
  agentRunEntries,
  modelChangeEvents = EMPTY_MODEL_CHANGE_EVENTS,
  renderUserMessage,
  renderAgentItem,
  renderEmptyState,
  suppressEmptyState = false,
  visualStyle = 'default',
  isAwaitingAgentEvent = false,
  isStreaming = false,
  isCompacting = false,
  sessionLifecycle,
  scrollToBottomOnMount = false,
  suppressAgentRunCopyButton = false,
  onUndoFileChanges,
  onReviewFileChanges,
  fileChangeSummaryActionsDisabled = false,
  renderWindow,
  deferHistoricalAgentContent,
  suspendAgentContent,
  containOffscreenTurnGroups = true,
  virtualizeTurnGroups,
}: ChatScrollableTranscriptProps<TUser>) {
  const itemAnimations = useAgentItemAnimationState(
    agentRunEntries,
    Boolean(suspendAgentContent),
    expandInterleavedWorkInArrivalOrder,
  )
  const prevUserMessageCountRef = React.useRef<number>(0)
  const firstUserMessageEntranceKeyRef = React.useRef<string | null>(null)
  const prevCountsForUndoBaselineRef = React.useRef<{ user: number; agent: number }>({ user: 0, agent: 0 })
  const turnGroupMeasuredHeightByUserKeyRef = React.useRef<Map<string, number>>(new Map())
  const queuedMeasurementScope = React.useRef<'tail' | 'all' | null>(null)
  const turnGroupMeasurementLifecycleRef = React.useRef(0)
  const virtualRowMeasuredHeightByUserKeyRef = React.useRef<
    Map<string, ChatVirtualMeasuredHeightSnapshot>
  >(new Map())
  // ResizeObserver can report several height changes while the compositor is
  // consuming a wheel gesture. Mutating the prefix-sum model for every report
  // makes React re-render and the anchor effect write scrollTop mid-gesture,
  // which presents as a dropped frame or a jump back down the transcript.
  // Keep the active model immutable while scrolling and reconcile all observed
  // sizes in one commit after scrollend's debounce fires.
  const pendingVirtualRowMeasuredHeightByUserKeyRef = React.useRef<
    Map<string, ChatVirtualMeasuredHeightSnapshot>
  >(new Map())
  // Turn-group heights also feed virtualRows' estimates and background
  // reservations. They must share the virtual measurement settle boundary.
  const pendingTurnGroupMeasuredHeightByUserKeyRef = React.useRef<
    Map<string, ChatVirtualMeasuredHeightSnapshot>
  >(new Map())
  const virtualRowMeasurementSnapshotByUserKeyRef = React.useRef<
    Map<string, ChatVirtualMeasurementSnapshot>
  >(new Map())
  const previousVirtualLayoutRef = React.useRef<Pick<ChatVirtualLayoutSnapshot, 'offsets' | 'rowKeys'> | null>(null)
  const virtualViewportSyncRafRef = React.useRef<number | null>(null)
  const virtualScrollSettleTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const virtualScrollSampleRef = React.useRef<{ scrollTop: number; timestamp: number } | null>(null)

  const scrollContainerRef = React.useRef<HTMLDivElement | null>(null)
  const disclosureAnchorRef = React.useRef<{
    element: HTMLElement
    top: number
  } | null>(null)
  const disclosureAnchorTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const shouldAutoScrollRef = React.useRef(true)
  /** User-driven downward scroll distance since follow mode last broke. */
  const downwardTravelSinceDetachRef = React.useRef(0)
  /**
   * Set when follow mode re-arms short of the scroll end while streaming. The
   * streaming loop owns closing that gap with its easing; the bottom snaps
   * (virtual tail layout, mutation observer) hold off until it lands, so the
   * transcript never jumps ahead of the user's gesture.
   */
  const rejoinGlideRef = React.useRef(false)
  const disclosureAnimationsRef = React.useRef(new Set<symbol>())
  const isStreamingRef = React.useRef(isStreaming)
  React.useLayoutEffect(() => {
    isStreamingRef.current = isStreaming
  }, [isStreaming])
  // Match the actual clamped position. A gesture coalesced with a scroll
  // write lands elsewhere and must win, even within the same frame.
  const lastProgrammaticScrollTopRef = React.useRef<number | null>(null)
  const prevScrollTopRef = React.useRef(0)
  // While a continuity restore is settling we re-assert the saved anchor across a
  // few frames: off-screen turns lay out from their intrinsic-size estimate to
  // their real height just after we set `scrollTop`, which would otherwise leave
  // the anchor a few hundred px off. `isRestoringRef` makes the scroll handler
  // ignore these programmatic scrolls so they don't capture a half-settled anchor.
  const isRestoringRef = React.useRef(false)
  const restoreSettleRafRef = React.useRef<number | null>(null)
  const transcriptScrollAnchorRef = React.useRef<TranscriptScrollAnchor | null>(null)
  const showEmptyState = !suppressEmptyState && !userMessageEntries.length && !agentRunEntries.length
  const recordScrollPosition = React.useCallback((container: HTMLElement) => {
    const top = container.scrollTop
    prevScrollTopRef.current = top
    lastProgrammaticScrollTopRef.current = top
  }, [])
  const pinToBottom = React.useCallback((container: HTMLElement) => {
    if (!shouldAutoScrollRef.current || rejoinGlideRef.current) return
    scrollTranscriptToBottom(container)
    recordScrollPosition(container)
    transcriptScrollAnchorRef.current = { kind: 'bottom' }
  }, [recordScrollPosition])
  const stopFollowing = React.useCallback(() => {
    shouldAutoScrollRef.current = false
    downwardTravelSinceDetachRef.current = 0
    rejoinGlideRef.current = false
  }, [])
  const renderWindowTurnCountRef = React.useRef<number | null>(null)
  // Tracks whether the initial deferred-agent mount phase is still in progress.
  // The per-scroll anchor scan is only consumed while a layout-continuity restore
  // can fire, so this ref lets handleScroll skip the heavy scan during steady
  // state. Updated every render once hiddenDeferredAgentCount is known.
  const hiddenDeferredAgentCountRef = React.useRef(0)
  const previousLayoutContinuityStateRef = React.useRef<TranscriptLayoutContinuityState | null>(null)
  const cancelTranscriptScrollRestore = React.useCallback(() => {
    if (restoreSettleRafRef.current !== null) {
      cancelAnimationFrame(restoreSettleRafRef.current)
      restoreSettleRafRef.current = null
    }
    isRestoringRef.current = false
  }, [])
  const [measurements, setMeasurements] = React.useState({ history: 0, tail: 0 })
  const publishTurnMeasurements = React.useCallback((scope: 'tail' | 'all') => {
    setMeasurements(previous => ({
      history: scope === 'all' ? previous.history + 1 : previous.history,
      tail: previous.tail + 1,
    }))
  }, [])
  const [virtualRowMeasurementVersion, bumpVirtualRowMeasurementVersion] = React.useState(0)
  const [fontMetricsVersion, bumpFontMetricsVersion] = React.useState(0)
  const [virtualViewport, setVirtualViewport] = React.useState<ChatVirtualViewport>({
    scrollTop: 0,
    height: 0,
    width: 0,
  })
  const [virtualScrollActivity, setVirtualScrollActivity] = React.useState<ChatVirtualScrollActivity>({
    direction: 'idle',
    isScrolling: false,
    runwayViewports: CHAT_VIRTUAL_IDLE_RUNWAY_VIEWPORTS,
  })
  const virtualScrollActivityRef = React.useRef<ChatVirtualScrollActivity>({
    direction: 'idle',
    isScrolling: false,
    runwayViewports: CHAT_VIRTUAL_IDLE_RUNWAY_VIEWPORTS,
  })
  const virtualizeTurnGroupsEnabled = virtualizeTurnGroups !== undefined
  const virtualizeTurnGroupsEnabledRef = React.useRef(virtualizeTurnGroupsEnabled)
  virtualizeTurnGroupsEnabledRef.current = virtualizeTurnGroupsEnabled

  React.useEffect(() => {
    const fonts = typeof document === 'undefined' ? undefined : document.fonts
    if (!fonts) return undefined
    const refreshFontMetrics = () => {
      invalidateChatTurnLayoutCaches()
      bumpFontMetricsVersion((version) => version + 1)
    }
    fonts.addEventListener('loadingdone', refreshFontMetrics)
    return () => fonts.removeEventListener('loadingdone', refreshFontMetrics)
  }, [])

  const [undoBaseline, setUndoBaseline] = React.useState<UndoBaseline | null>(null)

  const syncVirtualViewport = React.useCallback((container: HTMLElement) => {
    if (!virtualizeTurnGroupsEnabledRef.current) return
    const next: ChatVirtualViewport = {
      scrollTop: container.scrollTop,
      height: container.clientHeight,
      width: container.clientWidth,
    }
    setVirtualViewport((previous) => (
      Math.abs(previous.scrollTop - next.scrollTop) <= 0.5
      && Math.abs(previous.height - next.height) <= 0.5
      && Math.abs(previous.width - next.width) <= 0.5
        ? previous
        : next
    ))
  }, [])

  const scheduleVirtualViewportSync = React.useCallback((container: HTMLElement) => {
    if (!virtualizeTurnGroupsEnabledRef.current || virtualViewportSyncRafRef.current !== null) return
    virtualViewportSyncRafRef.current = requestAnimationFrame(() => {
      virtualViewportSyncRafRef.current = null
      syncVirtualViewport(container)
    })
  }, [syncVirtualViewport])

  const flushPendingTranscriptMeasurements = React.useCallback(() => {
    let turnGroupsChanged = false
    const pendingTurnGroups = pendingTurnGroupMeasuredHeightByUserKeyRef.current
    for (const [key, measurement] of pendingTurnGroups) {
      const currentIdentity = virtualRowMeasurementSnapshotByUserKeyRef.current.get(key)?.measurementIdentity
      if (currentIdentity !== measurement.measurementIdentity) continue
      if (turnGroupMeasuredHeightByUserKeyRef.current.get(key) === measurement.height) continue
      turnGroupMeasuredHeightByUserKeyRef.current.set(key, measurement.height)
      turnGroupsChanged = true
    }
    pendingTurnGroups.clear()

    const pendingMeasurements = pendingVirtualRowMeasuredHeightByUserKeyRef.current
    let changed = false
    for (const [key, nextMeasurement] of pendingMeasurements) {
      const currentIdentity = virtualRowMeasurementSnapshotByUserKeyRef.current.get(key)?.measurementIdentity
      if (currentIdentity !== nextMeasurement.measurementIdentity) continue
      const previousMeasurement = virtualRowMeasuredHeightByUserKeyRef.current.get(key)
      if (
        previousMeasurement?.measurementIdentity === nextMeasurement.measurementIdentity
        && previousMeasurement.height === nextMeasurement.height
      ) continue
      virtualRowMeasuredHeightByUserKeyRef.current.set(key, nextMeasurement)
      changed = true
    }
    pendingMeasurements.clear()
    // Both maps are ready before React reconciles the offsets and the anchor.
    if (turnGroupsChanged) publishTurnMeasurements('all')
    if (changed) bumpVirtualRowMeasurementVersion((version) => version + 1)
  }, [publishTurnMeasurements])

  const markVirtualScrollActive = React.useCallback((
    direction: Exclude<ChatVirtualTurnRangeIntent['direction'], 'idle'>,
    velocityPxPerMs: number,
  ) => {
    if (!virtualizeTurnGroupsEnabledRef.current) return
    const runwayViewports = Math.min(
      CHAT_VIRTUAL_MAX_RUNWAY_VIEWPORTS,
      Math.max(
        CHAT_VIRTUAL_MIN_RUNWAY_VIEWPORTS,
        Math.ceil(CHAT_VIRTUAL_MIN_RUNWAY_VIEWPORTS + Math.max(0, velocityPxPerMs) / 1.5),
      ),
    )
    const nextActivity: ChatVirtualScrollActivity = {
      direction,
      isScrolling: true,
      runwayViewports,
    }
    virtualScrollActivityRef.current = nextActivity
    setVirtualScrollActivity((previous) => (
      previous.isScrolling
      && previous.direction === direction
      && previous.runwayViewports === runwayViewports
        ? previous
        : nextActivity
    ))
    if (virtualScrollSettleTimerRef.current !== null) {
      clearTimeout(virtualScrollSettleTimerRef.current)
    }
    virtualScrollSettleTimerRef.current = setTimeout(() => {
      virtualScrollSettleTimerRef.current = null
      virtualScrollSampleRef.current = null
      const idleActivity: ChatVirtualScrollActivity = {
        direction: 'idle',
        isScrolling: false,
        runwayViewports: CHAT_VIRTUAL_IDLE_RUNWAY_VIEWPORTS,
      }
      virtualScrollActivityRef.current = idleActivity
      flushPendingTranscriptMeasurements()
      setVirtualScrollActivity(idleActivity)
    }, CHAT_VIRTUAL_SCROLL_SETTLE_MS)
  }, [flushPendingTranscriptMeasurements])

  React.useEffect(() => () => {
    if (virtualViewportSyncRafRef.current !== null) {
      cancelAnimationFrame(virtualViewportSyncRafRef.current)
      virtualViewportSyncRafRef.current = null
    }
    if (virtualScrollSettleTimerRef.current !== null) {
      clearTimeout(virtualScrollSettleTimerRef.current)
      virtualScrollSettleTimerRef.current = null
    }
    pendingVirtualRowMeasuredHeightByUserKeyRef.current.clear()
    pendingTurnGroupMeasuredHeightByUserKeyRef.current.clear()
  }, [])

  React.useEffect(() => {
    const prev = prevCountsForUndoBaselineRef.current
    const next = { user: userMessageEntries.length, agent: agentRunEntries.length }

    const historyShrank = next.user < prev.user || next.agent < prev.agent
    const historyGrew = next.user > prev.user
    if (undoBaseline && (historyShrank || historyGrew)) {
      setUndoBaseline(null)
    }

    prevCountsForUndoBaselineRef.current = next
  }, [undoBaseline, userMessageEntries.length, agentRunEntries.length])

  // ----- Editing state shared via context -----

  const editingStateMapRef = React.useRef<Map<string, UserMessageEditingState>>(new Map())
  const [, setEditingStateUpdateCounter] = React.useState(0)

  const editingStateContextValue = React.useMemo(
    () => ({
      getEditingState: (messageKey: string) => editingStateMapRef.current.get(messageKey) ?? null,
      setEditingState: (messageKey: string, state: UserMessageEditingState | null) => {
        if (setUserMessageEditingState(editingStateMapRef.current, messageKey, state)) {
          setEditingStateUpdateCounter((prev) => prev + 1)
        }
      },
    }),
    [],
  )

  const requestedRenderWindowTurnCount = React.useMemo(
    () => resolveRenderWindowTurnCount(renderWindow),
    [renderWindow],
  )
  const [renderWindowAnchorCaptured, setRenderWindowAnchorCaptured] = React.useState(
    () => requestedRenderWindowTurnCount !== null,
  )
  const renderWindowTurnCount =
    requestedRenderWindowTurnCount !== null && renderWindowAnchorCaptured
      ? requestedRenderWindowTurnCount
      : null
  renderWindowTurnCountRef.current = renderWindowTurnCount
  React.useLayoutEffect(() => {
    if (requestedRenderWindowTurnCount === null) {
      if (renderWindowAnchorCaptured) setRenderWindowAnchorCaptured(false)
      return
    }

    if (renderWindowAnchorCaptured) return

    const container = scrollContainerRef.current
    if (container) {
      captureTranscriptScrollAnchor(container, transcriptScrollAnchorRef, shouldAutoScrollRef)
      prevScrollTopRef.current = container.scrollTop
    }

    setRenderWindowAnchorCaptured(true)
  }, [renderWindowAnchorCaptured, requestedRenderWindowTurnCount])

  const { topLevel, steering } = React.useMemo(() => {
    const topLevel: TUser[] = []
    const steering: TUser[] = []
    for (const user of userMessageEntries) {
      if (user.delivery === 'steer') steering.push(user)
      else topLevel.push(user)
    }
    topLevel.sort((a, b) => a.turnIndex - b.turnIndex || a.messageIndex - b.messageIndex)
    steering.sort((a, b) => a.messageIndex - b.messageIndex)
    return { topLevel, steering }
  }, [userMessageEntries])

  const hiddenTurnGroupCount = React.useMemo(() => {
    if (renderWindowTurnCount === null || topLevel.length <= renderWindowTurnCount) return 0
    const tailStart = topLevel.length - renderWindowTurnCount
    const anchor = transcriptScrollAnchorRef.current
    const anchorIndex = anchor?.kind === 'turn' ? topLevel.findIndex(user => user.key === anchor.key) : -1
    return anchorIndex < 0 ? tailStart : Math.min(anchorIndex, tailStart)
  }, [renderWindowTurnCount, topLevel])

  const renderWindowSpacerHeight = React.useMemo(() => {
    void measurements.history
    const heights = turnGroupMeasuredHeightByUserKeyRef.current
    let height = 0
    for (let i = 0; i < hiddenTurnGroupCount; i++) {
      height += heights.get(topLevel[i].key) ?? OFFSCREEN_TURN_GROUP_FALLBACK_HEIGHT_PX
    }
    return height
  }, [hiddenTurnGroupCount, topLevel, measurements.history])

  // A settled reply can still change during restoration and final delivery.
  // Keep it separate under the same single-root rules as a streaming reply.
  const { history: groupedRuns, live } = useTranscriptRuns(agentRunEntries, topLevel.at(-1)?.turnIndex)
  const liveTurnId = live?.turnId
  const liveTurnIndex = live?.turnIndex
  const placeholderTurnIndex = isAwaitingAgentEvent || isCompacting || isStreaming
    || sessionLifecycle?.phase === 'preflighting' || sessionLifecycle?.phase === 'submitted'
    ? sessionLifecycle?.activeTurnIndex ?? userMessageEntries.at(-1)?.turnIndex
    : undefined
  const renderedTurnGroups = React.useMemo(() => {
    void fontMetricsVersion
    const displayTurns = createTranscriptDisplayTurns(userMessageEntries, groupedRuns)
    const steersByTurn = new Map<number, TUser[]>()
    for (const user of steering) {
      const turn = liveTurnId && liveTurnIndex !== undefined && user.turnId === liveTurnId
        ? liveTurnIndex : displayTurns.user(user)
      const entries = steersByTurn.get(turn)
      if (entries) entries.push(user)
      else steersByTurn.set(turn, [user])
    }

    // The last message at a given turn owns its runs. Continuations can
    // point far back into history, so resolve their parent by index.
    const groups: TurnGroup<TUser>[] = []
    const byTurn = new Map<number, TurnGroup<TUser>>()
    for (let i = hiddenTurnGroupCount; i < topLevel.length; i++) {
      const userEntry = topLevel[i]
      const group = {
        userEntry,
        intraTurnUserEntries: steersByTurn.get(userEntry.turnIndex) ?? EMPTY_INTRA_TURN_USER_ENTRIES,
      }
      groups.push(group)
      byTurn.set(userEntry.turnIndex, group)
    }
    // Stable sorting keeps the original order of runs sharing a turn.
    for (const entry of [...groupedRuns].sort((a, b) => a.turnIndex - b.turnIndex)) {
      const group = byTurn.get(displayTurns.agent(entry))
      if (group) group.agentItem = mergeAgentRunIntoTurn(group.agentItem, { kind: 'agent', entry })
    }
    if (placeholderTurnIndex !== undefined && placeholderTurnIndex !== liveTurnIndex) {
      const group = byTurn.get(placeholderTurnIndex)
      if (group && !group.agentItem?.entry.items.length) {
        group.agentItem = mergeAgentRunIntoTurn(group.agentItem, {
          kind: 'agent',
          entry: { key: 'pending-agent-run', runId: 'pending', turnIndex: group.userEntry.turnIndex, items: [] },
        })
      }
    }

    return groups.map(group => prepareTurnGroup(group, virtualViewport.width, !suppressAgentRunCopyButton))
  }, [
    topLevel, steering, hiddenTurnGroupCount, userMessageEntries, groupedRuns, liveTurnIndex, liveTurnId,
    placeholderTurnIndex,
    fontMetricsVersion, virtualViewport.width, suppressAgentRunCopyButton,
  ])

  const lastGroup = React.useMemo(() => {
    const group = renderedTurnGroups.at(-1)
    if (!group || !live) return group
    return prepareTurnGroup({
      ...group, agentItem: { kind: 'agent', entry: live },
    }, virtualViewport.width, !suppressAgentRunCopyButton)
  }, [renderedTurnGroups, live, virtualViewport.width, suppressAgentRunCopyButton])

  const modelChangeEventsByUserKey = React.useMemo(() => {
    const eventsByUserKey = new Map<string, ChatTranscriptModelChangeEvent>()
    for (const event of modelChangeEvents) {
      eventsByUserKey.set(event.beforeUserMessageKey, event)
    }
    return eventsByUserKey
  }, [modelChangeEvents])

  const renderedTurnGroupKeysSignature = React.useMemo(
    () => containOffscreenTurnGroups && !virtualizeTurnGroupsEnabled
      ? renderedTurnGroups.map((group) => group.userEntry.key).join('\u001f')
      : null,
    [containOffscreenTurnGroups, virtualizeTurnGroupsEnabled, renderedTurnGroups],
  )
  const buildVirtualRow = React.useCallback((group: TurnGroup<TUser>, isStreamingTail: boolean): ChatVirtualRow => {
    const hasModelChangeDivider = modelChangeEventsByUserKey.has(group.userEntry.key)
    const measurementIdentity = turnGroupMeasurementIdentity(group, hasModelChangeDivider)
    const previousMeasurement = virtualRowMeasurementSnapshotByUserKeyRef.current.get(group.userEntry.key)
    const measuredTurnHeight = (
      previousMeasurement?.measurementIdentity === measurementIdentity || isStreamingTail
    )
      ? turnGroupMeasuredHeightByUserKeyRef.current.get(group.userEntry.key)
      : undefined
    const pendingProjection = group.agentItem?.entry.items.some((item) => (
      item.kind === 'system' && item.details?.projectionPending === true
    )) === true
    const needsAgentPlaceholderGeometry = pendingProjection
      || suspendAgentContent !== undefined
      || deferHistoricalAgentContent !== undefined
    const fallbackItem = group.agentItem?.entry.items.find((item) => item.kind === 'system'
      && item.details?.projectionPending === true
      && !item.details.projectionPendingRenderManifest
      && !item.details.projectionPendingLayoutPlan)
    const fallbackContentHeight = fallbackItem
      ? estimateAgentItemHeight(fallbackItem, Math.max(32, Math.floor((Math.max(320, virtualViewport.width || 760) - 48) / 8)), false) - 4
      : undefined
    const deterministicHeight = measuredTurnHeight === undefined
      ? isStreamingTail && previousMeasurement
        ? previousMeasurement.estimatedHeight
        : estimateTurnGroupHeight(
          group,
          virtualViewport.width,
          hasModelChangeDivider,
          !suppressAgentRunCopyButton,
        )
      : measuredTurnHeight + (hasModelChangeDivider ? 52 : 0)
    return {
      key: group.userEntry.key,
      estimatedHeight: deterministicHeight,
      measurementIdentity,
      projectionPlaceholderContentHeight: fallbackContentHeight,
      projectionPlaceholderHeight: needsAgentPlaceholderGeometry
        ? estimateProjectionPlaceholderHeight(
            group,
            virtualViewport.width,
            !suppressAgentRunCopyButton,
          )
        : undefined,
    }
  }, [
    modelChangeEventsByUserKey, virtualViewport.width, suppressAgentRunCopyButton,
    suspendAgentContent, deferHistoricalAgentContent,
  ])
  const historyRows = React.useMemo(() => {
    void fontMetricsVersion
    void measurements.history
    return renderedTurnGroups.slice(0, -1).map(group => buildVirtualRow(group, false))
  }, [renderedTurnGroups, buildVirtualRow, fontMetricsVersion, measurements.history])
  // Streaming text changes more often than its measured size. Keep the
  // prefix sums and scroll anchor stable until the actual row geometry changes.
  const previousTailRow = React.useRef<ChatVirtualRow | undefined>(undefined)
  const tailRow = React.useMemo(() => {
    void measurements.tail
    if (!lastGroup) return undefined
    const next = buildVirtualRow(lastGroup, isStreaming)
    const previous = previousTailRow.current
    return previous && areTranscriptEntriesShallowEqual(previous, next) ? previous : next
  }, [lastGroup, buildVirtualRow, isStreaming, measurements.tail])
  React.useLayoutEffect(() => { previousTailRow.current = tailRow }, [tailRow])
  const virtualRows = React.useMemo(() => tailRow ? [...historyRows, tailRow] : historyRows, [historyRows, tailRow])
  React.useLayoutEffect(() => {
    dropStaleChatVirtualMeasurements(
      virtualRows,
      virtualRowMeasurementSnapshotByUserKeyRef.current,
      virtualRowMeasuredHeightByUserKeyRef.current,
    )
  }, [virtualRows])
  // Scrolling changes the visible range, not the geometry of every turn.
  const virtualRowKeys = React.useMemo(() => virtualRows.map((row) => row.key), [virtualRows])
  const virtualRowHeights = React.useMemo(() => {
    void virtualRowMeasurementVersion
    return virtualRows.map((row) => {
      const measured = virtualRowMeasuredHeightByUserKeyRef.current.get(row.key)
      return measured?.measurementIdentity === row.measurementIdentity
        ? measured.height
        : row.estimatedHeight
    })
  }, [virtualRows, virtualRowMeasurementVersion])
  const virtualRowOffsets = React.useMemo(() => computeChatVirtualOffsets(virtualRowHeights), [virtualRowHeights])
  const virtualTotalHeight = virtualRowOffsets[virtualRows.length] ?? 0
  const shouldRenderVirtualTail = scrollToBottomOnMount
    && shouldAutoScrollRef.current
  const virtualRangeScrollTop = shouldRenderVirtualTail
    ? Math.max(0, virtualTotalHeight - Math.max(1, virtualViewport.height))
    : Math.max(0, virtualViewport.scrollTop)
  const virtualVisibleRange = virtualizeTurnGroupsEnabled
    ? findChatVirtualVisibleRange(
      virtualRowOffsets,
      virtualRangeScrollTop,
      virtualViewport.height,
      virtualizeTurnGroups?.overscanPx ?? DEFAULT_CHAT_TURN_OVERSCAN_PX,
    )
    : {
        startIndex: 0,
        endIndex: renderedTurnGroups.length - 1,
      }
  const virtualTopSpacerHeight = virtualizeTurnGroupsEnabled && virtualVisibleRange.startIndex > 0
    ? virtualRowOffsets[virtualVisibleRange.startIndex] ?? 0
    : 0
  const virtualBottomSpacerHeight = virtualizeTurnGroupsEnabled && virtualVisibleRange.endIndex >= 0
    ? Math.max(0, virtualTotalHeight - (virtualRowOffsets[virtualVisibleRange.endIndex + 1] ?? 0))
    : 0
  const visibleTurnGroups = renderedTurnGroups
    .slice(virtualVisibleRange.startIndex, virtualVisibleRange.endIndex + 1)
    .map((group, visibleIndex) => {
      const renderedIndex = virtualVisibleRange.startIndex + visibleIndex
      return { group: lastGroup && renderedIndex === renderedTurnGroups.length - 1 ? lastGroup : group, renderedIndex }
    })
  const virtualExactVisibleRange = virtualizeTurnGroupsEnabled
    ? findChatVirtualVisibleRange(
      virtualRowOffsets,
      virtualRangeScrollTop,
      virtualViewport.height,
      0,
    )
    : virtualVisibleRange
  const virtualRunwayPx = Math.max(1, virtualViewport.height) * virtualScrollActivity.runwayViewports
  const virtualTrailingRunwayPx = Math.max(1, virtualViewport.height) * (
    virtualScrollActivity.isScrolling
      ? CHAT_VIRTUAL_TRAILING_RUNWAY_VIEWPORTS
      : CHAT_VIRTUAL_IDLE_RUNWAY_VIEWPORTS
  )
  const virtualPrefetchRange = virtualizeTurnGroupsEnabled
    ? findChatVirtualPrefetchRange(
      virtualRowOffsets,
      virtualRangeScrollTop,
      virtualViewport.height,
      virtualScrollActivity.direction === 'down' ? virtualTrailingRunwayPx : virtualRunwayPx,
      virtualScrollActivity.direction === 'up' ? virtualTrailingRunwayPx : virtualRunwayPx,
    )
    : virtualVisibleRange
  const virtualDataRange = {
    // Data preparation must always cover the mounted DOM overscan even when a
    // zero-height test/bootstrap viewport makes the velocity runway smaller.
    startIndex: Math.min(virtualPrefetchRange.startIndex, virtualVisibleRange.startIndex),
    endIndex: Math.max(virtualPrefetchRange.endIndex, virtualVisibleRange.endIndex),
  }
  const virtualExactVisibleTurnIndexes = renderedTurnGroups
    .slice(virtualExactVisibleRange.startIndex, virtualExactVisibleRange.endIndex + 1)
    .map((group) => group.userEntry.turnIndex)
  const virtualPrefetchBeforeTurnIndexes = renderedTurnGroups
    .slice(virtualDataRange.startIndex, virtualExactVisibleRange.startIndex)
    .map((group) => group.userEntry.turnIndex)
    .reverse()
  const virtualPrefetchAfterTurnIndexes = renderedTurnGroups
    .slice(virtualExactVisibleRange.endIndex + 1, virtualDataRange.endIndex + 1)
    .map((group) => group.userEntry.turnIndex)
  // The projection pump is serial. Put visible rows first, followed by the
  // nearest rows in the active direction, so a far trailing row can never
  // delay the row the user is about to reveal.
  const virtualPrefetchTurnIndexes = virtualScrollActivity.direction === 'down'
    ? [
        ...virtualExactVisibleTurnIndexes,
        ...virtualPrefetchAfterTurnIndexes,
        ...virtualPrefetchBeforeTurnIndexes,
      ]
    : [
        ...virtualExactVisibleTurnIndexes,
        ...virtualPrefetchBeforeTurnIndexes,
        ...virtualPrefetchAfterTurnIndexes,
      ]
  const virtualExactVisibleTurnIndexesSignature = virtualExactVisibleTurnIndexes.join(',')
  const virtualPrefetchTurnIndexesSignature = virtualPrefetchTurnIndexes.join(',')

  React.useEffect(() => {
    if (!virtualizeTurnGroupsEnabled || !virtualizeTurnGroups?.onVisibleTurnIndexesChange) return
    virtualizeTurnGroups.onVisibleTurnIndexesChange({
      visibleTurnIndexes: virtualExactVisibleTurnIndexes,
      prefetchTurnIndexes: virtualPrefetchTurnIndexes,
      direction: virtualScrollActivity.direction,
      isScrolling: virtualScrollActivity.isScrolling,
      layoutWidth: virtualViewport.width,
      includeAgentRunActions: !suppressAgentRunCopyButton,
    })
    // The signatures are the stable semantic dependencies; both arrays are
    // rebuilt from prefix-sum ranges on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    virtualExactVisibleTurnIndexesSignature,
    virtualPrefetchTurnIndexesSignature,
    virtualScrollActivity.direction,
    virtualScrollActivity.isScrolling,
    virtualViewport.width,
    suppressAgentRunCopyButton,
    virtualizeTurnGroups?.onVisibleTurnIndexesChange,
    virtualizeTurnGroupsEnabled,
  ])

  const restoreDisclosureAnchor = React.useCallback((container: HTMLElement) => {
    const anchor = disclosureAnchorRef.current
    if (!anchor) return false
    if (!anchor.element.isConnected) {
      disclosureAnchorRef.current = null
      return false
    }
    const delta = anchor.element.getBoundingClientRect().top - anchor.top
    if (Math.abs(delta) > 1 / 64) {
      container.scrollTop += delta
      recordScrollPosition(container)
    }
    return true
  }, [recordScrollPosition])

  const handleDisclosureToggle = React.useCallback((element: HTMLElement) => {
    // An explicit toggle is a reading action. Keep the control under the
    // pointer rather than moving the whole work log to follow the answer.
    disclosureAnchorRef.current = {
      element,
      top: element.getBoundingClientRect().top,
    }
    stopFollowing()
    // Publish the new alignment once, before the drawer begins animating.
    bumpVirtualRowMeasurementVersion((version) => version + 1)
    if (disclosureAnchorTimerRef.current !== null) clearTimeout(disclosureAnchorTimerRef.current)
    disclosureAnchorTimerRef.current = setTimeout(() => {
      disclosureAnchorTimerRef.current = null
      if (disclosureAnchorRef.current?.element !== element) return
      disclosureAnchorRef.current = null
      const container = scrollContainerRef.current
      // Collapsing back to the bottom should resume following future output.
      // An expanded log or a reader's scroll gesture keeps follow disabled.
      if (container && container.scrollHeight - container.clientHeight - container.scrollTop <= 1) {
        shouldAutoScrollRef.current = true
        syncVirtualViewport(container)
        bumpVirtualRowMeasurementVersion((version) => version + 1)
      }
    }, WORKED_DISCLOSURE_ANCHOR_MS)
  }, [stopFollowing, syncVirtualViewport])

  React.useEffect(() => () => {
    if (disclosureAnchorTimerRef.current !== null) clearTimeout(disclosureAnchorTimerRef.current)
    disclosureAnchorRef.current = null
  }, [])

  const handleVirtualRowMeasured = React.useCallback((
    key: string,
    height: number,
    options: ChatVirtualRowMeasureOptions,
  ) => {
    if (!Number.isFinite(height) || height < MIN_MEASURED_TURN_GROUP_HEIGHT_PX) return
    if (options.urgent) {
      const container = scrollContainerRef.current
      if (container && !restoreDisclosureAnchor(container)
        && scrollToBottomOnMount && shouldAutoScrollRef.current) {
        rejoinGlideRef.current = false
        pinToBottom(container)
      }
    }
    const nextHeight = Math.ceil(height)
    const nextMeasurement: ChatVirtualMeasuredHeightSnapshot = {
      height: nextHeight,
      measurementIdentity: options.measurementIdentity,
    }
    if (virtualScrollActivityRef.current.isScrolling && options.urgent !== true) {
      pendingVirtualRowMeasuredHeightByUserKeyRef.current.set(key, nextMeasurement)
      return
    }
    pendingVirtualRowMeasuredHeightByUserKeyRef.current.delete(key)
    const previousMeasurement = virtualRowMeasuredHeightByUserKeyRef.current.get(key)
    if (
      previousMeasurement?.measurementIdentity === nextMeasurement.measurementIdentity
      // These heights are already rounded. Dropping a one-pixel change leaves
      // the prefix sums and scroll anchor behind the visible row reservation.
      && previousMeasurement.height === nextMeasurement.height
    ) return
    virtualRowMeasuredHeightByUserKeyRef.current.set(key, nextMeasurement)
    bumpVirtualRowMeasurementVersion((version) => version + 1)
  }, [pinToBottom, restoreDisclosureAnchor, scrollToBottomOnMount])

  React.useLayoutEffect(() => {
    if (!virtualizeTurnGroupsEnabled) {
      previousVirtualLayoutRef.current = null
      return
    }
    const container = scrollContainerRef.current
    if (!container) return
    const previous = previousVirtualLayoutRef.current
    if (restoreDisclosureAnchor(container)) {
      // The explicit disclosure anchor owns this transition, including any
      // range/measurement commit that lands between animation frames.
    } else if (shouldRenderVirtualTail) {
      pinToBottom(container)
      syncVirtualViewport(container)
    } else if (previous && !shouldAutoScrollRef.current) {
      // A wheel delta may have landed before the scroll event. Read the live
      // offset so a simultaneous history prepend preserves that delta.
      const target = resolveChatVirtualAnchorScrollTop(
        { ...previous, scrollTop: Math.max(0, container.scrollTop) },
        virtualRowOffsets,
        virtualRowKeys,
      )
      if (target !== null && Math.abs(target - container.scrollTop) > 0.5) {
        container.scrollTop = target
        recordScrollPosition(container)
        syncVirtualViewport(container)
      }
    }
    previousVirtualLayoutRef.current = { offsets: virtualRowOffsets, rowKeys: virtualRowKeys }
  }, [
    pinToBottom,
    recordScrollPosition,
    syncVirtualViewport,
    shouldRenderVirtualTail,
    virtualizeTurnGroupsEnabled,
    virtualRowKeys,
    virtualRowOffsets,
    restoreDisclosureAnchor,
  ])

  const activeHistoricalAgentDeferral = suspendAgentContent ? undefined : deferHistoricalAgentContent
  const shouldDeferHistoricalAgentContent = Boolean(activeHistoricalAgentDeferral)
  const deferredAgentTailTurnGroups = activeHistoricalAgentDeferral
    ? clampPositiveInteger(
      activeHistoricalAgentDeferral.initialTailTurnGroups,
      MIN_DEFERRED_AGENT_TAIL_TURN_GROUPS,
      MIN_DEFERRED_AGENT_TAIL_TURN_GROUPS,
    )
    : 0
  const deferredAgentBatchSize = activeHistoricalAgentDeferral
    ? clampPositiveInteger(
      activeHistoricalAgentDeferral.batchSize,
      DEFAULT_DEFERRED_AGENT_BATCH_SIZE,
      1,
    )
    : DEFAULT_DEFERRED_AGENT_BATCH_SIZE
  const deferredAgentBatchDelayMs = activeHistoricalAgentDeferral
    ? clampPositiveInteger(
      activeHistoricalAgentDeferral.batchDelayMs,
      DEFAULT_DEFERRED_AGENT_BATCH_DELAY_MS,
      0,
    )
    : DEFAULT_DEFERRED_AGENT_BATCH_DELAY_MS
  const deferredAgentPlaceholderMinHeight =
    deferHistoricalAgentContent?.placeholderMinHeight ?? DEFAULT_DEFERRED_AGENT_PLACEHOLDER_MIN_HEIGHT
  const suspendedAgentPlaceholderMinHeight =
    suspendAgentContent?.placeholderMinHeight ?? DEFAULT_SUSPENDED_AGENT_PLACEHOLDER_MIN_HEIGHT
  const deferredAgentCandidateCount = shouldDeferHistoricalAgentContent
    ? Math.max(0, renderedTurnGroups.length - deferredAgentTailTurnGroups)
    : 0
  const hiddenDeferredAgentCount = useDeferredAgentContentHiddenCount({
    enabled: shouldDeferHistoricalAgentContent,
    candidateCount: deferredAgentCandidateCount,
    firstUserEntryKey: renderedTurnGroups[0]?.userEntry.key,
    tailTurnGroups: deferredAgentTailTurnGroups,
    batchSize: deferredAgentBatchSize,
    batchDelayMs: deferredAgentBatchDelayMs,
  })
  hiddenDeferredAgentCountRef.current = hiddenDeferredAgentCount

  const tailKey = lastGroup?.userEntry.key
  const handleTurnGroupMeasuredHeightChange = React.useCallback((key: string, height: number, measurementIdentity: string) => {
    if (!Number.isFinite(height) || height < MIN_MEASURED_TURN_GROUP_HEIGHT_PX) return
    const nextHeight = Math.ceil(height)
    if (virtualizeTurnGroupsEnabledRef.current && virtualScrollActivityRef.current.isScrolling) {
      pendingTurnGroupMeasuredHeightByUserKeyRef.current.set(key, { height: nextHeight, measurementIdentity })
      return
    }
    pendingTurnGroupMeasuredHeightByUserKeyRef.current.delete(key)
    const heightByUserKey = turnGroupMeasuredHeightByUserKeyRef.current
    const prevHeight = heightByUserKey.get(key)
    // Keep real one-pixel changes: these heights also reserve suspended turns
    // and background spacers. Stable effect keys and coalesced invalidation
    // break the measurement feedback loop without sacrificing layout accuracy.
    if (prevHeight === nextHeight) return
    heightByUserKey.set(key, nextHeight)
    // Coalesce reports, widening the scope if any older turn also resized.
    const queued = queuedMeasurementScope.current
    queuedMeasurementScope.current = key === tailKey && queued !== 'all' ? 'tail' : 'all'
    if (queued) return
    const lifecycle = turnGroupMeasurementLifecycleRef.current
    queueMicrotask(() => {
      if (turnGroupMeasurementLifecycleRef.current !== lifecycle) return
      const scope = queuedMeasurementScope.current
      queuedMeasurementScope.current = null
      if (scope) publishTurnMeasurements(scope)
    })
  }, [publishTurnMeasurements, tailKey])

  React.useLayoutEffect(() => () => {
    turnGroupMeasurementLifecycleRef.current += 1
    queuedMeasurementScope.current = null
  }, [])

  // Only content-visibility rows need a measurement when they enter the viewport.
  // Virtual and uncontained rows already report their own size on mount and resize.
  React.useEffect(() => {
    if (!containOffscreenTurnGroups || virtualizeTurnGroupsEnabled) return
    const container = scrollContainerRef.current
    if (!container || typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const element = entry.target as HTMLElement
          if (
            element.querySelector(
              '[data-chat-suspended-agent-content="true"],[data-chat-deferred-agent-content="true"]',
            )
          ) {
            continue
          }
          const key = getTurnGroupKeyFromElement(element)
          if (!key) continue
          handleTurnGroupMeasuredHeightChange(
            key,
            measureTurnGroupElementHeight(element),
            element.dataset.chatTurnMeasurementIdentity ?? '',
          )
        }
      },
      { root: container, rootMargin: '400px 0px' },
    )

    container
      .querySelectorAll<HTMLElement>('[data-chat-turn-offscreen-contained="true"]')
      .forEach((element) => observer.observe(element))

    return () => observer.disconnect()
  }, [containOffscreenTurnGroups, virtualizeTurnGroupsEnabled, handleTurnGroupMeasuredHeightChange, renderedTurnGroupKeysSignature])

  // ----- Scroll: handle user scroll events -----

  const handleScroll = React.useCallback(() => {
    const container = scrollContainerRef.current
    if (!container) return

    const top = container.scrollTop
    const delta = top - prevScrollTopRef.current
    prevScrollTopRef.current = top
    const expected = lastProgrammaticScrollTopRef.current
    lastProgrammaticScrollTopRef.current = null
    if (expected !== null && Math.abs(top - expected) <= 0.5) return
    if (isRestoringRef.current) cancelTranscriptScrollRestore()
    disclosureAnchorRef.current = null

    if (virtualizeTurnGroupsEnabledRef.current) {
      const timestamp = performance.now()
      const previousSample = virtualScrollSampleRef.current
      if (previousSample && Math.abs(top - previousSample.scrollTop) > 0.5) {
        const elapsedMs = Math.max(1, timestamp - previousSample.timestamp)
        markVirtualScrollActive(
          top < previousSample.scrollTop ? 'up' : 'down',
          Math.abs(top - previousSample.scrollTop) / elapsedMs,
        )
      }
      virtualScrollSampleRef.current = { scrollTop: top, timestamp }
      // Scroll events can outnumber display refreshes. Publish at most one
      // viewport snapshot per frame so React never performs redundant range
      // calculations for positions the user could not have seen.
      scheduleVirtualViewportSync(container)
    }

    if (delta < 0) {
      // Even a small upward gesture must win over the streaming loop.
      stopFollowing()
    } else if (shouldAutoScrollRef.current) {
      if (getDistanceFromBottom(container) > getVisualBottomZonePx(container)) stopFollowing()
    } else {
      // Only a deliberate downward gesture can rejoin short of the true end.
      // Let the streaming loop close the remaining gap after the gesture.
      downwardTravelSinceDetachRef.current += delta
      const distance = getDistanceFromBottom(container)
      const nearStreamingTail = isStreamingRef.current
        && downwardTravelSinceDetachRef.current >= REJOIN_MIN_DOWNWARD_TRAVEL_PX
        && distance <= getVisualBottomZonePx(container)
      if (distance <= HARD_BOTTOM_PX || nearStreamingTail) {
        shouldAutoScrollRef.current = true
        downwardTravelSinceDetachRef.current = 0
        rejoinGlideRef.current = isStreamingRef.current && distance > 0.5
      }
    }

    // Only deferred non-virtual rows need a live DOM anchor.
    if (!virtualizeTurnGroupsEnabledRef.current && renderWindowTurnCountRef.current === null
      && hiddenDeferredAgentCountRef.current > 0) {
      transcriptScrollAnchorRef.current = readTranscriptScrollAnchor(container)
    }
  }, [
    cancelTranscriptScrollRestore,
    markVirtualScrollActive,
    scheduleVirtualViewportSync,
    stopFollowing,
  ])

  // Wheel-up is unambiguous user intent to leave the bottom: it fires before
  // the scroll position changes and is never produced by the programmatic
  // scrollers, so it can break follow mode without any position bookkeeping —
  // even while the streaming loop is writing scrollTop every frame.
  const handleWheel = React.useCallback((event: WheelEvent) => {
    // Pinch-zoom and ctrl+wheel zoom arrive as wheel events with ctrlKey set;
    // they express zoom intent, not scroll intent.
    if (event.ctrlKey) return
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
    disclosureAnchorRef.current = null
    cancelTranscriptScrollRestore()
    markVirtualScrollActive(
      event.deltaY < 0 ? 'up' : 'down',
      Math.abs(event.deltaY) / 16,
    )
    if (event.deltaY >= 0) return
    const container = scrollContainerRef.current
    if (!container) return
    // With no scrollable overflow there is nothing to disengage from, and no
    // scroll event would ever fire to re-arm follow mode.
    if (container.scrollHeight - container.clientHeight <= 1) return
    // A wheel-up consumed by a nested scrollable (an expanded terminal/diff/task
    // pane mid-scroll) does not move the transcript. Only when every scrollable
    // between the target and the container is already at its top does scroll
    // chaining reach the transcript and express intent to leave the bottom.
    for (
      let node = event.target instanceof Element ? event.target : null;
      node && node !== container;
      node = node.parentElement
    ) {
      if (node.scrollTop > 0) {
        const { overflowY } = getComputedStyle(node)
        if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return
      }
    }
    stopFollowing()
  }, [cancelTranscriptScrollRestore, markVirtualScrollActive, stopFollowing])

  const handlePointerDown = React.useCallback(() => {
    disclosureAnchorRef.current = null
    cancelTranscriptScrollRestore()
  }, [cancelTranscriptScrollRestore])

  React.useEffect(() => {
    const container = scrollContainerRef.current
    if (!container) return

    prevScrollTopRef.current = container.scrollTop
    container.addEventListener('scroll', handleScroll, { passive: true })
    container.addEventListener('wheel', handleWheel, { passive: true })
    container.addEventListener('pointerdown', handlePointerDown, { passive: true })

    return () => {
      container.removeEventListener('scroll', handleScroll)
      container.removeEventListener('wheel', handleWheel)
      container.removeEventListener('pointerdown', handlePointerDown)
    }
  }, [handlePointerDown, handleScroll, handleWheel, showEmptyState])

  // Share one viewport observer between virtualization and bottom following.
  React.useLayoutEffect(() => {
    const container = scrollContainerRef.current
    if (!container || (!virtualizeTurnGroupsEnabled && !scrollToBottomOnMount)) return
    if (virtualizeTurnGroupsEnabled) syncVirtualViewport(container)
    else pinToBottom(container)

    if (typeof ResizeObserver === 'undefined') return
    let height = container.clientHeight
    const observer = new ResizeObserver(() => {
      const nextHeight = container.clientHeight
      if (scrollToBottomOnMount && nextHeight !== height) pinToBottom(container)
      height = nextHeight
      syncVirtualViewport(container)
    })
    observer.observe(container, { box: 'border-box' })
    return () => observer.disconnect()
  }, [pinToBottom, scrollToBottomOnMount, showEmptyState, syncVirtualViewport, virtualizeTurnGroupsEnabled])

  React.useLayoutEffect(() => {
    const container = scrollContainerRef.current
    if (!container || !scrollToBottomOnMount) return
    let frame: number | null = null
    const observer = new MutationObserver((mutations) => {
      if (!shouldAutoScrollRef.current || rejoinGlideRef.current) return
      // Hidden tabs have no animation loop to follow text growth.
      if (isDocumentHidden()) {
        if (mutations.some(m => m.type === 'characterData' || m.addedNodes.length)) pinToBottom(container)
      } else if (frame === null && mutations.some(m => m.addedNodes.length)) {
        frame = requestAnimationFrame(() => {
          frame = null
          // A wheel gesture may have detached the reader since this was queued.
          pinToBottom(container)
        })
      }
    })
    observer.observe(container, { childList: true, subtree: true, characterData: true })
    const handleVisibilityChange = () => {
      if (!isDocumentHidden()) pinToBottom(container)
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      if (frame !== null) cancelAnimationFrame(frame)
      observer.disconnect()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [pinToBottom, scrollToBottomOnMount, showEmptyState])

  React.useLayoutEffect(() => {
    const container = scrollContainerRef.current
    if (!container) return

    const nextContinuityState: TranscriptLayoutContinuityState = {
      renderWindowTurnCount,
      hiddenDeferredAgentCount,
      agentContentSuspended: Boolean(suspendAgentContent),
    }
    const previousContinuityState = previousLayoutContinuityStateRef.current
    previousLayoutContinuityStateRef.current = nextContinuityState

    // The virtual layout owns prepend/measurement anchoring with prefix-sum
    // arithmetic. Running the legacy DOM-anchor settle loop as well would make
    // two independent systems write scrollTop for the same layout change.
    if (virtualizeTurnGroupsEnabled) return

    if (shouldRestoreTranscriptLayoutContinuity(previousContinuityState, nextContinuityState)) {
      // Entering background suspend (no render window): the per-scroll anchor scan
      // is skipped during steady-state foreground scrolling, so capture the user's
      // settled position now before restoring. A background tab is not being
      // scrolled, so reading current scroll here is correct. Render-window and
      // deferred-mount transitions keep their already-fresh anchor untouched.
      if (
        nextContinuityState.agentContentSuspended &&
        !previousContinuityState?.agentContentSuspended &&
        nextContinuityState.renderWindowTurnCount === null
      ) {
        transcriptScrollAnchorRef.current = readTranscriptScrollAnchor(container)
      }
      const anchor = transcriptScrollAnchorRef.current
      if (anchor && restoreTranscriptScrollAnchor(container, anchor)) {
        recordScrollPosition(container)
        shouldAutoScrollRef.current = anchor.kind === 'bottom'

        // Re-assert across the settle window: off-screen turns finish laying out
        // (intrinsic-size estimate -> real height) over the next few frames and
        // would otherwise drift the anchor. Re-apply until the position holds for
        // two consecutive frames or the window elapses.
        if (restoreSettleRafRef.current !== null) {
          cancelAnimationFrame(restoreSettleRafRef.current)
        }
        isRestoringRef.current = true
        let frames = 0
        let stableFrames = 0
        let lastTop = container.scrollTop
        const MAX_SETTLE_FRAMES = 6
        const step = () => {
          restoreSettleRafRef.current = null
          const live = scrollContainerRef.current
          if (!live || !restoreTranscriptScrollAnchor(live, anchor)) {
            isRestoringRef.current = false
            return
          }
          const top = live.scrollTop
          lastProgrammaticScrollTopRef.current = top
          frames += 1
          stableFrames = Math.abs(top - lastTop) <= 1 ? stableFrames + 1 : 0
          lastTop = top
          prevScrollTopRef.current = top
          if (stableFrames >= 2 || frames >= MAX_SETTLE_FRAMES) {
            isRestoringRef.current = false
            return
          }
          restoreSettleRafRef.current = requestAnimationFrame(step)
        }
        restoreSettleRafRef.current = requestAnimationFrame(step)
        return
      }
    }

    if (renderWindowTurnCount === null && transcriptScrollAnchorRef.current === null && container.scrollTop > 0) {
      transcriptScrollAnchorRef.current = readTranscriptScrollAnchor(container)
    }
  }, [
    hiddenDeferredAgentCount,
    recordScrollPosition,
    renderWindowTurnCount,
    renderedTurnGroups,
    suspendAgentContent,
    virtualizeTurnGroupsEnabled,
  ])

  React.useEffect(
    () => cancelTranscriptScrollRestore,
    [cancelTranscriptScrollRestore],
  )

  React.useEffect(() => {
    prevUserMessageCountRef.current = userMessageEntries.length
  }, [userMessageEntries.length])

  // ----- Scroll: auto-scroll during streaming -----

  // Follow the drawer's height in its animation callback, without a second
  // easing loop chasing it. Existing virtualization still measures each row.
  const beginDisclosureAnimation = React.useCallback(() => {
    const id = Symbol('disclosure')
    disclosureAnimationsRef.current.add(id)
    let following = isStreamingRef.current && shouldAutoScrollRef.current
    const update = () => {
      const container = scrollContainerRef.current
      if (!shouldAutoScrollRef.current) following = false
      if (!following || !container || isRestoringRef.current) return
      container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
      recordScrollPosition(container)
    }
    return {
      update,
      finish: () => { disclosureAnimationsRef.current.delete(id) },
    }
  }, [recordScrollPosition])

  React.useEffect(() => {
    if (!isStreaming) return
    const container = scrollContainerRef.current
    if (!container) return

    let rafId: number

    const loop = () => {
      if (!shouldAutoScrollRef.current || disclosureAnimationsRef.current.size > 0) {
        rafId = requestAnimationFrame(loop)
        return
      }

      const target = container.scrollHeight - container.clientHeight
      const current = container.scrollTop
      const distance = target - current
      if (distance > 0.5) {
        // Ease toward the bottom, but never trail it by more than the
        // visual-bottom zone: past that, freshly streamed lines would be
        // drawn behind the composer while the easing catches up.
        container.scrollTop = Math.max(
          current + distance * 0.25,
          target - getVisualBottomZonePx(container),
        )
        recordScrollPosition(container)
      }
      // The glide after a rejoin is over once the bottom is reached; the
      // regular bottom snaps take over from here.
      if (target - container.scrollTop <= 0.5) rejoinGlideRef.current = false

      rafId = requestAnimationFrame(loop)
    }

    rafId = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(rafId)
      // With no loop left to finish it, an unfinished glide hands back to the
      // regular bottom snaps.
      rejoinGlideRef.current = false
    }
  }, [isStreaming, recordScrollPosition, showEmptyState])

  // ----- Editing state context -----

  const [editingState, setEditingState] = React.useState<{ key: string | null; index: number | null }>({
    key: null,
    index: null,
  })
  const [requestedEdit, setRequestedEdit] = React.useState<{ key: string; nonce: number }>()
  const editRequestSequence = React.useRef(0)
  const acknowledgeEditRequest = React.useCallback((nonce: number) => {
    setRequestedEdit((current) => current?.nonce === nonce ? undefined : current)
  }, [])
  const requestEditMessage = React.useCallback((key: string) => {
    const entry = userMessageEntries.find((candidate) => candidate.key === key)
    if (!entry) return
    // Requests address transcript entries; the editor uses the rendered row key.
    setRequestedEdit({ key: `user-${key}`, nonce: ++editRequestSequence.current })
    const container = scrollContainerRef.current
    if (container) {
      const index = renderedTurnGroups.findIndex((group) => group.userEntry.turnIndex === entry.turnIndex)
      if (index >= 0 && virtualizeTurnGroupsEnabled) {
        container.scrollTop = virtualRowOffsets[index] ?? 0
      } else {
        const element = container.querySelector<HTMLElement>(`[data-message-key="user-${CSS.escape(key)}"]`)
        element?.scrollIntoView({ block: 'center' })
      }
      container.dispatchEvent(new Event('scroll'))
    }
  }, [userMessageEntries, renderedTurnGroups, virtualizeTurnGroupsEnabled, virtualRowOffsets])

  const setEditingStateStable = React.useCallback(
    (state: { key: string | null; index: number | null }) => {
      setEditingState((prev) => {
        if (prev.key === state.key && prev.index === state.index) {
          return prev
        }
        return state
      })
    },
    [],
  )

  const editingContextValue = React.useMemo<ChatMessageEditingState>(
    () => ({
      editingKey: editingState.key,
      editingIndex: editingState.index,
      setEditingState: setEditingStateStable,
      requestedEdit,
      requestEditMessage,
      acknowledgeEditRequest,
      canEditMessage: (key) => userMessageEntries.some((entry) => entry.key === key),
    }),
    [editingState, setEditingStateStable, requestedEdit, requestEditMessage, acknowledgeEditRequest, userMessageEntries],
  )

  const undoBaselineContextValue = React.useMemo(
    () => ({
      baseline: undoBaseline,
      setBaseline: setUndoBaseline,
    }),
    [undoBaseline],
  )

  // ----- AgentStreamingContext -----

  const lastAgentRunKey = React.useMemo(() => {
    if (placeholderTurnIndex !== undefined && placeholderTurnIndex !== liveTurnIndex
      && !groupedRuns.find(run => run.turnIndex === placeholderTurnIndex)?.items.length) {
      return 'agent-pending-agent-run'
    }
    const last = live ?? groupedRuns.at(-1)
    return last ? `agent-${last.key}` : null
  }, [placeholderTurnIndex, groupedRuns, live, liveTurnIndex])

  const planningStatusOverride = React.useMemo(
    () => computePlanningStatusOverride(isCompacting, isStreaming, agentRunEntries),
    [isStreaming, isCompacting, agentRunEntries],
  )

  // A pending user /compact turn can only compact: the planning gap (which is
  // long when the session must respawn on a resumed conversation) renders the
  // compaction divider the real row will replace, never the "Thinking" shimmer.
  const isAwaitingCompaction =
    (isAwaitingAgentEvent || isStreaming) &&
    userMessageEntries[userMessageEntries.length - 1]?.text.trim() === '/compact'

  const agentStreamingContextValue = React.useMemo<AgentStreamingContextValue>(
    () => ({
      isAwaitingAgentEvent,
      isStreaming,
      isCompacting,
      isAwaitingCompaction,
      lastAgentRunKey,
      planningStatusOverride,
      itemAnimations,
    }),
    [
      isAwaitingAgentEvent,
      isStreaming,
      isCompacting,
      isAwaitingCompaction,
      lastAgentRunKey,
      planningStatusOverride,
      itemAnimations,
    ],
  )

  const shouldAnimateFirstUserMessageEntrance =
    sessionLifecycle?.phase === 'preflighting' ||
    sessionLifecycle?.phase === 'submitted' ||
    sessionLifecycle?.phase === 'streaming' ||
    isAwaitingAgentEvent ||
    isStreaming
  if (userMessageEntries.length === 0) {
    firstUserMessageEntranceKeyRef.current = null
  } else if (
    visualStyle === 'inline-start' &&
    shouldAnimateFirstUserMessageEntrance &&
    prevUserMessageCountRef.current === 0 &&
    userMessageEntries.length === 1 &&
    firstUserMessageEntranceKeyRef.current === null
  ) {
    firstUserMessageEntranceKeyRef.current = userMessageEntries[0].key
  }
  const firstUserMessageEntranceKey = firstUserMessageEntranceKeyRef.current

  return (
    <ChatMessageEditingContext.Provider value={editingContextValue}>
      <UserMessageEditingStateContext.Provider value={editingStateContextValue}>
        <UndoBaselineContext.Provider value={undoBaselineContextValue}>
          <AgentStreamingContext.Provider value={agentStreamingContextValue}>
            <TranscriptLayoutAnimationContext.Provider value={beginDisclosureAnimation}>
            <div className="relative flex h-full w-full flex-col overflow-x-hidden">
              <div className="flex min-h-0 flex-1 flex-col">
                {showEmptyState ? (
                  <div
                    className={clsx(
                      'min-h-0 flex-1',
                      visualStyle === 'inline-start'
                        && 'mx-auto w-full max-w-3xl px-4 pb-[var(--chat-transcript-bottom-inset,6rem)]',
                    )}
                  >
                    {renderEmptyState ? renderEmptyState() : <ChatEmptyState />}
                  </div>
                ) : (
                  <div
                    ref={scrollContainerRef}
                    data-streaming-style-part="chat-scroll-container"
                    className={clsx(
                      'flex-1 overflow-y-auto overflow-x-hidden scrollbar-transparent',
                      visualStyle === 'inline-start' && 'px-4 pt-0 pb-[var(--chat-transcript-bottom-inset,6rem)]',
                    )}
                    style={{
                      overflowAnchor: 'none',
                      scrollbarGutter: 'stable',
                    }}
                  >
                    <div
                      className={
                        visualStyle === 'inline-start'
                          ? 'mx-auto w-full max-w-3xl'
                          : 'px-1 -mr-2 w-[calc(100%+8px)]'
                      }
                    >
                      {hiddenTurnGroupCount > 0 ? (
                        <div
                          data-chat-transcript-render-window="true"
                          data-chat-transcript-hidden-turn-group-count={hiddenTurnGroupCount}
                          data-chat-transcript-render-window-spacer-height={renderWindowSpacerHeight}
                          className="relative shrink-0 overflow-hidden text-xs leading-5 text-neutral-400 dark:text-neutral-500"
                          style={{ height: renderWindowSpacerHeight }}
                        >
                          <div className={visualStyle === 'inline-start' ? 'px-2 py-3' : 'px-2 py-2'}>
                            {renderWindow?.label ?? `${hiddenTurnGroupCount} older turns not mounted while this chat is in the background.`}
                          </div>
                        </div>
                      ) : null}
                      {virtualTopSpacerHeight > 0 ? (
                        <div
                          aria-hidden="true"
                          data-chat-virtual-top-spacer="true"
                          style={{ height: virtualTopSpacerHeight }}
                        />
                      ) : null}
                      {visibleTurnGroups.map(({ group, renderedIndex }) => {
                        const index = hiddenTurnGroupCount + renderedIndex
                        const isLastGroup = renderedIndex === renderedTurnGroups.length - 1
                        const modelChangeEvent = modelChangeEventsByUserKey.get(group.userEntry.key)
                        const deferAgentContent =
                          hiddenDeferredAgentCount > 0 &&
                          renderedIndex < hiddenDeferredAgentCount
                        const agentContentPlaceholderKind: AgentContentPlaceholderKind | null = suspendAgentContent
                          ? 'suspended'
                          : deferAgentContent ? 'deferred' : null
                        const agentContentPlaceholderMinHeight = agentContentPlaceholderKind === 'suspended'
                          ? virtualRows[renderedIndex]?.projectionPlaceholderHeight !== undefined
                            ? `${Math.ceil(virtualRows[renderedIndex]!.projectionPlaceholderHeight!)}px`
                            : suspendedAgentPlaceholderMinHeight
                          : deferredAgentPlaceholderMinHeight
                        const content = (
                          <>
                            {modelChangeEvent ? (
                              <ModelChangeDivider
                                event={modelChangeEvent}
                                visualStyle={visualStyle}
                              />
                            ) : null}
                            <MemoizedTurnGroupContent
                              group={group}
                              measurementIdentity={virtualRows[renderedIndex]?.measurementIdentity ?? group.userEntry.key}
                              lastRunFileChanges={
                                isLastGroup && group.agentItem && !agentContentPlaceholderKind
                                  ? collectChatFileChanges(group.agentItem.entry.items)
                                  : undefined
                              }
                              index={index}
                              editingIndex={editingState.index}
                              undoBaseline={undoBaseline}
                              visualStyle={visualStyle}
                              isLastGroup={isLastGroup}
                              containOffscreenTurnGroups={
                                containOffscreenTurnGroups && !virtualizeTurnGroupsEnabled
                              }
                              measuredIntrinsicHeight={turnGroupMeasuredHeightByUserKeyRef.current.get(
                                group.userEntry.key,
                              )}
                              agentContentPlaceholderKind={agentContentPlaceholderKind}
                              agentContentPlaceholderMinHeight={agentContentPlaceholderMinHeight}
                              animateUserMessageEntrance={group.userEntry.key === firstUserMessageEntranceKey}
                              onUndoFileChanges={onUndoFileChanges}
                              onReviewFileChanges={onReviewFileChanges}
                              fileChangeSummaryActionsDisabled={fileChangeSummaryActionsDisabled}
                              suppressAgentRunCopyButton={suppressAgentRunCopyButton}
                              onTurnGroupMeasuredHeightChange={handleTurnGroupMeasuredHeightChange}
                              renderUserMessage={renderUserMessage}
                              renderAgentItem={renderAgentItem}
                            />
                          </>
                        )
                        return virtualizeTurnGroupsEnabled ? (
                          <ChatVirtualMeasuredRow
                            key={`turn-${group.userEntry.key}`}
                            rowKey={group.userEntry.key}
                            reservedHeight={
                              virtualRowHeights[renderedIndex]
                              ?? virtualRows[renderedIndex]?.estimatedHeight
                              ?? 0
                            }
                            projectionPlaceholderHeight={
                              virtualRows[renderedIndex]?.projectionPlaceholderHeight
                            }
                            projectionPlaceholderContentHeight={
                              virtualRows[renderedIndex]?.projectionPlaceholderContentHeight
                            }
                            measurementIdentity={
                              virtualRows[renderedIndex]?.measurementIdentity
                              ?? group.userEntry.key
                            }
                            allowOverflow={
                              // The first message travels outside its reserved row.
                              // Keep that path open across host acceptance/cleanup;
                              // restore clipping before any following turn appears.
                              isLastGroup && (
                                isStreaming || group.userEntry.key === firstUserMessageEntranceKey
                              )
                            }
                            anchorToBottom={
                              shouldRenderVirtualTail
                              && virtualTotalHeight > virtualViewport.height
                              && virtualRowMeasuredHeightByUserKeyRef.current.get(group.userEntry.key)
                                ?.measurementIdentity === virtualRows[renderedIndex]?.measurementIdentity
                            }
                            isTail={isLastGroup && shouldRenderVirtualTail}
                            onMeasure={handleVirtualRowMeasured}
                            onDisclosureToggle={handleDisclosureToggle}
                          >
                            {content}
                          </ChatVirtualMeasuredRow>
                        ) : (
                          <React.Fragment key={`turn-${group.userEntry.key}`}>
                            {content}
                          </React.Fragment>
                        )
                      })}
                      {virtualBottomSpacerHeight > 0 ? (
                        <div
                          aria-hidden="true"
                          data-chat-virtual-bottom-spacer="true"
                          style={{ height: virtualBottomSpacerHeight }}
                        />
                      ) : null}
                    </div>
                  </div>
                )}
              </div>
            </div>
            </TranscriptLayoutAnimationContext.Provider>
          </AgentStreamingContext.Provider>
        </UndoBaselineContext.Provider>
      </UserMessageEditingStateContext.Provider>
    </ChatMessageEditingContext.Provider>
  )
}
