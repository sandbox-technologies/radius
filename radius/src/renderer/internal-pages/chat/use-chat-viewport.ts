import * as React from 'react'
import type { ChatVirtualTurnRangeIntent } from '@inspector/chat-ui'
import { prioritizeLayoutPlanTurnIndexes } from './historical-agent-runs'
import type { SurfaceChatTurnsController } from './use-surface-chat-turns'

interface ChatViewportOptions {
  chatId: string | null
  entries: readonly { turnIndex: number }[]
  canPreloadLayoutPlans: boolean
  ensureRichSurfaceTurns: SurfaceChatTurnsController['ensureRichTurns']
  preloadSurfaceTurnLayoutPlans: SurfaceChatTurnsController['preloadLayoutPlans']
}

export function useChatViewport({
  chatId, entries, canPreloadLayoutPlans, ensureRichSurfaceTurns, preloadSurfaceTurnLayoutPlans,
}: ChatViewportOptions) {
  // Keep scroll intent stable across snapshots with the same turn indexes.
  const transcriptTurnIndexesSignature = React.useMemo(() => {
    const turnIndexes = new Set<number>()
    for (const entry of entries) {
      if (Number.isFinite(entry.turnIndex)) turnIndexes.add(entry.turnIndex)
    }
    return [...turnIndexes].join(',')
  }, [entries])
  const transcriptTurnIndexes = React.useMemo(
    () => transcriptTurnIndexesSignature
      ? transcriptTurnIndexesSignature.split(',').map(Number)
      : [],
    [transcriptTurnIndexesSignature],
  )

  const layoutPlanPreloadTimerRef = React.useRef<number | null>(null)
  const cancelLayoutPreload = React.useCallback(() => {
    if (layoutPlanPreloadTimerRef.current !== null) {
      window.clearTimeout(layoutPlanPreloadTimerRef.current)
      layoutPlanPreloadTimerRef.current = null
    }
    void preloadSurfaceTurnLayoutPlans([])
  }, [preloadSurfaceTurnLayoutPlans])
  React.useEffect(() => {
    if (!canPreloadLayoutPlans) cancelLayoutPreload()
    return cancelLayoutPreload
  }, [canPreloadLayoutPlans, cancelLayoutPreload, chatId])

  return React.useCallback((intent: ChatVirtualTurnRangeIntent) => {
    void ensureRichSurfaceTurns(intent.prefetchTurnIndexes, {
      visibleTurnIndexes: intent.visibleTurnIndexes,
      // Projection can proceed in main while the compositor scrolls, but
      // mounting markdown/tool/editor subtrees is delayed until the gesture
      // settles. The runtime then publishes one prepared turn per frame.
      deferPublication: intent.isScrolling,
      incrementalPublication: true,
      layoutWidth: intent.layoutWidth,
      includeAgentRunActions: intent.includeAgentRunActions,
    })
    cancelLayoutPreload()
    if (!canPreloadLayoutPlans || intent.isScrolling || intent.layoutWidth <= 0) return
    // Let the visible rows take priority. Restart on scroll or resize, even
    // when the set of user messages and the layout width have not changed.
    layoutPlanPreloadTimerRef.current = window.setTimeout(() => {
      layoutPlanPreloadTimerRef.current = null
      void preloadSurfaceTurnLayoutPlans(prioritizeLayoutPlanTurnIndexes(
        transcriptTurnIndexes, intent.prefetchTurnIndexes, intent.direction,
      ), {
        layoutWidth: intent.layoutWidth,
        includeAgentRunActions: intent.includeAgentRunActions,
      })
    }, 120)
  }, [canPreloadLayoutPlans, cancelLayoutPreload, ensureRichSurfaceTurns, preloadSurfaceTurnLayoutPlans, transcriptTurnIndexes])
}
