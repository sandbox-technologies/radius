import { projectAcpSessions, closeAllAcpSessions } from '../lib/acp/runner'
import { isPathWithinWorkspace } from '../lib/workspace-activity-guard'
import { getClaudeCodeSessionStore } from '../lib/claude-code/session-map'
import { getCodexBridgeThreadStore, setInitialCodexLocation } from '../lib/codex/thread-map'
import { CodexInspectorAttachments } from '../lib/codex/inspector-attachments'
import { getChatConversationIndexStore } from '../lib/chat/chat-conversation-index'
import { chatTurnService as turns } from '../lib/chat/chat-turn-service'
import { replyToChatPermission } from '../lib/chat/chat-permission-reply'
import { claudeSessionRuntime } from '../lib/claude-code/session-runtime'
import { respondToRuntimeManagedAgentPlan } from '../lib/agent-runtime/extensions/service'
import { setHarnessReporter } from '../lib/agent-runtime/harness-events'
import { emitHostEffect, hasDesktop, browserRpc } from './host'
import {
  type BrowserShellChatSubagentsGetRequest,
  type BrowserShellSubagentMessageRequest,
  type BrowserShellPlanReplyPayload,
  type BrowserShellPermissionMode,
} from '@shared/chat/contracts'

async function subagents(request: BrowserShellChatSubagentsGetRequest) {
  if (
    typeof request?.conversationId !== 'string' ||
    !request.conversationId.trim() ||
    (request.threadId !== undefined && typeof request.threadId !== 'string')
  ) {
    return { ok: false, agents: [], error: 'Missing conversation or invalid subagent id.' }
  }
  try {
    const { SubagentStore } = await import('../lib/chat/subagent-store.ts')
    const store = new SubagentStore()
    const response = await store.readWithFallback(request.conversationId, request.threadId, async (threadId) => {
      if (threadId.startsWith('claude:')) {
        const parentId = getClaudeCodeSessionStore().getClaudeSessionId(request.conversationId)
        if (!parentId) return undefined
        const { readExistingClaudeSubagent } = await import('../lib/claude-code/subagent-history.ts')
        return readExistingClaudeSubagent(parentId, threadId)
      }
      const parentId = getCodexBridgeThreadStore().getCodexThreadId(request.conversationId)
      if (!parentId) return undefined
      const { CodexAppServerClient } = await import('../lib/codex/app-server-client.ts')
      const { readExistingSubagent } = await import('../lib/codex/subagent-tracker.ts')
      const client = new CodexAppServerClient()
      try {
        await client.initialize()
        return await readExistingSubagent(client, parentId, threadId)
      } finally {
        client.close()
      }
    })
    if (response.detail) {
      const parentBusy = (await turns.activeTurnForConversation({ conversationId: request.conversationId })).turnId
      if (parentBusy || response.detail.status === 'running')
        response.detail.messaging = {
          supported: false,
          reason: 'Wait for the parent and child turns to finish before sending.',
        }
      else if (response.detail.threadId.startsWith('claude:')) {
        const threadId = response.detail.threadId
        response.detail.messaging = await claudeSessionRuntime.run((value) =>
          value.subagentMessagingCapability(request.conversationId, threadId),
        )
      } else {
        const { codexSubagentMessagingCapability } = await import('../lib/codex/subagent-messaging.ts')
        response.detail.messaging = codexSubagentMessagingCapability(
          store,
          request.conversationId,
          getCodexBridgeThreadStore().getCodexThreadId(request.conversationId),
        )
      }
    }
    return response
  } catch (error) {
    return { ok: false, agents: [], error: error instanceof Error ? error.message : 'Could not load subagents.' }
  }
}

async function sendSubagent(request: BrowserShellSubagentMessageRequest) {
  try {
    if (
      !request ||
      ['conversationId', 'threadId', 'text', 'clientMessageId'].some(
        (key) =>
          typeof request[key as keyof BrowserShellSubagentMessageRequest] !== 'string' ||
          !request[key as keyof BrowserShellSubagentMessageRequest].trim(),
      )
    ) {
      return { ok: false, error: 'Invalid subagent message.' }
    }
    const { SubagentStore } = await import('../lib/chat/subagent-store.ts')
    const store = new SubagentStore()
    const committed = store
      .read(request.conversationId, request.threadId)
      .detail?.userMessages?.find((message) => message.id === request.clientMessageId)
    if (committed)
      return committed.text === request.text
        ? { ok: true }
        : { ok: false, error: 'This message id was already used for different text.' }
    if ((await turns.activeTurnForConversation({ conversationId: request.conversationId })).turnId)
      return { ok: false, error: 'Wait for the parent turn to finish before sending.' }
    if (request.threadId.startsWith('claude:'))
      return await claudeSessionRuntime.run((value) => value.sendSubagentMessage(request))
    const { sendCodexSubagentMessage } = await import('../lib/codex/subagent-messaging.ts')
    return await sendCodexSubagentMessage(
      request,
      getCodexBridgeThreadStore().getCodexThreadId(request.conversationId),
      store,
    )
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

turns.bindHost({ emitHostEffect, hasDesktop, browserRpc })
setHarnessReporter(event => {
  if (event.type !== 'login') emitHostEffect({ type: 'worker', event })
})

const unsubscribeBackgroundTasks = claudeSessionRuntime.subscribeBackgroundTasks((payload) => {
  emitHostEffect({ type: 'conversation', change: { kind: 'background-tasks', payload } })
})

export { turns }

export async function shutdown() {
  unsubscribeBackgroundTasks()
  await Promise.all([claudeSessionRuntime.closeAll(), closeAllAcpSessions()])
}

function acpSessions(path: string) {
  return projectAcpSessions(cwd => isPathWithinWorkspace(cwd, path))
}

const attachments = new CodexInspectorAttachments()
export const commands = {
  claudeLocation: (id: string) => getClaudeCodeSessionStore().getLocation(id),
  codexThread(id: string) {
    const threads = getCodexBridgeThreadStore()
    const threadId = threads.getCodexThreadId(id)
    return { threadId, remote: threads.getLocation(id) !== null, available: !!threadId && !!threads.getCodexHome(threadId) }
  },
  listAttachments: attachments.list.bind(attachments),
  addAttachment: attachments.add.bind(attachments),
  removeAttachment: attachments.remove.bind(attachments),
  setInitialLocation(id: string, host: string | null, cwd?: string) {
    return claudeSessionRuntime.run((value) => {
      const claude = value.setInitialRemoteLocation(id, host && cwd ? { host, cwd } : null)
      const codex = setInitialCodexLocation(id, host, cwd)
      if (host && claude !== codex) {
        if (claude) value.setInitialRemoteLocation(id, null)
        if (codex) setInitialCodexLocation(id, null)
      }
      return claude && codex
    })
  },
  startTurn: turns.startTurn.bind(turns),
  steerConversation: turns.steerConversation.bind(turns),
  async selectRuntime(identity: import('@shared/chat/contracts').BrowserShellChatIdentity,
    runtime: import('@shared/chat/contracts').BrowserShellRuntimeSelection) {
    getChatConversationIndexStore().selectRuntime(identity, runtime)
    const mode = runtime.permissionMode
    if (mode) {
      await claudeSessionRuntime.ifStarted(service => service.setLivePermissionMode(identity.conversationId, mode), false)
    }
  },
  cancelTurn: turns.cancelTurn.bind(turns),
  takeOverTurn: turns.takeOverTurn.bind(turns),
  cancelConversation: turns.cancelConversation.bind(turns),
  activeTurnForConversation: turns.activeTurnForConversation.bind(turns),
  hasActiveProject(path: string) {
    return turns.hasActiveProject(path) || claudeSessionRuntime.hasActiveProject(path) || acpSessions(path).length > 0
  },
  async stopProject(path: string) {
    // Cancel queued and in-flight work before closing reusable provider connections.
    const work = await turns.stopProject(path)
    const idle = acpSessions(path)
    const [sessions] = await Promise.all([
      claudeSessionRuntime.stopProject(path, 'worktree-deletion'),
      Promise.allSettled(idle.map(session => session.close())),
    ])
    const left = acpSessions(path).length
    return {
      stoppedCount: work.stoppedCount + sessions.stoppedCount + idle.length - left,
      remainingCount: work.remainingCount + sessions.remainingCount + left,
    }
  },
  readChatBlob: turns.readChatBlob.bind(turns),
  resolveAsyncQuestion: turns.resolveAsyncQuestion.bind(turns),
  readConversationJournal: turns.readConversationJournal.bind(turns),
  enqueue: turns.queue.add.bind(turns.queue),
  updateQueue: turns.queue.update.bind(turns.queue),
  subagents,
  sendSubagent,
  replyToChatPermission,
  backgroundTasks: (id: string) => claudeSessionRuntime.peek()?.getBackgroundTasks(id) ?? [],
  stopBackgroundTask: (id: string, task: string) =>
    claudeSessionRuntime.ifStarted((service) => service.stopBackgroundTask(id, task), 'unreachable' as const),
  setPermissionMode: (id: string, mode: BrowserShellPermissionMode) =>
    claudeSessionRuntime.ifStarted((service) => service.setLivePermissionMode(id, mode), false),
  stopSession: (id: string, reason: string) => claudeSessionRuntime.stopSession(id, reason),
  async replyToPlan(payload: BrowserShellPlanReplyPayload) {
    const response = await respondToRuntimeManagedAgentPlan(payload)
    return turns.recordPlanResolved(payload, response)
      ? response
      : { ok: false as const, error: 'This plan is no longer awaiting a response.' }
  },
  diff(turnId: string, cwd: string, files: boolean) {
    return {
      conversationId: turns.getConversationIdForTurn(turnId),
      changes: files ? turns.getFileChangesForTurn(turnId, cwd) : [],
      summaries: turns.getFileChangeSummariesForTurn(turnId, cwd),
    }
  },
}
