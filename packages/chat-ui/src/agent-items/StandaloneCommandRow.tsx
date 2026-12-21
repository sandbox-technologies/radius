import * as React from 'react'
import type { InterleavedExploreItem, ToolItem } from '@inspector/chat-core'

import { SharedInterleavedExploreView } from './SharedInterleavedExploreView'

/**
 * A shell command that isn't part of an interleaved group: one that went
 * through a permission prompt, or one from a journal recorded before its
 * harness grouped commands. It renders as a group of one, so it gets the same
 * "Ran …" row and output panel as every other command in the transcript.
 */
export function StandaloneCommandRow({ item, isStreaming }: { item: ToolItem; isStreaming: boolean }) {
  const group = React.useMemo<InterleavedExploreItem>(() => ({
    kind: 'interleaved-explore',
    key: `command-${item.key}`,
    runId: item.runId,
    items: [item],
    isActive: item.status === 'started' || item.status === 'streaming',
    startedAtMs: item.startedAtMs,
    completedAtMs: item.completedAtMs,
  }), [item])

  return <SharedInterleavedExploreView item={group} isStreaming={isStreaming} />
}
