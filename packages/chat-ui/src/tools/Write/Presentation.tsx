import * as React from 'react'
import { CircleX, PencilLine, X } from 'lucide-react'

export interface WriteToolPresentationProps {
  active: boolean
  wasCancelled: boolean
  hasError: boolean
  fileName?: string
  bytesWritten?: number
  isNewFile?: boolean
  shimmerStyle?: React.CSSProperties
  leading?: React.ReactNode
}

function getWriteStatusLabel({
  active,
  hasError,
  wasCancelled,
  isNewFile,
}: {
  active: boolean
  hasError: boolean
  wasCancelled: boolean
  isNewFile: boolean
}) {
  if (active) return 'Creating'
  if (hasError) return 'Failed'
  if (wasCancelled) return 'Cancelled'
  return isNewFile ? 'Created' : 'Wrote'
}

export function WriteToolPresentation({
  active,
  wasCancelled,
  hasError,
  fileName,
  isNewFile = true,
  shimmerStyle,
  leading,
}: WriteToolPresentationProps) {
  const displayName = fileName || 'file'
  const statusLabel = getWriteStatusLabel({ active, hasError, wasCancelled, isNewFile })

  return (
    <div className="inline-flex w-fit max-w-full items-center gap-1 self-start text-left leading-5 text-neutral-400 dark:text-neutral-500">
      {hasError ? (
        <X className="size-3.5 shrink-0 text-current opacity-75" strokeWidth={1.8} />
      ) : wasCancelled ? (
        <CircleX className="size-3.5 shrink-0 text-current opacity-75" strokeWidth={1.8} />
      ) : (
        <PencilLine className="size-3.5 shrink-0 text-current opacity-75" strokeWidth={1.8} />
      )}
      <span className="flex min-w-0 max-w-[min(56rem,calc(100vw-10rem))] items-center gap-1.5 overflow-hidden truncate text-sm leading-5">
        <span className="flex min-w-0 items-center gap-1.5 overflow-hidden truncate">
          <span className="shrink-0 text-current" style={active ? shimmerStyle : undefined}>
            {statusLabel}
          </span>
          <span className="flex min-w-0 items-center gap-0.5">
            {leading}
            <span className="truncate text-[#339CFF] decoration-[#339CFF] underline-offset-2 hover:underline" style={active ? shimmerStyle : undefined}>
              {displayName}
            </span>
          </span>
        </span>
      </span>
    </div>
  )
}
