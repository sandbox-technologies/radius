import { parseChatPageUrl } from '@shared/chat/chat-url'
import { isNewtabUrl } from '@shared/internal-pages/urls'
import type { BookmarkBarVisibilityPreference } from '@shared/settings/contracts'
import { conversationHasMessageActivity } from '@renderer/features/chat/host/browser-shell-chat-host-selectors'
import type { BrowserShellChatHostState } from '@renderer/features/chat/host/browser-shell-chat-host-state'
import { rendererChatHostStore } from '@renderer/features/chat/host/renderer-chat-host-store'
import { rendererPageZoomIndicatorService } from '@renderer/features/navigation/services/renderer-page-zoom-indicator-service'
import { rendererProfilesStore, type RendererProfilesSnapshot } from '@renderer/features/profiles/state/renderer-profiles-store'
import {
  browserShellTabExtrasStore,
  type BrowserShellTabExtras,
} from '@renderer/features/tabs/state/tab-extras-store'
import {
  settingsPreferencesStore,
  type SettingsPreferencesSnapshot,
} from '@renderer/features/settings/state/settings-preferences-store'
import { derivePageAddressBarDisplayMetadata } from '@renderer/features/tabs/lib/page-address-bar-display-title'
import { deriveChatAddressBarDisplayMetadata } from '@renderer/features/tabs/lib/chat-tab-display-title'
import { deriveTerminalAddressBarDisplayMetadata } from '@renderer/features/tabs/lib/terminal-tab-display-title'
import {
  terminalTabDisplayStore,
  type TerminalTabDisplayState,
} from '@renderer/features/terminal/terminal-tab-display-store'
import type { BrowserTab } from '@renderer/features/tabs/runtime/browser-tab-model'
import type { PageZoomIndicatorState } from '@shared/page-zoom'
import type { PageZoomCommand } from '@shared/page-zoom'

export interface RendererAddressBarPresentation {
  displayPathLabel: string | null
  displayPathLabelTrailingSlash: boolean
  displaySubtitle: string | null
  displayTitle: string | null
  loadProgress: number
  loading: boolean
  url: string
  zoomCommand: PageZoomCommand | null
  zoomOccurredAtMs: number | null
  zoomPercent: number | null
  zoomSequence: number | null
}

export interface RendererNativePaneSurfacePresentation {
  addressBar: RendererAddressBarPresentation
  bookmarksVisible: boolean
  diffDockOpen: boolean
}

export type RendererNativePaneSurfaceTarget = Pick<
  BrowserTab,
  'loadProgress' | 'loading' | 'tabId' | 'title' | 'url'
>

interface RendererNativePaneSurfaceSource {
  subscribe: (listener: () => void) => () => void
}

interface RendererNativePaneSettingsSource extends RendererNativePaneSurfaceSource {
  getSnapshot: () => Pick<SettingsPreferencesSnapshot, 'preferences'>
}

interface RendererNativePaneChatSource extends RendererNativePaneSurfaceSource {
  getSnapshot: () => Pick<
    BrowserShellChatHostState,
    | 'activeConversationIdByBrowserTabId'
    | 'conversationRecoveryByTabId'
    | 'conversationsByScopeId'
    | 'conversationHistoryByScopeId'
    | 'projectsById'
  >
}

interface RendererNativePaneProfilesSource extends RendererNativePaneSurfaceSource {
  getSnapshot: () => Pick<RendererProfilesSnapshot, 'currentProfile'>
}

interface RendererNativePaneTabExtrasSource extends RendererNativePaneSurfaceSource {
  getExtras: (tabId: number) => BrowserShellTabExtras | undefined
}

interface RendererNativePaneZoomSource extends RendererNativePaneSurfaceSource {
  getIndicator: (tabId: number | null) => PageZoomIndicatorState | null
}

interface RendererNativePaneTerminalDisplaySource extends RendererNativePaneSurfaceSource {
  getSnapshot: () => ReadonlyMap<number, TerminalTabDisplayState>
}

function bookmarkBarVisibilityPreference(value: unknown): BookmarkBarVisibilityPreference {
  return value === 'always' || value === 'newtab' || value === 'never'
    ? value
    : 'newtab'
}

/**
 * Framework-independent projection of semantic pane chrome for AppKit. Native
 * browser panes never depend on a renderer-owned layout surface: intentionally
 * web-authored product pages, including project Diff, live in Chromium tabs.
 * The bookmarks bar is AppKit-owned in native-shell mode.
 */
export class RendererNativePaneSurfaceService {
  private revision = 0
  private readonly listeners = new Set<() => void>()
  private sourceUnsubscribers: Array<() => void> = []

  constructor(
    private readonly settings: RendererNativePaneSettingsSource,
    private readonly chat: RendererNativePaneChatSource,
    private readonly tabExtras: RendererNativePaneTabExtrasSource,
    private readonly pageZoom: RendererNativePaneZoomSource,
    private readonly terminalDisplay: RendererNativePaneTerminalDisplaySource,
    private readonly profiles?: RendererNativePaneProfilesSource,
  ) {}

  readonly getSnapshot = (): number => this.revision

  readonly subscribe = (listener: () => void): (() => void) => {
    const shouldStart = this.listeners.size === 0
    this.listeners.add(listener)
    if (shouldStart) this.startSources()
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) this.stopSources()
    }
  }

  readonly getPresentation = (
    target: RendererNativePaneSurfaceTarget | null,
  ): RendererNativePaneSurfacePresentation => {
    if (!target) {
      return {
        addressBar: {
          displayPathLabel: null,
          displayPathLabelTrailingSlash: false,
          displaySubtitle: null,
          displayTitle: null,
          loadProgress: 1,
          loading: false,
          url: '',
          zoomCommand: null,
          zoomOccurredAtMs: null,
          zoomPercent: null,
          zoomSequence: null,
        },
        bookmarksVisible: false,
        diffDockOpen: false,
      }
    }

    const { tabId } = target
    const url = target.url?.trim() || ''
    const chatState = this.chat.getSnapshot()
    const extras = this.tabExtras.getExtras(tabId)
    const profileId = extras?.profileId ?? this.profiles?.getSnapshot().currentProfile?.id ?? null
    const internalAddressBar = deriveTerminalAddressBarDisplayMetadata(
      url, this.terminalDisplay.getSnapshot().get(tabId),
    ) ?? deriveChatAddressBarDisplayMetadata(
      url,
      {
        browserTabId: tabId,
        conversationRecoveryByTabId: chatState.conversationRecoveryByTabId,
        conversationsByScopeId: chatState.conversationsByScopeId,
        conversationHistoryByScopeId: chatState.conversationHistoryByScopeId,
        profileId,
        projectsById: chatState.projectsById,
        tabExtrasById: extras ? { [tabId]: extras } : {},
      },
      tabId,
    )
    const pageAddressBar = internalAddressBar
      ? null
      : derivePageAddressBarDisplayMetadata(url, target.title)
    const routedConversationId = parseChatPageUrl(url)
    const surfaceConversationId = routedConversationId ??
      chatState.activeConversationIdByBrowserTabId[tabId] ??
      null
    const hasMessageActivity = conversationHasMessageActivity(
      chatState,
      surfaceConversationId,
    )
    const bookmarkPreference = bookmarkBarVisibilityPreference(
      this.settings.getSnapshot().preferences.bookmarkBarVisibility,
    )
    const bookmarksVisible = bookmarkPreference === 'always' || (
      bookmarkPreference === 'newtab' &&
      isNewtabUrl(url) &&
      !hasMessageActivity
    )

    const zoomIndicator = this.pageZoom.getIndicator(tabId)

    return {
      addressBar: {
        displayPathLabel: pageAddressBar?.displayPathLabel ?? null,
        displayPathLabelTrailingSlash:
          pageAddressBar?.displayPathLabelTrailingSlash === true,
        displaySubtitle: internalAddressBar?.displaySubtitle ?? null,
        displayTitle: internalAddressBar?.displayTitle ?? null,
        loadProgress: Number.isFinite(target.loadProgress)
          ? target.loadProgress
          : target.loading
            ? 0.06
            : 1,
        loading: target.loading,
        url,
        zoomCommand: zoomIndicator?.command ?? null,
        zoomOccurredAtMs: zoomIndicator?.occurredAtMs ?? null,
        zoomPercent: zoomIndicator?.zoomPercent ?? null,
        zoomSequence: zoomIndicator?.sequence ?? null,
      },
      bookmarksVisible,
      diffDockOpen: false,
    }
  }

  private readonly handleSourceChange = (): void => {
    this.revision += 1
    for (const listener of this.listeners) listener()
  }

  private startSources(): void {
    if (this.sourceUnsubscribers.length > 0) return
    this.sourceUnsubscribers = [
      this.settings.subscribe(this.handleSourceChange),
      this.chat.subscribe(this.handleSourceChange),
      this.tabExtras.subscribe(this.handleSourceChange),
      this.pageZoom.subscribe(this.handleSourceChange),
      this.terminalDisplay.subscribe(this.handleSourceChange),
      ...(this.profiles ? [this.profiles.subscribe(this.handleSourceChange)] : []),
    ]
  }

  private stopSources(): void {
    for (const unsubscribe of this.sourceUnsubscribers.splice(0)) unsubscribe()
  }
}

export const rendererNativePaneSurfaceService = new RendererNativePaneSurfaceService(
  settingsPreferencesStore,
  rendererChatHostStore,
  browserShellTabExtrasStore,
  rendererPageZoomIndicatorService,
  terminalTabDisplayStore,
  rendererProfilesStore,
)
