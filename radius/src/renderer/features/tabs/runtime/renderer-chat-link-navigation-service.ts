import type { ChatLinkNavigationTarget } from '@shared/chat/link-navigation'
import type { NativeBrowserShellTabsSource } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import {
  createChatLinkNavigationState,
  disposeChatLinkNavigationState,
  openChatLinkInTabs,
  type ChatLinkNavigationState,
} from '@renderer/features/tabs/lib/chat-link-navigation'

type ChatLinkNavigationSource = Pick<NativeBrowserShellTabsSource, 'getSnapshot'> &
  Partial<Pick<NativeBrowserShellTabsSource, 'subscribe'>>

export interface RendererChatLinkNavigationBinding {
  source: ChatLinkNavigationSource
  onCompanionNavigationError?: (error: unknown) => void
}

/**
 * Window-lifetime owner of chat-link companion routing.
 *
 * The service keeps only transient ownership/serialization state. Every open
 * re-reads Electron's current tab and split snapshot before deciding
 * which authoritative tab transaction to run.
 */
export class RendererChatLinkNavigationService {
  private owner: object | null = null
  private binding: RendererChatLinkNavigationBinding | null = null
  private state: ChatLinkNavigationState = createChatLinkNavigationState()

  bind(owner: object, binding: RendererChatLinkNavigationBinding): void {
    if (this.owner !== owner || this.binding?.source !== binding.source) {
      disposeChatLinkNavigationState(this.state)
      this.state = createChatLinkNavigationState()
    }
    this.owner = owner
    this.binding = binding
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.owner = null
    this.binding = null
    disposeChatLinkNavigationState(this.state)
    this.state = createChatLinkNavigationState()
    return true
  }

  readonly openChatLink = (
    request: {
      sourceTabId: number
      target: ChatLinkNavigationTarget
    },
  ): Promise<number | null> => {
    const binding = this.binding
    if (!binding) return Promise.resolve(null)

    return openChatLinkInTabs(request, {
      subscribeTabs: binding.source.subscribe,
      get tabs() {
        return binding.source.getSnapshot().tabs
      },
      get splitSlots() {
        return binding.source.getSnapshot().splitLayout.slots
      },
      getWebContentsById: (tabId) => (
        binding.source.getSnapshot().getWebContentsById(tabId)
      ),
      switchTab: (tabId, options) => (
        binding.source.getSnapshot().setActiveTab(tabId, options)
      ),
      splitTabWithTab: (tabId, direction, options) => (
        binding.source.getSnapshot().splitTabWithTab(tabId, direction, options)
      ),
      splitTabWithUrl: (url, direction, options) => (
        binding.source.getSnapshot().splitTabWithUrl(url, direction, options)
      ),
      onCompanionNavigationError: binding.onCompanionNavigationError,
    }, this.state)
  }
}

export const rendererChatLinkNavigationService =
  new RendererChatLinkNavigationService()
