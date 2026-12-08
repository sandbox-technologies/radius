type TerminalGrid = { cols: number; rows: number }
type Schedule = (callback: () => void, delayMs: number) => () => void

// Match Ghostty's I/O resize coalescing (src/termio/Thread.zig, Coalesce.min_ms).
// This is not a pointer/animation delay: native panes track the pointer directly.
// A bounded, non-resetting window prevents back-to-back SIGWINCH redraws from
// being generated at intermediate grids that the shell has already superseded.
export const TERMINAL_RESIZE_COALESCE_MS = 25

function scheduleTimeout(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export class TerminalResizeCoalescer {
  private latest: { grid: TerminalGrid; isCurrent?: () => boolean } | null = null
  private cancel: (() => void) | null = null

  constructor(
    private readonly apply: (grid: TerminalGrid) => void,
    private readonly schedule: Schedule = scheduleTimeout,
  ) {}

  request(grid: TerminalGrid, isCurrent?: () => boolean): void {
    this.latest = { grid, isCurrent }
    if (this.cancel) return
    this.cancel = this.schedule(() => {
      this.cancel = null
      const latest = this.latest
      this.latest = null
      if (latest && (!latest.isCurrent || latest.isCurrent())) this.apply(latest.grid)
    }, TERMINAL_RESIZE_COALESCE_MS)
  }

  clear(): void {
    this.cancel?.()
    this.cancel = null
    this.latest = null
  }
}
