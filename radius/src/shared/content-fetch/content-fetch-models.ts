/**
 * Content-fetch core types — port of Dia's `ContentFetchModels.swift`.
 *
 * These types describe the orchestration layer that turns a tab attachment
 * descriptor into a `ResolvedAttachmentContent`. They are shared between
 * main (which owns the orchestration) and the renderer (which provides
 * the JS-injection primitive).
 */

/** Where the request originated. Mirrors Dia `ContentFetchSource`. */
export type ContentFetchSource =
  | 'user-attached-tab'
  | 'user-attached-tab-group'
  | 'user-attached-all-tabs'
  | 'prefetcher'
  | 'sources-controller-rehydrate'

/** Who called: chat? prefetch? skill? Mirrors Dia `ContentFetchCallSource`. */
export type ContentFetchCallSource =
  | 'chat'
  | 'prefetch'
  | 'skill'
  | 'tool'
  | 'sources'

export type ConversionStrategy = 'convertHTMLToMarkdown' | 'json' | 'unknown'

/**
 * How a link is written into the content:
 *   - `text`: its words only. The default: an address costs as much of the
 *     prompt as the words do and rarely helps answer a question about the page.
 *   - `reference`: its words and a number, with the addresses listed at the
 *     end. For pages that are about their links, such as search results.
 *   - `inline`: `[words](address)` in place.
 */
export type LinkStyle = 'text' | 'inline' | 'reference'

/**
 * Cache policy for a fetch. Mirrors Dia `RefreshMode`. The default is
 * `refreshPeriodically`; `fetchOnce` enforces a one-shot read and throws
 * `contentAccessedMoreThanOnceWithRefreshModeNone` on the second access.
 */
export type RefreshMode = 'refreshPeriodically' | 'alwaysUpToDate' | 'fetchOnce'

export interface ContentFetchOptions {
  source: ContentFetchSource
  callSource: ContentFetchCallSource
  /** Hard ceiling for the whole pipeline (extract + convert). */
  timeoutMs?: number
  /** Conversion strategy hint; the extractor may override. */
  conversionStrategy?: ConversionStrategy
  /** `text` is the default; `reference` collects `[1]: url` footnotes. */
  linkStyle?: LinkStyle
  refreshMode?: RefreshMode
  /** Cache scope (profile / browsing-session id). Required for cache safety. */
  partition?: string
  /**
   * If set, the controller skips the URL routing pass and always uses
   * this extractor.
   */
  forceExtractor?: string
}

export interface ContentPrefetchParameters {
  /**
   * Soft deadline; the prefetcher will yield to higher-priority work
   * after this many ms regardless of completion state.
   */
  deadlineMs: number
  /**
   * Cap on concurrent prefetch jobs. Defaults to 2 in production.
   */
  maxConcurrent: number
}

/**
 * Errors that can surface from the content-fetch pipeline. The codes mirror
 * Dia's `ContentFetchError` cases verbatim so the failure-signature table
 * in the iteration skill stays portable.
 */
export type ContentFetchErrorCode =
  | 'invalidState'
  | 'contentAccessedMoreThanOnceWithRefreshModeNone'
  | 'pdfOCRFailed'
  | 'NoPDFExtractionMethodsError'
  | 'PDFUtilitiesNotAvailable'
  | 'emptyScrape'
  | 'mobileBasicRequestFailed'
  | 'mobileBasicResponseError'
  | 'mobileBasicURLConstructionFailed'
  | 'mobileBasicResponseEmpty'
  | 'invalidResponseStatusCode'
  | 'invalidResponseData'
  | 'excessiveHTMLPayload'
  | 'domainBlockedForScrapes'
  | 'tabClosedDuringFetch'
  | 'extractorTimeout'
  | 'extractorThrew'
  | 'integrationError'
  | 'rateLimited'
  | 'unsupportedURL'

export class ContentFetchError extends Error {
  readonly code: ContentFetchErrorCode
  readonly context?: Record<string, unknown>

  constructor(code: ContentFetchErrorCode, message?: string, context?: Record<string, unknown>) {
    super(message ?? code)
    this.name = 'ContentFetchError'
    this.code = code
    this.context = context
  }
}

/**
 * The output of the content-fetch pipeline. Mirrors Dia `FetchedContent`.
 * Persisted into the `prefetched_contents` SQLite table by Phase 5.
 */
export interface FetchedContent {
  methods: string[]
  conversionStrategy: ConversionStrategy
  urlTransformHash: string
  linkStyle: LinkStyle
  /** Markdown body; the canonical output of the pipeline. */
  webContent: string
  prefetchExpiry: number
  maxRefreshPeriod: number
  maxAliveRefreshPeriod: number
  /** Optional debug payload (raw HTML size, selector hits, etc.). */
  debug?: Record<string, unknown>
}
