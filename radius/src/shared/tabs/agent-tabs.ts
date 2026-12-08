import type { RadiusAgentHostBrowserHarnessControlLease } from '@shared/agent-runtime/agent-host-contracts'

export const AGENT_TABS_USER_CONTROL_CHANNEL = 'browser-shell:agent-tabs:user-control'
export const AGENT_TABS_CONNECT = 'browser-shell:agent-tabs:connect'
export const AGENT_TABS_DISCONNECT = 'browser-shell:agent-tabs:disconnect'
export const AGENT_TABS_PROJECTION = 'browser-shell:agent-tabs:projection'

export type AgentTabUserControlRequest = {
  controlLease: RadiusAgentHostBrowserHarnessControlLease
  action: 'take-control' | 'stop'
}

export type AgentTabUserControlResponse = { ok: boolean; error?: string }

export const AGENT_TABS_ERROR_UNAVAILABLE = 'agent-tabs/unavailable'

export type AgentTabsErrorCode = typeof AGENT_TABS_ERROR_UNAVAILABLE

export type AgentTabOwnership = 'owned' | 'borrowed'
export type AgentTabControlState = 'active' | 'stale'

export type AgentTabIdentity = {
  tabId: string
  browserTabId: string
  browserWindowId: string | null
  targetId: string | null
  targetWebContentsId: number | null
}

export type AgentTabControl =
  | {
      status: 'ready'
      targetId: string
      targetWebContentsId: number
    }
  | {
      status: 'unresolved'
      reason: string
    }

export type AgentTabSnapshot = {
  identity: AgentTabIdentity
  tabId: string
  browserTabId: string
  browserWindowId?: string | null
  /** Browser-harness target identity is resolved by the session, not the UI. */
  targetId: string | null
  targetWebContentsId?: number | null
  title: string
  url: string
  favicon?: string
  active: boolean
  agentSelected?: boolean
  ownership: AgentTabOwnership | null
  groupId: string | null
  control: AgentTabControl
}

export type AgentTabsOpenCommand = {
  kind: 'open'
  url?: string
  background?: boolean
  groupTitle?: string
}

export type AgentTabsClaimCommand = {
  kind: 'claim'
  tabId?: string
  browserTabId?: string
  targetId?: string
  url?: string
}

export type AgentTabsResolveCommand = {
  kind: 'resolve'
  tabId?: string
  browserTabId?: string
  targetId?: string
  url?: string
}

export type AgentTabsCommitClaimCommand = {
  kind: 'commitClaim'
  tabId?: string
  browserTabId?: string
  targetId?: string
  url?: string
}

export type AgentTabsReleaseCommand = {
  kind: 'release'
  tabId?: string
  browserTabId?: string
  targetId?: string
  closeOwned?: boolean
  ownerId?: string
}

export type AgentTabsListCommand = {
  kind: 'list'
}

export type AgentTabsSetControlStateCommand = {
  kind: 'setControlState'
  state: AgentTabControlState
  ownerId?: string
}

export type AgentTabsReleaseOwnerCommand = {
  kind: 'releaseOwner'
  ownerId?: string
}

export type AgentTabsCommandPayload =
  | AgentTabsOpenCommand
  | AgentTabsClaimCommand
  | AgentTabsResolveCommand
  | AgentTabsCommitClaimCommand
  | AgentTabsReleaseCommand
  | AgentTabsListCommand
  | AgentTabsSetControlStateCommand
  | AgentTabsReleaseOwnerCommand

export type AgentTabsCommand = AgentTabsCommandPayload & {
  requestId: string
  /**
   * Present when the command runs inside an active browser harness turn.
   * Session-lifecycle commands (e.g. releasing agent tabs when a conversation
   * is disposed) run after the turn ended and carry no lease.
   */
  controlLease?: RadiusAgentHostBrowserHarnessControlLease
  /** Stable ownership key retained by session cleanup after the lease is gone. */
  ownerId?: string
}

export function agentTabOwnerId(
  lease: RadiusAgentHostBrowserHarnessControlLease | undefined,
): string | null {
  if (!lease?.requestId || !lease.turnId || !lease.token) return null
  return `${lease.requestId}:${lease.turnId}:${lease.token}`
}

export type AgentTabsResponse =
  | {
      ok: true
      requestId: string
      tab?: AgentTabSnapshot | null
      tabs?: AgentTabSnapshot[]
    }
  | {
      ok: false
      requestId: string
      code?: AgentTabsErrorCode
      error: string
    }
