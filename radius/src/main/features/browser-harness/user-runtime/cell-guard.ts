import { recordBrowserMetric } from '../telemetry/scope.ts'
import type { BrowserRunSession } from './sandbox/session.ts'
import type { ExtendableCellDeadline } from './cell-deadline.ts'

/**
 * Fences a cell's continuations after its tool call has returned. A timed-out
 * cell keeps executing (promises are not cancelable) inside the persistent
 * session; without this fence its late `release`/`claim`/checkpoint calls
 * silently mutate the state the next cell is working with.
 */
export type CellGuard = {
  epoch: number
  isCurrent: () => boolean
  signal: AbortSignal
  noteStale: (message: string) => void
  // Grants extra runway on the cell deadline for runtime-owned work the model
  // should not have to budget for (decisive checkpoint evaluation).
  extendDeadline: (ms: number) => void
  // Milliseconds until the (possibly extended) cell deadline. Waits clamp to
  // this so a wait can never outlive the cell that issued it.
  remainingMs: () => number
}

export function staleCellRefusal(operation: string): Record<string, unknown> {
  return {
    ok: false,
    ignoredStaleCell: true,
    reason: `${operation} came from a browser_run cell that already timed out; it was ignored. Re-issue it from the current cell if it is still intended.`,
  }
}

/**
 * Registers this cell as the session's current one (marking every earlier
 * cell's continuations stale) and returns its guard.
 */
export function createCellGuard(
  session: BrowserRunSession,
  deadline: ExtendableCellDeadline,
  signal: AbortSignal,
): CellGuard {
  session.cellEpoch += 1
  const guard: CellGuard = {
    epoch: session.cellEpoch,
    // Stale as soon as EITHER a newer cell starts (epoch bumped) OR this cell's
    // own run ends (signal aborted on timeout/error). The abort clause closes
    // the window between "the tool reported a timeout" and "the next cell
    // starts": a continuation firing a release/claim/checkpoint in that gap
    // would otherwise still see itself as current and mutate the session.
    isCurrent: () => session.cellEpoch === guard.epoch && !signal.aborted,
    signal,
    noteStale: (message) => {
      recordBrowserMetric('late_effects_blocked')
      session.staleCellNotices.push(message)
    },
    extendDeadline: (ms) => {
      deadline.extend(ms)
    },
    remainingMs: () => deadline.remainingMs(),
  }
  return guard
}

/**
 * Zombie fence for tab-lifecycle mutations: claim/open/release from a cell
 * that already timed out must not retarget, spawn or hand back tabs under the
 * feet of the current cell.
 */
export function guardTabLifecycleMethods(
  tabs: Record<string, unknown>,
  cellGuard: CellGuard,
): void {
  for (const mutating of ['claim', 'open', 'release'] as const) {
    const real = tabs[mutating]
    if (typeof real !== 'function') continue
    const bound = (real as (input?: unknown) => Promise<unknown>).bind(tabs)
    tabs[mutating] = async (input?: unknown) => {
      if (!cellGuard.isCurrent()) {
        cellGuard.noteStale(`Blocked browser.tabs.${mutating} from timed-out cell #${cellGuard.epoch}.`)
        return staleCellRefusal(`browser.tabs.${mutating}`)
      }
      return bound(input)
    }
  }
}
