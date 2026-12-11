type ClosableWindow = { isDestroyed(): boolean; close(): void }

/** Empties the app of windows for an update restart, before the updater is
 * asked to quit and relaunch.
 *
 * Electron's quitAndInstall closes the windows itself and abandons the relaunch
 * as soon as one of them prevents its close. A Space host always prevents its
 * first close so it can close its runtimes in order, so the updater must only
 * be asked once every window has closed through the ordinary close path. */
export class UpdateRestartWindowClose {
  private settle: ((closed: boolean) => void) | null = null

  constructor(private readonly windows: () => readonly ClosableWindow[]) {}

  /** Resolves true once no window remains, false when the restart is cancelled. */
  closeAll(): Promise<boolean> {
    this.settle?.(false)
    // Newest first, matching the order Electron uses for its own close pass.
    const open = this.windows().filter(window => !window.isDestroyed()).reverse()
    if (!open.length) return Promise.resolve(true)
    return new Promise(resolve => {
      const settle = (closed: boolean): void => {
        if (this.settle !== settle) return
        this.settle = null
        resolve(closed)
      }
      this.settle = settle
      for (const window of open) {
        if (this.settle !== settle) return
        if (!window.isDestroyed()) window.close()
      }
    })
  }

  /** The last window closed. True when a pending restart was waiting for it,
   * in which case the caller must leave quitting to the updater. */
  allClosed(): boolean {
    if (!this.settle) return false
    this.settle(true)
    return true
  }

  /** A window stayed open, or the restart was abandoned for another reason. */
  cancelled(): void {
    this.settle?.(false)
  }
}
