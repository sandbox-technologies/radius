import type { LocalGroupTitleRequest } from '@shared/tabs/group-metadata-contracts'

export interface LocalGroupTitleProviderPort {
  onRequest(listener: (request: LocalGroupTitleRequest) => void): () => void
  onCancel(listener: (id: string) => void): () => void
  respond(id: string, title: string | null): void
}

/** Optional inference provider, not a browser-state owner. Loaded with the
 * document session; UI mounting/unmounting neither starts nor stops naming. */
export function startLocalGroupTitleProvider(port: LocalGroupTitleProviderPort,
  generate = async (tabs: LocalGroupTitleRequest['tabs'], signal: AbortSignal) =>
    (await import('../features/tabs/groups/automatic-group-title')).generateLocalGroupTitle(tabs, signal),
): () => void {
  const pending = new Map<string, AbortController>()
  let disposed = false
  const cancel = (id: string) => { pending.get(id)?.abort(); pending.delete(id) }
  const offRequest = port.onRequest(request => {
    if (disposed || !request || typeof request.requestId !== 'string'
      || pending.has(request.requestId) || !Array.isArray(request.tabs) || request.tabs.length > 8
      || request.tabs.some(tab => typeof tab?.title !== 'string' || tab.title.length > 120
        || typeof tab.hostname !== 'string' || tab.hostname.length > 253)) return
    if (pending.size >= 2) { port.respond(request.requestId, null); return }
    const controller = new AbortController()
    pending.set(request.requestId, controller)
    void generate(request.tabs, controller.signal).then(
      title => { if (!disposed && !controller.signal.aborted) port.respond(request.requestId, title) },
      () => { if (!disposed && !controller.signal.aborted) port.respond(request.requestId, null) },
    ).finally(() => { if (pending.get(request.requestId) === controller) pending.delete(request.requestId) })
  })
  const offCancel = port.onCancel(cancel)
  return () => {
    disposed = true
    offRequest(); offCancel()
    for (const id of pending.keys()) cancel(id)
  }
}
