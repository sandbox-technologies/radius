export * from '@shared/navigation/omnibox/submission-service'
export type { OmniboxSubmissionResult as RendererOmniboxSubmissionResult } from '@shared/navigation/omnibox/submission-service'
export type { OmniboxSubmissionPorts as RendererOmniboxSubmissionPorts } from '@shared/navigation/omnibox/submission-service'
export type { OmniboxSubmissionOptions as RendererOmniboxSubmissionOptions } from '@shared/navigation/omnibox/submission-service'
export type { OmniboxSubmissionServiceHost as RendererOmniboxSubmissionServiceHost } from '@shared/navigation/omnibox/submission-service'
export { OmniboxSubmissionService as RendererOmniboxSubmissionService } from '@shared/navigation/omnibox/submission-service'
import { OmniboxSubmissionService as RendererOmniboxSubmissionService } from '@shared/navigation/omnibox/submission-service'
import { rendererOmniboxLocalScopeService } from './renderer-omnibox-local-scope-service'
import { rendererOmniboxActionService } from './renderer-omnibox-action-service'

export const rendererOmniboxSubmissionService = new RendererOmniboxSubmissionService(
  rendererOmniboxLocalScopeService,
  rendererOmniboxActionService,
  {
    warn: (message, detail) => console.warn(message, detail),
  },
)
