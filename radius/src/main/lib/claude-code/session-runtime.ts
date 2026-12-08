import { createClaudeSessionRuntime } from './session-runtime-core'

/** The only production loading edge for persistent Claude sessions. */
export const claudeSessionRuntime = createClaudeSessionRuntime(async () =>
  (await import('./session-manager')).claudeCodeSessionManager)

export const runClaudeCodeChat = claudeSessionRuntime.startTurn
export const abortClaudeCodeRun = claudeSessionRuntime.interruptTurn
export const closeAllClaudeCodeSessions = claudeSessionRuntime.closeAll
export const stopClaudeCodeSessionForConversation = claudeSessionRuntime.stopSession
export const steerClaudeCodeRun = (...args: Parameters<import('./session-manager').ClaudeCodeSessionManager['steerTurn']>) =>
  claudeSessionRuntime.ifStarted(value => value.steerTurn(...args), undefined)
