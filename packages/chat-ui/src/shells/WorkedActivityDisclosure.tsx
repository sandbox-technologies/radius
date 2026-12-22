import { isDocumentHidden } from '../helpers/isDocumentHidden'
import * as React from 'react'
import clsx from 'clsx'
import { useReducedMotion } from 'framer-motion'
import { ChevronRight } from 'lucide-react'
import type { AgentEventItem } from '@inspector/chat-core'
import { TranscriptPlaybackContext } from '../contexts/TranscriptPlaybackContext'
import { ChatVirtualRowGeometryContext } from '../contexts/ChatVirtualRowGeometryContext'
import { formatDurationShort } from '../helpers/streamingTextUtils'

const CLOSE_UNMOUNT_FALLBACK_MS = 220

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
    // A tool can outlive the following prose; otherwise the prose's start closes
    // the work interval independently of provider hooks and turn finalization.
    completedAtMs = Math.max(completedAtMs ?? finalAnswerStartedAtMs, finalAnswerStartedAtMs)
  }

  return { startedAtMs, completedAtMs }
}

export type WorkDisclosureSegment =
  | { kind: 'work'; key: string; node: React.ReactNode }
  | { kind: 'pinned'; key: string; node: React.ReactNode; className?: string; isCompaction?: boolean }

export const WorkedActivityDisclosure: React.FC<{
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
  const initialOpen = defaultOpen || hasError
  const [open, setOpen] = React.useState(initialOpen)
  const [mounted, setMounted] = React.useState(initialOpen)
  const [expanded, setExpanded] = React.useState(initialOpen)
  const [settledClosed, setSettledClosed] = React.useState(false)
  const playback = React.useContext(TranscriptPlaybackContext)
  const reducedMotion = useReducedMotion()
  const openRef = React.useRef(initialOpen)
  const mountedRef = React.useRef(initialOpen)
  const settledClosedRef = React.useRef(false)
  const openFrameRef = React.useRef<number | null>(null)
  const unmountTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const [activeNowMs, setActiveNowMs] = React.useState<number | undefined>(() => (isActive ? Date.now() : undefined))
  const virtualRowGeometry = React.useContext(ChatVirtualRowGeometryContext)
  const beginDisclosureTransition = virtualRowGeometry?.beginDisclosureTransition

  const cancelPendingAnimation = React.useCallback(() => {
    if (openFrameRef.current !== null) {
      cancelAnimationFrame(openFrameRef.current)
      openFrameRef.current = null
    }
    if (unmountTimerRef.current !== null) {
      clearTimeout(unmountTimerRef.current)
      unmountTimerRef.current = null
    }
  }, [])

  React.useEffect(() => cancelPendingAnimation, [cancelPendingAnimation])

  const clearSettledClosed = React.useCallback(() => {
    if (!settledClosedRef.current) return
    settledClosedRef.current = false
    setSettledClosed(false)
  }, [])

  // A hidden document runs no CSS transitions, so an in-flight collapse would
  // otherwise resume on the first frame after tab return. Immediately unmount
  // the collapsed body when hidden while keeping reopening animated on return.
  const settleClosedNow = React.useCallback(() => {
    cancelPendingAnimation()
    const wasOpen = openRef.current
    const wasMounted = mountedRef.current
    if (wasOpen) {
      openRef.current = false
      beginDisclosureTransition?.()
      setOpen(false)
    } else if (wasMounted) {
      beginDisclosureTransition?.()
    }
    setExpanded(false)
    if (wasMounted) {
      mountedRef.current = false
      setMounted(false)
    }
    if (!settledClosedRef.current) {
      settledClosedRef.current = true
      setSettledClosed(true)
    }
  }, [beginDisclosureTransition, cancelPendingAnimation])

  const openBody = React.useCallback((instant: boolean) => {
    cancelPendingAnimation()
    clearSettledClosed()
    openRef.current = true
    setOpen(true)
    if (instant) {
      mountedRef.current = true
      setMounted(true)
      setExpanded(true)
      return
    }
    if (!mountedRef.current) {
      mountedRef.current = true
      setMounted(true)
      setExpanded(false)
      openFrameRef.current = requestAnimationFrame(() => {
        openFrameRef.current = null
        if (openRef.current) setExpanded(true)
      })
    } else {
      setExpanded(true)
    }
  }, [cancelPendingAnimation, clearSettledClosed])

  const closeBody = React.useCallback((instant: boolean) => {
    cancelPendingAnimation()
    if (instant) {
      settleClosedNow()
      return
    }
    openRef.current = false
    setOpen(false)
    setExpanded(false)
    if (mountedRef.current) {
      unmountTimerRef.current = setTimeout(() => {
        unmountTimerRef.current = null
        if (!openRef.current && mountedRef.current) {
          mountedRef.current = false
          setMounted(false)
        }
      }, CLOSE_UNMOUNT_FALLBACK_MS)
    }
  }, [cancelPendingAnimation, settleClosedNow])

  // Active or errored work stays expanded. When active work settles, prose is
  // already rendered in its own chronological block outside this disclosure, so
  // the drawer collapses immediately with a pure CSS grid-template-rows transition.
  React.useEffect(() => {
    if (isActive || hasError) {
      if (!openRef.current) beginDisclosureTransition?.()
      openBody(true)
      return
    }

    const instant = Boolean(reducedMotion) || isDocumentHidden()
    if (openRef.current) {
      beginDisclosureTransition?.()
      closeBody(instant)
      return
    }
    if (mountedRef.current && instant) {
      settleClosedNow()
    }
  }, [beginDisclosureTransition, closeBody, hasError, isActive, openBody, reducedMotion, settleClosedNow])

  React.useEffect(() => {
    if (isActive || hasError || typeof document === 'undefined') return undefined
    const handleVisibilityChange = () => {
      if (!isDocumentHidden()) return
      if (!openRef.current && mountedRef.current) settleClosedNow()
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

  // The disclosure supplies its own bottom inset. Keep the item padding
  // between events and before pinned segments, but never double it at the end.
  const renderWorkBody = (segment: WorkDisclosureSegment) => (
    <div className={clsx('mt-2', bodyClassName)}>
      <div className={clsx(
        'space-y-1',
        segment === segments.at(-1) && '[&>[data-chat-agent-item-key]:last-child]:pb-0',
      )}>
        {segment.node}
      </div>
    </div>
  )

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
          className="group/work flex w-fit max-w-full cursor-pointer cursor-interaction items-center gap-1 text-left text-sm leading-5 text-neutral-500 transition-colors hover:text-neutral-800 focus-visible:outline-none dark:text-neutral-500 dark:hover:text-neutral-100"
          onClick={(event) => {
            const nextOpen = !openRef.current
            virtualRowGeometry?.syncDisclosureState(event.currentTarget.parentElement ?? event.currentTarget, nextOpen)
            const instant = Boolean(reducedMotion) || isDocumentHidden()
            if (nextOpen) {
              openBody(instant)
            } else {
              closeBody(instant)
            }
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
          className="flex w-fit max-w-full items-center gap-1 text-sm leading-5 text-neutral-500 dark:text-neutral-500"
        >
          <span data-streaming-style-part="worked-disclosure-title" className="min-w-0 truncate font-normal">
            {label}
          </span>
        </div>
      )}

      {/* One header, multiple body segments. Work segments collapse as a CSS
          grid drawer (shared toggle); pinned reply bubbles stay visible in arrival order. */}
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
              {renderWorkBody(segment)}
            </div>
          </div>
        ) : (mounted || isActive) ? (
          <div
            key={segment.key}
            data-streaming-style-part="worked-disclosure-body"
            style={{
              display: 'grid',
              gridTemplateRows: expanded ? '1fr' : '0fr',
              opacity: expanded ? 1 : 0,
            }}
            className={clsx(
              !reducedMotion && !settledClosed && (
                expanded
                  ? 'transition-[grid-template-rows,opacity] duration-[220ms] ease-[cubic-bezier(0.33,1,0.68,1)]'
                  : 'transition-[grid-template-rows,opacity] duration-[150ms] ease-[cubic-bezier(0.33,1,0.68,1)]'
              ),
            )}
            onTransitionEnd={(event) => {
              if (
                event.target === event.currentTarget &&
                event.propertyName === 'grid-template-rows' &&
                !openRef.current
              ) {
                cancelPendingAnimation()
                mountedRef.current = false
                setMounted(false)
              }
            }}
          >
            <div style={{ minHeight: 0, overflow: 'hidden' }}>
              {renderWorkBody(segment)}
            </div>
          </div>
        ) : null,
      )}
    </div>
  )
}
