import type { OmnibarOverlaySuggestion } from '@shared/omnibar-overlay/contracts'
import type { OmniboxTabObservation as BrowserTab } from './tab-observation'
import { getBrowserTabChromeTitle } from '@shared/tabs/browser-tab-title'

export type LocalOmnibarScopeKind = 'tabs' | 'page'

export type LocalOmnibarScope = {
  kind: LocalOmnibarScopeKind
  prefix: '@tabs' | '@page'
  query: string
}

const LOCAL_SCOPE_PREFIXES = ['@tabs', '@page'] as const

function normalizeLocalScopeText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function normalizeUrlForSearch(value: string): string {
  try {
    const parsed = new URL(value)
    return [
      parsed.hostname.replace(/^www\./i, ''),
      parsed.pathname,
      parsed.search,
    ].join(' ')
  } catch {
    return value
  }
}

function tabMatchesQuery(tab: BrowserTab, query: string): {
  matched: boolean
  score: number
} {
  const normalizedQuery = normalizeLocalScopeText(query)
  if (!normalizedQuery) return { matched: false, score: Number.POSITIVE_INFINITY }

  const title = normalizeLocalScopeText(getBrowserTabChromeTitle(tab))
  const url = normalizeLocalScopeText(normalizeUrlForSearch(tab.url))
  const tokens = normalizedQuery.split(' ').filter(Boolean)
  if (!tokens.every((token) => title.includes(token) || url.includes(token))) {
    return { matched: false, score: Number.POSITIVE_INFINITY }
  }

  if (title.startsWith(normalizedQuery)) return { matched: true, score: 0 }
  if (url.startsWith(normalizedQuery)) return { matched: true, score: 1 }
  if (title.includes(normalizedQuery)) return { matched: true, score: 2 }
  if (url.includes(normalizedQuery)) return { matched: true, score: 3 }
  return { matched: true, score: 4 }
}

function isActiveTab(tab: BrowserTab, activeTabId: number | null): boolean {
  return activeTabId !== null &&
    (tab.tabId === activeTabId || tab.browserTabId === activeTabId)
}

export function localOmnibarScopeKind(
  prefix: string | null | undefined,
): LocalOmnibarScopeKind | null {
  const normalized = normalizeLocalScopeText(prefix ?? '')
  if (normalized === '@tabs') return 'tabs'
  if (normalized === '@page') return 'page'
  return null
}

export function parseLocalOmnibarScopeInput(
  input: string,
  activePrefix?: string | null,
): LocalOmnibarScope | null {
  const activeKind = localOmnibarScopeKind(activePrefix)
  if (activeKind) {
    const prefix = activeKind === 'tabs' ? '@tabs' : '@page'
    const prefixWithSpace = `${prefix} `
    return {
      kind: activeKind,
      prefix,
      query: input.startsWith(prefixWithSpace)
        ? input.slice(prefixWithSpace.length)
        : input.startsWith(prefix)
        ? input.slice(prefix.length).trimStart()
        : input,
    }
  }

  const normalized = input.trimStart().toLowerCase()
  for (const prefix of LOCAL_SCOPE_PREFIXES) {
    if (normalized.startsWith(`${prefix} `)) {
      const rawPrefixStart = input.toLowerCase().indexOf(prefix)
      const rawPrefixEnd = rawPrefixStart + prefix.length
      return {
        kind: prefix === '@tabs' ? 'tabs' : 'page',
        prefix,
        query: input.slice(rawPrefixEnd + 1),
      }
    }
  }
  return null
}

export function buildLocalOmnibarScopeSuggestions(params: {
  promptId: string
  input: string
  activePrefix?: string | null
  tabs: readonly BrowserTab[]
  activeTabId: number | null
  maxResults: number
}, getCachedFaviconDataUri: (value: string | undefined) => string | undefined = value =>
  value && /^data:image\/[^;,]+[;,]/i.test(value) ? value : undefined,
): OmnibarOverlaySuggestion[] | null {
  const scope = parseLocalOmnibarScopeInput(params.input, params.activePrefix)
  if (!scope) return null

  const query = scope.query.trim()
  if (!query) return []

  if (scope.kind === 'page') {
    return [
      {
        id: `${params.promptId}:page-search:${query}`,
        title: query,
        subtitle: 'Page Search',
        url: query,
        fillIntoEdit: query,
        type: 'page-search',
        keyword: scope.prefix,
        allowedToBeDefaultMatch: true,
      },
    ]
  }

  return params.tabs
    .filter((tab) => !isActiveTab(tab, params.activeTabId))
    .map((tab) => {
      const match = tabMatchesQuery(tab, query)
      return { tab, match }
    })
    .filter(({ match }) => match.matched)
    .sort((left, right) =>
      left.match.score - right.match.score ||
      getBrowserTabChromeTitle(left.tab).localeCompare(getBrowserTabChromeTitle(right.tab)),
    )
    .slice(0, params.maxResults)
    .map(({ tab }): OmnibarOverlaySuggestion => {
      const title = getBrowserTabChromeTitle(tab)
      const rawFavicon = tab.favicons[0]
      return {
        id: `${params.promptId}:tab-search:${tab.tabId}`,
        title,
        subtitle: tab.url,
        url: tab.url,
        tabId: tab.tabId,
        fillIntoEdit: title,
        type: 'tab-switch',
        keyword: scope.prefix,
        hasTabMatch: true,
        actionHints: ['Switch to this tab'],
        affordance: 'Switch to tab',
        faviconDataUri: getCachedFaviconDataUri(rawFavicon),
        allowedToBeDefaultMatch: true,
      }
    })
}

/**
 * Build the synchronous typed-search fallback suggestion list used while
 * real omnibox suggestions are being computed.
 *
 * Three call sites need this exact shape: the initial overlay open (so the
 * panel has something to render before omnibox/suggest resolves), the
 * debounced input handler (so each keystroke shows an instant search row),
 * and the loadNativeSuggestions tail (when omnibox returns zero matches).
 *
 * The caller supplies the full match `id` (typically
 * `${promptId}:typed-search`) so the same id is reused across the lifetime
 * of one overlay session and recordSelection has a stable identifier.
 *
 * Returns an empty array when `query` is blank so callers can splat the
 * result without an extra null check.
 *
 * Why this exists at all: `cv.omnibox.suggest` only resolves once, with
 * the FINAL batch from chromium's AutocompleteController (~200–300ms).
 * Without this fallback, every keystroke would leave the dropdown empty
 * for that window. See the doc block on `OmniboxContentSource` in
 * `address-bar.tsx` for the full picture, including what platform API
 * surface would let us remove this workaround.
 */
export function buildTypedSearchFallback(params: {
  id: string
  query: string
  searchDescription: string
}): OmnibarOverlaySuggestion[] {
  const trimmed = params.query.trim()
  if (!trimmed) return []
  return [
    {
      id: params.id,
      title: trimmed,
      subtitle: params.searchDescription,
      url: trimmed,
      fillIntoEdit: trimmed,
      inlineAutocompletion: '',
      type: 'search',
      allowedToBeDefaultMatch: false,
    },
  ]
}

/** Index a suggestion list by `url` for O(1) selection lookup. */
export function indexSuggestionsByUrl(
  suggestions: OmnibarOverlaySuggestion[],
): Map<string, OmnibarOverlaySuggestion> {
  return new Map(suggestions.map((suggestion) => [suggestion.url, suggestion]))
}
