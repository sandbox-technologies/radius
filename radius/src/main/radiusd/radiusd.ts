import { initializeRuntimeHost, runtimeHost } from '../runtime-host'
import { createServer } from 'node:net'
import { CONVERSATION_PAGE_SIZE } from '@shared/chat/conversation'
import { ConversationService, type Subscription } from './conversation-service'
import { observeConversationCommits } from '../lib/chat/conversation-changes'
import { CHAT_STORAGE_METHODS, type ChatStorage } from '../lib/chat/chat-storage-contracts'
import { openAgentChatDatabase, ensureAgentChatSchema } from '../lib/chat/chat-sqlite'
import { bindDesktop, detachDesktop, acceptBrowserReply } from './host'
import { receive, send, type Request } from './protocol'

process.title = 'radiusd'
process.umask(0o077)
const [, , socketPath, databasePath, config] = process.argv
initializeRuntimeHost({ ...(config ? JSON.parse(config) : runtimeHost()), databasePath })
const observers = new Set<Subscription>()
let service: ConversationService
let storage: Promise<ChatStorage> | undefined
let execution: typeof import('./commands') | undefined
let inflight = 0

async function dispatch({ method, args }: Extract<Request, { op: 'command' }>) {
  if (CHAT_STORAGE_METHODS.includes(method as keyof ChatStorage)) {
    storage ??= import('../lib/chat/chat-storage-service').then((m) => m.createChatStorage(databasePath))
    const store = await storage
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
    execution = await import('./commands')
  }
  if (!Object.hasOwn(execution.commands, method)) throw Error('Unknown radiusd method')
  return Reflect.apply(execution.commands[method as keyof typeof execution.commands], execution.commands, args)
}

let shutdown: NodeJS.Timeout | undefined
function idle() {
  clearTimeout(shutdown)
  shutdown = setTimeout(() => {
    server.getConnections((_, n) => {
      if (n) return
      if (inflight || execution?.turns.busy) return idle()
      server.close(() => process.exit(0))
    })
  }, 60_000)
}

const server = createServer((socket) => {
  clearTimeout(shutdown)
  const subscriptions = new Map<string, Subscription>()
  const pending = new Set<string>()
  function detach(key: string) {
    const sub = subscriptions.get(key)
    if (sub) observers.delete(sub)
    subscriptions.delete(key)
    pending.delete(key)
    service.retain(observers)
  }
  function publish(key: string) {
    const sub = subscriptions.get(key)
    if (!sub || socket.destroyed) return
    if (socket.writableNeedDrain) {
      pending.add(key)
      return
    }
    const active = execution?.turns.runningTurns(sub.conversationId) ?? []
    const target = active.at(-1) ?? null
    const queue = execution?.turns.queue.snapshot(sub.conversationId)
    if (sub.activeId !== target?.turnId || sub.queue !== queue) sub.initial = true
    if (!sub.initial && !sub.limit) return
    sub.activeId = target?.turnId
    sub.queue = queue
    const update = sub.limit
      ? service.read(sub, new Set(active.map((turn) => turn.turnId)))
      : {
          conversationId: sub.conversationId,
          changed: [],
          order: [],
          hasEarlier: false,
        }
    if (update) {
      sub.initial = false
      const queued = queue?.flatMap(({ request }) => request.queue ?? []) ?? []
      send(socket, {
        key,
        known: [...sub.revisions],
        update: { ...update, active: target, queued },
      })
    }
  }
  const unsubscribe = observeConversationCommits((id) => {
    try {
      for (const [key, sub] of subscriptions) if (sub.conversationId === id && !key.startsWith('opening/')) publish(key)
      service.retain(observers)
    } catch (error) {
      socket.destroy(error as Error)
    }
  })
  socket.on('drain', () => {
    try {
      for (const key of pending) {
        if (socket.writableNeedDrain) break
        pending.delete(key)
        publish(key)
      }
    } catch (error) {
      socket.destroy(error as Error)
    }
  })
  socket.on('error', () => socket.destroy())
  socket.on('close', () => {
    unsubscribe()
    detachDesktop(socket)
    for (const key of subscriptions.keys()) detach(key)
    idle()
  })
  receive<Request>(socket, (message) => {
    switch (message.op) {
      case 'desktop':
        bindDesktop(socket)
        execution?.turns.announceActiveTurns()
        break
      case 'browserReply':
        acceptBrowserReply(socket, message)
        break
      case 'attach': {
        const { id, limit, key } = message
        if (!id || !Number.isSafeInteger(limit) || limit < 0) throw new Error('Invalid conversation window')
        const old = subscriptions.get(key)
        if (old) observers.delete(old)
        const sub = {
          conversationId: id,
          limit: limit && Math.max(CONVERSATION_PAGE_SIZE, limit),
          revisions: new Map(message.known),
          initial: true,
        }
        subscriptions.set(key, sub)
        observers.add(sub)
        if (message.opening) {
          // Begin the very same read at navigation. No payload crosses the
          // socket until the authorized page registers its revision cursor.
          const active = execution?.turns.runningTurns(id) ?? []
          service.read(sub, new Set(active.map(turn => turn.turnId)))
        } else publish(key)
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
            if (!socket.destroyed)
              send(socket, { id: message.id, error: error instanceof Error ? error.message : String(error) })
          })
          .finally(() => {
            inflight--
          })
    }
  })
})
server.on('error', (err) => {
  if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err
})
server.listen(socketPath, () => {
  const db = openAgentChatDatabase({ dbPath: databasePath })
  ensureAgentChatSchema(db)
  service = new ConversationService(db)
  idle()
  process.send?.({ ready: true })
})
