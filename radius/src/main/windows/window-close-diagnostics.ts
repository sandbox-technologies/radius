import { onWindowClosed, onContentsDestroyed } from '../browser-runtime/window-lifetime'
import { traceClose } from './close-diagnostic-events'
import { recordNativeCloseDiagnostic } from './native-close-diagnostics'
import type { BrowserWindow } from 'electron'
import type { EventEmitter } from 'node:events'
import { windowCloseDeferral } from './window-close-deferral'

type Detail = Record<string, unknown>

/** Observation only: a deadline or unresponsive signal is NOT an unload vote.
 * Do not log URLs, titles, prompt text, terminal contents, or draft contents. */
export function observeWindowCloseDiagnostics(
  window: BrowserWindow,
  record: (event: string, detail: Detail) => void,
  context: () => Detail = () => ({}),
): void {
  const nativeWindow = window as BrowserWindow & { setWindowCloseDiagnosticsEnabled?(enabled: boolean): void }
  const nativeTrace = (_event: unknown, detail: unknown) => recordNativeCloseDiagnostic(detail)
  const nativeEvents: EventEmitter = window
  nativeEvents.on('window-close-diagnostic', nativeTrace)
  try {
    const supported = typeof nativeWindow.setWindowCloseDiagnosticsEnabled === 'function'
    nativeWindow.setWindowCloseDiagnosticsEnabled?.(true)
    traceClose('native-support', { windowId: window.id, supported })
  } catch { traceClose('native-support', { windowId: window.id, supported: false }) }
  const contents = window.webContents
  const windowId = window.id
  const webContentsId = contents.id
  let generation = 0
  let pending = false
  let startedAt = 0
  let rendererPid = 0
  let closed = false
  const events: EventEmitter = window
  const contentsEvents: EventEmitter = contents
  const log = (event: string, detail: Detail = {}): void => {
    // Diagnostics must never throw out of an Electron lifecycle callback.
    try {
      if (!contents.isDestroyed()) rendererPid = contents.getOSProcessId()
      record(`window-close:${event}`, {
        ...context(), windowId, webContentsId, rendererPid, mainPid: process.pid,
        generation, pending, elapsedMs: startedAt ? Date.now() - startedAt : 0,
        ...detail,
      })
    } catch { /* keep the native close decision authoritative */ }
  }
  const finish = (event: string, detail: Detail = {}): void => {
    log(event, detail)
    pending = false
  }
  window.on('close', event => {
    const retry = pending
    if (!pending) { ++generation; startedAt = Date.now(); pending = true }
    const attempt = generation
    log(retry ? 'retry' : 'requested')
    queueMicrotask(() => {
      if (closed || generation !== attempt) return
      const deferred = windowCloseDeferral(event)
      log('after-dispatch', { defaultPrevented: event.defaultPrevented, deferred: !!deferred })
      if (!event.defaultPrevented) return
      if (!deferred) {
        if (retry) log('retry-prevented')
        else finish('prevented')
        return
      }
      void deferred.then(accepted => {
        if (closed) return
        if (generation !== attempt) { log('late-coordinator-reply', { replyGeneration: attempt, accepted }); return }
        log('coordinator-reply', { accepted })
        if (!accepted) pending = false
      }, () => {
        if (!closed && generation === attempt) finish('coordinator-rejected')
      })
    })
  })
  const cancelled = () => finish('native-cancelled')
  const prevented = (event: { defaultPrevented: boolean }) => {
    const attempt = generation
    log('shell-will-prevent-unload')
    queueMicrotask(() => {
      if (closed || generation !== attempt) return
      log('shell-beforeunload-decision', { accepted: event.defaultPrevented })
      if (!event.defaultPrevented) pending = false
    })
  }
  // Unlike will-prevent-unload, this internal Electron event also reports an
  // accepted shell vote. Observe only; never mutate its decision.
  const shellReply = (event: { defaultPrevented: boolean }, proceed: boolean) => {
    const attempt = generation
    log('shell-native-reply', { proceed })
    queueMicrotask(() => {
      if (closed || generation !== attempt) return
      log('shell-native-reply-after-dispatch', { proceed, defaultPrevented: event.defaultPrevented })
    })
  }
  const shellClose = () => log('shell-close-contents')
  const unresponsive = () => log('renderer-unresponsive')
  const responsive = () => log('renderer-responsive')
  const gone = (_event: unknown, detail: { reason: string; exitCode: number }) => log('renderer-gone', detail)
  const destroyed = () => log('webcontents-destroyed')
  events.on('browser-window-close-cancelled', cancelled)
  contents.on('will-prevent-unload', prevented)
  contentsEvents.on('-before-unload-fired', shellReply)
  contentsEvents.on('close', shellClose)
  contents.on('unresponsive', unresponsive)
  contents.on('responsive', responsive)
  contents.on('render-process-gone', gone)
  const detach = onContentsDestroyed(contents, destroyed)
  window.on('unresponsive', () => log('window-unresponsive', { policy: 'observe-only' }))
  window.on('responsive', () => log('window-responsive'))
  onWindowClosed(window, () => {
    nativeEvents.removeListener('window-close-diagnostic', nativeTrace)
    finish('closed')
    closed = true
    events.removeListener('browser-window-close-cancelled', cancelled)
    contents.removeListener('will-prevent-unload', prevented)
    contentsEvents.removeListener('-before-unload-fired', shellReply)
    contentsEvents.removeListener('close', shellClose)
    contents.removeListener('unresponsive', unresponsive)
    contents.removeListener('responsive', responsive)
    contents.removeListener('render-process-gone', gone)
    detach()
  })
  log('observing')
}
