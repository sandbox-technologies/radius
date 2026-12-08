import type { AgentTabsOwnershipSnapshot } from '@shared/tabs/agent-tabs-ownership-store'
import { agentTabsOwnershipStore, type AgentTabsOwnershipProjection } from './agent-tabs-ownership-store'

export interface AgentTabsPresentationRuntime {
  browser: { tabs: readonly { tabId: number; webContentsId: number }[] }
  switchTab(tabId: number): Promise<void>
}

export interface RendererAgentTabsProjectionSource {
  available(): boolean
  subscribe(listener: (snapshot: AgentTabsOwnershipSnapshot) => void): () => void
}

/** Only a presentation subscription. Unmount never changes native ownership. */
export class RendererAgentTabsBridgeService {
  private owner: object | null = null
  private runtime: AgentTabsPresentationRuntime | null = null
  private unsubscribe: (() => void) | null = null

  constructor(private readonly source: RendererAgentTabsProjectionSource = {
    available: () => typeof window !== 'undefined' && typeof window.browserShell?.agentTabs?.subscribe === 'function',
    subscribe: listener => window.browserShell.agentTabs.subscribe(listener),
  }, private readonly projection: AgentTabsOwnershipProjection = agentTabsOwnershipStore) {}

  bind(owner: object, runtime: AgentTabsPresentationRuntime): void {
    if (!this.source.available()) { this.stop(); return }
    if (this.owner !== owner) {
      this.stop()
      this.owner = owner
      this.unsubscribe = this.source.subscribe(snapshot => {
        if (this.owner === owner) this.projection.accept(snapshot)
      })
    }
    this.runtime = runtime
  }

  async focusTabByWebContentsId(id: number): Promise<boolean> {
    const tab = this.runtime?.browser.tabs.find(tab => tab.webContentsId === id)
    if (!tab || !this.runtime) return false
    await this.runtime.switchTab(tab.tabId)
    return true
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.stop()
    return true
  }

  private stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.owner = null
    this.runtime = null
  }
}

export const rendererAgentTabsBridgeService = new RendererAgentTabsBridgeService()
