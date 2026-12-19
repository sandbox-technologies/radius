import { onWindowClosed } from '../browser-runtime/window-lifetime'
import type { BrowserWindow } from 'electron'
import type { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers'
import { windowCloseDeferral } from './window-close-deferral'

type QuitEvent = { preventDefault(): void }
type QuitPhase = 'idle' | 'preparing' | 'voting' | 'cleaning' | 'ready'

/** Set by launches nobody attends (eval and replay harnesses). The quit warning
 * waits for an answer, so there a quit request never finished: the harness had
 * to kill the app with the dialog still open. */
export const SKIP_QUIT_CONFIRMATION_ENV = 'BROWSER_SHELL_SKIP_QUIT_CONFIRMATION'

/** Node's test runner sets this in every test file's process, and the Radius
 * instances a test launches inherit it. Those are unattended too, and their
 * quit warning would otherwise land on the developer's screen. */
const NODE_TEST_CONTEXT_ENV = 'NODE_TEST_CONTEXT'

export function quitConfirmationSkipped(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[SKIP_QUIT_CONFIRMATION_ENV] === '1' || Boolean(env[NODE_TEST_CONTEXT_ENV])
}

/** Save while renderers exist; tear down services only after native unload
 * decisions have accepted every window. A veto must leave the app usable. */
export class AppQuitLifecycle {
  phase: QuitPhase = 'idle'
  private generation = 0

  constructor(private readonly actions: {
    confirm?(): Promise<boolean>
    prepare(): Promise<void>
    cleanup(): Promise<void>
    closingWindows?(): void
    requestQuit(): void
    requested(): void
    cancelled(): void
    failed(error: unknown, phase: 'preparing' | 'cleaning'): void
  }) {}

  beforeQuit(event: QuitEvent): void {
    this.actions.requested()
    if (this.phase === 'ready' || this.phase === 'voting') return
    event.preventDefault()
    if (this.phase !== 'idle') return
    this.phase = 'preparing'
    const generation = ++this.generation
    void Promise.resolve().then(async () => {
      if (this.actions.confirm && !await this.actions.confirm()) {
        ++this.generation
        this.phase = 'idle'
        this.actions.cancelled()
        return
      }
      await this.actions.prepare()
    }).then(() => {
      if (generation !== this.generation) return
      this.actions.closingWindows?.()
      this.phase = 'voting'
      this.scheduleQuit(generation)
    }).catch(error => {
      if (generation !== this.generation) return
      this.phase = 'idle'
      this.actions.cancelled()
      this.actions.failed(error, 'preparing')
    })
  }

  cancel(): boolean {
    if (this.phase !== 'voting') return false
    ++this.generation
    this.phase = 'idle'
    this.actions.cancelled()
    return true
  }

  /** A late coordinated close vote must not cancel a newer quit attempt. */
  guardCurrentAttempt(cancelled: () => void): () => void {
    const generation = this.generation
    return () => { if (generation === this.generation) cancelled() }
  }

  willQuit(event: QuitEvent): void {
    if (this.phase === 'ready') return
    event.preventDefault()
    if (this.phase === 'cleaning') return
    this.phase = 'cleaning'
    const generation = ++this.generation
    void Promise.resolve().then(() => this.actions.cleanup()).then(() => {
      if (generation !== this.generation) return
      this.phase = 'ready'
      this.scheduleQuit(generation)
    }).catch(error => this.actions.failed(error, 'cleaning'))
  }

  private scheduleQuit(generation: number): void {
    // Promise microtasks can run before Electron has returned from its native
    // before/will-quit callback and cleared the cancelled quit attempt.
    setImmediate(() => {
      if (generation === this.generation) this.actions.requestQuit()
    })
  }
}

/** Observe the final veto, including Electron's guest preflight result.
 * will-prevent-unload.preventDefault means allow, so inspect it after dispatch. */
export function observeWindowQuitCancellation(
  window: BrowserWindow,
  cancelled: () => void,
  captureDeferredCancellation: () => (() => void) = () => cancelled,
): void {
  const contents = window.webContents
  const events: EventEmitter = window
  const notify = (event?: { defaultPrevented: boolean }): void => {
    queueMicrotask(() => {
      if (!window.isDestroyed() && !event?.defaultPrevented) cancelled()
    })
  }
  const guestCancelled = (): void => notify()
  const closeCancelled = (event: { defaultPrevented: boolean }): void => {
    const cancelDeferred = captureDeferredCancellation()
    queueMicrotask(() => {
      if (window.isDestroyed() || !event.defaultPrevented) return
      const deferred = windowCloseDeferral(event)
      if (!deferred) { cancelled(); return }
      // Observe the exact event after all close listeners have run. Genuine
      // guest veto events above remain immediate and bypass this deferral.
      void deferred.then(accepted => {
        if (!accepted && !window.isDestroyed()) cancelDeferred()
      }, () => {
        if (!window.isDestroyed()) cancelDeferred()
      })
    })
  }
  contents.on('will-prevent-unload', notify)
  events.on('browser-window-close-cancelled', guestCancelled)
  window.on('close', closeCancelled)
  onWindowClosed(window, () => {
    contents.removeListener('will-prevent-unload', notify)
    events.removeListener('browser-window-close-cancelled', guestCancelled)
    window.removeListener('close', closeCancelled)
  })
}
