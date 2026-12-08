import { getCachedFaviconDataUri, ensureFaviconDataUri, ensureSavedPageFaviconDataUri } from '@renderer/shared/lib/favicon-cache'
export * from '@shared/navigation/omnibox/result-mapper'
export type { OmniboxResultMapperHost as RendererOmniboxResultMapperHost } from '@shared/navigation/omnibox/result-mapper'
export type { OmniboxResultMapOptions as RendererOmniboxResultMapOptions } from '@shared/navigation/omnibox/result-mapper'
export type { OmniboxResultMapResult as RendererOmniboxResultMapResult } from '@shared/navigation/omnibox/result-mapper'
export { OmniboxResultMapper as RendererOmniboxResultMapper } from '@shared/navigation/omnibox/result-mapper'
import { OmniboxResultMapper as RendererOmniboxResultMapper } from '@shared/navigation/omnibox/result-mapper'

export const rendererOmniboxResultMapper = new RendererOmniboxResultMapper({
  getCachedFavicon: getCachedFaviconDataUri,
  ensureFavicon: (value) => ensureFaviconDataUri(value),
  ensureSavedPageFavicon: (pageUrl, webContents) =>
    ensureSavedPageFaviconDataUri(pageUrl, webContents),
})
