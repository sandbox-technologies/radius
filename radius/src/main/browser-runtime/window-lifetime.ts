import type { EventEmitter } from 'node:events'

type Owner = Pick<EventEmitter, 'once' | 'removeListener'> & { isDestroyed?(): boolean }
type Cleanup = () => void

// Keep registrations weak and scoped to one owner and one terminal event.
function lifetime(event: 'closed' | 'destroyed' | 'will-quit') {
  const lifetimes = new WeakMap<Owner, { queue: Set<Cleanup>; close: Cleanup }>()
  return (owner: Owner, cleanup: Cleanup): Cleanup => {
    if (owner.isDestroyed?.()) {
      cleanup()
      return () => {}
    }
    let callbacks = lifetimes.get(owner)
    if (!callbacks) {
      const queue = new Set<Cleanup>()
      const close = () => {
        lifetimes.delete(owner)
        for (const dispose of [...queue]) {
          if (!queue.delete(dispose)) continue
          try { dispose() } catch (error) { console.error('[browser-runtime] Cleanup failed', error) }
        }
      }
      callbacks = { queue, close }
      lifetimes.set(owner, callbacks)
      owner.once(event, close)
    }
    const registered = () => cleanup()
    callbacks.queue.add(registered)
    return () => {
      callbacks.queue.delete(registered)
      if (!callbacks.queue.size && lifetimes.get(owner) === callbacks) {
        owner.removeListener(event, callbacks.close)
        lifetimes.delete(owner)
      }
    }
  }
}

export const onWindowClosed = lifetime('closed')
export const onContentsDestroyed = lifetime('destroyed')
export const onAppQuit = lifetime('will-quit')
