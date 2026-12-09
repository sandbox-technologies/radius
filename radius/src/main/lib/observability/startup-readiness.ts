import { app, BrowserWindow, webContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withSentryMain, type SentryMainSdk } from './sentry-runtime'
import { StartupReadinessState, startupReadinessAttributes } from './startup-readiness-state'
import { clearStartupUpdateDiagnostic, consumeStartupUpdateDiagnostic } from './startup-update-diagnostic'

function emitDiagnostic(callback: (sentry: SentryMainSdk) => void): void {
  try { withSentryMain(callback) } catch { /* Telemetry must never change startup or update behavior. */ }
}

const startupRunId = randomUUID()
const maxStartupMs = 180_000
let started = false
let experimentId: string | undefined
let previousRestart: { restartId?: string; previousRunId?: string; targetVersion?: string } = {}
const elapsed = () => Math.round(process.uptime() * 1000)
const startupEvents = /^(?:browser-window:(?:constructed|ready-to-show|show|hide|focus|closed|unresponsive|responsive|before-show:.*)|webcontents:(?:did-start-loading|dom-ready|did-finish-load|did-stop-loading|did-fail-load|preload-error|render-process-gone|renderer-stage)|renderer-load:(?:start|resolved|rejected)|space-.*|native-shell:.*|main:(?:diagnostics-start|before-restore-initial-windows|after-restore-initial-windows|restore-.*|app-activate.*|when-ready.*))$/
const state = new StartupReadinessState((event, attributes) => {
  emitDiagnostic(Sentry => Sentry.logger.info('radius.startup.phase', {
    startupRunId, startupEvent: event, pid: process.pid,
    ...(experimentId ? { startupExperiment: experimentId } : {}), ...previousRestart, ...attributes,
  }))
})

const diagnosticPath = (name: string) => join(app.getPath('userData'), name)
let lastPhase: { event: string; atMs: number } | undefined
/** The newest startup phase, kept for attributing a later main-thread block. */
export function lastStartupPhase(): { event: string; atMs: number } | undefined {
  return lastPhase
}
export function recordStartupReadiness(event: string, attributes: Record<string, unknown> = {}): void {
  lastPhase = { event, atMs: elapsed() }
  if (!started || elapsed() > maxStartupMs || !startupEvents.test(event)) return
  try { state.record(event, attributes, elapsed()) } catch { /* Diagnostics never block startup. */ }
}

export function startStartupReadinessDiagnostics(): void {
  if (started) return
  started = true
  // A local VM marker survives ShipIt relaunch without relying on inherited
  // environment variables. It is only a correlation ID, never a credential.
  try {
    const value = JSON.parse(readFileSync(diagnosticPath('startup-diagnostics-run.json'), 'utf8'))
    if (typeof value.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value.id)) experimentId = value.id
  } catch { /* Normal installations do not have an experiment marker. */ }
  try {
    previousRestart = consumeStartupUpdateDiagnostic(diagnosticPath('startup-update-diagnostic.json'))
  } catch { /* Ordinary launch, no update handoff. */ }
  emitDiagnostic(Sentry => {
    Sentry.setTag('startupRunId', startupRunId)
    if (experimentId) Sentry.setTag('startupExperiment', experimentId)
  })
  recordStartupReadiness('main:diagnostics-start', { appReady: app.isReady(), ...previousRestart })
  const startedAt = Date.now()
  let lastTick = startedAt
  let maxLag = 0
  const heartbeat = setInterval(() => {
    const now = Date.now()
    maxLag = Math.max(maxLag, now - lastTick - 1000); lastTick = now
    if (elapsed() >= maxStartupMs) clearInterval(heartbeat)
  }, 1000)
  heartbeat.unref()
  for (const waitMs of [5_000, 15_000, 30_000, 60_000, 120_000]) {
    const timer = setTimeout(() => {
      const pending = state.pending()
      const common = { waitMs, elapsedMs: elapsed(), pendingCount: pending.length,
        windowCount: BrowserWindow.getAllWindows().length, webContentsCount: webContents.getAllWebContents().length,
        rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        eventLoopLagMs: Math.max(maxLag, Date.now() - startedAt - waitMs) }
      emitDiagnostic(Sentry => {
        Sentry.logger.info('radius.startup.watchdog', { startupRunId,
          ...(experimentId ? { startupExperiment: experimentId } : {}), ...common })
        for (const window of pending) Sentry.logger.info('radius.startup.pending-window', {
          startupRunId, ...(experimentId ? { startupExperiment: experimentId } : {}), ...window, waitMs,
        })
      })
    }, waitMs)
    timer.unref()
  }
}

export function recordUpdateRestartReadiness(phase: 'prepare' | 'flushed' | 'intent-written' | 'cancelled', attributes: Record<string, unknown> = {}): void {
  if (phase === 'prepare') {
    previousRestart = { restartId: randomUUID(), previousRunId: startupRunId,
      ...(typeof attributes.targetVersion === 'string' ? { targetVersion: attributes.targetVersion } : {}) }
    try {
      writeFileSync(diagnosticPath('startup-update-diagnostic.json'), JSON.stringify({ ...previousRestart, createdAt: Date.now() }), { mode: 0o600 })
    } catch { /* Diagnostics must not change update behavior. */ }
  }
  emitDiagnostic(Sentry => Sentry.logger.info('radius.update.restart', {
    startupRunId, startupEvent: phase, ...(experimentId ? { startupExperiment: experimentId } : {}),
    ...previousRestart, ...startupReadinessAttributes(attributes), elapsedMs: elapsed(),
  }))
  if (phase === 'cancelled') {
    try { clearStartupUpdateDiagnostic(diagnosticPath('startup-update-diagnostic.json')) } catch { /* Best effort only. */ }
    previousRestart = {}
  }
}
