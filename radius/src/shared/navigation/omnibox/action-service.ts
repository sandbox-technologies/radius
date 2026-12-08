import { buildTypedSearchFallback } from '@shared/navigation/omnibox/suggestions'
import type {
  OmnibarOverlaySelectedSuggestion,
  OmnibarOverlaySuggestion,
} from '@shared/omnibar-overlay/contracts'
import type {
  OmniboxContentSource,
  OmniboxSelectionPayload,
} from './chromium-session-service'
import { isExtensionKeywordSuggestion } from './result-mapper'

type OmniboxApi = NonNullable<OmniboxContentSource['omnibox']>

export type OmniboxDeletionResult =
  | { status: 'ignored' | 'rejected' | 'stale' }
  | { status: 'deleted'; suggestions: OmnibarOverlaySuggestion[] }

export type OmniboxActionResult = {
  consumed: boolean
}

export interface OmniboxActionServiceHost {
  warn: (message: string, detail?: unknown) => void
}

export class OmniboxActionService {
  constructor(private readonly host: OmniboxActionServiceHost) {}

  async deleteSuggestion(options: {
    api: OmniboxApi | null | undefined
    selectedSuggestion: OmnibarOverlaySelectedSuggestion | null | undefined
    currentSuggestions: readonly OmnibarOverlaySuggestion[]
    hasStreamingSession: boolean
    promptId: string
    input: string
    searchDescription: string
    isPromptCurrent: () => boolean
  }): Promise<OmniboxDeletionResult> {
    const selected = options.selectedSuggestion
    if (!selected?.requestId || !selected.id || !options.api?.deleteSuggestion) {
      return { status: 'ignored' }
    }
    const deleted = await options.api.deleteSuggestion({
      requestId: selected.requestId,
      matchId: selected.id,
      index: selected.nativeLineIndex ?? selected.index,
    })
    if (!deleted) return { status: 'rejected' }
    if (!options.isPromptCurrent()) return { status: 'stale' }

    const remaining = options.currentSuggestions.filter((suggestion) =>
      suggestion.id !== selected.id || suggestion.requestId !== selected.requestId)
    const suggestions = remaining.length > 0
      ? remaining
      : options.hasStreamingSession
        ? []
        : buildTypedSearchFallback({
            id: `${options.promptId}:typed-search`,
            query: options.input,
            searchDescription: options.searchDescription,
          })
    return { status: 'deleted', suggestions }
  }

  async recordSelection(
    api: OmniboxApi | null | undefined,
    selection: OmniboxSelectionPayload | null,
  ): Promise<void> {
    if (!selection || !api?.recordSelection) return
    try {
      await api.recordSelection(selection)
    } catch (error) {
      this.host.warn('[omnibox] native selection recording failed', error)
    }
  }

  async executeSelectionAction(options: {
    api: OmniboxApi | null | undefined
    selection: OmniboxSelectionPayload | null
    selectedSuggestion: OmnibarOverlaySuggestion | undefined
    actionIndex: number | undefined
    onCommand: (command: string) => Promise<boolean>
  }): Promise<OmniboxActionResult> {
    const { api, selection, selectedSuggestion, actionIndex } = options
    if (actionIndex !== undefined && selection) {
      if (!api?.executeAction) {
        this.host.warn('[omnibox] native action is unavailable')
        return { consumed: true }
      }
      const result = await api.executeAction({ ...selection, actionIndex })
      if (!result.handled) {
        this.host.warn('[omnibox] native action was not handled', result.error)
        return { consumed: true }
      }
      await this.recordSelection(api, selection)
      if (result.command) await options.onCommand(result.command)
      return { consumed: true }
    }

    if (selectedSuggestion?.hasTakeoverAction && selection && api?.executeAction) {
      const result = await api.executeAction({ ...selection, actionIndex: -1 })
      if (result.handled) {
        await this.recordSelection(api, selection)
        if (result.command) await options.onCommand(result.command)
        return { consumed: true }
      }
      this.host.warn('[omnibox] native action was not handled', result.error)
    }

    if (selection && isExtensionKeywordSuggestion(selectedSuggestion?.type)) {
      await this.recordSelection(api, selection)
      return { consumed: true }
    }
    return { consumed: false }
  }

  async executeCommand(command: string, ports: {
    share?: () => Promise<void> | void
    navigate: (url: string) => Promise<void> | void
  }): Promise<boolean> {
    switch (command) {
      case '':
        return true
      case 'share':
        await ports.share?.()
        return true
      case 'clear-browsing-data':
      case 'clear-browsing-data-incognito':
        await ports.navigate('radius://settings/clearBrowserData')
        return true
      case 'manage-passwords':
        await ports.navigate('radius://password-manager/passwords')
        return true
      default:
        this.host.warn('[omnibox] unsupported native action command', command)
        return false
    }
  }
}
export const omniboxActionService = new OmniboxActionService({
  warn: (message, detail) => console.warn(message, detail),
})
