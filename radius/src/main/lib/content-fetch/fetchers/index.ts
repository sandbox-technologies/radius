// Importing this module registers every ported electron-dev fetcher
// with radius's `ContentFetchController` via the `fetcherAsExtractor`
// adapter. Each fetcher is gated by radius's existing `tab-context-{site}`
// flag — flag off, fetcher's match() returns undefined, pickExtractor
// falls through to the selector extractor (if any) or generic.
//
// Order of imports does not matter: pickExtractor resolves by URL
// match priority. All fetcher-adapters register at priority 200, above
// radius's selector extractors (100) and generic (0). Where both a
// selector and a fetcher exist for a URL (github / reddit / linkedin /
// notion), the fetcher wins.
//
// Bootstrap is demand-loaded by content-fetch-integrations.ts alongside
// the existing selector extractors and integration registrations.

import { registerExtractor } from '../content-fetch-controller.ts'
import { fetcherAsExtractor } from './extractor-adapter.ts'
import { githubFetcher } from './github.ts'
import { linkedInFetcher } from './linkedin.ts'
import { notionFetcher } from './notion.ts'
import { redditFetcher } from './reddit.ts'

registerExtractor(
  fetcherAsExtractor(githubFetcher, { featureFlagKey: 'tab-context-github' }),
)
registerExtractor(
  fetcherAsExtractor(redditFetcher, { featureFlagKey: 'tab-context-reddit' }),
)
registerExtractor(
  fetcherAsExtractor(linkedInFetcher, { featureFlagKey: 'tab-context-linkedin' }),
)
registerExtractor(
  fetcherAsExtractor(notionFetcher, { featureFlagKey: 'tab-context-notion' }),
)
