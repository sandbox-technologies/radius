/**
 * PlanningTransition - Handles smooth crossfade between "Thinking" and actual content
 *
 * This component provides a seamless transition where:
 * 1. "Thinking" is shown while waiting for agent events
 * 2. When content arrives, "Thinking" fades out
 * 3. New content fades in over the planning view
 * 4. During gaps (streaming but no active work), "Thinking" fades back in
 *
 * Design split (derive vs. synchronize):
 *   - WHETHER planning should be visible is a pure function of the inputs:
 *     `planningVisibleAtRest = !hasContent || isAwaitingMore`. That is derived
 *     during render — not mirrored into state via an effect.
 *   - The only stateful parts are the *animations*, which are inherently about
 *     time passing (an external concern): an exit-linger so the block fades out
 *     instead of popping, and one-shot enter/content fade-in classes. Those live
 *     in the effect below, keyed on the derived target's transitions.
 */
import * as React from 'react'

import clsx from 'clsx'

import { ContextCompactionDivider } from './ContextCompactionDivider'
import { PlanningView } from './PlanningView'
import { AgentStreamingContext } from '../contexts/AgentStreamingContext'
import { PendingCompactionDivider } from '../tools/Compaction'

const TRANSITION_MS = 150

interface PlanningTransitionProps {
  /** The actual content to render (rendered agent items) */
  children: React.ReactNode
  /** Whether there is actual content to show */
  hasContent: boolean
  /** Whether we're in a gap waiting for more content */
  isAwaitingMore?: boolean
  hasLiveActivity?: boolean
  /** Shell class for the pending view. Match this to the first content shell to avoid vertical jumps. */
  planningShellClassName?: string
  planningShellStyle?: React.CSSProperties
}

export const PlanningTransition: React.FC<PlanningTransitionProps> = ({
  children,
  hasContent,
  isAwaitingMore = false,
  hasLiveActivity = false,
  planningShellClassName,
  planningShellStyle,
}) => {
  const { isStreaming, isCompacting, isAwaitingCompaction, planningStatusOverride } = React.useContext(AgentStreamingContext)

  // Derived: the planning block is visible at rest whenever we have nothing
  // concrete to show yet, or we're back in a gap waiting for the next step.
  const planningVisibleAtRest = !hasContent || isAwaitingMore

  // Animation-only state. `exiting` keeps the planning block mounted for one
  // fade-out after it should logically disappear; `entering` / `contentAnimating`
  // are one-shot fade-in flags. None of these decide visibility on their own.
  const [exiting, setExiting] = React.useState(false)
  const [entering, setEntering] = React.useState(false)
  const [contentAnimating, setContentAnimating] = React.useState(false)

  const transitionTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const hadContentOnMount = React.useRef(hasContent)
  const prevHasContent = React.useRef(hasContent)
  const prevPlanningVisibleAtRest = React.useRef(planningVisibleAtRest)

  const clearTransitionTimeout = React.useCallback(() => {
    if (transitionTimeoutRef.current) {
      clearTimeout(transitionTimeoutRef.current)
      transitionTimeoutRef.current = null
    }
  }, [])

  const scheduleTransitionTimeout = React.useCallback((callback: () => void) => {
    clearTransitionTimeout()
    transitionTimeoutRef.current = setTimeout(() => {
      callback()
      transitionTimeoutRef.current = null
    }, TRANSITION_MS)
  }, [clearTransitionTimeout])

  React.useEffect(() => clearTransitionTimeout, [clearTransitionTimeout])

  // Animation controller. Reacts only to transitions of the *derived* target,
  // never re-deriving visibility: when the target flips it schedules the
  // matching fade and lets render compute `present` from the derived value.
  React.useEffect(() => {
    const contentJustArrived = hasContent && !prevHasContent.current
    const becameHidden = prevPlanningVisibleAtRest.current && !planningVisibleAtRest
    const becameShown = !prevPlanningVisibleAtRest.current && planningVisibleAtRest

    if (becameHidden) {
      if (contentJustArrived) {
        // First content replaces the shimmer: fade planning out while the new
        // content fades in underneath it.
        setExiting(true)
        setEntering(false)
        setContentAnimating(true)
        scheduleTransitionTimeout(() => {
          setExiting(false)
          setContentAnimating(false)
        })
      } else {
        // Gap ended over existing content: drop the shimmer immediately.
        clearTransitionTimeout()
        setExiting(false)
        setEntering(false)
        setContentAnimating(false)
      }
    } else if (becameShown) {
      clearTransitionTimeout()
      setExiting(false)
      if (hasContent) {
        // A gap reappeared over existing content: fade the shimmer back in.
        setEntering(true)
        scheduleTransitionTimeout(() => setEntering(false))
      } else {
        setEntering(false)
      }
    }

    prevHasContent.current = hasContent
    prevPlanningVisibleAtRest.current = planningVisibleAtRest
  }, [clearTransitionTimeout, hasContent, planningVisibleAtRest, scheduleTransitionTimeout])

  // Presence is derived: the at-rest target, plus the brief exit-linger.
  const showPlanning = planningVisibleAtRest || (exiting && !hasLiveActivity)

  if (hadContentOnMount.current && !showPlanning && !isAwaitingMore) {
    return <>{children}</>
  }

  return (
    <div className="relative" data-streaming-style-part="planning-transition">
      {hasContent && (
        <div className={contentAnimating ? 'agent-item-fade-in' : ''} data-streaming-style-part="planning-content">
          {children}
        </div>
      )}

      {showPlanning && (
        <div
          data-streaming-style-part="planning-view"
          className={clsx(
            planningShellClassName ?? 'px-2 pb-2',
            exiting && 'planning-fade-out',
            entering && 'agent-item-fade-in',
          )}
          style={planningShellStyle}
        >
          {isCompacting ? (
            <ContextCompactionDivider state="active" />
          ) : isAwaitingCompaction ? (
            <PendingCompactionDivider />
          ) : (
            <PlanningView
              isStreaming={isStreaming}
              statusText={planningStatusOverride}
            />
          )}
        </div>
      )}
    </div>
  )
}
