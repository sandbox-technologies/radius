import { ipcRenderer, type IpcRendererEvent } from 'electron'
import { AGENT_TABS_CONNECT, AGENT_TABS_DISCONNECT, AGENT_TABS_PROJECTION,
  AGENT_TABS_USER_CONTROL_CHANNEL, type AgentTabUserControlRequest, type AgentTabUserControlResponse,
} from '@shared/tabs/agent-tabs'
import type { AgentTabsOwnershipSnapshot } from '@shared/tabs/agent-tabs-ownership-store'

export type BrowserShellAgentTabsApi = {
  control(request: AgentTabUserControlRequest): Promise<AgentTabUserControlResponse>
  subscribe(handler: (snapshot: AgentTabsOwnershipSnapshot) => void): () => void
}

export const agentTabsApi: BrowserShellAgentTabsApi = {
  control: request => ipcRenderer.invoke(AGENT_TABS_USER_CONTROL_CHANNEL, request),
  subscribe: handler => {
    const token = crypto.randomUUID()
    let live = true
    let revision = -1
    const accept = (snapshot: AgentTabsOwnershipSnapshot) => {
      if (!live || snapshot.revision < revision) return
      revision = snapshot.revision
      handler(snapshot)
    }
    const listener = (_event: IpcRendererEvent, value: { token: string; snapshot: AgentTabsOwnershipSnapshot }) => {
      if (value.token === token) accept(value.snapshot)
    }
    ipcRenderer.on(AGENT_TABS_PROJECTION, listener)
    void ipcRenderer.invoke(AGENT_TABS_CONNECT, token).then(accept).catch(error => {
      if (live) console.error('[agent-tabs] Projection subscription failed', error)
    })
    return () => {
      live = false
      ipcRenderer.removeListener(AGENT_TABS_PROJECTION, listener)
      void ipcRenderer.invoke(AGENT_TABS_DISCONNECT, token).catch(() => {})
    }
  },
}
