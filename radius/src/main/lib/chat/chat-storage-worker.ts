import { parentPort, workerData } from 'node:worker_threads'
import { createChatStorage } from './chat-storage-service'
import { CHAT_STORAGE_METHODS, type ChatStorageRequest, type ChatStorageReply } from './chat-storage-contracts'

const port = parentPort
if (!port) throw Error('Chat storage requires a worker parent')
const storage = createChatStorage(workerData?.dbPath)
let queue = Promise.resolve()
let closing = false
port.on('message', (request: ChatStorageRequest) => {
  if (closing) return
  if (request.method === 'close') closing = true
  queue = queue.then(async () => {
    let reply: ChatStorageReply
    try {
      if (request.method !== 'close' && !CHAT_STORAGE_METHODS.includes(request.method)) throw Error('Unknown chat storage operation')
      const value = request.method === 'close' ? undefined
        : await Reflect.apply(storage[request.method], storage, request.args)
      reply = { id: request.id, ok: true, value }
    } catch (error) {
      reply = { id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    port.postMessage(reply)
    if (request.method === 'close') port.close()
  })
})
