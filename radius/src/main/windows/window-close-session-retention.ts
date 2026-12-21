import { onWindowClosed } from '../browser-runtime/window-lifetime'
import type { BrowserWindow } from 'electron'
import type { EventEmitter } from 'node:events'

// Close-operation intent only. The saved tabs and their ownership stay native.
const pending = new WeakMap<BrowserWindow, Set<object>>()
const coordinated = new WeakMap<BrowserWindow, Set<object>>()
const observers = new WeakMap<BrowserWindow, () => boolean>()

/** A veto in another window must not turn an in-flight quit close into a
 * user-requested removal. A veto of this close releases its own intent. */
export function observeWindowSessionRetention(window: BrowserWindow, quitting: () => boolean): () => boolean {
  const existing = observers.get(window)
  if (existing) return existing
  const contents = window.webContents
  const nativeEvents: EventEmitter = window
  let retainedWhenClosed = false
  const retains = () => retainedWhenClosed || pending.has(window) || Boolean(coordinated.get(window)?.size)
  const cancel = (tokens: object[]) => {
    const requests = pending.get(window)
    for (const token of tokens) requests?.delete(token)
    if (requests?.size === 0) pending.delete(window)
  }
  const close = (event: { defaultPrevented: boolean }) => {
    if (!quitting() && !pending.has(window)) return
    const token = {}
    const requests = pending.get(window) ?? new Set<object>()
    requests.add(token)
    pending.set(window, requests)
    // Inspect the actual event after dispatch. An older prevented event must
    // not clear a newer close, including reentrant requests in the same turn.
    // Native close A can remain pending when duplicate B is prevented. Keep
    // both requests until their own decision; B must not erase A's intent.
    queueMicrotask(() => { if (event.defaultPrevented) cancel([token]) })
  }
  const cancelled = () => { pending.delete(window) }
  const prevented = (event: { defaultPrevented: boolean }) => {
    const tokens = [...(pending.get(window) ?? [])]
    queueMicrotask(() => { if (!event.defaultPrevented) cancel(tokens) })
  }
  window.on('close', close)
  nativeEvents.on('browser-window-close-cancelled', cancelled)
  contents.on('will-prevent-unload', prevented)
  onWindowClosed(window, () => {
    retainedWhenClosed = retains()
    pending.delete(window)
    window.removeListener('close', close)
    nativeEvents.removeListener('browser-window-close-cancelled', cancelled)
    contents.removeListener('will-prevent-unload', prevented)
  })
  observers.set(window, retains)
  return retains
}

/** The neutral host owns an async close of all its members. Capture its quit
 * intent before yielding, including members it has not requested close on yet.
 * Settlement releases survivors so a later ordinary close removes normally. */
export function retainWindowSessionsDuringClose(windows: BrowserWindow[], completion: Promise<boolean>): void {
  const token = {}
  for (const window of windows) {
    const scopes = coordinated.get(window) ?? new Set<object>()
    scopes.add(token)
    coordinated.set(window, scopes)
  }
  const release = () => {
    for (const window of windows) {
      const scopes = coordinated.get(window)
      scopes?.delete(token)
      if (scopes?.size === 0) coordinated.delete(window)
    }
  }
  void completion.then(release, release)
}
