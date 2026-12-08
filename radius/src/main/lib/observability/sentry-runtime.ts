import { sanitizeSentryBreadcrumb, sanitizeSentryEvent, sanitizeSentryLog } from '@inspector/observability'
import { installOperationalWarningReporter, inDiagnosticCohort } from '@shared/observability/operational-warnings'
import { installIngestionHealth } from './ingestion-health'
import { startRuntimeHealth } from './runtime-health'
import { installSentrySessionProtocol } from './sentry-session-protocol'
import { telemetryDisabled } from './telemetry-switch'
import { app, BrowserWindow, ipcMain, session, type Session } from 'electron'
import { createRequire } from 'node:module'
import { readSentryDiagnosticUser, writeSentryDiagnosticUser } from './sentry-diagnostic-state'

import {
  buildRadiusBrowserSentryRelease,
  buildRadiusBrowserSentryTags,
  getRadiusBrowserSentryEnvironment,
  readRadiusBrowserSentryDsn,
  shouldEnableRadiusBrowserSentry,
  RADIUS_BROWSER_SENTRY_DSN,
  RADIUS_BROWSER_SENTRY_EVAL_ENVIRONMENT,
  RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_MAIN,
} from '@shared/observability/sentry-config'
import { getRadiusBrowserBuildMetadata } from '@main/lib/build-metadata'
import { getInstallId } from '@main/lib/install-id'
import { getProfileRegistry } from '@main/features/profiles/registry/profile-registry'
import {
  isFullSentryDiagnosticsUser,
  SENTRY_DIAGNOSTICS_CHANGED_EVENT,
  SENTRY_DIAGNOSTICS_GET_STATE_CHANNEL,
  sentryDiagnosticTraceSampleRate,
  withSentryDiagnosticFilter,
} from '@shared/observability/sentry-diagnostics'

let initialized = false
let enabled = false
let fullDiagnostics = false
let profilingSetup: Promise<void> | undefined
let loadedSdk: SentryMainSdk | undefined

export function setSentryDiagnosticUser(user: { id?: string } | null): void {
  const previous = fullDiagnostics
  fullDiagnostics = isFullSentryDiagnosticsUser(user)
  try {
    writeSentryDiagnosticUser(app.getPath('userData'), user)
  } catch {
    console.warn('[radius:sentry-runtime] Could not persist diagnostic startup sampling')
  }
  if (previous !== fullDiagnostics) {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed() || window.webContents.isDestroyed()) continue
      try {
        window.webContents.send(SENTRY_DIAGNOSTICS_CHANGED_EVENT, fullDiagnostics)
      } catch {
        // A window may close while diagnostic state is being broadcast.
      }
    }
  }
  const Sentry = loadedSdk
  if (!enabled || !Sentry) return
  Sentry.setTag('fullDiagnostics', String(fullDiagnostics))
  if (!fullDiagnostics || profilingSetup) return

  // Load the native profiler only for the diagnostic account. Sampling is
  // checked for every new profile, so signing out disables new profiles.
  profilingSetup = import('@sentry/profiling-node')
    .then(({ nodeProfilingIntegration }) => {
      Sentry.addIntegration(nodeProfilingIntegration())
      Sentry.setTag('mainProfiling', 'ready')
    })
    .catch((error: unknown) => {
      Sentry.setTag('mainProfiling', 'unavailable')
      Sentry.captureException(error, { tags: { component: 'diagnostic-profiling' } })
    })
}

export function getRadiusBrowserSentrySessions(): Session[] {
  const sessions = new Set<Session>()
  sessions.add(session.defaultSession)

  for (const profile of getProfileRegistry().listProfiles()) {
    if (profile.partition) {
      sessions.add(session.fromPartition(profile.partition))
    }
  }

  return Array.from(sessions)
}

export function initSentryMain(): void {
  if (initialized) return

  // Renderers receive only the diagnostic flag, never the auth session.
  ipcMain.handle(SENTRY_DIAGNOSTICS_GET_STATE_CHANNEL, () => fullDiagnostics)

  const metadata = getRadiusBrowserBuildMetadata()
  const dsn = readRadiusBrowserSentryDsn(
    process.env.RADIUS_BROWSER_SENTRY_DSN,
    process.env.SENTRY_DSN || RADIUS_BROWSER_SENTRY_DSN,
  )
  const forceEnableInDev = process.env.RADIUS_BROWSER_SENTRY_ENABLE_DEV === '1'
  enabled = !telemetryDisabled() && shouldEnableRadiusBrowserSentry({
    dsn,
    forceEnableInDev,
    isPackaged: app.isPackaged,
  })

  if (!enabled) {
    initialized = true
    return
  }

  const diagnosticUser = readSentryDiagnosticUser(app.getPath('userData'))
  fullDiagnostics = isFullSentryDiagnosticsUser(diagnosticUser)
  let startupProfiler: ReturnType<typeof import('@sentry/profiling-node').nodeProfilingIntegration> | undefined
  let startupProfilerError: unknown
  const profilingCohort = inDiagnosticCohort(getInstallId(), 5)
  if (fullDiagnostics || profilingCohort) {
    try {
      const { nodeProfilingIntegration } = createRequire(import.meta.url)('@sentry/profiling-node') as typeof import('@sentry/profiling-node')
      startupProfiler = nodeProfilingIntegration()
    } catch (error) {
      startupProfilerError = error
    }
  }

  // Agent-harness (eval) launches report under their own environment so
  // their errors never count against a release channel's real users.
  const harnessRun = process.env.INSPECTOR_AGENT_HARNESS === '1'
  try {
    // Enabled crash/protocol instrumentation must initialize before app.ready.
    // Disabled telemetry must not evaluate this optional SDK at all. Keep this
    // explicit early demand synchronous; withSentryMain remains synchronous.
    const Sentry = loadedSdk ??= createRequire(import.meta.url)('@sentry/electron/main') as SentryMainSdk
    Sentry.init({
      dsn,
      sendDefaultPii: false,
      environment: harnessRun ? RADIUS_BROWSER_SENTRY_EVAL_ENVIRONMENT : getRadiusBrowserSentryEnvironment({ ...metadata, version: app.getVersion() }, app.isPackaged),
      release: buildRadiusBrowserSentryRelease(app.getVersion()),
      tracesSampler: ({ inheritOrSampleWith }) => sentryDiagnosticTraceSampleRate(
        fullDiagnostics, app.isPackaged ? 0.3 : 1, inheritOrSampleWith,
      ),
      profilesSampler: context => String(context.transactionContext?.op ?? '').startsWith('gen_ai') ? 0 : (fullDiagnostics || profilingCohort ? 1 : 0),
      maxBreadcrumbs: 60,
      maxValueLength: 1024,
      beforeBreadcrumb: sanitizeSentryBreadcrumb,
      beforeSend: sanitizeSentryEvent,
      beforeSendTransaction: sanitizeSentryEvent,
      beforeSendLog: sanitizeSentryLog,
      sendClientReports: true,
      initialScope: { user: diagnosticUser ?? { id: getInstallId() }, tags: { fullDiagnostics: String(fullDiagnostics) } },
      enableLogs: true,
      tracePropagationTargets: [/^https:\/\/(?:www\.)?(?:radiusbrowser\.com|tryinspector\.com|release-kit\.dev)(?:\/|$)/],
      ipcMode: Sentry.IPCMode.Both,
      integrations: (integrations) => [
        ...integrations
          .filter((integration) => integration.name !== 'PreloadInjection')
          .map((integration) => withSentryDiagnosticFilter(integration, () => fullDiagnostics)),
        ...(startupProfiler ? [startupProfiler] : []),
        Sentry.startupTracingIntegration(),
      ],
      getSessions: getRadiusBrowserSentrySessions,
      transportOptions: {
        maxAgeDays: 30,
        maxQueueSize: 50,
        flushAtStartup: true,
      },
      ignoreErrors: [...RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_MAIN],
    })
    Sentry.setTags({ ...buildRadiusBrowserSentryTags(metadata), 'profiling.cohort': String(profilingCohort) })
    if (harnessRun) {
      // Renderer events are forwarded through this process carrying the
      // build's channel; restamp them too.
      Sentry.addEventProcessor((event) => ({ ...event, environment: RADIUS_BROWSER_SENTRY_EVAL_ENVIRONMENT }))
      Sentry.setTag('agentHarness', 'true')
      const harnessRunId = process.env.INSPECTOR_AGENT_HARNESS_RUN_ID?.trim()
      if (harnessRunId) Sentry.setTag('agentHarnessRun', harnessRunId)
    }
    installSentrySessionProtocol()
    installIngestionHealth(Sentry)
    installOperationalWarningReporter(console, (level, event, attributes) => Sentry.logger[level](event, attributes))
    void app.whenReady().then(() => startRuntimeHealth(Sentry)).catch(() => { /* Optional runtime diagnostics. */ })
    // Native stack sampling SIGSEGVs in the pinned Electron run-as-Node probe.
    // Runtime health reports recovered main-thread blocks without native sampling.
    Sentry.setTag('mainHangDetection', 'recovered-blocks')
    if (startupProfiler) {
      profilingSetup = Promise.resolve()
      Sentry.setTag('mainProfiling', 'ready')
    } else if (startupProfilerError) {
      Sentry.setTag('mainProfiling', 'unavailable')
      Sentry.captureException(startupProfilerError, { tags: { component: 'diagnostic-profiling' } })
    }
    initialized = true
  } catch (error) {
    console.warn('[radius:sentry-runtime] Failed to initialize:', error)
    initialized = true
    enabled = false
  }
}

export function isSentryMainEnabled(): boolean {
  return enabled
}

// Single gated entry point to the Sentry SDK from the main process. All
// observability adapters should call `withSentryMain` rather than reading
// the SDK directly, so the enabled-check is consolidated and any future
// instrumentation gating (e.g. per-feature kill switches) can be added in
// one place.
export function withSentryMain<T>(fn: (sentry: SentryMainSdk) => T): T | undefined {
  if (!enabled || !loadedSdk) return undefined
  return fn(loadedSdk)
}

// Type-only re-export so adapters can reference SDK types without taking a
// runtime dependency on the SDK at module-load time.
export type SentryMainSdk = typeof import('@sentry/electron/main')
