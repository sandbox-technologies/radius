import type { WebContents } from 'electron'

import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'
import type {
  AgentTabsClaimCommand,
  AgentTabsOpenCommand,
  AgentTabsReleaseCommand,
  AgentTabsResponse,
} from '@shared/tabs/agent-tabs'

import { BROWSER_RUN_TAB_CAPABILITIES } from '../capabilities.ts'

export type AgentTabsBridge = {
  open: (input: Omit<AgentTabsOpenCommand, 'kind'>) => Promise<AgentTabsResponse>
  claim: (input: Omit<AgentTabsClaimCommand, 'kind'>) => Promise<AgentTabsResponse>
  release: (input: Omit<AgentTabsReleaseCommand, 'kind'>) => Promise<AgentTabsResponse>
  list: () => Promise<AgentTabsResponse>
}

export type BrowserMetaFacadeOptions = {
  wc: WebContents
  context: RadiusAgentHostBrowserHarnessContext | undefined
  currentTab: Record<string, unknown>
  agentTabs?: AgentTabsBridge
}

/**
 * Builds the `browser` and `agent` meta objects exposed to user code. These
 * are intentionally small — the heavy lifting lives in `tab.radiuswright`,
 * `tab.playwright`, and `tab.cua`. `browser.tabs.*` proxies to the renderer
 * Agent Tabs bridge when one is available; otherwise it falls back to the
 * context snapshot so reads still work outside an active turn.
 */
export function createBrowserMetaFacade(options: BrowserMetaFacadeOptions): {
  browser: Record<string, unknown>
  agent: Record<string, unknown>
} {
  const { wc, context, currentTab, agentTabs } = options
  const tabCapabilities = BROWSER_RUN_TAB_CAPABILITIES
  const visibleTabIds = new Set((context?.visibleBrowserTabs ?? []).map((tab) => String(tab.tabId)))
  const isCurrentTab = (tab: { tabId?: unknown }) => (
    context?.currentBrowserTab?.tabId !== undefined && String(tab.tabId) === String(context.currentBrowserTab.tabId)
  )
  const isVisibleTab = (tab: { tabId?: unknown }) => visibleTabIds.has(String(tab.tabId))
  const browser: Record<string, unknown> = {
    id: 'radius',
    name: 'Radius Browser',
    capabilities: tabCapabilities,
    currentTab,
    tabs: {
      list: async () => {
        const live = await agentTabs?.list()
        if (live?.ok) {
          return Array.isArray(live.tabs)
            ? {
                ...live,
                visibleBrowserTabs: context?.visibleBrowserTabs ?? [],
                browserViewContext: context?.browserViewContext ?? null,
                tabs: live.tabs.map((tab: Record<string, unknown>) => ({
                  ...tab,
                  visible: isVisibleTab(tab) || visibleTabIds.has(String(tab.browserTabId)),
                })),
              }
            : live
        }
        return {
          ok: true,
          currentBrowserTab: context?.currentBrowserTab ?? null,
          visibleBrowserTabs: context?.visibleBrowserTabs ?? [],
          browserViewContext: context?.browserViewContext ?? null,
          tabs: (context?.openBrowserTabs ?? []).map((tab) => ({
            tabId: String(tab.tabId ?? ''),
            title: typeof tab.title === 'string' ? tab.title : '',
            url: typeof tab.url === 'string' ? tab.url : '',
            current: isCurrentTab(tab),
            visible: isVisibleTab(tab),
          })).filter((tab) => tab.tabId || tab.url),
        }
      },
      open: async (input: Omit<AgentTabsOpenCommand, 'kind'> = {}) => {
        if (!agentTabs) throw new Error('Agent Tabs are not available in this browser_run context.')
        return agentTabs.open(input)
      },
      claim: async (input: Omit<AgentTabsClaimCommand, 'kind'> = {}) => {
        if (!agentTabs) throw new Error('Agent Tabs are not available in this browser_run context.')
        return agentTabs.claim(input)
      },
      release: async (input: Omit<AgentTabsReleaseCommand, 'kind'> = {}) => {
        if (!agentTabs) throw new Error('Agent Tabs are not available in this browser_run context.')
        return agentTabs.release(input)
      },
      selected: () => currentTab,
      current: () => currentTab,
    },
    user: {
      openTabs: () => (context?.openBrowserTabs ?? []).map((tab) => ({
        tabId: String(tab.tabId ?? ''),
        title: typeof tab.title === 'string' ? tab.title : '',
        url: typeof tab.url === 'string' ? tab.url : '',
        current: isCurrentTab(tab),
        visible: isVisibleTab(tab),
      })).filter((tab) => tab.tabId || tab.url),
      visibleTabs: () => (context?.visibleBrowserTabs ?? []).map((tab) => ({
        tabId: String(tab.tabId ?? ''),
        title: typeof tab.title === 'string' ? tab.title : '',
        url: typeof tab.url === 'string' ? tab.url : '',
        current: isCurrentTab(tab),
        visible: true,
      })).filter((tab) => tab.tabId || tab.url),
    },
    nameSession: (name: string) => ({ ok: true, name: String(name || '').slice(0, 120) }),
  }
  void wc
  const agent = {
    browsers: {
      list: () => [{
        id: 'radius',
        name: 'Radius Browser',
        currentTab,
        capabilities: tabCapabilities,
      }],
      get: (id = 'radius') => {
        const key = String(id || 'radius').toLowerCase()
        if (key !== 'radius' && key !== 'browser' && key !== 'current') {
          throw new Error(`Unknown browser ${String(id)}. Available browser id: radius.`)
        }
        return browser
      },
    },
  }
  return { browser, agent }
}
