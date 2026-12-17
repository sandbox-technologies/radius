import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { CONVERSATION_PAGE_SIZE } from '@shared/chat/conversation'
import { ConversationService, type Subscription } from './conversation-service'
import { receive, send, type ActiveTurns, type Request } from './protocol'

process.title = 'radiusd'
process.umask(0o077)
const [, , socketPath, databasePath] = process.argv
// A new profile may open an empty chat before its first journal write.
// Never start a provider or create another database to display that chat.
let service: ConversationService | undefined
function journal() {
  if (!service && existsSync(databasePath)) {
    const db = new DatabaseSync(databasePath, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 5000')
    service = new ConversationService(db)
  }
  return service
}
const observers = new Set<Subscription>()
let shutdown: NodeJS.Timeout | undefined
function idle() {
  // Keep the server available across desktop restarts without orphaning
  // development builds indefinitely after their last client exits.
  shutdown = setTimeout(() => server.close(), 60_000)
}

const server = createServer(socket => {
  clearTimeout(shutdown)
  const subscriptions = new Map<string, Subscription>()
  const pending = new Map<string, ActiveTurns>()
  function detach(key: string) {
    const sub = subscriptions.get(key)
    if (sub) observers.delete(sub)
    subscriptions.delete(key)
    pending.delete(key)
    service?.retain(observers)
  }
  function publish(key: string, active: ActiveTurns) {
    const sub = subscriptions.get(key)
    if (!sub) return
    if (socket.writableNeedDrain) {
      pending.set(key, active)
      return
    }
    // Queues can outlive their page. A zero-row subscription follows the
    // same lifecycle without reading, retaining or relaying transcript items.
    const target = active.at(-1) ?? null
    if (!sub.limit && !sub.initial && sub.activeId === target?.turnId) return
    sub.activeId = target?.turnId
    const current = sub.limit ? journal() : undefined
    const update = current ? current.read(sub, new Set(active.map(turn => turn.turnId))) : {
      conversationId: sub.conversationId, changed: [], order: [], hasEarlier: false,
    }
    if (update) {
      sub.initial = false
      send(socket, { key, update: { ...update, active: target } })
    }
  }
  socket.on('drain', () => {
    try {
      for (const [key, active] of pending) {
        if (socket.writableNeedDrain) break
        pending.delete(key)
        publish(key, active)
      }
    } catch {
      socket.destroy()
    }
  })
  socket.on('error', () => socket.destroy())
  socket.on('close', () => {
    for (const key of subscriptions.keys()) detach(key)
    server.getConnections((_, n) => { if (!n) idle() })
  })
  receive<Request>(socket, message => {
    switch (message.op) {
      case 'attach': {
        const { id, limit, key, active } = message
        if (!id || !Number.isSafeInteger(limit) || limit < 0) throw new Error('Invalid conversation window')
        if (subscriptions.has(key)) detach(key)
        const sub = { conversationId: id, limit: limit && Math.max(CONVERSATION_PAGE_SIZE, limit), revisions: new Map(message.known), initial: true }
        subscriptions.set(key, sub)
        observers.add(sub)
        publish(key, active)
        break
      }
      case 'detach':
        detach(message.key)
        break
      case 'refresh':
        for (const [key, sub] of subscriptions) {
          if (sub.conversationId === message.id) publish(key, message.active)
        }
        service?.retain(observers)
    }
  })
})
server.on('error', err => {
  if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err
})
server.listen(socketPath, () => {
  idle()
  process.send?.({ ready: true })
})
