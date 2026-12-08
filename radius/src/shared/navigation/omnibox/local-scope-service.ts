import {
  buildLocalOmnibarScopeSuggestions,
  parseLocalOmnibarScopeInput,
  type LocalOmnibarScope,
} from '@shared/navigation/omnibox/suggestions'
import type { OmniboxTabObservation as BrowserTab } from './tab-observation'
import type { OmnibarOverlaySuggestion } from '@shared/omnibar-overlay/contracts'
import type { OmniboxKeywordModeEntryMethod } from './chromium-session-service'
import { isOpenTabSuggestion } from './result-mapper'

export type OmniboxKeywordModeState = {
  entryMethod: OmniboxKeywordModeEntryMethod
  prefix: string
  label: string
}

export type OmniboxLocalSubmissionResolution = {
  scope: LocalOmnibarScope | null
  pageSearchQuery: string | null
  openTabId: number | null
  consumeWithoutNavigation: boolean
}

function normalizeSuggestionMatchUrl(value: string | undefined): string {
  const trimmed = String(value ?? '').trim()
  if (!trimmed) return ''
  try {
    return new URL(trimmed).href
  } catch {
    return trimmed
  }
}

function findOpenTabSuggestionTarget(
  suggestion: OmnibarOverlaySuggestion | undefined,
  tabs: readonly BrowserTab[],
  activeTabId: number | null,
): BrowserTab | null {
  if (!suggestion || !isOpenTabSuggestion(suggestion)) return null
  if (typeof suggestion.tabId === 'number') {
    const target = tabs.find((tab) => (
      (tab.tabId === suggestion.tabId || tab.browserTabId === suggestion.tabId) &&
      tab.tabId !== activeTabId &&
      tab.browserTabId !== activeTabId
    ))
    if (target) return target
  }

  const targets = new Set([
    normalizeSuggestionMatchUrl(suggestion.url),
    normalizeSuggestionMatchUrl(suggestion.fillIntoEdit),
  ].filter(Boolean))
  if (targets.size === 0) return null
  return tabs.find((tab) => {
    if (tab.tabId === activeTabId || tab.browserTabId === activeTabId) return false
    return targets.has(normalizeSuggestionMatchUrl(tab.url))
  }) ?? null
}

function localKeywordModeLabel(scope: LocalOmnibarScope): string {
  return scope.kind === 'page' ? 'Search Page' : 'Search Tabs'
}

export class OmniboxLocalScopeService {
  constructor(private readonly getCachedFavicon?: (value: string | undefined) => string | undefined) {}

  keywordModeForInput(
    input: string,
    activePrefix?: string | null,
  ): OmniboxKeywordModeState | null {
    const scope = parseLocalOmnibarScopeInput(input, activePrefix)
    if (!scope) return null
    return {
      entryMethod: 'space-at-end',
      prefix: scope.prefix,
      label: localKeywordModeLabel(scope),
    }
  }

  buildSuggestions(params: {
    promptId: string
    input: string
    activePrefix?: string | null
    tabs: readonly BrowserTab[]
    activeTabId: number | null
    maxResults: number
  }): OmnibarOverlaySuggestion[] | null {
    return buildLocalOmnibarScopeSuggestions(params, this.getCachedFavicon)
  }

  resolveSubmission(params: {
    input: string
    activePrefix?: string | null
    selectedSuggestion?: OmnibarOverlaySuggestion
    tabSwitchConfirmed: boolean
    suggestions: readonly OmnibarOverlaySuggestion[]
    tabs: readonly BrowserTab[]
    activeTabId: number | null
  }): OmniboxLocalSubmissionResolution {
    const scope = parseLocalOmnibarScopeInput(params.input, params.activePrefix)
    const selectedPageSearchQuery = params.selectedSuggestion?.type === 'page-search'
      ? params.selectedSuggestion.fillIntoEdit || params.selectedSuggestion.url || params.input
      : null
    if (selectedPageSearchQuery !== null) {
      return {
        scope,
        pageSearchQuery: selectedPageSearchQuery,
        openTabId: null,
        consumeWithoutNavigation: true,
      }
    }
    if (scope?.kind === 'page') {
      return {
        scope,
        pageSearchQuery: scope.query,
        openTabId: null,
        consumeWithoutNavigation: true,
      }
    }

    const localTabFallback = scope?.kind === 'tabs'
      ? params.suggestions.find((suggestion) => isOpenTabSuggestion(suggestion))
      : undefined
    const openTabTarget = findOpenTabSuggestionTarget(
      params.selectedSuggestion ?? localTabFallback,
      params.tabs,
      params.activeTabId,
    )
    return {
      scope,
      pageSearchQuery: null,
      openTabId: params.tabSwitchConfirmed ? openTabTarget?.tabId ?? null : null,
      consumeWithoutNavigation: scope?.kind === 'tabs',
    }
  }
}
export const omniboxLocalScopeService = new OmniboxLocalScopeService()
