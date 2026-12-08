import { createOmniboxBatchGate } from '@shared/navigation/omnibox/batch-gate'
import {
  indexSuggestionsByUrl,
} from '@shared/navigation/omnibox/suggestions'
import type { OmniboxTabObservation as BrowserTab } from './tab-observation'
import type {
  OmnibarOverlayInputEvent,
  OmnibarOverlaySelectedSuggestion,
  OmnibarOverlaySuggestion,
} from '@shared/omnibar-overlay/contracts'
import type {
  OmniboxKeywordModeEntryMethod,
  OmniboxSessionSelection,
  OmniboxSuggestParams,
} from './chromium-session-service'
import {
  omniboxLocalScopeService,
  type OmniboxKeywordModeState,
  type OmniboxLocalScopeService,
} from './local-scope-service'
import { isExtensionOmniboxSuggestion } from './result-mapper'

export interface OmniboxQueryStateHost {
  clearTimeout: (handle: number) => void
  setTimeout: (callback: () => void, delayMs: number) => number
  logKeywordDebug?: (
    event: string,
    message: string,
    data?: Record<string, unknown>,
  ) => void
}

export type OmniboxInputTransition = {
  activateKeywordSelection: OmniboxSessionSelection | null
  input: string
  inputVersion: number
  keywordMode: OmniboxKeywordModeState | null
  keywordModeChanged: boolean
  trimmedInput: string
}

export type OmniboxQuerySnapshot = {
  activeSuggestRequestId: string | null
  input: string
  inputVersion: number
  keywordMode: OmniboxKeywordModeState | null
  keywordSpaceTriggeringEnabled: boolean
  promptId: string | null
  query: string
  searchDescription: string
  suggestions: readonly OmnibarOverlaySuggestion[]
  suggestionsByValue: ReadonlyMap<string, OmnibarOverlaySuggestion>
}

function keywordDebugString(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  return value.length > 120 ? `${value.slice(0, 117)}...` : value
}

function summarizeKeywordMode(
  mode: OmniboxKeywordModeState | null | undefined,
): Record<string, unknown> | null {
  if (!mode) return null
  return {
    entryMethod: mode.entryMethod,
    prefix: mode.prefix,
    label: mode.label,
  }
}

function summarizeSuggestion(
  suggestion: OmnibarOverlaySuggestion,
  index: number,
): Record<string, unknown> {
  return {
    index,
    id: suggestion.id,
    type: suggestion.type,
    provider: suggestion.provider,
    title: keywordDebugString(suggestion.title),
    subtitle: keywordDebugString(suggestion.subtitle),
    keyword: suggestion.keyword,
    keywordMode: suggestion.keywordMode,
    keywordHint: suggestion.keywordHint,
    keywordPlaceholder: keywordDebugString(suggestion.keywordPlaceholder),
    fillIntoEdit: keywordDebugString(suggestion.fillIntoEdit),
    allowedToBeDefaultMatch: suggestion.allowedToBeDefaultMatch,
    nativeLineIndex: suggestion.nativeLineIndex,
    fromPrevious: suggestion.fromPrevious,
  }
}

function summarizeSelectedSuggestion(
  suggestion: OmnibarOverlaySelectedSuggestion | null | undefined,
): Record<string, unknown> | null {
  if (!suggestion) return null
  return {
    id: suggestion.id,
    index: suggestion.index,
    type: suggestion.type,
    fillIntoEdit: keywordDebugString(suggestion.fillIntoEdit),
    nativeLineIndex: suggestion.nativeLineIndex,
    actionIndex: suggestion.actionIndex,
  }
}

export function shouldProbeNativeSpaceKeywordMode(input: string): boolean {
  const trimmed = input.trim()
  return input.endsWith(' ') && trimmed.length > 0 && !trimmed.includes(' ')
}

function keywordHintMatchesValue(
  value: string,
  suggestion: OmnibarOverlaySuggestion,
): boolean {
  if (!suggestion.keywordHint) return false
  const normalizedValue = value.toLowerCase()
  const normalizedPrefix = value.trim().toLowerCase()
  const normalizedKeyword = suggestion.keyword?.trim().toLowerCase()
  if (!normalizedPrefix || !normalizedKeyword) return false
  if (`${normalizedKeyword} ` === normalizedValue) return true
  return suggestion.fillIntoEdit === value && normalizedKeyword === normalizedPrefix
}

function keywordHintForValue(
  value: string,
  suggestions: readonly OmnibarOverlaySuggestion[],
): OmnibarOverlaySuggestion | null {
  if (!value) return null
  const candidates = suggestions.filter((suggestion) =>
    keywordHintMatchesValue(value, suggestion))
  return candidates.find(isExtensionOmniboxSuggestion) ?? candidates[0] ?? null
}

function extensionScopeLabel(
  suggestion: OmnibarOverlaySuggestion,
): string | null {
  if (!isExtensionOmniboxSuggestion(suggestion)) return null
  const subtitleHint = suggestion.subtitle?.match(/^Press Tab to search\s+(.+)$/i)?.[1]?.trim()
  if (subtitleHint) return subtitleHint
  const subtitle = suggestion.subtitle?.trim()
  const keyword = suggestion.keyword?.trim()
  if (subtitle && subtitle.toLowerCase() !== keyword?.toLowerCase()) return subtitle
  const placeholder = suggestion.keywordPlaceholder?.trim()
  if (placeholder && placeholder.toLowerCase() !== keyword?.toLowerCase()) return placeholder
  return null
}

function scopeSubject(suggestion: OmnibarOverlaySuggestion): string {
  const titleSearchTarget = suggestion.title
    .match(/^Search(?:\s+for(?:\s+.*?)?)?\s+on\s+(.+)$/i)?.[1]
    ?.trim()
  if (titleSearchTarget) {
    return titleSearchTarget.replace(/\s+Search$/i, '').trim() || titleSearchTarget
  }

  const builtInKeywordLabels: Record<string, string> = {
    '@bookmark': 'Bookmarks',
    '@bookmarks': 'Bookmarks',
    '@history': 'History',
    '@tabs': 'Tabs',
    '@page': 'Page',
    '@ask': 'Ask',
  }
  const keywordLabel = suggestion.keyword
    ? builtInKeywordLabels[suggestion.keyword.trim().toLowerCase()]
    : undefined
  const subtitleHint = suggestion.subtitle?.match(/^Press Tab to search\s+(.+)$/i)?.[1]
  const extensionLabel = isExtensionOmniboxSuggestion(suggestion) &&
    suggestion.subtitle &&
    suggestion.subtitle.trim().toLowerCase() !== suggestion.keyword?.trim().toLowerCase()
    ? (subtitleHint || suggestion.subtitle)
    : undefined
  const raw = (
    extensionLabel ||
    suggestion.keywordPlaceholder ||
    keywordLabel ||
    subtitleHint ||
    suggestion.keyword ||
    suggestion.title
  ).trim()
  const withoutAtPrefix = builtInKeywordLabels[raw.toLowerCase()] ?? raw.replace(/^@/, '')
  const withoutSearchPrefix = withoutAtPrefix.replace(/^Search\s+/i, '').trim()
  return withoutSearchPrefix.replace(/\s+Search$/i, '').trim() || withoutSearchPrefix
}

function scopeLabel(suggestion: OmnibarOverlaySuggestion): string {
  const extensionLabel = extensionScopeLabel(suggestion)
  if (extensionLabel) return extensionLabel
  const subject = scopeSubject(suggestion)
  return /^Search\s+/i.test(subject) ? subject : `Search ${subject}`
}

function scopeSearchSubtitle(label: string): string {
  const subject = label.replace(/^Search\s+/i, '').trim()
  return `${subject || label} Search`
}

function keywordModeSuggestionMatchesPrefix(
  suggestion: OmnibarOverlaySuggestion,
  prefix: string,
): boolean {
  const normalizedPrefix = prefix.trim().toLowerCase()
  if (!normalizedPrefix || !suggestion.keywordMode) return false
  return suggestion.keyword?.trim().toLowerCase() === normalizedPrefix
}

function keywordModeSuggestionForPrefix(
  suggestions: readonly OmnibarOverlaySuggestion[],
  prefix: string,
): OmnibarOverlaySuggestion | null {
  const candidates = suggestions.filter((candidate) =>
    candidate.type !== 'keyword-scope-placeholder' &&
    keywordModeSuggestionMatchesPrefix(candidate, prefix))
  return candidates.find(isExtensionOmniboxSuggestion) ?? candidates[0] ?? null
}

function keywordModeForValue(
  value: string,
  suggestions: readonly OmnibarOverlaySuggestion[],
): OmniboxKeywordModeState | null {
  const prefix = value.trim()
  const nativeKeywordModeSuggestion = shouldProbeNativeSpaceKeywordMode(value)
    ? keywordModeSuggestionForPrefix(suggestions, prefix)
    : null
  if (nativeKeywordModeSuggestion) {
    return {
      entryMethod: 'space-at-end',
      prefix,
      label: scopeLabel(nativeKeywordModeSuggestion),
    }
  }
  const keywordHint = keywordHintForValue(value, suggestions)
  if (!keywordHint) return null
  return {
    entryMethod: 'tab',
    prefix,
    label: scopeLabel(keywordHint),
  }
}

function keywordModeStateKey(
  keywordMode: OmniboxKeywordModeState | null,
): string {
  if (!keywordMode) return ''
  return `${keywordMode.entryMethod}\u0000${keywordMode.prefix}\u0000${keywordMode.label}`
}

function scopedQueryForInput(input: string, prefix: string): string {
  const normalizedPrefix = prefix.trim()
  if (!normalizedPrefix) return input
  if (input === normalizedPrefix) return ''
  const prefixWithSpace = `${normalizedPrefix} `
  if (input.startsWith(prefixWithSpace)) return input.slice(prefixWithSpace.length)
  return input.startsWith(normalizedPrefix)
    ? input.slice(normalizedPrefix.length).trimStart()
    : input
}

function keywordModeFromNativeEvent(
  event: OmnibarOverlayInputEvent,
  previous: OmniboxKeywordModeState | null,
): OmniboxKeywordModeState | null | undefined {
  if (typeof event.scopeActive !== 'boolean') return undefined
  if (!event.scopeActive) return null
  const prefix = event.scope?.keyword?.trim()
  const label = event.scope?.label?.trim()
  if (!prefix || !label) return previous
  const requestedEntryMethod = event.keywordModeEntryMethod
  const entryMethod: OmniboxKeywordModeEntryMethod =
    requestedEntryMethod === 'tab' ||
    requestedEntryMethod === 'space-at-end' ||
    requestedEntryMethod === 'space-in-middle' ||
    requestedEntryMethod === 'question-mark' ||
    requestedEntryMethod === 'selected-suggestion'
      ? requestedEntryMethod
      : event.keywordHintActivated
        ? 'tab'
        : previous?.entryMethod ?? 'space-at-end'
  return { entryMethod, prefix, label }
}

/**
 * Mutable browser-query state for one renderer-hosted native omnibox.
 *
 * AppKit owns editing, selection, scope presentation, and keyboard behavior.
 * This service mirrors native input into
 * Chromium's omnibox APIs, fences stale result batches, and caches the latest
 * authoritative suggestion snapshot for submission. Keeping this state out of
 * UI lifetimes lets a component disappear without turning Swift into a competing
 * browser-state store.
 */
export class OmniboxQueryStateService {
  private activeSuggestRequestIdValue: string | null = null
  private batchGate = createOmniboxBatchGate()
  private inputValue = ''
  private inputVersionValue = 0
  private keywordModeValue: OmniboxKeywordModeState | null = null
  private keywordSpaceTriggeringEnabledValue = true
  private promptIdValue: string | null = null
  private queryValue = ''
  private searchDescriptionValue = 'Google Search'
  private suggestTimer: number | null = null
  private suggestionsValue: OmnibarOverlaySuggestion[] = []
  private suggestionsByValueMap = new Map<string, OmnibarOverlaySuggestion>()

  constructor(
    private readonly host: OmniboxQueryStateHost,
    private readonly localScope: Pick<OmniboxLocalScopeService, 'buildSuggestions' | 'keywordModeForInput'> =
      omniboxLocalScopeService,
  ) {}

  get activeSuggestRequestId(): string | null { return this.activeSuggestRequestIdValue }
  get input(): string { return this.inputValue }
  get inputVersion(): number { return this.inputVersionValue }
  get keywordMode(): OmniboxKeywordModeState | null { return this.keywordModeValue }
  get keywordSpaceTriggeringEnabled(): boolean {
    return this.keywordSpaceTriggeringEnabledValue
  }
  get promptId(): string | null { return this.promptIdValue }
  get query(): string { return this.queryValue }
  get searchDescription(): string { return this.searchDescriptionValue }
  get suggestions(): readonly OmnibarOverlaySuggestion[] { return this.suggestionsValue }
  get suggestionsByValue(): ReadonlyMap<string, OmnibarOverlaySuggestion> {
    return this.suggestionsByValueMap
  }

  begin(params: {
    promptId: string
    input: string
    suggestions: readonly OmnibarOverlaySuggestion[]
  }): number {
    this.cancelScheduledSuggest()
    this.batchGate.reset()
    this.activeSuggestRequestIdValue = null
    this.promptIdValue = params.promptId
    this.inputValue = params.input
    this.queryValue = params.input.trim()
    this.keywordModeValue = null
    this.inputVersionValue += 1
    this.storeSuggestions(params.suggestions)
    return this.inputVersionValue
  }

  finish(promptId: string): boolean {
    if (this.promptIdValue !== promptId) return false
    this.resetPromptState()
    return true
  }

  retargetEmpty(promptId: string): boolean {
    if (this.promptIdValue !== promptId || this.inputValue.trim().length !== 0) return false
    this.cancelScheduledSuggest()
    this.batchGate.reset()
    this.activeSuggestRequestIdValue = null
    this.inputValue = ''
    this.queryValue = ''
    this.keywordModeValue = null
    this.inputVersionValue += 1
    this.storeSuggestions([])
    return true
  }

  snapshot(): OmniboxQuerySnapshot {
    return {
      activeSuggestRequestId: this.activeSuggestRequestIdValue,
      input: this.inputValue,
      inputVersion: this.inputVersionValue,
      keywordMode: this.keywordModeValue,
      keywordSpaceTriggeringEnabled: this.keywordSpaceTriggeringEnabledValue,
      promptId: this.promptIdValue,
      query: this.queryValue,
      searchDescription: this.searchDescriptionValue,
      suggestions: this.suggestionsValue,
      suggestionsByValue: this.suggestionsByValueMap,
    }
  }

  setSearchDescription(value: string): void {
    const normalized = value.trim()
    if (normalized) this.searchDescriptionValue = normalized
  }

  setKeywordSpaceTriggeringEnabled(enabled: boolean | undefined): void {
    this.keywordSpaceTriggeringEnabledValue = enabled !== false
  }

  setActiveSuggestRequestId(requestId: string | null | undefined): void {
    this.activeSuggestRequestIdValue = requestId?.trim() || null
  }

  takeActiveSuggestRequestId(): string | null {
    const requestId = this.activeSuggestRequestIdValue
    this.activeSuggestRequestIdValue = null
    return requestId
  }

  storeSuggestions(suggestions: readonly OmnibarOverlaySuggestion[]): void {
    this.suggestionsValue = [...suggestions]
    this.suggestionsByValueMap = indexSuggestionsByUrl(this.suggestionsValue)
  }

  processInput(event: OmnibarOverlayInputEvent): OmniboxInputTransition {
    this.cancelScheduledSuggest()
    const input = event.value
    const trimmedInput = input.trim()
    this.inputValue = input
    this.queryValue = trimmedInput
    const previousKeywordMode = this.keywordModeValue
    const previousKeywordModeKey = keywordModeStateKey(previousKeywordMode)
    const nativeKeywordMode = keywordModeFromNativeEvent(event, previousKeywordMode)
    let cachedKeywordMode: OmniboxKeywordModeState | null = null
    let cachedKeywordModePrefix: string | null = null

    if (nativeKeywordMode !== undefined) {
      this.keywordModeValue = nativeKeywordMode
    } else {
      cachedKeywordMode = keywordModeForValue(input, this.suggestionsValue)
      cachedKeywordModePrefix = cachedKeywordMode?.prefix ?? null
      if (
        cachedKeywordMode &&
        (event.keywordHintActivated || this.keywordSpaceTriggeringEnabledValue)
      ) {
        this.keywordModeValue = {
          entryMethod: event.keywordHintActivated ? 'tab' : 'space-at-end',
          prefix: cachedKeywordMode.prefix,
          label: cachedKeywordMode.label,
        }
      } else if (cachedKeywordModePrefix && !event.keywordHintActivated) {
        this.keywordModeValue = null
      } else if (
        this.keywordModeValue &&
        !input.startsWith(this.keywordModeValue.prefix)
      ) {
        this.keywordModeValue = null
      }
      const localKeywordMode = this.localScope.keywordModeForInput(
        input,
        this.keywordModeValue?.prefix,
      )
      if (localKeywordMode && !this.keywordModeValue) {
        this.keywordModeValue = localKeywordMode
      }
    }

    const keywordModeChanged =
      previousKeywordModeKey !== keywordModeStateKey(this.keywordModeValue)
    this.inputVersionValue += 1
    if (
      input.endsWith(' ') ||
      previousKeywordMode ||
      this.keywordModeValue ||
      cachedKeywordMode ||
      cachedKeywordModePrefix ||
      typeof event.scopeActive === 'boolean'
    ) {
      this.host.logKeywordDebug?.(
        'address-bar.overlay-input',
        'processed native overlay input event',
        {
          promptId: event.promptId,
          type: event.type ?? 'input',
          value: input,
          trimmedValue: trimmedInput,
          keywordHintActivated: event.keywordHintActivated === true,
          preventInlineAutocomplete: event.preventInlineAutocomplete === true,
          selectedSuggestion: summarizeSelectedSuggestion(event.selectedSuggestion),
          keywordSpaceTriggeringEnabled: this.keywordSpaceTriggeringEnabledValue,
          previousKeywordMode: summarizeKeywordMode(previousKeywordMode),
          cachedKeywordMode: summarizeKeywordMode(cachedKeywordMode),
          cachedKeywordModePrefix,
          nextKeywordMode: summarizeKeywordMode(this.keywordModeValue),
          keywordModeChanged,
          scopeOwnedByNative: typeof event.scopeActive === 'boolean',
          cachedRows: this.suggestionsValue.map(summarizeSuggestion),
        },
      )
    }

    const selectedSuggestion = event.selectedSuggestion
    const activateKeywordSelection = event.keywordHintActivated && selectedSuggestion
      ? {
          line: selectedSuggestion.nativeLineIndex ?? selectedSuggestion.index,
          actionIndex: 0,
          state: 'keyword',
          matchId: selectedSuggestion.id,
        }
      : null
    return {
      activateKeywordSelection,
      input,
      inputVersion: this.inputVersionValue,
      keywordMode: this.keywordModeValue,
      keywordModeChanged,
      trimmedInput,
    }
  }

  buildLocalSuggestions(params: {
    promptId: string
    input: string
    tabs: readonly BrowserTab[]
    activeTabId: number | null
    maxResults: number
  }): OmnibarOverlaySuggestion[] | null {
    const suggestions = this.localScope.buildSuggestions({
      ...params,
      activePrefix: this.keywordModeValue?.prefix,
    })
    return suggestions === null
      ? null
      : this.applyKeywordScopePrimer(suggestions, params.promptId, params.input)
  }

  applyKeywordScopePrimer(
    suggestions: readonly OmnibarOverlaySuggestion[],
    promptId: string,
    input: string,
  ): OmnibarOverlaySuggestion[] {
    const keywordMode = this.keywordModeValue
    if (!keywordMode) return [...suggestions]
    const scopedQuery = scopedQueryForInput(input, keywordMode.prefix).trim()
    if (scopedQuery.length > 0) return [...suggestions]
    const primer: OmnibarOverlaySuggestion = {
      id: `${promptId}:keyword-scope-primer:${keywordMode.prefix}`,
      title: '<Type search term>',
      subtitle: scopeSearchSubtitle(keywordMode.label),
      url: '',
      fillIntoEdit: '',
      type: 'keyword-scope-placeholder',
      keyword: keywordMode.prefix,
      keywordMode: true,
      keywordPlaceholder: keywordMode.label,
      allowedToBeDefaultMatch: false,
    }
    return [
      primer,
      ...suggestions.filter((suggestion) => suggestion.type !== primer.type),
    ].slice(0, paramsMaxSuggestions)
  }

  syncKeywordModeFromSuggestions(
    input: string,
    promptId: string,
    suggestions: readonly OmnibarOverlaySuggestion[],
  ): OmnibarOverlaySuggestion[] {
    const beforeKeywordMode = this.keywordModeValue
    const adopted = this.adoptKeywordModeFromSuggestions(input, suggestions)
    const refreshed = this.refreshKeywordModeLabelFromSuggestions(suggestions)
    if (!adopted && !refreshed) return [...suggestions]
    const nextSuggestions = this.applyKeywordScopePrimer(suggestions, promptId, input)
    this.host.logKeywordDebug?.(
      'address-bar.keyword-sync',
      'rebuilt suggestions after keyword mode sync',
      {
        promptId,
        input,
        adopted,
        refreshed,
        beforeKeywordMode: summarizeKeywordMode(beforeKeywordMode),
        afterKeywordMode: summarizeKeywordMode(this.keywordModeValue),
        beforeRows: suggestions.map(summarizeSuggestion),
        afterRows: nextSuggestions.map(summarizeSuggestion),
      },
    )
    return nextSuggestions
  }

  buildSuggestParams(params: {
    input: string
    currentUrl: string
    focusType?: 'typed' | 'zero-suggest'
    preventInlineAutocomplete?: boolean
    maxResults: number
  }): OmniboxSuggestParams {
    const focusType = params.focusType ?? (params.input ? 'typed' : 'zero-suggest')
    const keywordMode = this.keywordModeValue
    const activeKeywordModeEntryMethod =
      keywordMode && params.input.startsWith(keywordMode.prefix)
        ? keywordMode.entryMethod
        : undefined
    const shouldProbeSpaceKeyword =
      !activeKeywordModeEntryMethod &&
      this.keywordSpaceTriggeringEnabledValue &&
      shouldProbeNativeSpaceKeywordMode(params.input)
    const keywordModeEntryMethod = activeKeywordModeEntryMethod ??
      (shouldProbeSpaceKeyword ? 'space-at-end' : undefined)
    const preferKeyword = Boolean(keywordModeEntryMethod)
    if (shouldProbeSpaceKeyword || keywordModeEntryMethod) {
      this.host.logKeywordDebug?.(
        'address-bar.keyword-suggest-params',
        'building native suggest params',
        {
          input: params.input,
          focusType,
          keywordMode: summarizeKeywordMode(keywordMode),
          activeKeywordModeEntryMethod,
          shouldProbeSpaceKeyword,
          keywordModeEntryMethod,
          preferKeyword,
          preventInlineAutocomplete:
            params.preventInlineAutocomplete === true || Boolean(keywordModeEntryMethod),
        },
      )
    }
    return {
      input: params.input,
      cursorPosition: params.input.length,
      focusType,
      currentUrl: params.currentUrl,
      preventInlineAutocomplete:
        params.preventInlineAutocomplete === true || Boolean(keywordModeEntryMethod),
      preferKeyword,
      allowExactKeywordMatch: true,
      waitForDone: focusType === 'zero-suggest',
      maxResults: params.maxResults,
      ...(keywordModeEntryMethod ? { keywordModeEntryMethod } : {}),
    }
  }

  isCurrentInput(params: {
    promptId: string
    input: string
    inputVersion?: number
    isPromptCurrent: (promptId: string) => boolean
  }): boolean {
    return this.promptIdValue === params.promptId &&
      params.isPromptCurrent(params.promptId) &&
      this.inputValue === params.input &&
      (params.inputVersion === undefined || this.inputVersionValue === params.inputVersion)
  }

  isCurrentQuery(promptId: string, query: string): boolean {
    return this.promptIdValue === promptId && this.queryValue === query.trim()
  }

  resetBatchGate(): void { this.batchGate.reset() }
  noteBatchReceived(input: string, sequence: number | null): void {
    this.batchGate.noteReceived(input, sequence)
  }
  shouldApplyBatch(input: string, sequence: number | null): boolean {
    return this.batchGate.shouldApply(input, sequence)
  }

  scheduleSuggest(callback: () => void, delayMs = 50): void {
    this.cancelScheduledSuggest()
    this.suggestTimer = this.host.setTimeout(() => {
      this.suggestTimer = null
      callback()
    }, delayMs)
  }

  cancelScheduledSuggest(): void {
    if (this.suggestTimer === null) return
    this.host.clearTimeout(this.suggestTimer)
    this.suggestTimer = null
  }

  private adoptKeywordModeFromSuggestions(
    input: string,
    suggestions: readonly OmnibarOverlaySuggestion[],
  ): boolean {
    const prefix = input.trim()
    const activeKeywordMode = this.keywordModeValue
    const activePrefix = activeKeywordMode?.prefix.trim().toLowerCase()
    const normalizedPrefix = prefix.toLowerCase()
    const canAdoptSpaceKeyword =
      this.keywordSpaceTriggeringEnabledValue && shouldProbeNativeSpaceKeywordMode(input)
    const shouldLog = canAdoptSpaceKeyword || Boolean(activeKeywordMode)
    if (!canAdoptSpaceKeyword && activePrefix !== normalizedPrefix) {
      if (shouldLog) {
        this.host.logKeywordDebug?.(
          'address-bar.keyword-adopt',
          'skipped native keyword adoption',
          {
            input,
            prefix,
            activeKeywordMode: summarizeKeywordMode(activeKeywordMode),
            keywordSpaceTriggeringEnabled: this.keywordSpaceTriggeringEnabledValue,
            reason: 'input is neither a space keyword probe nor active keyword prefix',
          },
        )
      }
      return false
    }
    const suggestion = keywordModeSuggestionForPrefix(suggestions, prefix)
    if (!suggestion) {
      if (shouldLog) {
        this.host.logKeywordDebug?.(
          'address-bar.keyword-adopt',
          'no native keyword-mode suggestion for prefix',
          {
            input,
            prefix,
            activeKeywordMode: summarizeKeywordMode(activeKeywordMode),
            keywordSpaceTriggeringEnabled: this.keywordSpaceTriggeringEnabledValue,
            suggestions: suggestions.map(summarizeSuggestion),
          },
        )
      }
      return false
    }
    const entryMethod =
      activeKeywordMode && activePrefix === normalizedPrefix
        ? activeKeywordMode.entryMethod
        : 'space-at-end'
    const nextKeywordMode: OmniboxKeywordModeState = {
      entryMethod,
      prefix,
      label: scopeLabel(suggestion),
    }
    if (keywordModeStateKey(activeKeywordMode) === keywordModeStateKey(nextKeywordMode)) {
      return false
    }
    this.keywordModeValue = nextKeywordMode
    this.host.logKeywordDebug?.(
      'address-bar.keyword-adopt',
      'adopted native keyword mode from suggestions',
      {
        input,
        prefix,
        previousKeywordMode: summarizeKeywordMode(activeKeywordMode),
        nextKeywordMode: summarizeKeywordMode(nextKeywordMode),
        suggestion: summarizeSuggestion(suggestion, suggestions.indexOf(suggestion)),
      },
    )
    return true
  }

  private refreshKeywordModeLabelFromSuggestions(
    suggestions: readonly OmnibarOverlaySuggestion[],
  ): boolean {
    const keywordMode = this.keywordModeValue
    if (!keywordMode) return false
    const suggestion = keywordModeSuggestionForPrefix(suggestions, keywordMode.prefix)
    if (!suggestion) return false
    const label = scopeLabel(suggestion)
    if (!label || label === keywordMode.label) return false
    this.keywordModeValue = { ...keywordMode, label }
    return true
  }

  private resetPromptState(): void {
    this.cancelScheduledSuggest()
    this.batchGate.reset()
    this.activeSuggestRequestIdValue = null
    this.promptIdValue = null
    this.inputValue = ''
    this.queryValue = ''
    this.keywordModeValue = null
    this.inputVersionValue += 1
    this.storeSuggestions([])
  }
}

const paramsMaxSuggestions = 8
