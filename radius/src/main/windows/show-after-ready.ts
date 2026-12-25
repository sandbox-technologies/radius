/** Why a window's before-show preparation failed, as a fixed identifier for
 * startup telemetry. Never the error message, which can name Spaces. */
export type BeforeShowFailureCategory = 'cancelled' | 'deferred' | 'timeout' | 'aggregate' | 'failed'

/** Matches on `error.name` rather than `instanceof` so this window module does
 * not import the profile and native-shell modules that define these errors.
 * Each of them sets its name in its constructor. */
export function classifyBeforeShowFailure(error: unknown): BeforeShowFailureCategory {
  switch (error instanceof Error ? error.name : undefined) {
    case 'ProfileSpaceSwitchCancelledError':
    case 'AbortError':
      return 'cancelled'
    case 'ProfileSpaceReadinessDeferredError':
    case 'NativeShellNotRequestedError':
      return 'deferred'
    case 'NativeShellAttachTimeoutError':
    case 'TimeoutError':
      return 'timeout'
    case 'AggregateError':
      return 'aggregate'
    default:
      return 'failed'
  }
}

/** A cancelled preparation belongs to a window that is closing or being
 * replaced, so showing it would flash a window that is about to go away. Any
 * other failure still shows the window: nothing triggers the show again
 * later, and a hidden window the user cannot reach is worse than one whose
 * Spaces are not all ready. A deferred page is on a sign-in or first-run
 * screen, which has to be visible for the user to get past it. */
export function shouldShowAfterBeforeShowFailure(category: BeforeShowFailureCategory): boolean {
  return category !== 'cancelled'
}

export interface ShowAfterReadyWindow {
  isDestroyed(): boolean
  isVisible(): boolean
}

export interface ShowAfterReadyGateOptions<W extends ShowAfterReadyWindow> {
  window: W
  windowId: number
  requestedShow: boolean
  /** The window that is actually shown: a Space's presentation host, or the window itself. */
  presentationWindow: () => W
  /** State the window needs before it may be shown. */
  beforeShow?: (window: W) => Promise<void>
  show: (host: W) => void
  /** Bounded startup telemetry (allow-listed attributes only). */
  record: (event: string, attributes: Record<string, unknown>) => void
  /** Local startup debugging. */
  debug: (event: string, attributes: Record<string, unknown>) => void
  logError: (message: string, error: unknown) => void
}

/** Shows a window once, the first time it is ready (`ready-to-show`,
 * `did-fail-load` or its native session becoming ready), after `beforeShow`
 * settles. Returns the trigger to call with the reason. */
export function createShowAfterReadyGate<W extends ShowAfterReadyWindow>(
  options: ShowAfterReadyGateOptions<W>,
): (reason: string) => void {
  const { window, windowId, requestedShow, presentationWindow, beforeShow, show, record, debug, logError } = options
  let shownAfterReady = false
  let preparingToShow = false
  return reason => {
    if (!requestedShow) return
    if (window.isDestroyed()) return
    if (shownAfterReady || preparingToShow || presentationWindow().isVisible()) {
      debug('browser-window:show-after-ready-skip', { reason, shownAfterReady, isVisible: window.isVisible() })
      return
    }
    const present = () => {
      preparingToShow = false
      if (window.isDestroyed()) return
      const host = presentationWindow()
      if (host.isDestroyed() || host.isVisible()) return
      shownAfterReady = true
      debug('browser-window:show-after-ready', { reason })
      show(host)
    }
    if (!beforeShow) {
      present()
      return
    }
    preparingToShow = true
    record('browser-window:before-show:begin', { windowId, reason })
    void beforeShow(window).then(() => {
      record('browser-window:before-show:ready', { windowId, reason })
      present()
    }, (error: unknown) => {
      preparingToShow = false
      const category = classifyBeforeShowFailure(error)
      const showAnyway = shouldShowAfterBeforeShowFailure(category)
      record('browser-window:before-show:failed', {
        windowId, reason, errorName: error instanceof Error ? error.name : undefined, outcome: category, show: showAnyway,
      })
      logError('[browser-window] Required window state could not be prepared', error)
      if (showAnyway) present()
    })
  }
}
