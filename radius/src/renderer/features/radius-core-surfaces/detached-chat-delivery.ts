import type { ConversationFrame } from '@shared/chat/conversation'

type Target = {
  readonly pageVisible?: boolean
  readonly viewportVisible?: boolean
  readonly boundToViewport?: boolean
  readonly lifecycleVisibility?: string
  observeState(listener: () => void): () => void
}

const FLUSH_MS = 200

function detached(target: Target): boolean {
  return target.lifecycleVisibility === 'hidden' && target.pageVisible === false &&
    target.viewportVisible === false && target.boundToViewport === false
}

/** Only a full replacement supersedes earlier work. Retain the ordered
 * patch chain until the next visible flush or replacement. */
export function createDetachedChatDelivery(target: Target) {
  const resets = new Set<() => void>()
  function conversation(id: string, emit: (frame: ConversationFrame) => void) {
    let pending: ConversationFrame | undefined
    let previous: Pick<ConversationFrame, 'order' | 'active' | 'hasEarlier'> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    let wasDetached = detached(target)
    let firstAfterHide = false
    function clear() {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      pending = undefined
    }
    function discard() {
      clear()
      previous = undefined
    }
    function flush() {
      const frame = pending
      clear()
      if (frame && !disposed) emit(frame)
    }
    const stop = target.observeState(() => {
      const hidden = detached(target)
      if (hidden !== wasDetached) firstAfterHide = hidden
      wasDetached = hidden
      if (pending && !hidden) flush()
    })
    resets.add(discard)
    return {
      push(frame: ConversationFrame) {
        if (disposed || frame.conversationId !== id) return
        const { active, order, hasEarlier } = frame
        // Prime the hidden store without rendering. Otherwise a quick switch
        // can beat the 200 ms batch and reveal a stale first frame.
        const eligible = !firstAfterHide && detached(target) && active && !frame.queued?.length &&
          frame.changed.length + (frame.itemPatches?.length ?? 0) === 1 && frame.changedTurnId === active.turnId &&
          previous?.active?.turnId === active.turnId && previous.active.requestId === active.requestId &&
          previous.hasEarlier === hasEarlier && previous.order.length === order.length &&
          previous.order.every((key, i) => key === order[i])
        firstAfterHide = false
        previous = frame.queued?.length ? undefined : { active, order, hasEarlier }
        if (!eligible) {
          flush()
          if (!disposed) emit(frame)
          return
        }
        if (frame.itemPatches?.length && (pending?.itemPatches?.length ?? 0) >= 16) flush()
        pending = pending && frame.itemPatches?.length
          ? { ...frame, changed: pending.changed, itemPatches: [...(pending.itemPatches ?? []), ...frame.itemPatches] }
          : frame
        timer ??= setTimeout(flush, FLUSH_MS)
      },
      release() {
        if (disposed) return
        disposed = true
        discard()
        resets.delete(discard)
        stop()
      },
    }
  }
  return { conversation, discard() { for (const reset of resets) reset() } }
}

export type DetachedChatDelivery = ReturnType<typeof createDetachedChatDelivery>
