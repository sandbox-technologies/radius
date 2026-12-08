import type { BrowserTab } from './browser-tab-model'
import { normalizeTabTitleOverride } from '../lib/tab-title-override-metadata'

export interface RendererTabProductRuntimeBinding {
  getTab: (tabId: number) => BrowserTab | null
  setNativeTitleOverride: (
    tabId: number,
    title: string | null | undefined,
  ) => boolean | Promise<boolean>
}

export interface RendererTabProductChatBinding {
  prepareProjectTab: (tabId: number) => void
  renameChatTab: (tab: BrowserTab, title: string | null) => boolean
}

/**
 * Renderer-window semantic boundary for tab behavior that joins Electron tab
 * state with Radius chat/product state.
 *
 * Electron remains authoritative for the native tab metadata commit. The chat
 * host may claim a chat-tab rename and update the conversation label first;
 * ordinary tabs go directly to the Electron-backed title override.
 */
export class RendererTabProductService {
  private runtimeOwner: object | null = null
  private runtime: RendererTabProductRuntimeBinding | null = null
  private chatOwner: object | null = null
  private chat: RendererTabProductChatBinding | null = null

  bindRuntime(owner: object, binding: RendererTabProductRuntimeBinding): () => void {
    this.runtimeOwner = owner
    this.runtime = binding
    return () => this.releaseRuntime(owner)
  }

  bindChat(owner: object, binding: RendererTabProductChatBinding): () => void {
    this.chatOwner = owner
    this.chat = binding
    return () => this.releaseChat(owner)
  }

  releaseRuntime(owner: object): boolean {
    if (this.runtimeOwner !== owner) return false
    this.runtimeOwner = null
    this.runtime = null
    return true
  }

  releaseChat(owner: object): boolean {
    if (this.chatOwner !== owner) return false
    this.chatOwner = null
    this.chat = null
    return true
  }

  readonly prepareProjectTab = (tabId: number): void => {
    this.chat?.prepareProjectTab(tabId)
  }

  readonly setTabTitleOverride = (
    tabId: number,
    title: string | null | undefined,
  ): boolean | Promise<boolean> => {
    const runtime = this.runtime
    if (!runtime) return false
    const normalizedTitle = normalizeTabTitleOverride(title)
    const tab = runtime.getTab(tabId)
    if (tab && this.chat?.renameChatTab(tab, normalizedTitle)) {
      return runtime.setNativeTitleOverride(tabId, null)
    }
    return runtime.setNativeTitleOverride(tabId, normalizedTitle)
  }
}

export const rendererTabProductService = new RendererTabProductService()
