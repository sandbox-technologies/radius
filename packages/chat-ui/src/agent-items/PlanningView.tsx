import * as React from 'react'

export function PlanningView({ isStreaming, statusText }: { isStreaming: boolean; statusText?: string }) {
  if (!isStreaming) return null

  return (
    <div
      data-streaming-style-part="planning-disclosure"
      className="bg-transparent pb-2 dark:bg-transparent"
      style={{ backgroundColor: 'transparent' }}
    >
      <div
        data-streaming-style-part="planning-label-row"
        className="flex w-fit max-w-full items-center gap-1 bg-transparent text-left text-sm leading-5 text-neutral-400 dark:text-neutral-500"
        style={{ backgroundColor: 'transparent' }}
      >
        <span data-streaming-style-part="planning-label" className="shimmer-text min-w-0 truncate font-normal">
          {statusText ?? 'Thinking'}
        </span>
      </div>
    </div>
  )
}
