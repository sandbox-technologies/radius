import type { SentryMainSdk } from './sentry-runtime'

export const MAIN_BLOCK_REPORT_THRESHOLD_MS = 5_000

/**
 * Facts that separate a busy main thread from one that was not scheduled.
 * Numbers only: a block that burned CPU for its duration was work; one with
 * near-zero CPU was a stall outside JS (sleep, a modal, a paused process).
 */
export type MainBlockDetail = {
  /** Main-process CPU over the sampled window, in percent of one core. */
  cpuPercent: number
  /** Length of the sampled window, which a block at its end stretches. */
  windowMs: number
  uptimeSeconds: number
  /** Time inside marked native modals in the window, already excluded from blockedMs. */
  nativeModalMs: number
}

const finite = (value: number, digits = 0) => Number.isFinite(value) ? Number(value.toFixed(digits)) : null

/** The newest startup phase when the block was reported, with its process uptime. */
export type MainBlockPhase = { event: string; atMs: number }

/** A recovered block is measurable without a native sampler or debugger session. */
export function createMainBlockReporter(
  Sentry: Pick<SentryMainSdk, 'captureEvent'>,
  now = Date.now,
  phase: () => MainBlockPhase | undefined = () => undefined,
) {
  let lastReportedAt = -Infinity
  return (blockedMs: number, detail?: MainBlockDetail): void => {
    if (!Number.isFinite(blockedMs) || blockedMs < MAIN_BLOCK_REPORT_THRESHOLD_MS || now() - lastReportedAt < 3_600_000) return
    lastReportedAt = now()
    let lastPhase: MainBlockPhase | undefined
    try { lastPhase = phase() } catch { lastPhase = undefined }
    Sentry.captureEvent({
      level: 'error',
      message: 'Main process event loop recovered after blocking',
      fingerprint: ['radius-main-event-loop-block'],
      tags: { component: 'runtime-health', ownedOperation: 'true', detection: 'after-recovery' },
      extra: {
        blockedMs: Math.round(blockedMs),
        ...(detail ? {
          cpuPercent: finite(detail.cpuPercent, 1),
          windowMs: finite(detail.windowMs),
          uptimeSeconds: finite(detail.uptimeSeconds),
          nativeModalMs: finite(detail.nativeModalMs),
        } : {}),
        ...(lastPhase ? { lastStartupPhase: lastPhase.event, lastStartupPhaseAtMs: finite(lastPhase.atMs) } : {}),
      },
    })
  }
}
