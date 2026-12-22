import { setClaudePreferences } from '../lib/claude-code/preferences'
import { initializeRuntimeHost, runtimeHost } from '../lib/runtime-host'
import { appendFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { CONVERSATION_PAGE_SIZE } from '@shared/chat/conversation'
import { SqliteChatConversationIndexStore } from '../lib/chat/chat-conversation-index'
import { ConversationService, type Subscription } from './conversation-service'
import { observeConversationCommits } from '../lib/chat/conversation-changes'
import { CHAT_STORAGE_METHODS, type ChatStorage } from '../lib/chat/chat-storage-contracts'
import { closeAgentChatDatabase, openAgentChatDatabase, ensureAgentChatSchema } from '../lib/chat/chat-sqlite'
import { browserRpc, emitHostEffect, bindDesktop, detachDesktop, acceptBrowserReply } from './host'
import { hello, publication, receive, send, type Request } from './protocol'

process.title = 'radiusd'
process.umask(0o077)
const [, , socketPath, databasePath, config] = process.argv
initializeRuntimeHost({ ...(config ? JSON.parse(config) : runtimeHost()), databasePath })
const observers = new Set<Subscription>()
let service: ConversationService
let index: SqliteChatConversationIndexStore
// Report operation and error class only. Exceptions can contain user prompts,
// credentials, command lines, or database paths.
function report(operation: string, error: unknown) {
  const value = (error as NodeJS.ErrnoException)?.code ?? (error as Error)?.name
  const code = typeof value === 'string' && /^[a-zA-Z0-9_]{1,48}$/.test(value) ? value : 'Error'
  const effect = { type: 'daemon-error', operation, code } as const
  const file = databasePath + '.radiusd.log'
  try {
    const line = JSON.stringify({ time: new Date().toISOString(), build: hello.build, ...effect }) + '\n'
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 1024 * 1024) writeFileSync(file, line)
    else appendFileSync(file, line, { mode: 0o600 })
  } catch { /* Reporting must never prevent teardown. */ }
  emitHostEffect(effect)
}
const onUncaught = (error: Error) => report('uncaughtException', error)
process.on('uncaughtExceptionMonitor', onUncaught)

function lazy<T>(load: () => Promise<T>) {
  let result: Promise<T> | undefined
  return () => result ??= load().catch(error => {
    result = undefined
    throw error
  })
}

const storage = lazy(async () => (await import('../lib/chat/chat-storage-service')).createChatStorage(databasePath))
const startExecution = lazy(async () => execution = await import('./commands'))
let execution: typeof import('./commands') | undefined
let inflight = 0

async function dispatch({ method, args }: Extract<Request, { op: 'command' }>) {
  if (CHAT_STORAGE_METHODS.includes(method as keyof ChatStorage)) {
    const store = await storage()
    return Reflect.apply(store[method as keyof ChatStorage], store, args)
  }
  // Reads during document startup must not start every provider extension.
  if (!execution) {
    if (method === 'backgroundTasks') return []
    if (method === 'activeTurnForConversation') return { ok: true, turnId: null }
    if (method === 'subagents') {
      const request = args[0] as import('@shared/chat/contracts').BrowserShellChatSubagentsGetRequest
      if (request?.conversationId?.trim() && request.threadId === undefined) {
        const { SubagentStore } = await import('../lib/chat/subagent-store')
        return new SubagentStore().read(request.conversationId)
      }
    }
    execution = await startExecution()
  }
  if (!Object.hasOwn(execution.commands, method)) throw Error('Unknown radiusd method')
  return Reflect.apply(execution.commands[method as keyof typeof execution.commands], execution.commands, args)
}

let shutdown: NodeJS.Timeout | undefined
let closing = false
let clients = 0
function close() {
  closing = true
  clearTimeout(shutdown)
  server.close(() => {
    void (async () => {
      try {
        await execution?.shutdown()
      } catch (error) {
        report('shutdown', error)
      } finally {
        browserRpc.close()
        closeAgentChatDatabase()
        process.off('uncaughtExceptionMonitor', onUncaught)
        process.disconnect?.()
      }
    })()
  })
}
function idle() {
  if (closing) return
  clearTimeout(shutdown)
  shutdown = setTimeout(() => {
    server.getConnections((error, n) => {
      if (closing) return
      if (error) {
        report('getConnections', error)
        return idle()
      }
      if (n) return
      if (inflight || execution?.turns.busy) return idle()
      close()
    })
  }, 60_000)
}

const server = createServer((socket) => {
  clearTimeout(shutdown)
  let accepted = false
  let handoff: NodeJS.Timeout | undefined
  let compressSnapshots = false
  const subscriptions = new Map<string, Subscription & { unsubscribe?: () => void }>()
  const pending = new Set<string>()
  function detach(key: string) {
    const sub = subscriptions.get(key)
    if (!sub) return
    sub.unsubscribe?.()
    observers.delete(sub)
    subscriptions.delete(key)
    pending.delete(key)
    service.retain(observers)
  }
  function publish(key: string, appendedTurn?: string, metadataChanged = true) {
    const sub = subscriptions.get(key)
    if (!sub || sub.opening || socket.destroyed) return
    if (socket.writableNeedDrain) {
      pending.add(key)
      return
    }
    const active = execution?.turns.runningTurns(sub.conversationId) ?? []
    const target = active.at(-1) ?? null
    const queue = execution?.turns.queue.snapshot(sub.conversationId)
    if (sub.activeId !== target?.turnId || sub.queue !== queue) sub.initial = true
    // TurnQueue replaces its snapshot on every edit, including steer errors.
    // Capture before read() consumes initial. Reattaches must always get a base.
    const reuseQueue = sub.queueDeltas && !sub.initial && target && queue?.length
    // Zero-window observers belong to desktop chrome, even when the page is discarded.
    if (!sub.limit && !sub.initial && !metadataChanged) return
    const entry = !sub.limit && index.getByConversationId(sub.conversationId)
    const metadata = entry ? {
      label: entry.label, updatedAt: entry.updatedAt, lastMessageAt: entry.lastMessageAt,
      userTitle: entry.userTitle, runtime: entry.runtime,
    } : undefined
    if (!sub.limit) {
      const signature = JSON.stringify(metadata)
      if (!sub.initial && sub.metadata === signature) return
      sub.metadata = signature
    }
    sub.activeId = target?.turnId
    sub.queue = queue
    const before = sub.revisions
    const update = sub.limit
      ? service.read(sub, new Set(active.map((turn) => turn.turnId)), pending.has(key) ? undefined : appendedTurn)
      : {
          conversationId: sub.conversationId,
          changed: [],
          order: [],
          hasEarlier: false,
        }
    if (update) {
      service.retainAfterUpdate(before, sub, observers)
      sub.initial = false
      const queueUpdate = reuseQueue
        ? { queueUnchanged: true as const }
        : { queued: queue?.flatMap(({ request }) => request.queue ?? []) ?? [] }
      const appendHead = sub.tailRevisions && before === sub.revisions ? sub.appendHead : undefined
      send(socket, publication(key, { ...update, active: target, ...queueUpdate, metadata }, sub.revisions, appendHead), compressSnapshots)
    }
  }
  function drain() {
    try {
      for (const key of pending) {
        if (socket.writableNeedDrain) break
        pending.delete(key)
        publish(key)
      }
    } catch (error) {
      report('drain', error)
      socket.destroy(error as Error)
    }
  }
  const handshake = setTimeout(() => socket.destroy(), 5000)
  const onError = (error: unknown) => {
    report('socket', error)
    socket.destroy()
  }
  socket.on('drain', drain)
  socket.once('error', onError)
  socket.once('close', () => {
    clearTimeout(handshake)
    clearInterval(handoff)
    socket.off('error', onError)
    socket.off('drain', drain)
    if (accepted) clients--
    detachDesktop(socket)
    for (const sub of subscriptions.values()) {
      sub.unsubscribe?.()
      observers.delete(sub)
    }
    subscriptions.clear()
    pending.clear()
    service.retain(observers)
    idle()
  })
  receive<Request>(socket, (message) => {
    if (!accepted) {
      if (message.op !== 'hello' || closing) return void socket.destroy()
      const compatible = message.protocol === hello.protocol
      const replace = (!compatible || message.build !== hello.build) && !clients && !inflight && !execution?.turns.busy
      const idleHandoff = message.idleHandoff && message.build !== hello.build
      send(socket, {
        hello: replace ? 'replacing' : compatible ? 'accepted' : 'incompatible',
        protocol: hello.protocol, build: hello.build, idleHandoff,
      })
      if (replace) close()
      if (replace || !compatible) return void socket.end()
      clearTimeout(handshake)
      compressSnapshots = message.zstd === true
      accepted = true
      clients++
      // Only a desktop waiting on a different build needs an idle signal.
      // Never close its socket unilaterally: commands may already be in transit.
      if (idleHandoff) {
        handoff = setInterval(() => {
          if (clients === 1 && !inflight && !execution?.turns.busy && !socket.destroyed && !socket.writableNeedDrain)
            send(socket, { idle: true })
        }, 1000)
      }
      return
    }
    switch (message.op) {
      case 'desktop':
        if (message.preferences) setClaudePreferences(message.preferences)
        if (bindDesktop(socket)) execution?.turns.announceActiveTurns()
        break
      case 'browserReply':
        acceptBrowserReply(socket, message)
        break
      case 'attach': {
        const { id, limit, key } = message
        if (!id || !Number.isSafeInteger(limit) || limit < 0) throw new Error('Invalid conversation window')
        pending.delete(key)
        const old = subscriptions.get(key)
        old?.unsubscribe?.()
        if (old) observers.delete(old)
        const sub: Subscription & { unsubscribe?: () => void } = {
          opening: message.opening,
          conversationId: id,
          limit: limit && Math.max(CONVERSATION_PAGE_SIZE, limit),
          revisions: new Map(message.known),
          itemPatches: message.itemPatches,
          queueDeltas: message.queueDeltas === true,
          tailRevisions: message.tailRevisions === true,
          initial: true,
        }
        subscriptions.set(key, sub)
        observers.add(sub)
        if (message.opening) {
          sub.unsubscribe = service.schedulePrewarm(sub, () => {
            if (socket.destroyed || subscriptions.get(key) !== sub) return
            return new Set(execution?.turns.runningTurns(id).map(turn => turn.turnId))
          }, error => socket.destroy(error))
        } else {
          sub.unsubscribe = observeConversationCommits(id, ({ transcript, appendedTurn, metadata }) => {
            if (sub.limit && !transcript) return
            try {
              publish(key, appendedTurn, metadata)
            } catch (error) {
              report('publish', error)
              socket.destroy(error as Error)
            }
          })
          publish(key)
        }
        service.retain(observers)
        break
      }
      case 'detach':
        detach(message.key)
        break
      case 'command':
        inflight++
        void dispatch(message)
          .then((value) => {
            if (!socket.destroyed) send(socket, { id: message.id, value })
          })
          .catch((error) => {
            report('command.' + message.method, error)
            if (!socket.destroyed)
              send(socket, { id: message.id, error: error instanceof Error ? error.message : String(error) })
          })
          .finally(() => {
            inflight--
          })
    }
  })
})
server.once('error', (err) => {
  if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err
})
server.listen(socketPath, () => {
  const db = openAgentChatDatabase({ dbPath: databasePath })
  ensureAgentChatSchema(db)
  service = new ConversationService(db)
  index = new SqliteChatConversationIndexStore(db)
  idle()
  process.send?.({ ready: true, hello })
})
