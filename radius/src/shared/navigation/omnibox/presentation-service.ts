import { buildTypedSearchFallback } from '@shared/navigation/omnibox/suggestions'
import { isBlankUrl } from '@shared/navigation/omnibox/url'
import { isChatPageUrl } from '@shared/chat/chat-url'
import { isNewtabUrl } from '@shared/internal-pages/urls'
import type {
  OmnibarOverlayScope,
  OmnibarOverlaySelection,
  OmnibarOverlaySuggestion,
  OmnibarOverlayUpdateRequest,
} from '@shared/omnibar-overlay/contracts'
import type { OmniboxKeywordModeState } from './local-scope-service'

const KEYWORD_SCOPE_PLACEHOLDER = 'Enter a word or two'

export interface OmniboxLaunchPlanOptions {
  defaultActions?: readonly OmnibarOverlaySuggestion[]
  addressBarDisplayValue: string
  displaySubtitle?: string
  displayTitle?: string
  promptId: string
  searchDescription: string
  selectInitialText?: boolean
  streamingAvailable: boolean
  url: string
}

export interface OmniboxLaunchPlan {
  canUseStreamingSession: boolean
  initialValue: string
  isShowingFriendlyUrlValue: boolean
  opensAsEmptyChatInput: boolean
  opensAsEmptyInput: boolean
  placeholder: string
  selectInitialText: boolean
  suggestions: OmnibarOverlaySuggestion[]
}

export interface OmniboxPresentationUpdateMetadata {
  subaction?: OmnibarOverlayUpdateRequest['subaction']
  selection?: OmnibarOverlaySelection | null
  defaultIndex?: number | null
  defaultMatchChanged?: boolean
  resultSeq?: number
  sessionId?: string
  done?: boolean
}

export interface OmniboxPresentationHost {
  now: () => number
  recordDuration: (name: string, startedAtMs: number, data?: Record<string, unknown>) => void
  recordEvent: (name: string, data?: Record<string, unknown>) => void
  updateOverlay: (request: OmnibarOverlayUpdateRequest) => Promise<boolean>
}

export function omniboxOverlayScopeForKeywordMode(
  keywordMode: OmniboxKeywordModeState | null,
): OmnibarOverlayScope | null {
  if (!keywordMode) return null
  return {
    keyword: keywordMode.prefix.trim(),
    label: keywordMode.label,
    placeholder: KEYWORD_SCOPE_PLACEHOLDER,
  }
}

export function buildOmniboxLaunchPlan(
  options: OmniboxLaunchPlanOptions,
): OmniboxLaunchPlan {
  // Only document URLs seed the selector. App routes (including extension-
  // hosted Radius surfaces), blank tabs and browser settings keep the palette.
  let hasDocumentUrl = false
  try {
    hasDocumentUrl = ['http:', 'https:', 'file:', 'blob:'].includes(new URL(options.url).protocol)
  } catch {
    // A missing or provisional URL is an empty action picker.
  }
  if (options.defaultActions && !hasDocumentUrl) {
    return {
      canUseStreamingSession: options.streamingAvailable,
      initialValue: '', isShowingFriendlyUrlValue: false,
      opensAsEmptyChatInput: isChatPageUrl(options.url), opensAsEmptyInput: true,
      placeholder: 'Search or Enter URL…', selectInitialText: false,
      suggestions: [...options.defaultActions],
    }
  }
  const opensAsEmptyChatInput = isChatPageUrl(options.url)
  const opensAsEmptyInput =
    isBlankUrl(options.url) || isNewtabUrl(options.url) || opensAsEmptyChatInput
  const rawInitialValue = opensAsEmptyInput ? '' : options.url
  // Sidebar labels are presentation, not editable addresses. Preserve every
  // path/query/fragment character and select the actual document URL instead.
  const friendlyInitialValue = opensAsEmptyChatInput || hasDocumentUrl
    ? '' : options.addressBarDisplayValue
  const initialValue = friendlyInitialValue || rawInitialValue
  const isShowingFriendlyUrlValue = Boolean(
    friendlyInitialValue && friendlyInitialValue !== rawInitialValue,
  )
  const canUseStreamingSession =
    !isShowingFriendlyUrlValue && options.streamingAvailable
  const currentPageSuggestions: OmnibarOverlaySuggestion[] = isShowingFriendlyUrlValue
    ? [{
        id: `${options.promptId}:current-chat`,
        title: options.displayTitle?.trim() || options.addressBarDisplayValue,
        subtitle: options.displaySubtitle?.trim() || 'Chat',
        url: options.url,
        fillIntoEdit: options.addressBarDisplayValue,
        type: 'current-page',
      }]
    : []
  const suggestions = currentPageSuggestions.length > 0
    ? currentPageSuggestions
    : canUseStreamingSession
      ? []
      : buildTypedSearchFallback({
          id: `${options.promptId}:typed-search`,
          query: initialValue,
          searchDescription: options.searchDescription,
        })

  return {
    canUseStreamingSession,
    initialValue,
    isShowingFriendlyUrlValue,
    opensAsEmptyChatInput,
    opensAsEmptyInput,
    placeholder: opensAsEmptyInput ? '' : 'Search or enter URL',
    selectInitialText: options.selectInitialText !== false,
    suggestions,
  }
}

function overlayPayloadSignature(
  suggestions: readonly OmnibarOverlaySuggestion[],
  scope: OmnibarOverlayScope | null,
  selection: OmnibarOverlaySelection | null,
  defaultIndex: number | null,
  defaultMatchChanged: boolean,
): string {
  return JSON.stringify({
    scope: scope
      ? {
          keyword: scope.keyword,
          label: scope.label,
          placeholder: scope.placeholder,
        }
      : null,
    suggestions: suggestions.map((suggestion) => ({
      id: suggestion.id,
      title: suggestion.title,
      subtitle: suggestion.subtitle,
      url: suggestion.url,
      tabId: suggestion.tabId,
      contentsPrefix: suggestion.contentsPrefix,
      type: suggestion.type,
      paletteAction: suggestion.paletteAction,
      requestId: suggestion.requestId,
      nativeLineIndex: suggestion.nativeLineIndex,
      inlineAutocompletion: suggestion.inlineAutocompletion,
      affordance: suggestion.affordance,
      hasFavicon: Boolean(suggestion.faviconDataUri),
    })),
    selection: selection
      ? {
          line: selection.line,
          actionIndex: selection.actionIndex,
          state: selection.state,
          matchId: selection.matchId,
        }
      : null,
    defaultIndex,
    defaultMatchChanged,
  })
}

/**
 * Owns the mutable presentation cursor for the one native omnibox prompt in a
 * window session. Adapters supply semantic inputs, but prompt identity,
 * update de-duplication, and stale completion fencing are shared by the
 * main-process AppKit owner and the renderer compatibility adapter.
 */
export class OmniboxPresentationService {
  private promptId: string | null = null
  private selection: OmnibarOverlaySelection | null = null
  private defaultIndex: number | null = null
  private lastPayloadSignature = ''

  constructor(private readonly host: OmniboxPresentationHost) {}

  beginPrompt(
    promptId: string,
    suggestions: readonly OmnibarOverlaySuggestion[],
    keywordMode: OmniboxKeywordModeState | null,
  ): void {
    this.promptId = promptId
    this.selection = null
    this.defaultIndex = null
    this.lastPayloadSignature = overlayPayloadSignature(
      suggestions,
      omniboxOverlayScopeForKeywordMode(keywordMode),
      null,
      null,
      true,
    )
  }

  resetPrompt(promptId: string): boolean {
    if (this.promptId !== promptId) return false
    this.selection = null
    this.defaultIndex = null
    this.lastPayloadSignature = ''
    return true
  }

  finishPrompt(promptId: string): boolean {
    if (this.promptId !== promptId) return false
    this.promptId = null
    this.selection = null
    this.defaultIndex = null
    this.lastPayloadSignature = ''
    return true
  }

  async update(options: {
    promptId: string
    suggestions: OmnibarOverlaySuggestion[]
    keywordMode: OmniboxKeywordModeState | null
    metadata?: OmniboxPresentationUpdateMetadata
  }): Promise<boolean> {
    const { promptId, suggestions, keywordMode } = options
    const metadata = options.metadata ?? {}
    if (this.promptId !== promptId) {
      this.host.recordEvent('addressBar.nativeOmnibar.updateOverlay.skipped', {
        promptId,
        reason: 'stale-prompt',
        suggestionsCount: suggestions.length,
      })
      return false
    }
    if ('selection' in metadata) this.selection = metadata.selection ?? null
    if ('defaultIndex' in metadata) this.defaultIndex = metadata.defaultIndex ?? null

    const scope = omniboxOverlayScopeForKeywordMode(keywordMode)
    const defaultMatchChanged = metadata.defaultMatchChanged !== false
    const signature = (metadata.subaction ? JSON.stringify(metadata.subaction) : '') + overlayPayloadSignature(
      suggestions,
      scope,
      this.selection,
      this.defaultIndex,
      defaultMatchChanged,
    )
    if (this.lastPayloadSignature === signature) {
      this.host.recordEvent('addressBar.nativeOmnibar.updateOverlay.skipped', {
        promptId,
        reason: 'same-signature',
        suggestionsCount: suggestions.length,
      })
      return true
    }

    const updateStartedAtMs = this.host.now()
    this.host.recordEvent('addressBar.nativeOmnibar.updateOverlay.start', {
      promptId,
      suggestionsCount: suggestions.length,
    })
    try {
      const updated = await this.host.updateOverlay({
        promptId,
        suggestions,
        scope,
        selection: this.selection,
        defaultIndex: this.defaultIndex,
        defaultMatchChanged,
        resultSeq: metadata.resultSeq,
        sessionId: metadata.sessionId,
        done: metadata.done,
        ...(metadata.subaction ? { subaction: metadata.subaction } : {}),
      })
      this.host.recordDuration('addressBar.nativeOmnibar.updateOverlay.result', updateStartedAtMs, {
        promptId,
        suggestionsCount: suggestions.length,
        updated,
      })
      if (updated && this.promptId === promptId) this.lastPayloadSignature = signature
      return updated
    } catch (error) {
      this.host.recordDuration('addressBar.nativeOmnibar.updateOverlay.failed', updateStartedAtMs, {
        error: error instanceof Error ? error.message : String(error),
        promptId,
        suggestionsCount: suggestions.length,
      })
      throw error
    }
  }
}
