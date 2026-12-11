type ClosableWindow = { isDestroyed(): boolean; close(): void; destroy?(): void }

/** Empties the app of windows for an update restart, before the updater is
 * asked to quit and relaunch.
 *
 * Electron's quitAndInstall closes the windows itself and abandons the relaunch
 * as soon as one of them prevents its close. A Space host always prevents its
 * first close so it can close its runtimes in order, so the updater must only
 * be asked once every window is gone. Explicit force consent bypasses the
 * ordinary close path; other callers retain its cancellable behavior. */
export class UpdateRestartWindowClose {
  private settle: ((closed: boolean) => void) | null = null
  private forcing = false

  constructor(private readonly windows: () => readonly ClosableWindow[]) {}

  /** Resolves true once no window remains, false when the restart is cancelled. */
  closeAll(options: { force?: boolean } = {}): Promise<boolean> {
    this.settle?.(false)
    // Newest first, matching the order Electron uses for its own close pass.
    let open = this.windows().filter(window => !window.isDestroyed()).reverse()
    if (!open.length) return Promise.resolve(true)
    return new Promise((resolve, reject) => {
      const settle = (closed: boolean): void => {
        if (this.settle !== settle) return
        this.settle = null
        resolve(closed)
      }
      this.settle = settle
      this.forcing = options.force === true
      try {
        for (let pass = 0; pass < 16; pass++) {
          for (const window of open) {
            if (this.settle !== settle) return
            if (window.isDestroyed()) continue
            // Only the explicit app-wide warning grants this authority.
            if (options.force) {
              if (!window.destroy) throw new Error('Window does not support forced restart teardown.')
              window.destroy()
            } else window.close()
          }
          if (!options.force) return // ordinary close awaits window-all-closed
          // Closed callbacks may create another window. Include it without
          // entering an unbounded loop if a broken callback keeps spawning.
          open = this.windows().filter(window => !window.isDestroyed()).reverse()
          if (!open.length) { settle(true); return }
        }
        throw new Error('Windows kept reopening during restart teardown.')
      } catch (error) {
        if (this.settle === settle) this.settle = null
        reject(error)
        return
      } finally {
        this.forcing = false
      }
    })
  }

  /** The last window closed. True when a pending restart was waiting for it,
   * in which case the caller must leave quitting to the updater. */
  allClosed(): boolean {
    if (!this.settle) return false
    if (this.forcing) return true // finish the pass before trusting reentrant callbacks
    this.settle(true)
    return true
  }

  /** A window stayed open, or the restart was abandoned for another reason. */
  cancelled(): void {
    this.settle?.(false)
  }
}
