import type { BrowserShellChatTurnEventsPayload } from '@shared/chat/contracts'

type TurnEvents = BrowserShellChatTurnEventsPayload
type Target = {
  readonly pageVisible?: boolean
  readonly viewportVisible?: boolean
  readonly boundToViewport?: boolean
  readonly lifecycleVisibility?: string
  observeState(listener: () => void): () => void
}

// Transport limits, not presentation timing. Keep a short burst of ordinary
// deltas in one envelope. Never split or truncate an existing producer batch.
const MAX_EVENTS = 16
const MAX_JSON_CHARS = 16_384
const FLUSH_MS = 200

function detached(target: Target): boolean {
  return target.lifecycleVisibility === 'hidden' && target.pageVisible === false &&
    target.viewportVisible === false && target.boundToViewport === false
}

function deltaSize(payload: TurnEvents, turnId: string): number | null {
  if (payload.turnId !== turnId || payload.events.length !== 1 || Object.keys(payload).length !== 2) return null
  const event = payload.events[0]
  if (event?.turnId !== turnId || (event.kind !== 'message.delta' && event.kind !== 'tool.output.delta')) return null
  try {
    return JSON.stringify(payload).length
  } catch {
    return null
  }
}

/** One native platform bridge. Each document subscription owns its own queue. */
export function createDetachedChatDelivery(target: Target) {
  const queues = new Set<{ turnId: string; flush: () => void; discard: () => void }>()

  function events(turnId: string, emit: (payload: TurnEvents) => void) {
    let pending: TurnEvents['events'] = []
    let chars = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    const discard = () => {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      pending = []
      chars = 0
    }
    const flush = () => {
      if (!pending.length || disposed) return
      const batch = pending
      discard()
      emit({ turnId, events: batch })
    }
    const queue = { turnId, flush, discard }
    const stop = target.observeState(() => {
      if (pending.length && !detached(target)) flush()
    })
    queues.add(queue)
    return {
      push(payload: TurnEvents) {
        if (disposed) return
        const size = detached(target) ? deltaSize(payload, turnId) : null
        if (size === null || size > MAX_JSON_CHARS) {
          flush()
          if (!disposed) emit(payload)
          return
        }
        if (chars + size > MAX_JSON_CHARS) flush()
        if (disposed) return
        pending.push(payload.events[0])
        chars += size
        if (pending.length >= MAX_EVENTS) flush()
        else timer ??= setTimeout(flush, FLUSH_MS)
      },
      release() {
        if (disposed) return
        disposed = true
        discard()
        queues.delete(queue)
        stop()
      },
    }
  }
  return {
    events,
    beforeEnd(turnId: string) {
      for (const queue of [...queues]) if (queue.turnId === turnId) queue.flush()
    },
    discard() {
      for (const queue of queues) queue.discard()
    },
  }
}

export type DetachedChatDelivery = ReturnType<typeof createDetachedChatDelivery>
