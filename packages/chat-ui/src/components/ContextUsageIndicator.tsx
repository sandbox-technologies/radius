export interface SharedContextWindowState {
  tokensUsed: number
  tokenLimit: number
  percentageRemaining: number
  source?: 'estimated' | 'provider'
}

function getUsageColorClass(percentageRemaining: number): string {
  if (percentageRemaining > 50) return 'bg-green-500 dark:bg-green-600'
  if (percentageRemaining > 20) return 'bg-yellow-500 dark:bg-yellow-600'
  if (percentageRemaining > 5) return 'bg-orange-500 dark:bg-orange-600'
  return 'bg-red-500 dark:bg-red-600'
}

function getTextColorClass(percentageRemaining: number): string {
  if (percentageRemaining > 50) return 'text-green-600 dark:text-green-400'
  if (percentageRemaining > 20) return 'text-yellow-600 dark:text-yellow-400'
  if (percentageRemaining > 5) return 'text-orange-600 dark:text-orange-400'
  return 'text-red-600 dark:text-red-400'
}

function formatTokens(tokens: number): string {
  if (tokens < 1000) return `${tokens}`
  // Round before choosing the unit, so 999,600 reads 1.0m, not 1000k.
  if (Math.round(tokens / 1000) < 1000) return `${Math.round(tokens / 1000)}k`
  return `${(tokens / 1000000).toFixed(1)}m`
}

export function ContextUsageIndicator({
  contextState,
  className = '',
  compact = false,
}: {
  contextState: SharedContextWindowState | null
  className?: string
  compact?: boolean
}) {
  if (!contextState) return null

  const { tokensUsed, tokenLimit, percentageRemaining } = contextState
  const percentageUsed = Math.min(100, 100 - percentageRemaining)
  const colorClass = getUsageColorClass(percentageRemaining)
  const textColorClass = getTextColorClass(percentageRemaining)
  const isEstimated = contextState.source !== 'provider'
  const tokenPrefix = isEstimated ? '~' : ''

  if (compact) {
    return (
      <div
        className={`h-1 w-16 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-700 ${className}`}
        title={`${isEstimated ? 'Estimated context' : 'Context'}: ${tokenPrefix}${formatTokens(tokensUsed)} / ${formatTokens(tokenLimit)} tokens (${percentageRemaining.toFixed(0)}% remaining)`}
      >
        <div className={`h-full ${colorClass} transition-all duration-300`} style={{ width: `${percentageUsed}%` }} />
      </div>
    )
  }

  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <div className="flex flex-col items-end gap-0.5">
        <span className={`text-xs font-medium ${textColorClass}`}>
          {percentageRemaining.toFixed(0)}% context remaining
        </span>
        <span className="text-xs text-neutral-500 dark:text-neutral-400">
          {tokenPrefix}{formatTokens(tokensUsed)} / {formatTokens(tokenLimit)} tokens
        </span>
      </div>
      <div className="h-8 w-2 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-700">
        <div
          className={`w-full ${colorClass} transition-all duration-300`}
          style={{ height: `${percentageUsed}%`, marginTop: `${percentageRemaining}%` }}
        />
      </div>
    </div>
  )
}

export function ContextUsageIndicatorMini({
  contextState,
  className = '',
}: {
  contextState: SharedContextWindowState | null
  className?: string
}) {
  if (!contextState) return null

  const { tokensUsed, tokenLimit, percentageRemaining } = contextState
  const percentageUsed = Math.min(100, 100 - percentageRemaining)
  const isEstimated = contextState.source !== 'provider'
  const tokenPrefix = isEstimated ? '~' : ''
  const radius = 5
  const circumference = 2 * Math.PI * radius
  const strokeOffset = circumference * (1 - percentageUsed / 100)
  const title = `${isEstimated ? 'Estimated context' : 'Context'}: ${tokenPrefix}${formatTokens(tokensUsed)} / ${formatTokens(tokenLimit)} tokens (${percentageUsed.toFixed(0)}% full)`

  return (
    <div
      className={`group relative flex size-6 items-center justify-center text-[var(--chat-toolbar-icon)] ${className}`}
      title={title}
      aria-label={title}
    >
      <svg className="size-4 -rotate-90" viewBox="0 0 14 14" aria-hidden="true">
        <circle
          cx="7"
          cy="7"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          className="text-neutral-200 dark:text-neutral-700"
        />
        <circle
          cx="7"
          cy="7"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="1.8"
          strokeDasharray={circumference}
          strokeDashoffset={strokeOffset}
          className="text-neutral-500 transition-[stroke-dashoffset] duration-300 dark:text-neutral-400"
        />
      </svg>
      <div className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 hidden w-[170px] -translate-x-1/2 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-center text-[13px] leading-snug text-neutral-900 shadow-lg group-hover:block dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100">
        <div className="text-neutral-500 dark:text-neutral-400">{isEstimated ? 'Estimated context window:' : 'Context window:'}</div>
        <div className="text-neutral-500 dark:text-neutral-400">{percentageUsed.toFixed(0)}% full</div>
        <div>{tokenPrefix}{formatTokens(tokensUsed)} / {formatTokens(tokenLimit)} tokens used</div>
        <div className="mt-2 font-medium">Radius automatically compacts its context</div>
      </div>
    </div>
  )
}
