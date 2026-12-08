import type { OmnibarSuggestionSessionState } from '@shared/omnibar-overlay/contracts'

export type OmniboxKeywordModeEntryMethod =
  | 'tab'
  | 'space-at-end'
  | 'space-in-middle'
  | 'question-mark'
  | 'selected-suggestion'

export type OmniboxSuggestParams = {
  input: string
  cursorPosition?: number
  focusType?: 'typed' | 'zero-suggest'
  currentUrl?: string
  preventInlineAutocomplete?: boolean
  preferKeyword?: boolean
  allowExactKeywordMatch?: boolean
  keywordModeEntryMethod?: OmniboxKeywordModeEntryMethod
  waitForDone?: boolean
  maxResults?: number
}

export type OmniboxSessionSelection = {
  line: number
  actionIndex?: number
  state?: 'normal' | 'keyword' | 'action' | string
  matchId?: string
}

export type OmniboxSuggestionResult = {
  requestId: string
  input?: string
  done?: boolean
  defaultIndex?: number | null
  defaultMatchChanged?: boolean
  resultSeq?: number
  selection?: OmniboxSessionSelection | null
  keywordSpaceTriggeringEnabled?: boolean
  suggestions: Array<{
    matchId: string
    nativeLineIndex?: number
    type: string
    provider?: string
    contents: string
    contentsPrefix?: string
    description: string
    destinationUrl: string
    fillIntoEdit: string
    inlineAutocompletion?: string
    allowedToBeDefaultMatch?: boolean
    providerDone?: boolean
    fromPrevious?: boolean
    session?: OmnibarSuggestionSessionState
    faviconUrl?: string
    imageUrl?: string
    imageDominantColor?: string
    iconUrl?: string
    entityId?: string
    websiteUri?: string
    answerType?: number
    answerHeadline?: string
    answerSubhead?: string
    suggestionGroupId?: number
    subtypes?: number[]
    actionHints?: string[]
    hasTakeoverAction?: boolean
    takeoverActionHint?: string
    hasTabMatch?: boolean
    pedalId?: number
    keyword?: string
    keywordMode?: boolean
    keywordHint?: boolean
    keywordPlaceholder?: string
    deletable?: boolean
  }>
}

export type OmniboxResultChangedEvent = {
  sessionId: string
  result: OmniboxSuggestionResult
}

export type OmniboxSelectionChangedEvent = {
  sessionId: string
  selection: OmniboxSessionSelection
}

export type OmniboxSelectionPayload = {
  requestId: string
  matchId: string
  index: number
  disposition: 'current-tab' | 'new-foreground-tab' | 'switch-to-tab'
}

export type OmniboxContentSource = {
  readonly id: number
  readonly isDestroyed?: boolean
  /** Renderer adapters may need event binding; main adapters subscribe directly. */
  ensureEventClientBinding?(): void
  omnibox?: {
    startZeroSuggestPrefetch?: (params?: { currentUrl?: string }) => void
    getFaviconForPageUrl?: (
      pageUrl: string,
      size?: number,
    ) => Promise<{ faviconUrl?: string | null; pngData?: Uint8Array | null } | null>
    startSession?: (params?: {
      currentUrl?: string
      maxResults?: number
    }) => Promise<{ sessionId: string }>
    updateSessionInput?: (
      sessionId: string,
      input: string,
      options?: Omit<OmniboxSuggestParams, 'input'>,
    ) => Promise<void> | void
    stopSession?: (sessionId: string, clearResult?: boolean) => Promise<void> | void
    closeSession?: (sessionId: string) => Promise<void> | void
    onResultChanged?: (callback: (event: OmniboxResultChangedEvent) => void) => () => void
    onSelectionChanged?: (callback: (event: OmniboxSelectionChangedEvent) => void) => () => void
    setSelection?: (
      sessionId: string,
      selection: OmniboxSessionSelection,
    ) => Promise<void> | void
    activateKeyword?: (
      sessionId: string,
      selection: OmniboxSessionSelection,
    ) => Promise<boolean> | boolean
    suggest: (params: OmniboxSuggestParams) => Promise<OmniboxSuggestionResult>
    stopSuggest?: (requestId: string) => void
    recordSelection?: (selection: OmniboxSelectionPayload) => Promise<void>
    openSelection?: (selection: OmniboxSelectionPayload) => Promise<{
      handled: boolean
      openedUrl: string
      alternateNavUrl: string
      disposition: string
      destinationUrlEnteredWithoutScheme: boolean
      destinationUrlEnteredWithHttpScheme: boolean
      command: string
      error: string
    }>
    executeAction?: (selection: {
      requestId: string
      matchId: string
      index: number
      actionIndex?: number
      disposition: OmniboxSelectionPayload['disposition']
    }) => Promise<{
      handled: boolean
      actionId: number
      pedalId: number
      actionHint: string
      openedUrl: string
      command: string
      error: string
    }>
    deleteSuggestion?: (deletion: {
      requestId: string
      matchId: string
      index: number
    }) => Promise<boolean>
  }
}

type ActiveSession = {
  api: NonNullable<OmniboxContentSource['omnibox']>
  promptId: string
  sessionId: string
  unsubscribe: () => void
  webContentsId: number | null
}

export interface OmniboxChromiumSessionHost {
  now: () => number
  recordDuration: (name: string, startedAtMs: number, data?: Record<string, unknown>) => void
  recordEvent: (name: string, data?: Record<string, unknown>) => void
  reportError: (message: string, detail: unknown) => void
}

export interface OmniboxChromiumSessionStartOptions {
  promptId: string
  target: OmniboxContentSource | null
  currentUrl: string
  maxResults: number
  initialInput: string
  isPromptCurrent: (promptId: string) => boolean
  onResult: (event: OmniboxResultChangedEvent, sessionId: string) => void | Promise<void>
  onStarted?: () => void
  onFallback: (error: unknown) => void
}

export class OmniboxChromiumSessionService {
  private active: ActiveSession | null = null
  private generation = 0
  private startingPromptId: string | null = null

  constructor(private readonly host: OmniboxChromiumSessionHost) {}

  isAvailable(target: OmniboxContentSource | null | undefined): boolean {
    const api = target?.omnibox
    return Boolean(api?.startSession && api.updateSessionInput && api.onResultChanged)
  }

  hasSession(promptId?: string): boolean {
    return Boolean(this.active && (promptId === undefined || this.active.promptId === promptId))
  }

  start(options: OmniboxChromiumSessionStartOptions): boolean {
    const startedAtMs = this.host.now()
    const api = options.target?.omnibox
    if (!api?.startSession || !api.updateSessionInput || !api.onResultChanged) {
      this.host.recordDuration('addressBar.nativeOmniboxSession.start.skipped', startedAtMs, {
        promptId: options.promptId,
        reason: 'missing-api',
        webContentsId: options.target?.id ?? null,
      })
      return false
    }
    if (this.active?.promptId === options.promptId || this.startingPromptId === options.promptId) {
      this.host.recordDuration('addressBar.nativeOmniboxSession.start.skipped', startedAtMs, {
        hasSessionId: Boolean(this.active),
        promptId: options.promptId,
        reason: 'already-started',
        webContentsId: options.target?.id ?? null,
      })
      return true
    }
    if (this.active || this.startingPromptId) this.stop()

    const generation = ++this.generation
    this.startingPromptId = options.promptId
    this.host.recordEvent('addressBar.nativeOmniboxSession.start.queued', {
      inputLength: options.initialInput.length,
      promptId: options.promptId,
      webContentsId: options.target?.id ?? null,
    })
    try {
      options.target?.ensureEventClientBinding?.()
    } catch {
      // A tab can be tearing down while the fallback one-shot API remains usable.
    }

    void this.startAsync(generation, api, options, startedAtMs)
    return true
  }

  updateInput(input: string, options: Omit<OmniboxSuggestParams, 'input'>): boolean {
    const startedAtMs = this.host.now()
    const active = this.active
    if (!active?.api.updateSessionInput) {
      this.host.recordDuration('addressBar.nativeOmniboxSession.updateInput.skipped', startedAtMs, {
        hasSessionId: Boolean(active),
        inputLength: input.length,
        webContentsId: active?.webContentsId ?? null,
      })
      return false
    }
    try {
      void Promise.resolve(active.api.updateSessionInput(active.sessionId, input, options)).then(
        () => this.host.recordDuration('addressBar.nativeOmniboxSession.updateInput.result', startedAtMs, {
          inputLength: input.length,
          sessionId: active.sessionId,
          webContentsId: active.webContentsId,
        }),
        (error) => {
          this.host.recordDuration('addressBar.nativeOmniboxSession.updateInput.failed', startedAtMs, {
            error: error instanceof Error ? error.message : String(error),
            inputLength: input.length,
            sessionId: active.sessionId,
            webContentsId: active.webContentsId,
          })
          this.host.reportError('[omnibox] Chromium session input failed', error)
        },
      )
    } catch (error) {
      this.host.reportError('[omnibox] Chromium session input failed', error)
      return false
    }
    this.host.recordDuration('addressBar.nativeOmniboxSession.updateInput.dispatched', startedAtMs, {
      inputLength: input.length,
      sessionId: active.sessionId,
      webContentsId: active.webContentsId,
    })
    return true
  }

  setSelection(selection: OmniboxSessionSelection): boolean {
    const active = this.active
    if (!active?.api.setSelection) return false
    return this.dispatch('selection sync', () => active.api.setSelection?.(active.sessionId, selection))
  }

  activateKeyword(selection: OmniboxSessionSelection): boolean {
    const active = this.active
    if (!active?.api.activateKeyword) return false
    return this.dispatch('keyword activation', () => active.api.activateKeyword?.(active.sessionId, selection))
  }

  stop(): void {
    this.generation += 1
    this.startingPromptId = null
    const active = this.active
    this.active = null
    if (!active) return
    active.unsubscribe()
    try {
      void Promise.resolve(active.api.stopSession?.(active.sessionId, true)).catch((error) => {
        this.host.reportError('[omnibox] Chromium session stop failed', error)
      })
      void Promise.resolve(active.api.closeSession?.(active.sessionId)).catch((error) => {
        this.host.reportError('[omnibox] Chromium session close failed', error)
      })
    } catch (error) {
      this.host.reportError('[omnibox] Chromium session cleanup failed', error)
    }
  }

  private async startAsync(
    generation: number,
    api: NonNullable<OmniboxContentSource['omnibox']>,
    options: OmniboxChromiumSessionStartOptions,
    queuedAtMs: number,
  ): Promise<void> {
    let sessionId = ''
    try {
      const nativeStartedAtMs = this.host.now()
      const session = await api.startSession?.({
        currentUrl: options.currentUrl,
        maxResults: options.maxResults,
      })
      sessionId = session?.sessionId ?? ''
      this.host.recordDuration('addressBar.nativeOmniboxSession.start.nativeResult', nativeStartedAtMs, {
        hasSessionId: Boolean(sessionId),
        promptId: options.promptId,
        webContentsId: options.target?.id ?? null,
      })
      if (!sessionId) return
      if (
        generation !== this.generation ||
        this.startingPromptId !== options.promptId ||
        !options.isPromptCurrent(options.promptId)
      ) {
        await Promise.resolve(api.closeSession?.(sessionId))
        return
      }
      const unsubscribe = api.onResultChanged?.((event) => {
        if (event.sessionId !== sessionId || this.active?.sessionId !== sessionId) return
        void Promise.resolve(options.onResult(event, sessionId)).catch((error) => {
          this.host.reportError('[omnibox] Chromium session result failed', error)
        })
      })
      if (!unsubscribe) throw new Error('Chromium omnibox result subscription unavailable')
      this.active = {
        api,
        promptId: options.promptId,
        sessionId,
        unsubscribe,
        webContentsId: options.target?.id ?? null,
      }
      options.onStarted?.()
      this.host.recordDuration('addressBar.nativeOmniboxSession.start.total', queuedAtMs, {
        promptId: options.promptId,
        sessionId,
        webContentsId: options.target?.id ?? null,
      })
    } catch (error) {
      if (sessionId) await Promise.resolve(api.closeSession?.(sessionId)).catch(() => undefined)
      if (this.active?.sessionId === sessionId) {
        this.active.unsubscribe()
        this.active = null
      }
      this.host.reportError('[omnibox] Chromium session start failed', error)
      if (options.isPromptCurrent(options.promptId)) options.onFallback(error)
    } finally {
      if (generation === this.generation && this.startingPromptId === options.promptId) {
        this.startingPromptId = null
      }
    }
  }

  private dispatch(label: string, operation: () => Promise<unknown> | unknown): boolean {
    try {
      void Promise.resolve(operation()).catch((error) => {
        this.host.reportError(`[omnibox] Chromium session ${label} failed`, error)
      })
      return true
    } catch (error) {
      this.host.reportError(`[omnibox] Chromium session ${label} failed`, error)
      return false
    }
  }
}
