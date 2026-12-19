import { statSync } from 'node:fs'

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

/** A moved or deleted project folder stops the send here, where the reason can
 * be said, instead of failing obscurely while the turn builds its environment. */
export function missingProjectFolderError(cwd: string): string | null {
  try {
    if (statSync(cwd).isDirectory()) return null
  } catch {
    // Missing, unreadable or not a folder: all of them mean the same to a turn.
  }
  return `The project folder was not found: ${cwd}. It may have been moved or deleted.`
}
