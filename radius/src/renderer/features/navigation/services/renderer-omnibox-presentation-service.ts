import { recordBenchmarkDuration, recordBenchmarkEvent } from '@renderer/features/tabs/lib/benchmark-diagnostics'
export * from '@shared/navigation/omnibox/presentation-service'
export type { OmniboxLaunchPlanOptions as RendererOmniboxLaunchPlanOptions } from '@shared/navigation/omnibox/presentation-service'
export type { OmniboxLaunchPlan as RendererOmniboxLaunchPlan } from '@shared/navigation/omnibox/presentation-service'
export type { OmniboxPresentationUpdateMetadata as RendererOmniboxPresentationUpdateMetadata } from '@shared/navigation/omnibox/presentation-service'
export type { OmniboxPresentationHost as RendererOmniboxPresentationHost } from '@shared/navigation/omnibox/presentation-service'
export { buildOmniboxLaunchPlan as buildRendererOmniboxLaunchPlan } from '@shared/navigation/omnibox/presentation-service'
export { OmniboxPresentationService as RendererOmniboxPresentationService } from '@shared/navigation/omnibox/presentation-service'
import { OmniboxPresentationService as RendererOmniboxPresentationService } from '@shared/navigation/omnibox/presentation-service'

export const rendererOmniboxPresentationService = new RendererOmniboxPresentationService({
  now: () => window.performance.now(),
  recordDuration: recordBenchmarkDuration,
  recordEvent: recordBenchmarkEvent,
  updateOverlay: (request) => window.browserShell.updateOmnibarOverlay(request),
})
