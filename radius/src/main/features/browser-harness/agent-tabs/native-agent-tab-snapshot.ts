import type { BrowserTabObservation } from '@shared/browser-runtime/window-session'
import type { AgentTabOwnership, AgentTabSnapshot } from '@shared/tabs/agent-tabs'

/** A projection of Chromium identity; no renderer handle or target inference. */
export function nativeAgentTabSnapshot(tab: BrowserTabObservation, activeTabId: number | null,
  ownership: AgentTabOwnership | null): AgentTabSnapshot {
  const id = String(tab.id)
  const identity = { tabId: id, browserTabId: id,
    browserWindowId: tab.browserWindowId && tab.browserWindowId > 0 ? String(tab.browserWindowId) : null,
    targetId: null, targetWebContentsId: null }
  return { identity, ...identity, title: tab.title || '', url: tab.url || '',
    ...(tab.favicons?.[0] ? { favicon: tab.favicons[0] } : {}), active: activeTabId === tab.id,
    agentSelected: false, ownership,
    groupId: tab.groupId && tab.groupId > 0 ? String(tab.groupId) : null,
    control: { status: 'unresolved', reason: 'The browser harness session resolves controllable targets.' } }
}
