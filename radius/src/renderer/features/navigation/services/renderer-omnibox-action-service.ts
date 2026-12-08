export * from '@shared/navigation/omnibox/action-service'
export type { OmniboxDeletionResult as RendererOmniboxDeletionResult } from '@shared/navigation/omnibox/action-service'
export type { OmniboxActionResult as RendererOmniboxActionResult } from '@shared/navigation/omnibox/action-service'
export type { OmniboxActionServiceHost as RendererOmniboxActionServiceHost } from '@shared/navigation/omnibox/action-service'
export { OmniboxActionService as RendererOmniboxActionService } from '@shared/navigation/omnibox/action-service'
import { OmniboxActionService as RendererOmniboxActionService } from '@shared/navigation/omnibox/action-service'

export const rendererOmniboxActionService = new RendererOmniboxActionService({
  warn: (message, detail) => console.warn(message, detail),
})
