import type { ProjectGitDiffLiveTurnMessage } from '@shared/internal-pages/contracts/diffs'

const latestUpdateByConversationProject = new Map<string, ProjectGitDiffLiveTurnMessage>()

function updateKey(update: ProjectGitDiffLiveTurnMessage): string {
  return `${update.conversationId}\0${update.projectPath}`
}

function rememberLatestUpdate(update: ProjectGitDiffLiveTurnMessage): void {
  const key = updateKey(update)
  const current = latestUpdateByConversationProject.get(key)
  if (current && current.turnIndex > update.turnIndex) return
  latestUpdateByConversationProject.set(key, update)
}

export function subscribeProjectGitDiffLiveTurnUpdates(
  listener: (update: ProjectGitDiffLiveTurnMessage) => void,
): () => void {
  for (const update of latestUpdateByConversationProject.values()) listener(update)
  return window.browserShell.onChatDiffReady(update => {
    rememberLatestUpdate(update)
    listener(update)
  })
}
