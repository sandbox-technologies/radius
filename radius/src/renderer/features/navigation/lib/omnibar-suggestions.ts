import { getCachedFaviconDataUri } from '@renderer/shared/lib/favicon-cache'
import { buildLocalOmnibarScopeSuggestions as buildShared } from '@shared/navigation/omnibox/suggestions'
export * from '@shared/navigation/omnibox/suggestions'

export function buildLocalOmnibarScopeSuggestions(params: Parameters<typeof buildShared>[0]) {
  return buildShared(params, getCachedFaviconDataUri)
}
