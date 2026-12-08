import { renameSync } from 'node:fs'
import { join } from 'node:path'
import type { UndoLedgerStorage } from './recently-closed-storage-contracts'
import type { ProfileWindowWriteRequest } from './profile-session-storage'
import { profileSessionFileRevision } from './profile-session-file-revision'

/** Main owns the short atomic commit. Parsing, encoding, I/O, and readback
 * validation run on the already-shared storage worker, never in this module. */
export function createProfileSessionWriter(storage: Pick<UndoLedgerStorage, 'prepareWindow' | 'discardWindow'>) {
  const queues = new Map<string, Promise<unknown>>()
  return (request: ProfileWindowWriteRequest, current: () => boolean): Promise<'written' | 'skipped' | 'stale'> => {
    const operation = (queues.get(request.storagePath) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (!current()) return 'stale' as const
      const receipt = await storage.prepareWindow(request)
      try {
        if (!current()) return 'stale' as const
        if (receipt.skipped) return 'skipped' as const
        if (!/^[0-9a-f-]{36}$/.test(receipt.token)) throw Error('Invalid prepared profile write token')
        const file = join(request.storagePath, 'BrowserTabSession.json')
        if (profileSessionFileRevision(file) !== receipt.previous) return 'stale' as const
        // No await or callbacks between the final fences and atomic commit.
        renameSync(join(request.storagePath, `BrowserTabSession.json.radius-${receipt.token}.tmp`), file)
        return 'written' as const
      } finally {
        if (receipt.token) await storage.discardWindow(receipt.token)
      }
    })
    queues.set(request.storagePath, operation)
    void operation.finally(() => {
      if (queues.get(request.storagePath) === operation) queues.delete(request.storagePath)
    }).catch(() => {})
    return operation
  }
}
