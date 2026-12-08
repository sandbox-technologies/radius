interface ProjectionChannel {
  port1: { onmessage: ((event: MessageEvent) => unknown) | null; close(): void }
  port2: { postMessage(value: null): void; close(): void }
}

/** Own queued projection work in the host document, not a native callback's
 * microtask checkpoint or a hidden renderer's animation frame. */
export function createWindowProjectionQueue(channel: ProjectionChannel, report: (error: unknown) => void) {
  let pending: Array<() => void> = [], posted = false, disposed = false
  channel.port1.onmessage = () => {
    if (disposed) return
    posted = false
    const ready = pending
    pending = []
    for (const callback of ready) {
      if (disposed) break
      try { callback() } catch (error) { report(error) }
    }
  }
  return {
    enqueue(callback: () => void): void {
      if (disposed) return
      pending.push(callback)
      if (posted) return
      posted = true
      channel.port2.postMessage(null)
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      pending = []
      channel.port1.onmessage = null
      channel.port1.close()
      channel.port2.close()
    },
  }
}

// Construct in the host module's execution context, before native observers
// invoke callbacks. No per-tab channels, renderer frames, fixed input delay or
// timers. The queue lives until this document unloads, not React unmount.
const queue = typeof window !== 'undefined' && typeof window.MessageChannel === 'function'
  ? createWindowProjectionQueue(new window.MessageChannel(), error => {
      if (typeof globalThis.reportError === 'function') globalThis.reportError(error)
      else console.error('[window-projection]', error)
    })
  : null
if (queue) window.addEventListener('unload', () => queue.dispose(), { once: true })

/** Standalone/Node models retain their normal microtask contract. */
export function enqueueWindowProjection(callback: () => void): void {
  if (queue) queue.enqueue(callback)
  else queueMicrotask(callback)
}
