/**
 * PlanningTransition - Stateless single-source tail status container.
 *
 * Visibility is purely derived from inputs (`!hasContent || isAwaitingMore`)
 * without JS dwell timers: `ChatAgentMessage` owns the single-source "Thinking"
 * predicate and `PlanningView` renders immediately at full opacity.
 */
import * as React from 'react'

import { ContextCompactionDivider } from './ContextCompactionDivider'
import { PlanningView } from './PlanningView'
import { AgentStreamingContext } from '../contexts/AgentStreamingContext'
import { PendingCompactionDivider } from '../tools/Compaction'

interface PlanningTransitionProps {
  /** The actual content to render (rendered agent items) */
  children: React.ReactNode
  /** Whether there is actual content to show */
  hasContent: boolean
  /** Whether the active turn tail should display the single-source planning/compaction status */
  isAwaitingMore?: boolean
  /** Shell class for the pending view. Match this to the first content shell to avoid vertical jumps. */
  planningShellClassName?: string
  planningShellStyle?: React.CSSProperties
}

export const PlanningTransition: React.FC<PlanningTransitionProps> = ({
  children,
  hasContent,
  isAwaitingMore = false,
  planningShellClassName,
  planningShellStyle,
}) => {
  const { isStreaming, isCompacting, isAwaitingCompaction, planningStatusOverride } = React.useContext(AgentStreamingContext)

  const showPlanning = isAwaitingMore

  if (!hasContent && !showPlanning) {
    return null
  }

  // Keep a stable wrapper shape whenever content is present so toggling
  // `showPlanning` never unmounts/remounts transcript disclosures or prose.
  return (
    <div className="relative" data-streaming-style-part="planning-transition">
      {hasContent && (
        <div data-streaming-style-part="planning-content">
          {children}
        </div>
      )}

      {showPlanning && (
        <div
          data-streaming-style-part="planning-view"
          className={planningShellClassName ?? 'px-2 pb-2'}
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
