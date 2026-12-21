import { registerChatVisualizationHandlers as register } from '../../../src/main/lib/chat/chat-visualization-ipc'
import { ChatVisualizationStore } from '../../../src/main/lib/chat/chat-visualization-store'
import type { AgentChatDatabase } from '../../../src/main/lib/chat/chat-sqlite'

export function registerChatVisualizationHandlers(db: AgentChatDatabase): void {
  const store = new ChatVisualizationStore(db)
  register({ loadVisualization: async identity => store.load(identity),
    saveVisualization: async request => { store.saveState(request) } })
}
export { openAgentChatDatabase } from '../../../src/main/lib/chat/chat-sqlite'
export { ChatVisualizationStore } from '../../../src/main/lib/chat/chat-visualization-store'
export { registerRadiusWebUiSchemeBeforeReady } from '../../../src/main/features/radius-webui-resource-bundles/register-scheme'
