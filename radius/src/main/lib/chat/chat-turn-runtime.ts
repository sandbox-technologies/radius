import { createChatTurnRuntime } from './chat-turn-runtime-core'
import { resolveRuntimeCwd } from './chat-turn-cwd'

const runtime = createChatTurnRuntime(
  () => import('./chat-turn-service').then(module => module.chatTurnService),
  undefined,
  resolveRuntimeCwd,
)
export const chatTurnService = runtime.service
export const getChatTurnService = runtime.get
