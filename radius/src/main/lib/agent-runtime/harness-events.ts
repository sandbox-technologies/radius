import type { CliLoginFailureContext } from '../observability/cli-login-failure-data'
import type { HarnessDiagnostic } from './harness-diagnostics'

export type WorkerEvent =
  | { type: 'auth-changed' }
  | { type: 'diagnostic'; extensionId: string; diagnostic: HarnessDiagnostic }
  | { type: 'exit'; extensionId: string; provider: string; code: number | null; signal: NodeJS.Signals | null }

type HarnessEvent = WorkerEvent | { type: 'login'; error: unknown; context: CliLoginFailureContext }
let reporter: ((event: HarnessEvent) => void) | undefined

export function setHarnessReporter(report: (event: HarnessEvent) => void) {
  reporter = report
}

export function reportHarnessEvent(event: HarnessEvent) {
  try {
    reporter?.(event)
  } catch {
    // Reporting must never replace a login failure or interrupt worker cleanup.
  }
}
