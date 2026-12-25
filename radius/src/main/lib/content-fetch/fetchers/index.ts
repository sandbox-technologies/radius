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
import { canvasLmsFetcher } from './canvas-lms.ts'
import { fetcherAsExtractor } from './extractor-adapter.ts'
import { githubFetcher } from './github.ts'
import { googleDocsFetcher } from './google-docs.ts'
import { googleSheetsFetcher } from './google-sheets.ts'
import { googleSlidesFetcher } from './google-slides.ts'
import { linkedInFetcher } from './linkedin.ts'
import { nextjsDevErrorsFetcher } from './nextjs-dev-errors.ts'
import { notionFetcher } from './notion.ts'
import { redditFetcher } from './reddit.ts'
import { youtubeTranscriptFetcher } from './youtube-transcript.ts'
import { youtubeVideoDetailsFetcher } from './youtube-video-details.ts'

// Flag-key map: each fetcher → the radius `tab-context-*` flag that
// controls it. youtube-video-details shares a flag with the transcript
// fetcher (they cover the same youtube watch-page intent).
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
registerExtractor(
  fetcherAsExtractor(nextjsDevErrorsFetcher, { featureFlagKey: 'tab-context-nextjs-dev-errors' }),
)
registerExtractor(
  fetcherAsExtractor(googleDocsFetcher, { featureFlagKey: 'tab-context-google-docs' }),
)
registerExtractor(
  fetcherAsExtractor(googleSheetsFetcher, { featureFlagKey: 'tab-context-google-sheets' }),
)
registerExtractor(
  fetcherAsExtractor(googleSlidesFetcher, { featureFlagKey: 'tab-context-google-slides' }),
)
registerExtractor(
  fetcherAsExtractor(youtubeTranscriptFetcher, {
    featureFlagKey: 'tab-context-youtube-transcript',
  }),
)
registerExtractor(
  fetcherAsExtractor(youtubeVideoDetailsFetcher, {
    // Shares the youtube-transcript flag intentionally — they cover the
    // same user intent (give the agent youtube watch-page context).
    featureFlagKey: 'tab-context-youtube-transcript',
  }),
)
registerExtractor(
  fetcherAsExtractor(canvasLmsFetcher, { featureFlagKey: 'tab-context-canvas' }),
)
