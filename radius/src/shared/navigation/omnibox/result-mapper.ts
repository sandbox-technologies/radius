import {
  isValidAddressBarUrl,
  normalizeAddressBarInput,
} from '@shared/navigation/omnibox/url'
import { buildTypedSearchFallback } from '@shared/navigation/omnibox/suggestions'
import {
  extractSearchTermsFromUrl,
  getBuiltInSearchProviderForSearchUrl,
  type SearchProvider,
} from '@shared/navigation/intent'
import type { OmnibarOverlaySuggestion } from '@shared/omnibar-overlay/contracts'
import type {
  OmniboxContentSource,
  OmniboxSuggestionResult,
} from './chromium-session-service'

export const MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS = 8

export function isOpenTabSuggestion(
  suggestion: string | Pick<OmnibarOverlaySuggestion, 'type' | 'hasTabMatch' | 'actionHints'> | undefined,
): boolean {
  const type = typeof suggestion === 'string' ? suggestion : suggestion?.type
  return type === 'open-tab' || type === 'tab-switch'
    || (typeof suggestion === 'object' && Boolean(suggestion.hasTabMatch))
    || (typeof suggestion === 'object' && Boolean(suggestion.actionHints?.some((hint) =>
      hint.trim().toLowerCase() === 'switch to this tab')))
}

export function isExtensionKeywordSuggestion(type: string | undefined): boolean {
  return type === 'extension-keyword' || type === 'extension-keyword-suggestion'
}

export function isExtensionOmniboxSuggestion(
  suggestion: Pick<OmnibarOverlaySuggestion, 'type' | 'provider'> | undefined,
): boolean {
  return suggestion?.provider === 'extension-omnibox' ||
    isExtensionKeywordSuggestion(suggestion?.type)
}

function isEntitySuggestion(item: { type?: string; entityId?: string; websiteUri?: string }): boolean {
  return Boolean(item.type?.includes('entity') || item.entityId || item.websiteUri)
}

function isGenericSearchSuggestion(item: {
  type?: string
  keywordMode?: boolean
  keywordHint?: boolean
}): boolean {
  return Boolean(
    item.type?.includes('search') &&
    !item.keywordMode &&
    !item.keywordHint &&
    !isExtensionKeywordSuggestion(item.type),
  )
}

function formatTailSuggestionTitle(item: {
  contents?: string
  contentsPrefix?: string
  fillIntoEdit?: string
}): string {
  const contents = item.contents?.trim() || item.fillIntoEdit?.trim() || ''
  if (!contents) return ''
  if (contents.startsWith('...') || contents.startsWith('…')) return contents
  return item.contentsPrefix || item.fillIntoEdit ? `... ${contents}` : contents
}

function selectVisibleNativeSuggestions<T extends { type?: string }>(
  suggestions: readonly T[],
  input: string,
): T[] {
  const filtered = suggestions.filter((item) => !isEntitySuggestion(item))
  if (filtered.length <= MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS) return filtered
  const preferTail = input.trim().length >= 8 && input.trim().includes(' ')
  if (!preferTail) return filtered.slice(0, MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS)

  const [defaultSuggestion, ...remaining] = filtered
  const tails = remaining.filter((item) => item.type === 'search-suggest-tail')
  if (tails.length === 0) return filtered.slice(0, MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS)
  const visible: T[] = defaultSuggestion ? [defaultSuggestion] : []
  visible.push(...tails.slice(0, MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS - visible.length))
  const selected = new Set(visible)
  visible.push(...remaining.filter((item) => !selected.has(item)).slice(
    0,
    MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS - visible.length,
  ))
  return visible.slice(0, MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS)
}

function formatSuggestionUrlSnippet(value: string | undefined): string {
  const trimmed = String(value ?? '').trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.hostname.replace(/^www\./i, '')
    }
    return trimmed.split(/[?#]/)[0]
  } catch {
    try {
      return new URL(`https://${trimmed}`).hostname.replace(/^www\./i, '')
    } catch {
      return trimmed.replace(/^[a-z][a-z\d+\-.]*:\/\//i, '').split(/[/?#]/)[0] || trimmed
    }
  }
}

function isHttpWebsiteUrl(value: string | undefined): boolean {
  try {
    const protocol = new URL(String(value ?? '').trim()).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

export function normalizeSearchSuggestionKey(value: string | null | undefined): string {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

function dedupeSearchSuggestions(
  suggestions: readonly OmnibarOverlaySuggestion[],
): OmnibarOverlaySuggestion[] {
  const seen = new Set<string>()
  return suggestions.filter((suggestion) => {
    if (!suggestion.type?.includes('search')) return true
    const title = normalizeSearchSuggestionKey(suggestion.title)
    const subtitle = normalizeSearchSuggestionKey(suggestion.subtitle)
    if (!title || !subtitle.endsWith(' search')) return true
    const key = `${subtitle}:${title}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export interface OmniboxResultMapperHost {
  getCachedFavicon: (value: string | undefined) => string | undefined
  ensureFavicon: (value: string | undefined) => Promise<string | null>
  ensureSavedPageFavicon: (
    pageUrl: string,
    webContents: OmniboxContentSource | null,
  ) => Promise<string | null>
}

export interface OmniboxResultMapOptions {
  result: OmniboxSuggestionResult
  input: string
  promptId: string
  useNativeSearchDescriptions?: boolean
  preserveNativeAuthority?: boolean
  searchProvider: SearchProvider
  webContents: OmniboxContentSource | null
  lastSearchDescription: string
}

export type OmniboxResultMapResult = {
  suggestions: OmnibarOverlaySuggestion[]
  searchDescription: string
}

export class OmniboxResultMapper {
  constructor(private readonly host: OmniboxResultMapperHost) {}

  async map(options: OmniboxResultMapOptions): Promise<OmniboxResultMapResult> {
    const preserveNativeAuthority = options.preserveNativeAuthority === true
    let searchDescription = options.lastSearchDescription
    const visible = preserveNativeAuthority
      ? options.result.suggestions
      : selectVisibleNativeSuggestions(options.result.suggestions, options.input)
    const suggestions = await Promise.all(visible.map(async (item, index) => {
      const isPageLike = item.type.includes('history') ||
        item.type.includes('bookmark') ||
        item.type.includes('url') ||
        item.type.includes('current-page') ||
        isOpenTabSuggestion(item)
      const isAnswer = (item.answerType ?? 0) > 0 || Boolean(item.answerHeadline || item.answerSubhead)
      const isSearch = item.type.includes('search') && !isPageLike
      const isGenericSearch = isGenericSearchSuggestion(item)
      const searchText = item.fillIntoEdit || item.contents || options.input.trim()
      const destinationUrl = preserveNativeAuthority
        ? item.destinationUrl
        : isGenericSearch
          ? normalizeAddressBarInput(searchText, isValidAddressBarUrl, { searchProvider: options.searchProvider })
          : item.destinationUrl
      const searchHistoryProvider = getBuiltInSearchProviderForSearchUrl(destinationUrl)
      // Search terms only exist for a built-in provider's URL.
      const searchHistoryText = searchHistoryProvider ? extractSearchTermsFromUrl(destinationUrl) : null
      const isSearchEngineHistorySuggestion = Boolean(isPageLike && searchHistoryProvider && searchHistoryText)
      const isExtensionItem = item.provider === 'extension-omnibox' || isExtensionKeywordSuggestion(item.type)
      const keywordLabel = isExtensionItem
        ? item.description || item.keywordPlaceholder || item.keyword
        : item.keywordPlaceholder || item.description || item.keyword
      const actionHint = item.actionHints?.find((hint) => hint.trim().length > 0) || item.takeoverActionHint
      const primaryImageUrl = item.imageUrl || item.iconUrl
      let destinationIsHttpWebsite: boolean | undefined
      const isHttpWebsiteDestination = (): boolean =>
        destinationIsHttpWebsite ??= isHttpWebsiteUrl(destinationUrl)
      const searchHasWebsiteFavicon = isSearch && (
        isValidAddressBarUrl(searchText) || (!isGenericSearch && isHttpWebsiteDestination())
      )
      let faviconDataUri: string | undefined
      if ((isPageLike || searchHasWebsiteFavicon) && isHttpWebsiteDestination()) {
        faviconDataUri = this.host.getCachedFavicon(destinationUrl) ??
          (await this.host.ensureSavedPageFavicon(
            destinationUrl,
            options.webContents,
          ) ?? undefined)
      }
      if (!faviconDataUri && (!isSearch || isAnswer || primaryImageUrl || searchHasWebsiteFavicon)) {
        const faviconSource = primaryImageUrl || item.faviconUrl
        faviconDataUri = this.host.getCachedFavicon(faviconSource) ??
          (await this.host.ensureFavicon(faviconSource) ?? undefined)
      }
      const title = isAnswer && item.answerHeadline
        ? item.answerHeadline
        : isSearchEngineHistorySuggestion
          ? searchHistoryText || destinationUrl
          : isPageLike
            ? item.description || item.contents || destinationUrl
            : item.type === 'search-suggest-tail'
              ? formatTailSuggestionTitle(item)
              : item.contents || item.fillIntoEdit || destinationUrl
      const subtitle = item.keywordHint && keywordLabel
        ? `Press Tab to search ${keywordLabel}`
        : isAnswer
          ? item.answerSubhead || item.description || item.contents
          : isSearchEngineHistorySuggestion
            ? `${searchHistoryProvider?.name ?? options.searchProvider.name} Search`
            : isPageLike
              ? formatSuggestionUrlSnippet(destinationUrl)
              : item.keywordMode && keywordLabel
                ? keywordLabel
                : item.type === 'search-suggest-tail'
                  ? ''
                  : isGenericSearch && !options.useNativeSearchDescriptions
                    ? `${options.searchProvider.name} Search`
                    : item.description
      if (isSearch && subtitle) searchDescription = subtitle
      return {
        id: item.matchId || `${options.result.requestId}:${index}`,
        title,
        subtitle,
        url: destinationUrl,
        contentsPrefix: item.contentsPrefix,
        fillIntoEdit: item.fillIntoEdit,
        inlineAutocompletion: item.inlineAutocompletion,
        type: isSearchEngineHistorySuggestion ? 'search-history' : item.type,
        provider: item.provider,
        requestId: preserveNativeAuthority || !isGenericSearch ? options.result.requestId : undefined,
        allowedToBeDefaultMatch: item.allowedToBeDefaultMatch,
        providerDone: item.providerDone,
        fromPrevious: item.fromPrevious,
        session: item.session,
        faviconDataUri,
        imageUrl: item.imageUrl,
        imageDominantColor: item.imageDominantColor,
        iconUrl: item.iconUrl,
        answerType: item.answerType,
        answerHeadline: item.answerHeadline,
        answerSubhead: item.answerSubhead,
        suggestionGroupId: item.suggestionGroupId,
        subtypes: item.subtypes,
        actionHints: item.actionHints,
        hasTakeoverAction: item.hasTakeoverAction,
        takeoverActionHint: item.takeoverActionHint,
        hasTabMatch: item.hasTabMatch,
        pedalId: item.pedalId,
        affordance: actionHint || (isAnswer ? 'Answer' : undefined),
        keyword: item.keyword,
        keywordMode: item.keywordMode,
        keywordHint: item.keywordHint,
        keywordPlaceholder: item.keywordPlaceholder,
        nativeLineIndex: item.nativeLineIndex ?? index,
        deletable: item.deletable,
      } satisfies OmnibarOverlaySuggestion
    }))
    const mapped = suggestions.length > 0
      ? preserveNativeAuthority ? suggestions : dedupeSearchSuggestions(suggestions)
      : preserveNativeAuthority
        ? []
        : buildTypedSearchFallback({
            id: `${options.promptId}:typed-search`,
            query: options.input.trim(),
            searchDescription,
          })
    return { suggestions: mapped, searchDescription }
  }
}
