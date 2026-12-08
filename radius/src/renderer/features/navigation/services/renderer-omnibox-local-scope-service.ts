import { getCachedFaviconDataUri } from '@renderer/shared/lib/favicon-cache'
export * from '@shared/navigation/omnibox/local-scope-service'
export type { OmniboxKeywordModeState as RendererOmniboxKeywordModeState } from '@shared/navigation/omnibox/local-scope-service'
export type { OmniboxLocalSubmissionResolution as RendererOmniboxLocalSubmissionResolution } from '@shared/navigation/omnibox/local-scope-service'
export { OmniboxLocalScopeService as RendererOmniboxLocalScopeService } from '@shared/navigation/omnibox/local-scope-service'
import { OmniboxLocalScopeService as RendererOmniboxLocalScopeService } from '@shared/navigation/omnibox/local-scope-service'

export const rendererOmniboxLocalScopeService = new RendererOmniboxLocalScopeService(getCachedFaviconDataUri)
