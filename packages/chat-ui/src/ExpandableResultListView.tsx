import * as React from 'react'

export interface ExpandableResultListItem {
  key: string
  leading?: React.ReactNode
  primary: React.ReactNode
  secondary?: React.ReactNode
  trailing?: React.ReactNode
}

export interface ExpandableResultListViewProps {
  active: boolean
  activeLabel: React.ReactNode
  errorLabel?: React.ReactNode
  emptyLabel?: React.ReactNode
  summaryLabel: React.ReactNode
  items: ExpandableResultListItem[]
  shimmerStyle?: React.CSSProperties
  maxHeightClassName?: string
}

export function ExpandableResultListView({
  active,
  activeLabel,
  errorLabel,
  emptyLabel,
  summaryLabel,
  items,
  shimmerStyle,
  maxHeightClassName = 'max-h-64',
}: ExpandableResultListViewProps) {
  if (active) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-300">
        <span style={shimmerStyle}>{activeLabel}</span>
      </div>
    )
  }

  if (errorLabel) {
    return <div className="flex items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-300">{errorLabel}</div>
  }

  if (items.length === 0) {
    return <div className="flex items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-300">{emptyLabel}</div>
  }

  return (
    <details className="group border border-transparent bg-transparent" style={{ backgroundColor: 'transparent' }}>
      <summary
        className="cursor-pointer list-none bg-transparent focus:outline-none [&::-webkit-details-marker]:hidden"
        style={{ backgroundColor: 'transparent' }}
      >
        <header className="flex items-center gap-1.5 text-xs text-neutral-600 dark:text-neutral-300">
          {summaryLabel}
        </header>
      </summary>
      <div className={`mt-2 overflow-auto pl-6 text-xs ${maxHeightClassName}`}>
        <div className="space-y-1">
          {items.map((item) => (
            <div key={item.key} className="flex items-center justify-between text-xs leading-5 text-neutral-600 dark:text-neutral-400">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="flex min-w-0 items-center gap-0.5">
                  {item.leading ? <span className="shrink-0">{item.leading}</span> : null}
                  <span className="truncate">{item.primary}</span>
                </span>
                {item.secondary ? <span className="truncate text-neutral-500 dark:text-neutral-500">{item.secondary}</span> : null}
              </div>
              {item.trailing ? <span className="ml-2 shrink-0">{item.trailing}</span> : null}
            </div>
          ))}
        </div>
      </div>
    </details>
  )
}
