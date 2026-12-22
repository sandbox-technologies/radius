import * as React from 'react'

import { MarkdownMessage } from '../markdown/MarkdownMessage'
import { thinkingMarkdownComponentsCompact } from '../markdown/thinkingMarkdownComponents'
import { useStreamingDrain } from '../hooks/useStreamingDrain'
import { useSettleStreamingTokenFades } from '../hooks/useSettleStreamingTokenFades'

// Pipeline (top → bottom):
//   text  →  useStreamingDrain (merge + rate-equalize)  →  MarkdownMessage
//   (raw)    (monotonic prefix, smooth advance)             (rehype + CSS fade)

export interface SharedStreamingThinkingSegmentProps {
  id: string
  text: string
  isStreaming: boolean
}

/**
 * Rate-equalized thinking-segment renderer. Owns no streaming state — the
 * drain hook handles merge + reveal; the rehype plugin + CSS keyframes
 * inside `MarkdownMessage` handle the per-word fade-in.
 */
export function SharedStreamingThinkingSegment({
  id,
  text,
  isStreaming,
}: SharedStreamingThinkingSegmentProps) {
  const { displayText, settledVersion, revealVersion } = useStreamingDrain({
    text,
    isFinal: !isStreaming,
    segmentKey: id,
  })
  const containerRef = React.useRef<HTMLDivElement | null>(null)
  useSettleStreamingTokenFades(containerRef, settledVersion, Boolean(text) && isStreaming)

  if (!displayText) return null

  return (
    <div
      data-thinking-segment-id={id}
      data-streaming-style-part="thinking-segment"
      className="text-sm leading-6 text-(--chat-message-text)"
    >
      <div ref={containerRef} data-streaming-style-part="thinking-segment-markdown">
        <MarkdownMessage
          key={revealVersion}
          text={displayText}
          variant="thinking"
          components={thinkingMarkdownComponentsCompact}
          isStreaming={isStreaming}
          className="text-sm leading-6"
        />
      </div>
    </div>
  )
}
