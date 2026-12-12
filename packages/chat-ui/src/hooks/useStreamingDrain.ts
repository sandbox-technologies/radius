import * as React from 'react'
import { TranscriptPlaybackContext } from '../contexts/TranscriptPlaybackContext'

import { mergeStreamingText } from '../helpers/streamingTextUtils'
import {
  nextDisplayLen,
  type StreamingDrainOptions,
} from '../helpers/streamingDrainController'

/**
 * Streaming drain hook — single source of truth for "raw upstream text →
 * smooth display text". Owns three concerns that used to be sprinkled across
 * each consumer:
 *
 *   1. Monotonic merge of prefix-delta and append-delta upstream variants
 *      (`mergeStreamingText`).
 *   2. Rate-equalized reveal via the pure controller in
 *      `helpers/streamingDrainController.ts`.
 *   3. Segment lifecycle (reset on `segmentKey` change; per-mount `useId()`
 *      fallback when a stable id isn't available).
 *
 * Provider-blind: the same hook handles fine-grained Codex deltas (4 chars /
 * 16ms) and bursty Claude / OpenCode chunks (60 chars / 380ms) without any
 * per-provider configuration.
 *
 * Lifecycle:
 *   - When source grows past `displayLen`: start a RAF loop.
 *   - Each tick: call `nextDisplayLen`, advance state if it grew.
 *   - When caught up, even mid-stream: stop the loop.
 *   - While the document is hidden: settle every source revision into the
 *     same render, without scheduling animation frames.
 *   - On `segmentKey` change: reset merged text + display length.
 *   - On unmount: cancel any in-flight RAF.
 */

export interface UseStreamingDrainOptions {
  /** Raw upstream text — may shrink, grow, or fully replace between renders.
   *  The hook merges into a monotonic `displayText` internally. */
  text: string
  /** `true` once the source is complete; the controller switches to flush
   *  regime and lands the remaining backlog within `flushTimeMs`. */
  isFinal: boolean
  /** Stable id for the current segment. On change, the drain resets to 0.
   *  When omitted, a per-mount `React.useId()` value is used so two unkeyed
   *  hook instances don't collide on shared drain state. */
  segmentKey?: string
  /** Drain rate tunables. Defaults are sensible for typewriter-paced reveal
   *  (see `streamingDrainController.ts`). */
  opts?: StreamingDrainOptions
}

export interface UseStreamingDrainResult {
  /** Monotonic prefix of the merged source text, advanced on the drain's
   *  rate-equalized clock. Drives downstream renders. */
  displayText: string
  /** The actual segment key used internally — caller's `segmentKey` if
   *  provided, otherwise a per-mount `useId()` fallback. Useful when other
   *  memoization keys (e.g. a markdown wrapper's `id` prop) should match
   *  the drain's internal segment lifecycle. */
  segmentKey: string
  /** Increments each time a text revision was revealed in one step instead
   *  of being animated: a revision that arrived while the document was
   *  hidden, or a backlog left pending when the document became hidden or
   *  visible. Consumers use it to skip the per-token fade for that text. */
  settledVersion: number
}

// Cap a single tick's `dt` so a backgrounded tab returning after seconds of
// suspension doesn't fast-forward the entire message in one frame.
const MAX_TICK_MS = 1000

// Finish up to two typical four-character deltas on the next frame.
const SHORT_TAIL_LENGTH = 8

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

export function useStreamingDrain({
  text,
  isFinal,
  segmentKey,
  opts,
}: UseStreamingDrainOptions): UseStreamingDrainResult {
  const playbackControlled = React.useContext(TranscriptPlaybackContext)?.textIsPlaybackControlled === true
  const fallbackKey = React.useId()
  const resolvedKey = segmentKey ?? fallbackKey

  // A hidden document runs no animation frames, so a typewriter reveal can
  // never advance there. Chromium keeps the hidden renderer's last painted
  // frame and shows it again the instant the tab returns, so whatever the
  // hidden DOM holds at that moment is the first thing the user sees. Settle
  // hidden revisions immediately so the hidden DOM always carries the
  // current text; animate only text that lands while the user is looking.
  const hidden = !playbackControlled && isDocumentHidden()

  // Monotonically-merged source text. Lives in a ref so we can mutate it
  // during render without triggering an extra setState — `mergeStreamingText`
  // is idempotent so React 18 strict-mode double-render is safe.
  const mergedTextRef = React.useRef<string>(text)
  // On first mount, initialize `displayLen` to whatever the source already
  // contains. Brand-new messages render with `text=""` so this is 0 and the
  // streaming animation runs as designed. Already-complete messages (e.g.
  // history rendered after a tab remount) start at `text.length` so we DON'T
  // re-animate content the user has already seen. Mid-stream remounts skip
  // the prior history and animate only future growth.
  const displayLenRef = React.useRef(text.length)
  const [displayLen, setDisplayLen] = React.useState(text.length)
  const [settledVersion, setSettledVersion] = React.useState(0)
  const lastSegmentKeyRef = React.useRef(resolvedKey)

  // Segment reset: derived-state-from-props pattern (React 18). When the
  // consumer hands us a new segmentKey, drop the previous merged buffer and
  // the in-flight reveal. Setting state during render is the documented
  // pattern for resetting state in response to a prop change — React detects
  // the same-component setState, discards this render's output, and restarts
  // with the new state. A segment that starts while hidden is born settled.
  if (lastSegmentKeyRef.current !== resolvedKey) {
    lastSegmentKeyRef.current = resolvedKey
    mergedTextRef.current = text
    const initialLen = hidden ? text.length : 0
    displayLenRef.current = initialLen
    if (displayLen !== initialLen) {
      setDisplayLen(initialLen)
    }
    if (hidden && initialLen > 0) {
      setSettledVersion((version) => version + 1)
    }
  }
  else {
    const nextMerged = playbackControlled ? text : mergeStreamingText(mergedTextRef.current, text)
    if (nextMerged !== mergedTextRef.current) {
      mergedTextRef.current = nextMerged
    }
  }

  const sourceLen = mergedTextRef.current.length

  // Hidden revision: derive the settled display length in this same render
  // so the commit that carries the new source text also carries its full
  // display text. No RAF can run to do it later.
  if (hidden && displayLenRef.current < sourceLen) {
    displayLenRef.current = sourceLen
    setDisplayLen(sourceLen)
    setSettledVersion((version) => version + 1)
  }

  // Mirror inputs into refs so the RAF closure reads the latest values
  // without restarting on every render.
  const sourceLenRef = React.useRef(sourceLen)
  const isFinalRef = React.useRef(isFinal)
  const optsRef = React.useRef(opts)
  sourceLenRef.current = sourceLen
  isFinalRef.current = isFinal
  optsRef.current = opts

  // Visibility transitions. Hiding with a reveal still in flight: land the
  // pending text now, so the hidden DOM (and the last frame the warm
  // compositor may still paint) is current. Becoming visible: defensive
  // fallback for any revision that slipped past the render-time settle.
  React.useEffect(() => {
    if (playbackControlled || typeof document === 'undefined') return undefined
    const settlePendingText = () => {
      const target = sourceLenRef.current
      if (target <= displayLenRef.current) return
      displayLenRef.current = target
      setDisplayLen(target)
      setSettledVersion((version) => version + 1)
    }
    document.addEventListener('visibilitychange', settlePendingText)
    return () => document.removeEventListener('visibilitychange', settlePendingText)
  }, [playbackControlled])

  // Replacing the frame on every delta can starve a fast stream. Run one
  // clock per backlog and stop as soon as the displayed text catches up.
  const draining = !playbackControlled && !hidden && displayLen < sourceLen
  React.useEffect(() => {
    if (!draining) return
    let lastAt = performance.now()
    let frame: number
    const tick = (now: number) => {
      const dtMs = Math.max(1, Math.min(now - lastAt, MAX_TICK_MS))
      lastAt = now
      const target = sourceLenRef.current
      const shown = displayLenRef.current
      if (shown < target) {
        // Reveal a short token together. Longer bursts and explicitly
        // configured playback retain the rate controller.
        const next = !optsRef.current && target - shown <= SHORT_TAIL_LENGTH
          ? target
          : nextDisplayLen({
              displayLen: shown, sourceLen: target, isFinal: isFinalRef.current,
              dtMs, opts: optsRef.current,
            }).nextLen
        displayLenRef.current = next
        setDisplayLen(next)
      }
      // Cleanup cancels this frame once the render commits. A delta batched
      // with the final step can keep the same loop alive without a gap.
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [resolvedKey, draining])

  const merged = mergedTextRef.current
  const displayText = playbackControlled ? text : merged.slice(0, Math.min(displayLen, merged.length))

  return { displayText, segmentKey: resolvedKey, settledVersion }
}
