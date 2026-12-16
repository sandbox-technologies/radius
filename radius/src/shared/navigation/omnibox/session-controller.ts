import { isBlankUrl } from '@shared/navigation/omnibox/url'
import { ACTIONS_SCOPE } from '@shared/actions/contracts'
import { selectedActionId } from '@shared/actions/catalog'
import type { OmniboxSubactions } from './subactions'
import type { OmnibarSubactionRequest } from '@shared/omnibar-overlay/contracts'
import type { BrowserShortcutId } from '@shared/shortcuts/contracts'
import {
  buildTypedSearchFallback,
} from '@shared/navigation/omnibox/suggestions'
import { describeSearchError } from './diagnostics'
import type { OmniboxTabObservation as BrowserTab } from './tab-observation'
import { isChatPageUrl } from '@shared/chat/chat-url'
import { isNewtabUrl } from '@shared/internal-pages/urls'
import type { SearchProvider } from '@shared/navigation/intent'
import type {
  OmnibarOverlayScope,
  OmnibarOverlayInputEvent,
  OmnibarOverlaySelection,
  OmnibarOverlayShowResponse,
  OmnibarOverlaySuggestion,
} from '@shared/omnibar-overlay/contracts'
import type {
  OmniboxContentSource,
  OmniboxSessionSelection,
  OmniboxSuggestionResult,
  OmniboxChromiumSessionService,
} from './chromium-session-service'
import type { OmniboxActionService } from './action-service'
import type { OmniboxPresentationService } from './presentation-service'
import {
  omniboxOverlayScopeForKeywordMode,
  type OmniboxPresentationUpdateMetadata,
} from './presentation-service'
import {
  isExtensionKeywordSuggestion,
  MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS,
  type OmniboxResultMapper,
} from './result-mapper'
import {
  type OmniboxQueryStateService,
  shouldProbeNativeSpaceKeywordMode,
} from './query-state-service'
import type { OmniboxSubmissionService } from './submission-service'

const MAX_OMNIBAR_SUGGESTION_ROWS = MAX_NATIVE_OMNIBOX_SUGGESTION_ROWS
const NATIVE_OMNIBOX_RESULT_BATCH_SIZE = 12

export interface OmniboxSessionPorts {
  useNativeSearchDescriptions?: boolean
  subactions?: OmniboxSubactions
  readActions?: () => readonly OmnibarOverlaySuggestion[]
  performAction?: (id: BrowserShortcutId) => Promise<void>
  initialActionsMode?: boolean
  defaultActions?: readonly OmnibarOverlaySuggestion[]
  performDefaultAction?: (
    action: NonNullable<OmnibarOverlaySuggestion['paletteAction']>, commandHeld: boolean,
  ) => Promise<void>
  opensNewTab?: boolean
  activeTabId: number | null
  captureSearch: () => void
  currentUrl: string
  focusChat: () => void
  isPromptCurrent: (promptId: string) => boolean
  navigate: (target: string) => Promise<void> | void
  openPageSearch: (query: string) => void
  readTabs: () => readonly BrowserTab[]
  reload?: () => void
  searchProvider: SearchProvider
  share?: () => Promise<void> | void
  switchToTab?: (tabId: number) => Promise<void> | void
  webContents: OmniboxContentSource | null
}

export interface OmniboxSessionBeginOptions extends OmniboxSessionPorts {
  windowCommandPalette?: boolean
  canUseStreamingSession: boolean
  initialValue: string
  isShowingFriendlyUrlValue: boolean
  promptId: string
  suggestions: readonly OmnibarOverlaySuggestion[]
}

type ActiveSession = OmniboxSessionBeginOptions & {
  suggestedSites?: OmnibarOverlaySuggestion[]
  subaction?: OmnibarSubactionRequest
  subactionRows?: OmnibarOverlaySuggestion[]
  actionsMode?: boolean
  initialInputVersion: number
  defaultActionSubmitted?: boolean
}

export interface OmniboxSessionControllerHost {
  drainQueuedInputEvents: () => Promise<void>
  logKeywordDebug: (location: string, message: string, data?: Record<string, unknown>) => void
  logSearchDebug: (hypothesisId: 'H1' | 'H2' | 'H3' | 'H4', location: string, message: string, data?: Record<string, unknown>) => void
  now: () => number
  recordDuration: (name: string, startedAtMs: number, data?: Record<string, unknown>) => void
  recordEvent: (name: string, data?: Record<string, unknown>) => void
  reportError: (message: string, detail: unknown) => void
}

export interface OmniboxSessionControllerDependencies {
  actions: Pick<OmniboxActionService, 'deleteSuggestion'>
  chromium: Pick<
    OmniboxChromiumSessionService,
    | 'activateKeyword'
    | 'hasSession'
    | 'isAvailable'
    | 'setSelection'
    | 'start'
    | 'stop'
    | 'updateInput'
  >
  presentation: Pick<
    OmniboxPresentationService,
    'beginPrompt' | 'finishPrompt' | 'resetPrompt' | 'update'
  >
  queryState: OmniboxQueryStateService
  resultMapper: Pick<OmniboxResultMapper, 'map'>
  submission: Pick<OmniboxSubmissionService, 'submit'>
}

function omniboxCurrentPageUrl(rawUrl: string): string {
  if (!rawUrl || isBlankUrl(rawUrl) || isNewtabUrl(rawUrl) || isChatPageUrl(rawUrl)) return ''
  return rawUrl
}

function overlaySelectionState(
  state: OmniboxSessionSelection['state'],
): OmnibarOverlaySelection['state'] {
  if (state === 'keyword' || state === 'action') return state
  return 'normal'
}

function overlaySelectionFromSessionResult(
  selection: OmniboxSessionSelection | null | undefined,
  suggestions: readonly OmnibarOverlaySuggestion[],
): OmnibarOverlaySelection | null {
  if (!selection || !Number.isInteger(selection.line) || selection.line < 0) return null
  const selectedSuggestion = suggestions.find((suggestion) =>
    suggestion.nativeLineIndex === selection.line || suggestion.id === selection.matchId,
  ) ?? suggestions[selection.line]
  return {
    line: selection.line,
    actionIndex: selection.actionIndex,
    state: overlaySelectionState(selection.state),
    matchId: selection.matchId || selectedSuggestion?.id,
  }
}

function defaultIndexFromSessionResult(
  defaultIndex: number | null | undefined,
): number | null {
  return typeof defaultIndex === 'number' && Number.isInteger(defaultIndex) && defaultIndex >= 0
    ? defaultIndex
    : null
}

function keywordDebugString(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  return value.length > 120 ? `${value.slice(0, 117)}...` : value
}

function summarizeKeywordMode(
  mode: ReturnType<OmniboxQueryStateService['snapshot']>['keywordMode'],
): Record<string, unknown> | null {
  if (!mode) return null
  return {
    entryMethod: mode.entryMethod,
    prefix: mode.prefix,
    label: mode.label,
  }
}

function summarizeNativeSuggestion(
  item: OmniboxSuggestionResult['suggestions'][number],
  index: number,
): Record<string, unknown> {
  return {
    index,
    type: item.type,
    provider: item.provider,
    keyword: item.keyword,
    keywordMode: item.keywordMode,
    keywordHint: item.keywordHint,
    keywordPlaceholder: keywordDebugString(item.keywordPlaceholder),
    contents: keywordDebugString(item.contents),
    description: keywordDebugString(item.description),
    fillIntoEdit: keywordDebugString(item.fillIntoEdit),
    allowedToBeDefaultMatch: item.allowedToBeDefaultMatch,
    nativeLineIndex: item.nativeLineIndex,
    fromPrevious: item.fromPrevious,
  }
}

function summarizeOverlaySuggestion(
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

/**
 * Browser-side controller for one native AppKit omnibox session.
 *
 * Swift owns field editing, selection, scope interaction, keyboard behavior,
 * accessibility, and animation. This controller owns only the temporary
 * renderer-to-Chromium bridge: query transport, result mapping, stale-result
 * fences, deletions, and semantic response dispatch. It deliberately accepts
 * browser effects through typed ports so it can move out of React lifetime.
 */
export class OmniboxSessionController {
  private active: ActiveSession | null = null

  constructor(
    private readonly dependencies: OmniboxSessionControllerDependencies,
    private readonly host: OmniboxSessionControllerHost,
  ) {}

  get queryState(): OmniboxQueryStateService {
    return this.dependencies.queryState
  }

  get searchDescription(): string {
    return this.dependencies.queryState.searchDescription
  }

  get scope(): OmnibarOverlayScope | null {
    if (this.active?.actionsMode) return ACTIONS_SCOPE
    return omniboxOverlayScopeForKeywordMode(this.dependencies.queryState.keywordMode)
  }

  get isActionsRoot(): boolean {
    return this.active?.actionsMode === true && !this.active.subaction?.path.length
  }

  setSearchDescription(value: string): void {
    this.dependencies.queryState.setSearchDescription(value)
  }

  isStreamingAvailable(target: OmniboxContentSource | null | undefined): boolean {
    return this.dependencies.chromium.isAvailable(target)
  }

  prefetch(target: OmniboxContentSource | null | undefined, rawUrl: string): void {
    if (!rawUrl || rawUrl === 'about:blank') return
    target?.omnibox?.startZeroSuggestPrefetch?.({
      currentUrl: omniboxCurrentPageUrl(rawUrl),
    })
  }

  begin(options: OmniboxSessionBeginOptions): void {
    this.active?.subactions?.dispose?.()
    if (this.active) {
      const previous = this.active
      this.stopBrowserQueries(previous.webContents)
      this.dependencies.presentation.finishPrompt(previous.promptId)
      this.dependencies.queryState.finish(previous.promptId)
    }
    const initialInputVersion = this.dependencies.queryState.begin({
      promptId: options.promptId,
      input: options.initialValue,
      suggestions: options.suggestions,
    })
    this.dependencies.presentation.beginPrompt(options.promptId, options.suggestions, null)
    this.active = { ...options, initialInputVersion, actionsMode: options.initialActionsMode === true }
  }

  finish(promptId: string): boolean {
    const active = this.active
    if (!active || active.promptId !== promptId) return false
    this.stopBrowserQueries(active.webContents)
    this.dependencies.presentation.finishPrompt(promptId)
    this.dependencies.queryState.finish(promptId)
    this.active = null
    active.subactions?.dispose?.()
    return true
  }

  retargetEmpty(promptId: string, reason: string): boolean {
    const active = this.active
    if (!active || active.promptId !== promptId) return false
    if (!active.defaultActions && !isBlankUrl(active.currentUrl) && !isNewtabUrl(active.currentUrl)) return false
    if (this.dependencies.queryState.input.trim().length !== 0) return false
    this.stopBrowserQueries(active.webContents)
    if (!this.dependencies.queryState.retargetEmpty(promptId)) return false
    this.dependencies.presentation.resetPrompt(promptId)
    const defaults = [...(active.defaultActions ?? []), ...(active.suggestedSites ?? [])]
    this.dependencies.queryState.storeSuggestions(defaults)
    void this.updateOverlay(promptId, defaults, {
      selection: null,
      defaultIndex: null,
    }).catch((error) => {
      this.host.reportError('[address-bar] native omnibar retarget failed', { reason, error })
    })
    this.refreshEmptySuggestions(active)
    return true
  }

  startInitialWork(promptId: string): void {
    const active = this.session(promptId)
    if (!active) return
    if (active.actionsMode) return
    if (active.defaultActions && !active.initialValue.trim()) {
      this.refreshEmptySuggestions(active)
      return
    }
    const usesStreamingSession = active.canUseStreamingSession &&
      this.startChromiumSession(active, active.initialValue)
    if (
      !active.isShowingFriendlyUrlValue &&
      !usesStreamingSession &&
      active.initialValue.trim().length > 0
    ) {
      void this.requestUpdate(active, active.initialValue, {
        inputVersion: active.initialInputVersion,
      }).catch((error) => {
        this.host.reportError('[address-bar] initial parallel suggestions failed', error)
      })
    }
  }

  handleInput(event: OmnibarOverlayInputEvent): void {
    const active = this.session(event.promptId)
    if (!active || !active.isPromptCurrent(event.promptId)) return
    if (active.readActions && event.scope?.keyword === ACTIONS_SCOPE.keyword) {
      active.actionsMode = true
      this.stopBrowserQueries(active.webContents)
      if (event.type !== 'selection') this.dependencies.queryState.processInput({
        ...event, scope: null, scopeActive: false, scopeChanged: false,
      })
      if (event.type !== 'selection') {
        active.subaction = event.subaction
        active.subactionRows = []
        if (event.subaction?.path.length && active.subactions) {
          void this.requestSubaction(active, event.subaction)
        }
      }
      return
    }
    if (active.actionsMode) {
      active.actionsMode = false
      active.subaction = undefined
      active.subactionRows = []
    }
    this.host.recordEvent('addressBar.nativeOmnibar.input', {
      promptId: active.promptId,
      selectedSuggestionType: event.selectedSuggestion?.type ?? null,
      suggestionsCount: this.dependencies.queryState.suggestions.length,
      type: event.type ?? 'input',
      valueLength: event.value?.length ?? 0,
    })
    if (event.type === 'selection') {
      if (
        event.selectedSuggestion?.type === 'keyword-scope-placeholder' ||
        !event.selectedSuggestion?.requestId
      ) return
      this.dependencies.chromium.setSelection({
        line: event.selectedSuggestion.nativeLineIndex ?? event.selectedSuggestion.index,
        actionIndex: event.selectedSuggestion.actionIndex ?? 0,
        state: event.selectedSuggestion.actionIndex !== undefined ? 'action' : 'normal',
        matchId: event.selectedSuggestion.id,
      })
      return
    }
    this.dependencies.queryState.cancelScheduledSuggest()
    if (event.type === 'delete-suggestion') {
      void this.deleteSuggestion(active, event).catch((error) => {
        this.host.reportError('[address-bar] native omnibar suggestion deletion failed', error)
      })
      return
    }

    const transition = this.dependencies.queryState.processInput(event)
    if (transition.activateKeywordSelection) {
      this.dependencies.chromium.activateKeyword(transition.activateKeywordSelection)
    }
    if (!transition.trimmedInput) {
      this.stopBrowserQueries(active.webContents)
      const defaults = [...(active.defaultActions ?? []), ...(active.suggestedSites ?? [])]
      this.dependencies.queryState.storeSuggestions(defaults)
      void this.updateOverlay(active.promptId, defaults, {
        selection: null,
        defaultIndex: null,
      })
      this.refreshEmptySuggestions(active)
      return
    }
    active.suggestedSites = undefined
    if (this.dependencies.queryState.suggestions.some(row => row.paletteAction)) {
      this.dependencies.queryState.storeSuggestions([])
      void this.updateOverlay(active.promptId, [], { selection: null, defaultIndex: null })
    }
    if (
      active.isShowingFriendlyUrlValue &&
      transition.trimmedInput === active.initialValue.trim()
    ) {
      this.dependencies.queryState.storeSuggestions(active.suggestions)
      void this.updateOverlay(active.promptId, [...active.suggestions], {
        selection: null,
        defaultIndex: null,
      })
      return
    }
    const localSuggestions = this.buildLocalSuggestions(active, transition.input)
    if (localSuggestions !== null) {
      this.dependencies.queryState.storeSuggestions(localSuggestions)
      void this.updateOverlay(active.promptId, localSuggestions, {
        selection: null,
        defaultIndex: null,
      })
      return
    }
    if (this.updateChromiumInput(active, transition.input, {
      preventInlineAutocomplete: event.preventInlineAutocomplete === true,
    })) {
      if (transition.keywordModeChanged) {
        void this.updateOverlay(
          active.promptId,
          [...this.dependencies.queryState.suggestions],
        )
      }
      return
    }
    if (this.startChromiumSession(active, transition.input)) {
      if (transition.keywordModeChanged) {
        void this.updateOverlay(
          active.promptId,
          [...this.dependencies.queryState.suggestions],
        )
      }
      return
    }

    const fallbackSuggestions = this.dependencies.queryState.applyKeywordScopePrimer(
      buildTypedSearchFallback({
        id: `${active.promptId}:typed-search`,
        query: transition.input,
        searchDescription: this.dependencies.queryState.searchDescription,
      }),
      active.promptId,
      transition.input,
    )
    // The floating palette handles typing locally. Publishing a second
    // placeholder here would replace the first result during the debounce.
    if (fallbackSuggestions.length > 0 && (!active.windowCommandPalette || transition.keywordModeChanged || this.dependencies.queryState.keywordMode)) {
      const previousRows = this.dependencies.queryState.suggestions
      const pendingRows = !transition.keywordModeChanged && !this.dependencies.queryState.keywordMode
        ? [...fallbackSuggestions, ...previousRows.slice(1)]
        : fallbackSuggestions
      this.dependencies.queryState.storeSuggestions(pendingRows)
      void this.updateOverlay(active.promptId, pendingRows, {
        selection: null,
        defaultIndex: pendingRows.length > fallbackSuggestions.length ? 0 : null,
      })
    }
    this.dependencies.queryState.scheduleSuggest(() => {
      void this.requestUpdate(active, transition.input, {
        inputVersion: transition.inputVersion,
        preventInlineAutocomplete: event.preventInlineAutocomplete === true,
      }).catch((error) => {
        this.host.reportError('[address-bar] native omnibar suggestions failed', error)
      })
    })
  }

  async handleResponse(
    promptId: string,
    response: OmnibarOverlayShowResponse,
  ): Promise<boolean> {
    const active = this.session(promptId)
    if (!active || !active.isPromptCurrent(promptId)) return false
    if (response.action === 'chat') {
      active.focusChat()
      return false
    }
    if (response.action !== 'submit') return false
    if (response.selectedSuggestion?.type === 'radius-command') {
      await this.host.drainQueuedInputEvents()
      if (this.active !== active || !active.isPromptCurrent(promptId) || !active.actionsMode || active.defaultActionSubmitted) return false
      if (active.subaction?.path.length) {
        const row = active.subactionRows?.find(row => row.id === response.selectedSuggestion?.id)
        if (!row || row.subaction || row.actionDisabledReason || !active.subactions) return false
        active.defaultActionSubmitted = true
        await active.subactions.perform(row)
        return true
      }
      if (!active.performAction) return false
      if (active.readActions?.().find(row => row.id === response.selectedSuggestion?.id)?.subaction) return false
      const id = selectedActionId(active.readActions?.() ?? [], response.selectedSuggestion.id)
      if (!id) return false
      active.defaultActionSubmitted = true
      await active.performAction(id)
      return true
    }
    if (active.actionsMode) return false
    if (response.selectedSuggestion?.type === 'radius-action') {
      await this.host.drainQueuedInputEvents()
      if (this.active !== active || !active.isPromptCurrent(promptId) || active.defaultActionSubmitted) return false
      const selected = this.dependencies.queryState.suggestions.find(row => (
        row.id === response.selectedSuggestion?.id && row.paletteAction
      ))
      // Only a currently displayed, owned action can execute. A stale row
      // arriving after typing must never navigate to a command or run it.
      if (this.dependencies.queryState.input.trim() || !selected?.paletteAction || !active.performDefaultAction) return false
      active.defaultActionSubmitted = true
      await active.performDefaultAction(selected.paletteAction, response.commandHeld === true)
      return true
    }
    this.host.recordEvent('addressBar.nativeOmnibar.submit.start', {
      promptId,
      responseValueLength: response.value?.length ?? 0,
      webContentsId: active.webContents?.id ?? null,
    })
    const submission = await this.dependencies.submission.submit({
      response,
      initialValue: active.initialValue,
      currentUrl: active.currentUrl,
      isShowingFriendlyUrlValue: active.isShowingFriendlyUrlValue,
      opensNewTab: active.opensNewTab,
      activeKeywordPrefix: this.dependencies.queryState.keywordMode?.prefix,
      suggestions: this.dependencies.queryState.suggestions,
      suggestionsByValue: this.dependencies.queryState.suggestionsByValue,
      tabs: active.readTabs(),
      activeTabId: active.activeTabId,
      searchProvider: active.searchProvider,
      api: active.webContents?.omnibox,
      ports: {
        drainQueuedInputEvents: this.host.drainQueuedInputEvents,
        readLatestInput: () => this.dependencies.queryState.input,
        setSessionSelection: (selection) =>
          this.dependencies.chromium.setSelection(selection),
        openPageSearch: active.openPageSearch,
        switchToTab: active.switchToTab,
        reload: active.reload,
        share: active.share,
        navigate: active.navigate,
        captureSearch: active.captureSearch,
      },
    })

    if (submission.kind === 'switch-to-tab') {
      this.host.recordEvent('addressBar.nativeOmnibar.submit.switchToTab', {
        promptId,
        targetTabId: submission.targetTabId,
        webContentsId: active.webContents?.id ?? null,
      })
    }
    if (submission.kind === 'reload') {
      this.host.recordEvent('addressBar.nativeOmnibar.submit.reload', {
        promptId,
        reason: submission.reason,
        webContentsId: active.webContents?.id ?? null,
      })
    }
    if (submission.kind === 'navigate') {
      this.host.recordEvent('addressBar.nativeOmnibar.submit.navigate', {
        promptId,
        selectedSuggestionType: submission.selectedSuggestionType,
        submitTarget: submission.target,
        webContentsId: active.webContents?.id ?? null,
      })
    }
    // A no-op, stale row, page command, or switch to an existing tab did not
    // fill the provisional split. Native open acceptance precedes URL updates.
    return submission.kind === 'navigate' || submission.kind === 'native-open'
  }

  private session(promptId: string): ActiveSession | null {
    return this.active?.promptId === promptId ? this.active : null
  }

  private buildLocalSuggestions(
    active: ActiveSession,
    input: string,
  ): OmnibarOverlaySuggestion[] | null {
    return this.dependencies.queryState.buildLocalSuggestions({
      promptId: active.promptId,
      input,
      tabs: active.readTabs(),
      activeTabId: active.activeTabId,
      maxResults: MAX_OMNIBAR_SUGGESTION_ROWS,
    })
  }

  private buildSuggestParams(
    active: ActiveSession,
    input: string,
    options: {
      focusType?: 'typed' | 'zero-suggest'
      preventInlineAutocomplete?: boolean
    } = {},
  ) {
    return this.dependencies.queryState.buildSuggestParams({
      input,
      currentUrl: omniboxCurrentPageUrl(active.currentUrl),
      focusType: options.focusType,
      preventInlineAutocomplete: options.preventInlineAutocomplete,
      maxResults: NATIVE_OMNIBOX_RESULT_BATCH_SIZE,
    })
  }

  private async mapResult(
    active: ActiveSession,
    result: OmniboxSuggestionResult,
    input: string,
    preserveNativeAuthority = false,
  ): Promise<OmnibarOverlaySuggestion[]> {
    const mapped = await this.dependencies.resultMapper.map({
      result,
      input,
      promptId: active.promptId,
      preserveNativeAuthority,
      searchProvider: active.searchProvider,
      webContents: active.webContents,
      useNativeSearchDescriptions: active.useNativeSearchDescriptions,
      lastSearchDescription: this.dependencies.queryState.searchDescription,
    })
    this.dependencies.queryState.setSearchDescription(mapped.searchDescription)
    return this.dependencies.queryState.applyKeywordScopePrimer(
      mapped.suggestions,
      active.promptId,
      input,
    )
  }

  private refreshEmptySuggestions(active: ActiveSession): void {
    if (!active.defaultActions || active.actionsMode) return
    void this.requestUpdate(active, this.dependencies.queryState.input).catch(error => {
      this.host.reportError('[address-bar] suggested sites failed', error)
    })
  }

  private async loadSuggestedSites(active: ActiveSession, input: string, inputVersion: number) {
    const defaults = [...(active.defaultActions ?? [])]
    const current = () => this.active === active && !active.actionsMode &&
      this.dependencies.queryState.isCurrentInput({ promptId: active.promptId, input, inputVersion,
        isPromptCurrent: active.isPromptCurrent })
    if (!active.suggestedSites && active.defaultActions && active.webContents?.omnibox?.suggest) {
      try {
        const result = await active.webContents.omnibox.suggest(
          this.buildSuggestParams(active, input, { focusType: 'zero-suggest', preventInlineAutocomplete: true }))
        if (!current()) return null
        const mapped = await this.dependencies.resultMapper.map({ result, input, promptId: active.promptId,
          searchProvider: active.searchProvider, webContents: active.webContents,
          useNativeSearchDescriptions: active.useNativeSearchDescriptions,
          lastSearchDescription: this.dependencies.queryState.searchDescription })
        if (!current()) return null
        const seen = new Set<string>()
        active.suggestedSites = mapped.suggestions.filter(row => {
          const url = row.url
          if (row.paletteAction || !url || !/^https?:\/\//i.test(url) || seen.has(url)) return false
          seen.add(url)
          return true
        }).slice(0, Math.max(0, Math.min(4, MAX_OMNIBAR_SUGGESTION_ROWS - defaults.length)))
          .map(row => ({ ...row, sectionTitle: undefined }))
      } catch {
        // Keep local actions usable when the native provider has no suggestions.
      }
    }
    if (!current()) return null
    const next = [...defaults, ...(active.suggestedSites ?? [])]
    this.dependencies.queryState.storeSuggestions(next)
    return next
  }

  private async loadSuggestions(
    active: ActiveSession,
    query: string,
    options: {
      focusType?: 'typed' | 'zero-suggest'
      inputVersion?: number
      preventInlineAutocomplete?: boolean
    } = {},
  ): Promise<OmnibarOverlaySuggestion[] | null> {
    if (active.actionsMode) return null
    const input = query
    const trimmed = query.trim()
    const inputVersion = options.inputVersion ?? this.dependencies.queryState.inputVersion
    if (!trimmed) {
      return this.loadSuggestedSites(active, input, inputVersion)
    }
    const isCurrentRequest = () => this.dependencies.queryState.isCurrentInput({
      promptId: active.promptId,
      input,
      inputVersion,
      isPromptCurrent: active.isPromptCurrent,
    })
    const fallback = () => buildTypedSearchFallback({
      id: `${active.promptId}:typed-search`,
      query: trimmed,
      searchDescription: this.dependencies.queryState.searchDescription,
    })
    const localSuggestions = this.buildLocalSuggestions(active, input)
    if (localSuggestions !== null) {
      this.dependencies.queryState.storeSuggestions(localSuggestions)
      return localSuggestions
    }
    const omnibox = active.webContents?.omnibox
    if (!omnibox?.suggest) {
      this.host.logSearchDebug('H3', 'address-bar.suggest.unavailable', 'wc.omnibox unavailable', {
        hasWebContents: Boolean(active.webContents),
        keys: active.webContents ? Object.keys(active.webContents).sort() : [],
      })
      const next = fallback()
      this.dependencies.queryState.storeSuggestions(next)
      return next
    }

    let result: OmniboxSuggestionResult
    try {
      const suggestParams = this.buildSuggestParams(active, input, options)
      result = await omnibox.suggest(suggestParams)
      if (
        suggestParams.focusType === 'typed' &&
        result.done === false &&
        result.suggestions.some((item) =>
          isExtensionKeywordSuggestion(item.type) || item.provider === 'extension-omnibox') &&
        isCurrentRequest()
      ) {
        result = await omnibox.suggest({ ...suggestParams, waitForDone: true })
      }
    } catch (error) {
      this.host.logSearchDebug('H3', 'address-bar.suggest.error', 'wc.omnibox suggestions failed', {
        query: trimmed,
        error: describeSearchError(error),
      })
      const next = fallback()
      this.dependencies.queryState.storeSuggestions(next)
      return next
    }
    if (!isCurrentRequest()) return null

    this.dependencies.queryState.setKeywordSpaceTriggeringEnabled(
      result.keywordSpaceTriggeringEnabled,
    )
    this.dependencies.queryState.setActiveSuggestRequestId(result.requestId)
    this.host.logSearchDebug('H3', 'address-bar.suggest.result', 'wc.omnibox suggestions resolved', {
      query: input,
      count: result.suggestions.length,
      types: result.suggestions.slice(0, MAX_OMNIBAR_SUGGESTION_ROWS).map((item) => item.type),
    })
    if (shouldProbeNativeSpaceKeywordMode(input) || this.dependencies.queryState.keywordMode) {
      this.host.logKeywordDebug(
        'address-bar.native-suggest-result',
        'native suggest returned keyword candidates',
        {
          promptId: active.promptId,
          input,
          done: result.done,
          requestId: result.requestId,
          defaultIndex: result.defaultIndex,
          selection: result.selection,
          keywordSpaceTriggeringEnabled: result.keywordSpaceTriggeringEnabled,
          activeKeywordMode: summarizeKeywordMode(this.dependencies.queryState.keywordMode),
          rows: result.suggestions.map(summarizeNativeSuggestion),
        },
      )
    }
    let next = await this.mapResult(active, result, input)
    if (!isCurrentRequest()) return null
    next = this.dependencies.queryState.syncKeywordModeFromSuggestions(
      input,
      active.promptId,
      next,
    )
    if (shouldProbeNativeSpaceKeywordMode(input) || this.dependencies.queryState.keywordMode) {
      this.host.logKeywordDebug(
        'address-bar.native-final-suggestions',
        'mapped suggestions ready for overlay',
        {
          promptId: active.promptId,
          input,
          keywordMode: summarizeKeywordMode(this.dependencies.queryState.keywordMode),
          rows: next.map(summarizeOverlaySuggestion),
        },
      )
    }
    this.dependencies.queryState.storeSuggestions(next)
    return next
  }

  private async requestUpdate(
    active: ActiveSession,
    query: string,
    options: { inputVersion?: number; preventInlineAutocomplete?: boolean } = {},
  ): Promise<{ count: number; updated: boolean } | null> {
    const startedAtMs = this.host.now()
    this.host.recordEvent('addressBar.nativeOmnibar.requestUpdate.start', {
      inputVersion: options.inputVersion ?? null,
      promptId: active.promptId,
      queryLength: query.length,
    })
    const next = await this.loadSuggestions(active, query, options)
    if (!next) {
      this.host.recordDuration('addressBar.nativeOmnibar.requestUpdate.skipped', startedAtMs, {
        promptId: active.promptId,
        reason: 'no-suggestions',
      })
      return null
    }
    if (!active.isPromptCurrent(active.promptId)) {
      this.host.recordDuration('addressBar.nativeOmnibar.requestUpdate.skipped', startedAtMs, {
        promptId: active.promptId,
        reason: 'stale-prompt',
      })
      return null
    }
    if (!this.dependencies.queryState.isCurrentQuery(active.promptId, query)) {
      this.host.recordDuration('addressBar.nativeOmnibar.requestUpdate.skipped', startedAtMs, {
        promptId: active.promptId,
        reason: 'stale-query',
      })
      return null
    }
    const updated = await this.updateOverlay(active.promptId, next, {
      selection: null,
      defaultIndex: null,
    })
    this.host.recordDuration('addressBar.nativeOmnibar.requestUpdate.result', startedAtMs, {
      promptId: active.promptId,
      suggestionsCount: next.length,
      updated: Boolean(updated),
    })
    return { count: next.length, updated: Boolean(updated) }
  }

  private updateChromiumInput(
    active: ActiveSession,
    input: string,
    options: {
      focusType?: 'typed' | 'zero-suggest'
      preventInlineAutocomplete?: boolean
    } = {},
  ): boolean {
    const params = this.buildSuggestParams(active, input, options)
    const { input: inputText, ...sessionOptions } = params
    return this.dependencies.chromium.updateInput(inputText, sessionOptions)
  }

  private startChromiumSession(active: ActiveSession, initialInput: string): boolean {
    if (active.actionsMode) return false
    if (active.defaultActions && !initialInput.trim()) return false
    return this.dependencies.chromium.start({
      promptId: active.promptId,
      target: active.webContents,
      currentUrl: omniboxCurrentPageUrl(active.currentUrl),
      maxResults: NATIVE_OMNIBOX_RESULT_BATCH_SIZE,
      initialInput,
      isPromptCurrent: active.isPromptCurrent,
      onResult: (event, sessionId) => this.handleChromiumResult(active, event.result, sessionId),
      onStarted: () => {
        this.dependencies.queryState.resetBatchGate()
        this.updateChromiumInput(active, this.dependencies.queryState.input)
      },
      onFallback: () => {
        void this.requestUpdate(active, this.dependencies.queryState.input, {
          inputVersion: this.dependencies.queryState.inputVersion,
        }).catch((error) => {
          this.host.reportError('[address-bar] native omnibox session fallback failed', error)
        })
      },
    })
  }

  private async handleChromiumResult(
    active: ActiveSession,
    result: OmniboxSuggestionResult,
    sessionId: string,
  ): Promise<void> {
    if (active.actionsMode) return
    const startedAtMs = this.host.now()
    try {
      const input = result.input ?? this.dependencies.queryState.input
      if (active.defaultActions && !input.trim()) return
      if (!this.dependencies.queryState.isCurrentInput({
        promptId: active.promptId,
        input,
        isPromptCurrent: active.isPromptCurrent,
      })) {
        this.host.recordDuration('addressBar.nativeOmniboxSession.result.skipped', startedAtMs, {
          promptId: active.promptId,
          reason: 'stale-input-or-prompt',
          sessionId,
          suggestionsCount: result.suggestions.length,
        })
        return
      }
      const resultSeq = typeof result.resultSeq === 'number' ? result.resultSeq : null
      this.dependencies.queryState.noteBatchReceived(input, resultSeq)
      this.dependencies.queryState.setKeywordSpaceTriggeringEnabled(
        result.keywordSpaceTriggeringEnabled,
      )
      this.dependencies.queryState.setActiveSuggestRequestId(result.requestId)
      this.host.logSearchDebug('H3', 'address-bar.session.result', 'wc.omnibox session result changed', {
        query: input,
        count: result.suggestions.length,
        done: result.done,
        types: result.suggestions.slice(0, MAX_OMNIBAR_SUGGESTION_ROWS).map((item) => item.type),
      })
      if (shouldProbeNativeSpaceKeywordMode(input) || this.dependencies.queryState.keywordMode) {
        this.host.logKeywordDebug('address-bar.session-result', 'native session returned keyword candidates', {
          promptId: active.promptId,
          sessionId,
          input,
          done: result.done,
          requestId: result.requestId,
          defaultIndex: result.defaultIndex,
          selection: result.selection,
          keywordSpaceTriggeringEnabled: result.keywordSpaceTriggeringEnabled,
          activeKeywordMode: summarizeKeywordMode(this.dependencies.queryState.keywordMode),
          rows: result.suggestions.map(summarizeNativeSuggestion),
        })
      }
      const localSuggestions = this.buildLocalSuggestions(active, input)
      if (localSuggestions !== null) {
        this.dependencies.queryState.storeSuggestions(localSuggestions)
        await this.updateOverlay(active.promptId, localSuggestions, {
          selection: null,
          defaultIndex: null,
        })
        this.host.recordDuration('addressBar.nativeOmniboxSession.result.localScope', startedAtMs, {
          promptId: active.promptId,
          sessionId,
          suggestionsCount: localSuggestions.length,
        })
        return
      }
      let next = await this.mapResult(active, result, input, true)
      if (!this.dependencies.queryState.isCurrentInput({
        promptId: active.promptId,
        input,
        isPromptCurrent: active.isPromptCurrent,
      })) return
      if (!this.dependencies.queryState.shouldApplyBatch(input, resultSeq)) {
        this.host.recordDuration('addressBar.nativeOmniboxSession.result.skipped', startedAtMs, {
          promptId: active.promptId,
          reason: 'stale-result-sequence',
          resultSeq,
          sessionId,
        })
        return
      }
      next = this.dependencies.queryState.syncKeywordModeFromSuggestions(
        input,
        active.promptId,
        next,
      )
      if (shouldProbeNativeSpaceKeywordMode(input) || this.dependencies.queryState.keywordMode) {
        this.host.logKeywordDebug(
          'address-bar.session-final-suggestions',
          'mapped session suggestions ready for overlay',
          {
            promptId: active.promptId,
            sessionId,
            input,
            keywordMode: summarizeKeywordMode(this.dependencies.queryState.keywordMode),
            rows: next.map(summarizeOverlaySuggestion),
          },
        )
      }
      this.dependencies.queryState.storeSuggestions(next)
      await this.updateOverlay(active.promptId, next, {
        selection: overlaySelectionFromSessionResult(result.selection, next),
        defaultIndex: defaultIndexFromSessionResult(result.defaultIndex),
        defaultMatchChanged: result.defaultMatchChanged !== false,
        resultSeq: resultSeq ?? undefined,
        sessionId,
        done: result.done === true,
      })
      this.host.recordDuration('addressBar.nativeOmniboxSession.result.processed', startedAtMs, {
        done: result.done,
        promptId: active.promptId,
        sessionId,
        suggestionsCount: next.length,
      })
    } catch (error) {
      this.host.recordDuration('addressBar.nativeOmniboxSession.result.failed', startedAtMs, {
        error: error instanceof Error ? error.message : String(error),
        promptId: active.promptId,
        sessionId,
        suggestionsCount: result.suggestions.length,
      })
      this.host.reportError('[address-bar] native omnibox session result failed', error)
    }
  }

  private async deleteSuggestion(
    active: ActiveSession,
    event: OmnibarOverlayInputEvent,
  ): Promise<void> {
    const deletion = await this.dependencies.actions.deleteSuggestion({
      api: active.webContents?.omnibox,
      selectedSuggestion: event.selectedSuggestion,
      currentSuggestions: this.dependencies.queryState.suggestions,
      hasStreamingSession: this.dependencies.chromium.hasSession(active.promptId),
      promptId: active.promptId,
      input: this.dependencies.queryState.input,
      searchDescription: this.dependencies.queryState.searchDescription,
      isPromptCurrent: () => active.isPromptCurrent(active.promptId),
    })
    if (deletion.status !== 'deleted') return
    if (active.suggestedSites) {
      const remaining = new Set(deletion.suggestions.map(row => row.id))
      active.suggestedSites = active.suggestedSites.filter(row => remaining.has(row.id))
    }
    this.dependencies.queryState.storeSuggestions(deletion.suggestions)
    await this.updateOverlay(active.promptId, deletion.suggestions, {
      selection: null,
      defaultIndex: null,
    })
    if (this.updateChromiumInput(active, this.dependencies.queryState.input)) return
    const refreshed = await this.loadSuggestions(active, this.dependencies.queryState.input)
    if (!refreshed || !active.isPromptCurrent(active.promptId)) return
    await this.updateOverlay(active.promptId, refreshed, {
      selection: null,
      defaultIndex: null,
    })
  }

  private updateOverlay(
    promptId: string,
    suggestions: OmnibarOverlaySuggestion[],
    metadata: OmniboxPresentationUpdateMetadata = {},
  ): Promise<boolean> {
    return this.dependencies.presentation.update({
      promptId,
      suggestions,
      keywordMode: this.dependencies.queryState.keywordMode,
      metadata,
    })
  }

  private async requestSubaction(active: ActiveSession, request: OmnibarSubactionRequest): Promise<void> {
    const current = () => this.active === active && active.isPromptCurrent(active.promptId) && active.subaction === request
    const publish = async (rows: OmnibarOverlaySuggestion[]) => {
      if (!current()) return
      active.subactionRows = rows
      await this.updateOverlay(active.promptId, rows, { subaction: request })
    }
    try {
      if (!active.subactions) return
      let refreshed = false
      const rows = await active.subactions.read(request, rows => {
        refreshed = true
        void publish(rows).catch(error => this.host.reportError('[actions] metadata refresh failed', error))
      })
      // A synchronous/warm refresh can beat the initial read's continuation.
      if (!refreshed) await publish(rows)
    } catch (error) {
      if (!current()) return
      const rows: OmnibarOverlaySuggestion[] = [{ id: `${active.promptId}:subaction-error`,
        title: 'Could not load actions', subtitle: error instanceof Error ? error.message : String(error),
        url: '', type: 'radius-subaction-status', actionDisabledReason: 'Unavailable', allowedToBeDefaultMatch: false }]
      active.subactionRows = []
      await this.updateOverlay(active.promptId, rows, { subaction: request }).catch(updateError => {
        this.host.reportError('[actions] subaction update failed', updateError)
      })
    }
  }

  private stopBrowserQueries(owner: OmniboxContentSource | null): void {
    this.dependencies.queryState.cancelScheduledSuggest()
    this.dependencies.queryState.resetBatchGate()
    this.dependencies.chromium.stop()
    const requestId = this.dependencies.queryState.takeActiveSuggestRequestId()
    if (requestId) owner?.omnibox?.stopSuggest?.(requestId)
  }
}
