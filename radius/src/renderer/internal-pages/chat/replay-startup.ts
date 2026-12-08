import { onPrelaunchBootShellDismiss } from './prelaunch-composer'

/** Recording the initial DOM/CSS is optional work, not composer readiness.
 * Error capture remains installed before React. Replay intentionally starts at
 * the hydrated surface (or loading/error fallback), not the transient shell. */
export function startChatReplayAfterHandoff(start: () => void): void {
  let retired = false
  let idle: number | undefined
  const cancel = () => {
    retired = true
    if (idle !== undefined) window.cancelIdleCallback(idle)
    unsubscribe()
  }
  // Chromium supplies requestIdleCallback in every supported runtime. A hidden
  // prepared page may defer recording until presented; don't force optional
  // work onto its startup path using a timer deadline.
  const unsubscribe = onPrelaunchBootShellDismiss(() => {
    idle = window.requestIdleCallback(() => {
      window.removeEventListener('pagehide', cancel)
      if (!retired) start()
    })
  })
  window.addEventListener('pagehide', cancel, { once: true })
}
