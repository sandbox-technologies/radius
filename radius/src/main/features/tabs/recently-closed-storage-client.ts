import type { Worker } from 'node:worker_threads'
import type { UndoLedgerStorage, UndoLedgerRequest, UndoLedgerReply } from './recently-closed-storage-contracts'

type WorkerPort = Pick<Worker, 'on' | 'postMessage' | 'terminate'>

/** One lazy worker for all profiles, following the chat-storage RPC lifecycle. */
export function createUndoLedgerClient(spawn: () => WorkerPort, timeoutMs = 60_000) {
  let worker: WorkerPort | undefined, failure: Error | undefined
  let closing = false, closed: Promise<void> | undefined, sequence = 0
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>()
  const fail = (error: Error) => {
    failure ??= error
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(failure) }
    pending.clear()
  }
  const dispatch = (method: UndoLedgerRequest['method'], args: unknown[]): Promise<unknown> => {
    if (failure) return Promise.reject(failure)
    if (closing && method !== 'close') return Promise.reject(Error('Undo storage is closing'))
    try {
      if (!worker) {
        worker = spawn()
        worker.on('message', (reply: UndoLedgerReply) => {
          const request = pending.get(reply.id)
          if (!request) return
          clearTimeout(request.timer); pending.delete(reply.id)
          if (reply.ok) request.resolve(reply.value)
          else request.reject(Error(reply.error))
        })
        worker.on('error', error => fail(error instanceof Error ? error : Error(String(error))))
        worker.on('exit', () => {
          if (!closing || pending.size) fail(Error('Undo storage exited before completing its requests; writes were not retried'))
        })
      }
    } catch (error) {
      fail(error instanceof Error ? error : Error(String(error)))
      return Promise.reject(failure)
    }
    const current = worker, id = ++sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        fail(Error('Undo storage timed out; a write may have committed. It was not retried.'))
        void worker?.terminate().catch(() => {})
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer })
      try { current.postMessage({ id, method, args } satisfies UndoLedgerRequest) }
      catch (error) { clearTimeout(timer); pending.delete(id); reject(error) }
    })
  }
  const call = <K extends keyof UndoLedgerStorage>(method: K, ...args: Parameters<UndoLedgerStorage[K]>) =>
    dispatch(method, args) as ReturnType<UndoLedgerStorage[K]>
  const service: UndoLedgerStorage = {
    prepareWindow: request => call('prepareWindow', request),
    discardWindow: token => call('discardWindow', token),
    list: (path, options) => call('list', path, options),
    lookup: (path, target) => call('lookup', path, target),
    record: (path, entries) => call('record', path, entries),
    remove: (path, target) => call('remove', path, target),
    clear: path => call('clear', path),
  }
  return { service, close(): Promise<void> {
    if (closed) return closed
    closing = true
    // Close is an ordered barrier. An unused optional service never starts
    // just because the application is quitting.
    closed = failure ? Promise.reject(failure) : worker ? dispatch('close', []).then(() => undefined) : Promise.resolve()
    return closed
  } }
}
