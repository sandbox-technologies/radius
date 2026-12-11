import {
  PROJECT_GIT_DIFF_SET_TURN_FILES_CHANNEL,
  type ProjectGitDiffSetTurnFilesMessage,
} from '@shared/internal-pages/contracts/diffs'
import {
  debugChatSend as logChatSendDebug,
  warnChatSend as warnChatSendDebug,
} from '@renderer/features/chat/debug/chat-send-debug-log'
import {
  fanOutInternalPageMessage,
  type InternalPageMessageTarget,
} from './newtab-host-bridge-helpers'

async function waitForInternalPageReady(
  promise: Promise<unknown> | undefined,
  timeoutMs: number,
): Promise<void> {
  if (!promise) return
  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, timeoutMs)
    void promise
      .catch(() => undefined)
      .then(() => {
        window.clearTimeout(timer)
        resolve()
      })
  })
}

export async function postReviewDiffTurnFilesToSplit(
  tabId: number,
  payload: ProjectGitDiffSetTurnFilesMessage,
  getWebContentsById: (tabId: number) => InternalPageMessageTarget | null,
  isDisposed: () => boolean = () => false,
): Promise<void> {
  let posted = false
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (isDisposed()) return
    const target = getWebContentsById(tabId)
    if (target) {
      await waitForInternalPageReady(target.internalPages?.refreshInfo?.(), 75)
      if (isDisposed()) return
      await waitForInternalPageReady(target.internalPages?.whenReady?.(), 75)
      if (isDisposed()) return
      const canPost =
        typeof target.internalPages?.postMessage === 'function' ||
        typeof target.internalPages?.send === 'function' ||
        typeof target.sendToInternalPage === 'function' ||
        typeof target.executeJavaScript === 'function'
      if (canPost) {
        fanOutInternalPageMessage(target, PROJECT_GIT_DIFF_SET_TURN_FILES_CHANNEL, payload)
        if (!posted) {
          posted = true
          logChatSendDebug('chat-bridge:review-diff-turn-files-posted', {
            tabId,
            projectPath: payload.projectPath,
            conversationId: payload.conversationId ?? null,
            turnId: payload.turnId ?? null,
            fileCount: payload.files.length,
            attempt,
          })
        }
        if (attempt >= 12) return
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (!posted) {
    warnChatSendDebug('chat-bridge:review-diff-turn-files-post-failed', {
      tabId,
      projectPath: payload.projectPath,
      conversationId: payload.conversationId ?? null,
      turnId: payload.turnId ?? null,
      fileCount: payload.files.length,
    })
  }
}
