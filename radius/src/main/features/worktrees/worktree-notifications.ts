import { BrowserWindow } from 'electron'
import { WORKTREE_DELETION_ACCEPTED_EVENT, WORKTREE_DELETION_FINISHED_EVENT } from '@shared/worktrees/contracts'
import { setWorktreeDeletionAcceptedListener, setWorktreeDeletionFinishedListener } from './worktree-service'

/** Native/deferred worktree operations publish regardless of whether any UI
 * ever loaded the optional worktree IPC implementation. */
export function registerWorktreeNotifications(): void {
  const send = (channel: string, payload: unknown) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, payload)
    }
  }
  setWorktreeDeletionAcceptedListener(payload => send(WORKTREE_DELETION_ACCEPTED_EVENT, payload))
  setWorktreeDeletionFinishedListener(payload => send(WORKTREE_DELETION_FINISHED_EVENT, payload))
}
