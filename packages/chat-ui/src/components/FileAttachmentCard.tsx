'use client'

import * as React from 'react'
import { AlertTriangle, ChevronRight } from 'lucide-react'

import { AttachmentCard, type AttachmentCardElevation } from './AttachmentCard'
import { ChatPathIcon } from './ChatPathIcon'

type FileAttachmentCardProps = {
  title: string
  subtitle?: string
  icon?: React.ReactNode
  elevation?: AttachmentCardElevation
  onRemove?: () => void
  onAction?: () => void
  actionLabel?: string
  warningText?: string
  className?: string
}

export function FileAttachmentCard({
  title,
  subtitle = 'File attachment',
  icon,
  elevation = 'default',
  onRemove,
  onAction,
  actionLabel,
  warningText,
  className = '',
}: FileAttachmentCardProps) {
  const actionText = onAction ? actionLabel ?? subtitle : null
  const subtitleContent = warningText ?? (
    actionText ? (
      <span
        role="button"
        tabIndex={0}
        className="group/action inline-flex max-w-full cursor-pointer items-center bg-transparent p-0 text-left text-inherit focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
        onClick={(event) => {
          event.stopPropagation()
          onAction?.()
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          event.stopPropagation()
          onAction?.()
        }}
      >
        <span className="truncate underline-offset-2 group-hover/action:underline">
          {actionText}
        </span>
        <ChevronRight className="ml-0.5 size-3 shrink-0" strokeWidth={2.2} aria-hidden="true" />
      </span>
    ) : subtitle
  )

  return (
    <AttachmentCard
      title={title}
      subtitle={subtitleContent}
      subtitleAttribute={actionText ? undefined : warningText ?? subtitle}
      subtitleClassName={warningText ? 'text-amber-600 dark:text-amber-400' : undefined}
      leading={(
        <>
        {icon ?? <ChatPathIcon path={title} className="size-5" />}
        {warningText ? (
          <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-neutral-600/70">
            <AlertTriangle className="h-4 w-4 text-white" />
          </div>
        ) : null}
        </>
      )}
      elevation={elevation}
      onRemove={onRemove}
      className={className}
    />
  )
}
