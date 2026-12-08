import type { EventEmitter } from 'node:events'

type WindowLifetime = Pick<EventEmitter, 'once' | 'removeListener'> & { isDestroyed(): boolean }
type Cleanup = () => void
const lifetimes = new WeakMap<WindowLifetime, { cleanups: Set<Cleanup>; closed: Cleanup }>()

/** Window services share one native close observer; releasing a UI is unrelated. */
export function onWindowClosed(window: WindowLifetime, cleanup: Cleanup): Cleanup {
  if (window.isDestroyed()) { cleanup(); return () => {} }
  let lifetime = lifetimes.get(window)
  if (!lifetime) {
    const cleanups = new Set<Cleanup>()
    const closed = () => {
      lifetimes.delete(window)
      for (const dispose of [...cleanups]) {
        if (!cleanups.delete(dispose)) continue
        try { dispose() } catch (error) { console.error('[browser-runtime] Window cleanup failed', error) }
      }
    }
    lifetime = { cleanups, closed }
    lifetimes.set(window, lifetime)
    window.once('closed', closed)
  }
  const registered = () => cleanup()
  lifetime.cleanups.add(registered)
  const current = lifetime
  return () => {
    current.cleanups.delete(registered)
    if (!current.cleanups.size && lifetimes.get(window) === current) {
      window.removeListener('closed', current.closed)
      lifetimes.delete(window)
    }
  }
}
