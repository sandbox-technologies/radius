import { registerChatVisualizationHandlers as register } from '../../../src/main/lib/chat/chat-visualization-ipc'
import { ChatVisualizationStore } from '../../../src/main/lib/chat/chat-visualization-store'
import type { AgentChatDatabase } from '../../../src/main/lib/chat/chat-sqlite'
import { Worker } from 'node:worker_threads'
import { createChatStorageClient } from '../../../src/main/lib/chat/chat-storage-client-core'

let storage: ReturnType<typeof createChatStorageClient> | undefined
export function closeChatStorage(): Promise<void> { return storage?.close() ?? Promise.resolve() }

export function registerChatVisualizationHandlers(db: AgentChatDatabase, dbPath: string): void {
  const workerPath = process.env.VISUALIZATION_STORAGE_WORKER
  if (workerPath) {
    storage = createChatStorageClient(() => new Worker(workerPath, { workerData: { dbPath } }))
    register(storage.service)
    return
  }
  const store = new ChatVisualizationStore(db)
  register({ loadVisualization: async identity => store.load(identity),
    saveVisualization: async request => { store.saveState(request) } })
}
export { openAgentChatDatabase } from '../../../src/main/lib/chat/chat-sqlite'
export { ChatVisualizationStore } from '../../../src/main/lib/chat/chat-visualization-store'
export { registerRadiusWebUiSchemeBeforeReady } from '../../../src/main/features/radius-webui-resource-bundles/register-scheme'
