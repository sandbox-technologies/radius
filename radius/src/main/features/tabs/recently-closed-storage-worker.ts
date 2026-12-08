import { parentPort } from 'node:worker_threads'
import { createUndoLedgerStorage } from './recently-closed-storage-service'
import { createProfileSessionStorage } from './profile-session-storage'
import { UNDO_LEDGER_METHODS, type UndoLedgerRequest, type UndoLedgerReply } from './recently-closed-storage-contracts'

const port = parentPort
if (!port) throw Error('Recently-closed storage requires a worker parent')
const storage = { ...createUndoLedgerStorage(), ...createProfileSessionStorage() }
let closing = false
port.on('message', (request: UndoLedgerRequest) => {
  if (closing) return
  if (request.method === 'close') closing = true
  // Each operation is synchronous on this worker. Arrival order therefore
  // serializes every profile's writes, reads and final shutdown barrier.
  let reply: UndoLedgerReply
  try {
    if (request.method !== 'close' && !UNDO_LEDGER_METHODS.includes(request.method)) throw Error('Unknown undo storage operation')
    const value = request.method === 'close' ? storage.close() : Reflect.apply(storage[request.method], storage, request.args)
    reply = { id: request.id, ok: true, value }
  } catch (error) {
    reply = { id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) }
  }
  port.postMessage(reply)
  if (closing) port.close()
})
