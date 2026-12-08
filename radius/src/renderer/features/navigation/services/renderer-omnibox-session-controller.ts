import { RendererOmniboxQueryStateService } from './renderer-omnibox-query-state-service'
import { rendererOmniboxChromiumSessionService } from './renderer-omnibox-chromium-session-service'
import { rendererOmniboxActionService } from './renderer-omnibox-action-service'
import { rendererOmniboxPresentationService } from './renderer-omnibox-presentation-service'
import { rendererOmniboxResultMapper } from './renderer-omnibox-result-mapper'
import { rendererOmniboxSubmissionService } from './renderer-omnibox-submission-service'
import { logOmniboxKeywordDebug, logSearchDebug } from '../lib/search-debug-log'
import { recordBenchmarkDuration, recordBenchmarkEvent } from '@renderer/features/tabs/lib/benchmark-diagnostics'
export * from '@shared/navigation/omnibox/session-controller'
export type { OmniboxSessionPorts as RendererOmniboxSessionPorts } from '@shared/navigation/omnibox/session-controller'
export type { OmniboxSessionBeginOptions as RendererOmniboxSessionBeginOptions } from '@shared/navigation/omnibox/session-controller'
export type { OmniboxSessionControllerHost as RendererOmniboxSessionControllerHost } from '@shared/navigation/omnibox/session-controller'
export type { OmniboxSessionControllerDependencies as RendererOmniboxSessionControllerDependencies } from '@shared/navigation/omnibox/session-controller'
export { OmniboxSessionController as RendererOmniboxSessionController } from '@shared/navigation/omnibox/session-controller'
import { OmniboxSessionController as RendererOmniboxSessionController } from '@shared/navigation/omnibox/session-controller'

export function createRendererOmniboxSessionController(): RendererOmniboxSessionController {
  const queryState = new RendererOmniboxQueryStateService({
    clearTimeout: (handle) => window.clearTimeout(handle),
    setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
    logKeywordDebug: logOmniboxKeywordDebug,
  })
  return new RendererOmniboxSessionController(
    {
      actions: rendererOmniboxActionService,
      chromium: rendererOmniboxChromiumSessionService,
      presentation: rendererOmniboxPresentationService,
      queryState,
      resultMapper: rendererOmniboxResultMapper,
      submission: rendererOmniboxSubmissionService,
    },
    {
      drainQueuedInputEvents: () => {
        const startedAtMs = window.performance.now()
        return new Promise((resolve) => {
          window.setTimeout(() => {
            recordBenchmarkDuration(
              'addressBar.nativeOmnibar.waitForQueuedInputEvents',
              startedAtMs,
            )
            resolve()
          }, 0)
        })
      },
      logKeywordDebug: logOmniboxKeywordDebug,
      logSearchDebug,
      now: () => window.performance.now(),
      recordDuration: recordBenchmarkDuration,
      recordEvent: recordBenchmarkEvent,
      reportError: (message, detail) => console.warn(message, detail),
    },
  )
}

let windowRendererOmniboxSessionController: RendererOmniboxSessionController | null = null

/** One browser-side omnibox coordinator per renderer window. */
export function getWindowRendererOmniboxSessionController(): RendererOmniboxSessionController {
  windowRendererOmniboxSessionController ??= createRendererOmniboxSessionController()
  return windowRendererOmniboxSessionController
}
