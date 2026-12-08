import type { IpcMainInvokeEvent } from 'electron'
import type { BrowserImportRunInput, BrowserImportRunResult } from '@shared/profiles/contracts'

type Runtime = { runBrowserImport(input: BrowserImportRunInput): Promise<BrowserImportRunResult> }

/** Register cheap routes during boot, without loading readers or credentials.
 * A document may not start an import after it disappeared during first load.
 * Once started, the existing orchestrator owns its journal and safe draining. */
export function createBrowserImportDemandRunner(load: () => Promise<Runtime>) {
  let pending: Promise<Runtime> | undefined
  const documents = new Map<IpcMainInvokeEvent['sender'], { live: boolean; requests: number; dispose(): void }>()
  const runtime = () => {
    if (!pending) {
      const attempt = Promise.resolve().then(load)
      pending = attempt
      void attempt.catch(() => { if (pending === attempt) pending = undefined })
    }
    return pending
  }
  return async (event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
    input: BrowserImportRunInput): Promise<BrowserImportRunResult> => {
    const sender = event.sender
    if (sender.isDestroyed() || event.senderFrame !== sender.mainFrame) throw Error('Browser import requires the owning document')
    let document = documents.get(sender)
    if (!document) {
      const next = { live: true, requests: 0, dispose: () => {
        sender.removeListener('did-navigate', invalidate)
        sender.removeListener('render-process-gone', invalidate)
        sender.removeListener('destroyed', invalidate)
        if (documents.get(sender) === next) documents.delete(sender)
      } }
      const invalidate = () => { next.live = false; next.dispose() }
      documents.set(sender, next)
      document = next
      sender.once('did-navigate', invalidate)
      sender.once('render-process-gone', invalidate)
      sender.once('destroyed', invalidate)
    }
    document.requests++
    try {
      const loaded = await runtime()
      if (!document.live || sender.isDestroyed() || event.senderFrame !== sender.mainFrame) throw Error('Browser import requester is no longer active')
      return loaded.runBrowserImport(input)
    } finally {
      if (--document.requests === 0) document.dispose()
    }
  }
}

export const runBrowserImportForDocument = createBrowserImportDemandRunner(
  () => import('./browser-import-orchestrator'),
)
