import { recordBenchmarkDuration, recordBenchmarkEvent } from '@renderer/features/tabs/lib/benchmark-diagnostics'
import type { WebContentsHandle } from '@renderer/features/tabs/runtime/tab-manager'
import { OmniboxChromiumSessionService, type OmniboxContentSource } from '@shared/navigation/omnibox/chromium-session-service'

export * from '@shared/navigation/omnibox/chromium-session-service'
export { OmniboxChromiumSessionService as RendererOmniboxChromiumSessionService } from '@shared/navigation/omnibox/chromium-session-service'
export type {
  OmniboxChromiumSessionHost as RendererOmniboxChromiumSessionHost,
  OmniboxChromiumSessionStartOptions as RendererOmniboxChromiumSessionStartOptions,
} from '@shared/navigation/omnibox/chromium-session-service'
export type OmniboxCapableWebContents = WebContentsHandle & OmniboxContentSource

/** The renderer supplies diagnostics; it does not own the Chromium session implementation. */
export const rendererOmniboxChromiumSessionService = new OmniboxChromiumSessionService({
  now: () => window.performance.now(),
  recordDuration: recordBenchmarkDuration,
  recordEvent: recordBenchmarkEvent,
  reportError: (message, detail) => console.warn(message, detail),
})
