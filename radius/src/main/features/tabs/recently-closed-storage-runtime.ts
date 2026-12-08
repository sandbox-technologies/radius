import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { createUndoLedgerClient } from './recently-closed-storage-client'

const runtime = createUndoLedgerClient(() => {
  const entry = [join(__dirname, 'recently-closed-worker.js'), join(__dirname, '..', 'recently-closed-worker.js')].find(existsSync)
  if (!entry) throw Error('The recently-closed storage worker is unavailable')
  return new Worker(entry)
})

export const undoLedgerStorage = runtime.service
export const closeUndoLedgerStorage = runtime.close
