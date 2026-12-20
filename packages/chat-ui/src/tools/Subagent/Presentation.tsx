import * as React from 'react'
import { ChevronRight } from 'lucide-react'

import { brandMarkFor } from '../brandMarks'

export interface SubagentToolPresentationProps {
  active: boolean
  label: string
  wasCancelled?: boolean
  shimmerStyle?: React.CSSProperties
  /**
   * Harness brand mark id shown on the row (resolved via the brand mark
   * registry; unknown or missing ids get the generic agent glyph).
   */
  brand?: string
  /** When set, the row becomes a button that shows this below it. */
  details?: React.ReactNode
}

/**
 * One-line subagent row styled like every other tool row (see
 * Write/Presentation.tsx for the shared recipe: text-sm/leading-5, neutral
 * gray, size-3.5 glyph at opacity-75, shimmer only while active). The brand
 * mark is the row's identity; everything else must not diverge.
 */
export function SubagentToolPresentation({
  active,
  label,
  wasCancelled,
  shimmerStyle,
  brand,
  details,
}: SubagentToolPresentationProps) {
  const [expanded, setExpanded] = React.useState(false)
  const detailsId = React.useId()
  // A stopped row usually already carries a "Stopped background task" label
  // from the cancellation event; the suffix covers rows that never got one.
  const displayLabel = !active && wasCancelled && !label.startsWith('Stopped')
    ? `${label} · stopped`
    : label
  const BrandMark = brandMarkFor(brand)
  const text = (
    <span className="flex min-w-0 max-w-full items-center overflow-hidden text-sm leading-5">
      {active ? (
        <span className="min-w-0 truncate text-current" style={shimmerStyle}>
          {label}
        </span>
      ) : (
        <span className="min-w-0 truncate">
          {displayLabel}
        </span>
      )}
    </span>
  )

  if (!details) {
    return (
      <div className="inline-flex w-fit max-w-full items-center gap-1 self-start text-left leading-5 text-neutral-400 dark:text-neutral-500">
        <BrandMark size={14} className="size-3.5 shrink-0 text-current opacity-75" />
        {text}
      </div>
    )
  }

  return (
    <div className="flex w-fit max-w-full flex-col self-start text-neutral-400 dark:text-neutral-500">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
        className="group/subagent-row inline-flex max-w-full cursor-pointer items-center gap-1 rounded text-left leading-5 hover:text-neutral-600 focus-visible:outline focus-visible:outline-2 dark:hover:text-neutral-300"
        onClick={() => setExpanded((open) => !open)}
      >
        {/* The brand glyph has an svg <title>; keep it out of the button's name. */}
        <span aria-hidden="true" className="contents">
          <BrandMark size={14} className="size-3.5 shrink-0 text-current opacity-75" />
        </span>
        {text}
        <ChevronRight
          aria-hidden="true"
          strokeWidth={1.8}
          className={`size-3.5 shrink-0 transition duration-[var(--interaction-duration,80ms)] motion-reduce:transition-none ${expanded ? 'rotate-90 opacity-60' : 'opacity-0 group-hover/subagent-row:opacity-100 group-focus-visible/subagent-row:opacity-100'}`}
        />
      </button>
      {expanded ? (
        <div id={detailsId} className="mt-1 pl-[1.125rem]">
          {details}
        </div>
      ) : null}
    </div>
  )
}
