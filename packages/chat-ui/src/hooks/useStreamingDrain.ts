import * as React from 'react'
import { TranscriptPlaybackContext } from '../contexts/TranscriptPlaybackContext'
import { isDocumentHidden } from '../helpers/isDocumentHidden'
import { mergeStreamingText } from '../helpers/streamingTextUtils'
import {
  nextDisplayLen,
  type NextDisplayLenResult,
  type StreamingDrainOptions,
} from '../helpers/streamingDrainController'

export interface UseStreamingDrainOptions {
  /** Cumulative assistant or thinking text for this segment. */
  text: string
  isFinal: boolean
  segmentKey?: string
  opts?: StreamingDrainOptions
}

export interface UseStreamingDrainResult {
  displayText: string
  segmentKey: string
  /** Skip token fades for text settled without a reveal animation. */
  settledVersion: number
  /** Reinitialize deferred Markdown blocks only when a hidden backlog returns. */
  revealVersion: number
}

const SHORT_TAIL_LENGTH = 8

function useRevealMode(live: boolean) {
  const motion = React.useMemo(() => live && typeof window !== 'undefined'
    ? window.matchMedia?.('(prefers-reduced-motion: reduce)')
    : undefined, [live])
  const subscribe = React.useCallback((notify: () => void) => {
    if (!live || typeof document === 'undefined') return () => {}
    document.addEventListener('visibilitychange', notify)
    motion?.addEventListener?.('change', notify)
    return () => {
      document.removeEventListener('visibilitychange', notify)
      motion?.removeEventListener?.('change', notify)
    }
  }, [live, motion])
  return React.useSyncExternalStore(
    subscribe,
    () => !live ? 'instant' : isDocumentHidden() ? 'hidden' : motion?.matches ? 'instant' : 'animate',
    () => 'instant',
  )
}

export function useStreamingDrain({
  text,
  isFinal,
  segmentKey,
  opts,
}: UseStreamingDrainOptions): UseStreamingDrainResult {
  const playback = React.useContext(TranscriptPlaybackContext)?.textIsPlaybackControlled === true
  const fallbackKey = React.useId()
  const key = segmentKey ?? fallbackKey
  const live = !playback && (!isFinal || Boolean(opts?.flushTimeMs))
  const mode = useRevealMode(live)
  // Detached pages may publish their entire backlog in the reveal commit.
  // Settle that revision before paint, then animate new foreground text.
  const wasHidden = React.useRef(false)
  const instant = mode !== 'animate' || wasHidden.current
  React.useLayoutEffect(() => {
    wasHidden.current = mode === 'hidden'
  }, [mode])

  // On remount, existing text is already visible. Only animate future growth.
  // A completed message can replace or shorten a provisional prefix.
  const committed = React.useRef({ key, text, isFinal, opts })
  const source = isFinal || playback || committed.current.key !== key
    ? text
    : mergeStreamingText(committed.current.text, text)
  React.useLayoutEffect(() => {
    committed.current = { key, text: source, isFinal, opts }
  }, [key, source, isFinal, opts])

  const [reveal, setReveal] = React.useState({ key, length: text.length, settled: 0, version: 0 })
  const length = instant ? source.length : reveal.key === key ? reveal.length : 0
  // Settle the hidden DOM in the same commit, including a pending backlog at
  // the moment the tab is hidden. No frame is guaranteed until it returns.
  if (reveal.key !== key || reveal.length !== length) {
    const settled = instant && !playback && length > 0
    const restored = wasHidden.current && mode !== 'hidden' && reveal.key === key && length !== reveal.length
    setReveal({ key, length, settled: reveal.settled + Number(settled), version: reveal.version + Number(restored) })
  }

  const draining = !instant && length < source.length
  // Keep one clock per backlog. Restarting on each delta starves a fast stream.
  // When the clock sleeps its arrival history expires with it.
  const startLength = React.useRef(length)
  React.useLayoutEffect(() => { startLength.current = length }, [length])
  React.useLayoutEffect(() => {
    if (!draining) return
    let shown = startLength.current
    let previous: NextDisplayLenResult | undefined
    let lastAt = performance.now()
    let frame: number
    const tick = (now: number) => {
      const dtMs = Math.max(1, now - lastAt)
      lastAt = now
      const current = committed.current
      const target = current.text.length
      if (shown < target) {
        previous = nextDisplayLen({
          displayLen: shown, sourceLen: target, isFinal: current.isFinal,
          dtMs, opts: current.opts, previous,
        })
        let next = !current.opts && target - shown <= SHORT_TAIL_LENGTH ? target : previous.nextLen
        // Never render half a UTF-16 surrogate pair.
        if (next < target && /[\uD800-\uDBFF]/u.test(current.text.charAt(next - 1))) next++
        shown = next
        setReveal(state => state.key === key ? { ...state, length: next } : state)
      }
      // The effect cleans up once React commits the last frame. An arrival
      // batched with that frame can continue on this clock without a gap.
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [key, draining])

  return { displayText: source.slice(0, length), segmentKey: key, settledVersion: reveal.settled, revealVersion: reveal.version }
}
