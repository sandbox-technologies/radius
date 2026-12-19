import React from 'react'
import { useReducedMotion } from 'framer-motion'
import { RADIUS_INTERACTION_DURATION_MS } from '@shared/ui-motion'
import { ChatStatusBanner, ChatStatusBannerAction } from '@renderer/features/chat/components/chat-status-banner'

/** Delivery failures happen before a provider turn exists. */
export function FirstChatSubmitErrorBanner({ error, onRetry, onDismiss }: {
  error: string | null
  onRetry?: () => void
  onDismiss: () => void
}) {
  const reducedMotion = useReducedMotion()
  return (
    <ChatStatusBanner
      show={Boolean(error)}
      bannerKey="first-chat-submit-error"
      onDismiss={onDismiss}
      transitionDuration={reducedMotion ? 0 : RADIUS_INTERACTION_DURATION_MS / 1000}
    >
      <div role="alert" className="space-y-3 p-4 pr-10">
        <p className="text-sm font-medium">Couldn’t confirm your message</p>
        <p className="text-xs text-neutral-600 dark:text-neutral-300">{error}</p>
        {onRetry && <ChatStatusBannerAction onClick={onRetry}>Try again</ChatStatusBannerAction>}
      </div>
    </ChatStatusBanner>
  )
}
