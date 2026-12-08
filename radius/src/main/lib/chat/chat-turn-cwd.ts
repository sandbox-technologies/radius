import type { BrowserShellChatTurnStartRequest } from '@shared/chat/contracts'
import { lookupMovedLocalCwdForChat, resolveCwdForChat } from './chat-cwd'

/** Shared by admission and the loaded service; no I/O until a turn is requested. */
export function resolveRuntimeCwd(request: Pick<BrowserShellChatTurnStartRequest, 'context' | 'sessionId' | 'chatTitle'>): string {
  const movedLocalCwd = lookupMovedLocalCwdForChat(request.sessionId)
    ?? (request.context.identity.conversationId
      ? lookupMovedLocalCwdForChat(request.context.identity.conversationId)
      : null)
  if (movedLocalCwd) return movedLocalCwd
  const identity = request.context.identity
  const projectPath = identity.projectPath?.trim()
  if (projectPath) return projectPath
  const cwdPath = identity.cwdPath?.trim()
  if (cwdPath) return cwdPath
  return resolveCwdForChat(request.sessionId, request.chatTitle)
}
