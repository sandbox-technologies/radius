import type { NativeSessionWindow } from './electron-window-driver'
import type { WorktreeCloseTabsRequest } from '@shared/worktrees/contracts'
import { worktreeOwnsGroupMetadata, worktreeOwnsTabMetadata } from '@shared/worktrees/tab-ownership'

/** Explicit worktree deletion already owns the destructive policy. Close only
 * its currently-owned native resources; never await a renderer cleanup ACK or
 * capture deleted checkouts into tab undo. */
export async function closeNativeWorktreeTabs(window: NativeSessionWindow, request: WorktreeCloseTabsRequest): Promise<void> {
  if (window.isDestroyed()) return
  const owned = () => {
    const model = window.getBrowserTabModelSnapshot()
    const groups = new Set(model.groups.filter(group =>
      worktreeOwnsGroupMetadata(request, JSON.parse(group.metadataJson ?? '{}'))).map(group => group.id))
    return model.states.filter(tab => model.ids.includes(tab.id)
      && (groups.has(tab.groupId ?? -1) || worktreeOwnsTabMetadata(request, tab.metadata))).map(tab => tab.id)
  }
  const selected = new Set(request.tabIds)
  const ids = owned().filter(id => selected.has(id))
  if (!ids.length) return
  if (!window.requestCloseBrowserTabsSession) throw Error('Native worktree batch close is unavailable')
  const result = await window.requestCloseBrowserTabsSession(ids, { captureTabIds: [] },
    (_id, _reload, reply) => reply(true), id => !window.isDestroyed() && owned().includes(id))
  if (!result.windowDestroyed && result.blockedTabIds.length) throw Error('Some native worktree resources did not close')
}
