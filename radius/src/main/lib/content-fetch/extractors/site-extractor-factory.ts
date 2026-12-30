/**
 * Common factory that turns a `HTMLScrapingRule` into a registered
 * `Extractor`. Site-specific extractors mostly differ in:
 *   - which selectors they try
 *   - whether they need pre-injection JS / readiness polling
 *   - linkStyle override
 *
 * Everything else (read the page as markdown) is identical.
 */

import {
  pageMarkdownOf,
  pageReadOf,
  type Extractor,
  type ExtractorContext,
  type ExtractorName,
} from '../content-fetch-controller.ts'
import { GENERIC_SELECTORS, genericExtract } from './generic-extractor.ts'
import {
  findScrapingRule,
  type HTMLScrapingRule,
} from '../html-scraping-rules-provider.ts'
import { getTabContextFlag, type TabContextFeatureFlags } from '../feature-flags.ts'
import { ContentFetchError } from '../../../../shared/content-fetch/content-fetch-models.ts'

const DEFAULT_TIMEOUT_MS = 15_000

export interface BuildSiteExtractorOptions {
  /** Extractor name (also the cache-key tag). Must be unique. */
  name: ExtractorName
  /** Rule lookup key — must match an entry in the rules provider. */
  ruleName: string
  /** Match priority surfaced to the controller. */
  priority?: number
  /** Optional URL matcher override (defaults to rule.urlMatcher). */
  urlMatcher?: RegExp
  /**
   * Optional post-extract transform; useful for sites that need a
   * cleanup pass on the markdown (e.g. dropping repeated chrome).
   */
  postProcess?: (markdown: string) => string
  /**
   * Feature-flag key gating this extractor. When set, `match()` returns
   * `undefined` until the flag is true (so the controller falls back to
   * generic). Defaults to no gating for backwards compatibility.
   */
  featureFlag?: keyof TabContextFeatureFlags
}

export function buildSiteExtractor(opts: BuildSiteExtractorOptions): Extractor {
  return {
    name: opts.name,
    match(url: string): number | undefined {
      if (opts.featureFlag) {
        const value = getTabContextFlag(opts.featureFlag)
        if (value !== true) return undefined
      }
      const rule = findScrapingRule(url)
      if (!rule || rule.name !== opts.ruleName) {
        // Allow callers to override the URL match without registering a rule.
        if (opts.urlMatcher?.test(url)) return opts.priority ?? 90
        return undefined
      }
      return opts.priority ?? rule.priority
    },
    async run(ctx: ExtractorContext) {
      const url = ctx.descriptor.url ?? ''
      const rule = findScrapingRule(url)
      if (!rule) {
        throw new Error(`[${opts.name}] no scraping rule for ${url}`)
      }
      if (rule.javaScriptCode && ctx.options.callSource === 'prefetch') {
        // The rule's script acts on the page (Notion's opens a panel). That is
        // acceptable when the user asked about the page, not ahead of time.
        throw new ContentFetchError('unsupportedURL', `[${opts.name}] is not read ahead of time`)
      }
      const response = await ctx.acquire({
        tabId: ctx.descriptor.tabId ?? ctx.descriptor.tabIds[0],
        timeoutMs: ctx.options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        conversionStrategy: ctx.options.conversionStrategy ?? 'convertHTMLToMarkdown',
        linkStyle: rule.linkStyle ?? ctx.options.linkStyle ?? 'text',
        partition: ctx.options.partition,
        isReadyXPath: rule.isReadyXPath,
        preInjectionJS: rule.javaScriptCode,
        mode: 'markdown',
        contentSelectors: [...rule.selectors],
        landmarkSelectors: [...GENERIC_SELECTORS],
      })
      const extracted = pageMarkdownOf(response)
      const markdown = opts.postProcess
        ? opts.postProcess(extracted)
        : extracted
      return {
        markdown,
        methods: [opts.name, `rule:${rule.name}@v${rule.version}`],
        title: response.title,
        page: pageReadOf(response),
      }
    },
  }
}

/**
 * Helper used by the test tools: run a site-aware extraction directly
 * against pre-acquired HTML.
 */
export function siteExtractFromHTML(
  rule: HTMLScrapingRule,
  html: string,
  url: string,
  title?: string,
): { markdown: string; matchedSelector?: string } {
  const result = genericExtract({
    html,
    url,
    title,
    linkStyle: rule.linkStyle ?? 'inline',
    selectors: rule.selectors,
  })
  return { markdown: result.markdown, matchedSelector: result.matchedSelector }
}
