import type { ClaudeCodeSessionManager } from './session-manager'
import type { BrowserShellChatBackgroundTasksSnapshot } from '@shared/chat/contracts'
import { isPathWithinWorkspace } from '@main/features/worktrees/workspace-activity-guard'

export type ClaudeSessionService = Pick<ClaudeCodeSessionManager,
  'startTurn' | 'interruptTurn' | 'steerTurn' | 'stopSession' | 'closeAll' |
  'hasBackgroundWork' | 'subscribeBackgroundTasks' | 'getBackgroundTasks' | 'stopBackgroundTask' | 'hasActiveProject' | 'stopProject' |
  'setInitialRemoteLocation' | 'getRemoteLocation' | 'subagentMessagingCapability' |
  'sendSubagentMessage' | 'setLivePermissionMode' | 'recordConversationActivity' | 'prepareRefusalRetry'>
type StartInput = Parameters<ClaudeSessionService['startTurn']>[0]
type Listener = (snapshot: BrowserShellChatBackgroundTasksSnapshot) => void

/** Application-owned admission, not a second harness or agent loop. */
export function createClaudeSessionRuntime(load: () => Promise<ClaudeSessionService>, report: (error: unknown) => void = console.error) {
  let service: ClaudeSessionService | undefined, loading: Promise<ClaudeSessionService> | undefined
  let closed = false, closing: Promise<void> | undefined, unsubscribe: (() => void) | undefined
  const listeners = new Set<Listener>()
  const activity = new Map<string, number>()
  const starts = new Map<string, { input: StartInput; cancel(): void; cancelled: boolean }>()
  const ready = () => loading ??= Promise.resolve().then(() => {
    if (closed) throw Error('Claude runtime is closed')
    return load()
  }).then(loaded => {
    service = loaded
    if (!closed) {
      for (const [id, count] of activity) for (let i = 0; i < count; i++) loaded.recordConversationActivity(id)
      activity.clear()
      unsubscribe = loaded.subscribeBackgroundTasks(snapshot => {
        for (const listener of [...listeners]) {
          try { listener(snapshot) } catch (error) { try { report(error) } catch { /* Keep other subscriptions alive. */ } }
        }
      })
    }
    return loaded
  })
  const run = <T>(operation: (value: ClaudeSessionService) => T | Promise<T>): Promise<T> => {
    if (closed) return Promise.reject(Error('Claude runtime is closed'))
    return ready().then(value => {
      if (closed) throw Error('Claude runtime is closed')
      return operation(value)
    })
  }
  const ifStarted = <T>(operation: (value: ClaudeSessionService) => T | Promise<T>, absent: T): Promise<T> =>
    !loading || closed ? Promise.resolve(absent) : run(operation)
  const cancelStarts = (matches: (input: StartInput) => boolean) => {
    for (const pending of [...starts.values()]) if (matches(pending.input)) pending.cancel()
  }
  return {
    run,
    ifStarted,
    peek: () => closed ? undefined : service,
    recordConversationActivity(conversationId: string): void {
      if (closed) return
      if (service) service.recordConversationActivity(conversationId)
      else activity.set(conversationId, (activity.get(conversationId) ?? 0) + 1)
    },
    subscribeBackgroundTasks(listener: Listener): () => void {
      if (closed) return () => {}
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    startTurn(input: StartInput): Promise<void> {
      if (starts.has(input.requestId)) return Promise.reject(Error('Claude request is already starting'))
      let resolveCancelled!: () => void
      const cancelled = new Promise<void>(resolve => { resolveCancelled = resolve })
      const pending = { input, cancelled: false, cancel() {
        if (pending.cancelled) return
        pending.cancelled = true
        starts.delete(input.requestId)
        for (const notify of [() => input.sink.end({ ok: false, reason: 'aborted' }), () => input.onSessionReady?.()]) {
          try { notify() } catch (error) { try { report(error) } catch { /* Cancellation still settles. */ } }
        }
        resolveCancelled()
      } }
      starts.set(input.requestId, pending)
      const started = run(value => {
        if (pending.cancelled) return
        if (starts.get(input.requestId) === pending) starts.delete(input.requestId)
        return value.startTurn(input)
      }).finally(() => { if (starts.get(input.requestId) === pending) starts.delete(input.requestId) })
      return Promise.race([started, cancelled])
    },
    interruptTurn(requestId: string): void {
      starts.get(requestId)?.cancel()
      service?.interruptTurn(requestId)
    },
    async stopSession(conversationId: string, reason: string): Promise<void> {
      cancelStarts(input => input.request.conversationId === conversationId)
      await ifStarted(value => value.stopSession(conversationId, reason), undefined)
    },
    hasActiveProject: (path: string) => [...starts.values()].some(({ input }) => isPathWithinWorkspace(input.cwd, path))
      || (service?.hasActiveProject(path) ?? false),
    async stopProject(path: string, reason: string) {
      cancelStarts(input => isPathWithinWorkspace(input.cwd, path))
      return ifStarted(value => value.stopProject(path, reason), { stoppedCount: 0, remainingCount: 0 })
    },
    closeAll(): Promise<void> {
      if (closing) return closing
      closed = true
      // Publish the barrier before notifying sinks: an end callback may quit
      // reentrantly, but must not launch a second cleanup.
      closing = Promise.resolve().then(async () => {
        try {
          // An import already in flight may complete, but no start is admitted.
          if (!service) await loading?.catch(() => {})
          await service?.closeAll()
        } finally { unsubscribe?.(); listeners.clear(); activity.clear() }
      })
      cancelStarts(() => true)
      return closing
    },
  }
}
