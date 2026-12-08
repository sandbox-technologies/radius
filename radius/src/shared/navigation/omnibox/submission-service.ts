import { isValidAddressBarUrl, normalizeAddressBarInput } from '@shared/navigation/omnibox/url'
import type { OmniboxTabObservation as BrowserTab } from './tab-observation'
import { resolveInternalPageAlias } from '@shared/internal-pages/urls'
import {
  classifyNavigationInput,
  extractSearchTermsFromUrl,
  type SearchProvider,
} from '@shared/navigation/intent'
import type {
  OmnibarOverlayShowResponse,
  OmnibarOverlaySuggestion,
} from '@shared/omnibar-overlay/contracts'
import {
  omniboxActionService,
  type OmniboxActionService,
} from './action-service'
import type {
  OmniboxContentSource,
  OmniboxSelectionPayload,
  OmniboxSessionSelection,
} from './chromium-session-service'
import {
  omniboxLocalScopeService,
  type OmniboxLocalScopeService,
} from './local-scope-service'
import {
  isExtensionOmniboxSuggestion,
  normalizeSearchSuggestionKey,
} from './result-mapper'

type OmniboxApi = NonNullable<OmniboxContentSource['omnibox']>

type SubmittedSuggestion = {
  suggestion: OmnibarOverlaySuggestion | undefined
  index: number
}

export type OmniboxSubmissionResult =
  | { kind: 'empty' }
  | { kind: 'page-search'; query: string }
  | { kind: 'action' }
  | { kind: 'switch-to-tab'; targetTabId: number }
  | { kind: 'native-open'; isSearch: boolean }
  | { kind: 'reload'; reason: 'same-url' | 'friendly-url' }
  | { kind: 'local-noop' }
  | {
      kind: 'navigate'
      isSearch: boolean
      selectedSuggestionType: string | null
      target: string
    }

export interface OmniboxSubmissionPorts {
  drainQueuedInputEvents: () => Promise<void>
  readLatestInput: () => string
  setSessionSelection: (selection: OmniboxSessionSelection) => void
  openPageSearch: (query: string) => void
  switchToTab?: (tabId: number) => Promise<void> | void
  reload?: () => void
  navigate: (url: string) => Promise<void> | void
  share?: () => Promise<void> | void
  captureSearch?: () => void
}

export interface OmniboxSubmissionOptions {
  opensNewTab?: boolean
  response: OmnibarOverlayShowResponse
  initialValue: string
  currentUrl: string
  isShowingFriendlyUrlValue: boolean
  activeKeywordPrefix?: string | null
  suggestions: readonly OmnibarOverlaySuggestion[]
  suggestionsByValue: ReadonlyMap<string, OmnibarOverlaySuggestion>
  tabs: readonly BrowserTab[]
  activeTabId: number | null
  searchProvider: SearchProvider
  api: OmniboxApi | null | undefined
  ports: OmniboxSubmissionPorts
}

export interface OmniboxSubmissionServiceHost {
  warn: (message: string, detail?: unknown) => void
}

type LocalScopeResolver = Pick<OmniboxLocalScopeService, 'resolveSubmission'>
type ActionResolver = Pick<
  OmniboxActionService,
  'executeSelectionAction' | 'executeCommand' | 'recordSelection'
>

function isSearchSubmitSuggestion(
  suggestion: Pick<
    OmnibarOverlaySuggestion,
    'type' | 'provider' | 'keywordMode' | 'keywordHint'
  > | undefined,
): boolean {
  if (!suggestion) return false
  if (suggestion.type === 'page-search') return true
  return Boolean(
    suggestion.type?.includes('search') &&
    !suggestion.keywordMode &&
    !suggestion.keywordHint &&
    !isExtensionOmniboxSuggestion(suggestion),
  )
}

function isLikelyStalePrefix(candidate: string | null | undefined, latestInput: string): boolean {
  const candidateKey = normalizeSearchSuggestionKey(candidate)
  const latestKey = normalizeSearchSuggestionKey(latestInput)
  return candidateKey.length > 0 &&
    latestKey.length > candidateKey.length &&
    latestKey.startsWith(candidateKey)
}

function shouldPreferLatestInput(params: {
  submittedValue: string
  latestInput: string
  selectedSuggestion?: OmnibarOverlaySuggestion
}): boolean {
  const latestInput = params.latestInput.trim()
  if (!latestInput) return false
  if (params.selectedSuggestion && !isSearchSubmitSuggestion(params.selectedSuggestion)) {
    return false
  }

  const suggestion = params.selectedSuggestion
  const candidates = [
    params.submittedValue,
    extractSearchTermsFromUrl(params.submittedValue),
    suggestion?.fillIntoEdit,
    suggestion?.title,
    suggestion?.url,
    extractSearchTermsFromUrl(suggestion?.url),
  ]
  return candidates.some((candidate) => isLikelyStalePrefix(candidate, latestInput))
}

function findSubmittedSuggestion(
  response: OmnibarOverlayShowResponse,
  submittedValue: string,
  suggestions: readonly OmnibarOverlaySuggestion[],
  suggestionsByValue: ReadonlyMap<string, OmnibarOverlaySuggestion>,
): SubmittedSuggestion {
  const selected = response.selectedSuggestion
  if (selected) {
    const indexedCandidate = suggestions[selected.index]
    if (
      indexedCandidate &&
      indexedCandidate.id === selected.id &&
      (!selected.requestId || indexedCandidate.requestId === selected.requestId)
    ) {
      return { suggestion: indexedCandidate, index: selected.index }
    }

    const selectedIndex = suggestions.findIndex((suggestion) =>
      suggestion.id === selected.id &&
      (!selected.requestId || suggestion.requestId === selected.requestId),
    )
    if (selectedIndex >= 0) {
      return { suggestion: suggestions[selectedIndex], index: selectedIndex }
    }
  }

  const fallbackSuggestion = suggestionsByValue.get(submittedValue)
  if (!fallbackSuggestion) return { suggestion: undefined, index: -1 }
  const fallbackIndex = suggestions.findIndex((suggestion) =>
    suggestion === fallbackSuggestion ||
    (
      suggestion.id === fallbackSuggestion.id &&
      suggestion.requestId === fallbackSuggestion.requestId
    ),
  )
  return { suggestion: fallbackSuggestion, index: fallbackIndex }
}

function selectionPayloadFor(params: {
  suggestion: OmnibarOverlaySuggestion | undefined
  fallbackIndex: number
  disposition: OmniboxSelectionPayload['disposition']
}): OmniboxSelectionPayload | null {
  const nativeLineIndex = params.suggestion?.nativeLineIndex ?? params.fallbackIndex
  if (!params.suggestion?.requestId || !params.suggestion.id || nativeLineIndex < 0) return null
  return {
    requestId: params.suggestion.requestId,
    matchId: params.suggestion.id,
    index: nativeLineIndex,
    disposition: params.disposition,
  }
}

export class OmniboxSubmissionService {
  constructor(
    private readonly localScope: LocalScopeResolver,
    private readonly actions: ActionResolver,
    private readonly host: OmniboxSubmissionServiceHost,
  ) {}

  async submit(options: OmniboxSubmissionOptions): Promise<OmniboxSubmissionResult> {
    await options.ports.drainQueuedInputEvents()
    const latestInput = options.ports.readLatestInput().trim()
    let submittedValue = (options.response.value ?? '').trim() || latestInput
    if (!submittedValue) return { kind: 'empty' }

    let selected = findSubmittedSuggestion(
      options.response,
      submittedValue,
      options.suggestions,
      options.suggestionsByValue,
    )
    if (shouldPreferLatestInput({
      submittedValue,
      latestInput,
      selectedSuggestion: selected.suggestion,
    })) {
      submittedValue = latestInput
      selected = { suggestion: undefined, index: -1 }
    }

    const selectedSuggestion = selected.suggestion
    const localSubmission = this.localScope.resolveSubmission({
      input: submittedValue,
      activePrefix: options.activeKeywordPrefix,
      selectedSuggestion,
      tabSwitchConfirmed: options.response.selectedSuggestion?.tabSwitchConfirmed === true,
      suggestions: options.suggestions,
      tabs: options.tabs,
      activeTabId: options.activeTabId,
    })
    if (localSubmission.pageSearchQuery !== null) {
      options.ports.openPageSearch(localSubmission.pageSearchQuery)
      return { kind: 'page-search', query: localSubmission.pageSearchQuery }
    }

    const selectedBrowserSearch = Boolean(
      selectedSuggestion &&
      selectedSuggestion.type !== 'page-search' &&
      isSearchSubmitSuggestion(selectedSuggestion),
    )
    const typedNavigationReason = selectedSuggestion
      ? null
      : classifyNavigationInput(submittedValue, { searchProvider: options.searchProvider }).reason
    const typedBrowserSearch =
      typedNavigationReason === 'search' || typedNavigationReason === 'unsafe-chrome-command'
    const isSearch = selectedBrowserSearch || typedBrowserSearch
    const openTabTargetId = localSubmission.openTabId
    const disposition = openTabTargetId !== null ? 'switch-to-tab' : options.opensNewTab ? 'new-foreground-tab' : 'current-tab'
    const selectionPayload = selectionPayloadFor({
      suggestion: selectedSuggestion,
      fallbackIndex: selected.index,
      disposition,
    })
    const aliasTarget = selectedSuggestion?.url
      ? resolveInternalPageAlias(selectedSuggestion.url)
      : ''
    const needsRendererNavigation = Boolean(
      selectedSuggestion?.requestId &&
      selectedSuggestion.url &&
      aliasTarget !== selectedSuggestion.url,
    )

    if (
      selectedSuggestion &&
      selected.index >= 0 &&
      selectedSuggestion.type !== 'keyword-scope-placeholder'
    ) {
      options.ports.setSessionSelection({
        line: selectedSuggestion.nativeLineIndex ?? selected.index,
        actionIndex: options.response.selectedSuggestion?.actionIndex ?? 0,
        state: options.response.selectedSuggestion?.actionIndex !== undefined ? 'action' : 'normal',
        matchId: selectedSuggestion.id,
      })
    }

    const actionResult = await this.actions.executeSelectionAction({
      api: options.api,
      selection: selectionPayload,
      selectedSuggestion,
      actionIndex: options.response.selectedSuggestion?.actionIndex,
      onCommand: (command) => this.actions.executeCommand(command, {
        share: options.ports.share,
        navigate: options.ports.navigate,
      }),
    })
    if (actionResult.consumed) return { kind: 'action' }

    if (openTabTargetId !== null) {
      await options.ports.switchToTab?.(openTabTargetId)
      return { kind: 'switch-to-tab', targetTabId: openTabTargetId }
    }

    // Chromium preserves the selected match's transition, POST body, search
    // metadata and extension disposition. A launch palette opens a foreground
    // tab; it must never navigate the tab that supplied its query session.
    if (selectionPayload && options.api?.openSelection && !needsRendererNavigation) {
      const openResult = await options.api.openSelection(selectionPayload)
      if (openResult.handled) {
        // A window-owned picker queries Chromium through a detached source.
        // Chromium resolves/records the match (and handles extension keywords),
        // but that source has no tab strip in which to open its URL.
        if (options.opensNewTab && options.activeTabId === null && openResult.openedUrl) {
          await options.ports.navigate(openResult.openedUrl)
        }
        if (isSearch) options.ports.captureSearch?.()
        if (openResult.command) {
          await this.actions.executeCommand(openResult.command, {
            share: options.ports.share,
            navigate: options.ports.navigate,
          })
        }
        return { kind: 'native-open', isSearch }
      }
      this.host.warn('[omnibox] native selection was not opened', openResult.error)
    }

    await this.actions.recordSelection(options.api, selectionPayload)
    if (!options.opensNewTab && submittedValue === options.currentUrl) {
      options.ports.reload?.()
      return { kind: 'reload', reason: 'same-url' }
    }
    if (
      !options.opensNewTab && options.isShowingFriendlyUrlValue &&
      submittedValue === options.initialValue.trim()
    ) {
      options.ports.reload?.()
      return { kind: 'reload', reason: 'friendly-url' }
    }
    if (localSubmission.consumeWithoutNavigation) return { kind: 'local-noop' }

    const nativeTarget = selectedSuggestion?.requestId && selectedSuggestion.url
      ? needsRendererNavigation
        ? aliasTarget
        : selectedSuggestion.url
      : ''
    if (isSearch) options.ports.captureSearch?.()
    const target = nativeTarget || normalizeAddressBarInput(
      submittedValue,
      isValidAddressBarUrl,
      { searchProvider: options.searchProvider },
    )
    await options.ports.navigate(target)
    return {
      kind: 'navigate',
      isSearch,
      selectedSuggestionType: selectedSuggestion?.type ?? null,
      target,
    }
  }
}
export const omniboxSubmissionService = new OmniboxSubmissionService(
  omniboxLocalScopeService,
  omniboxActionService,
  {
    warn: (message, detail) => console.warn(message, detail),
  },
)
