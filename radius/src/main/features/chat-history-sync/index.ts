import { execFile } from 'node:child_process'
import { hostname } from 'node:os'
import { promisify } from 'node:util'
import { getWorkOSAuthAccessToken, isWorkOSAuthConfigured } from '@main/lib/workos-auth'
import { getNativeSettingsPreferences } from '@main/features/settings/settings-preferences-store'
import { chatStorage } from '@main/lib/chat/chat-storage-runtime'
import { chatHistoryUrl } from '@main/lib/cloud-agents/configuration'
import { resolveProjectKey } from '@main/lib/cloud-agents/project-key'
import { call } from '@main/lib/chat/radiusd-client'
import { createHistoryPull } from './pull'
import { createHistorySync } from './sync'

const run = promisify(execFile)
const name = hostname().replace(/\.local$/iu, '') || 'This Mac'

async function connection() {
  const url = chatHistoryUrl(process.env, { signInConfigured: isWorkOSAuthConfigured() })
  const token = url ? await getWorkOSAuthAccessToken() : null
  return url && token ? { url, token } : null
}

export const historyPull = createHistoryPull({
  connection,
  projectKey: resolveProjectKey,
  busy: async conversationId => Boolean((await call('activeTurnForConversation', { conversationId })).turnId),
  async save(chat) {
    // A live agent process would keep answering from its old session.
    await call('stopSession', chat.chat.chatId, 'conversation-pulled')
    return chatStorage.importPulledChat(chat)
  },
})

/** Sends chats to the person's own Radius account after they turn it on in Settings. */
export const historySync = createHistorySync({
  outbox: chatStorage,
  enabled: () => getNativeSettingsPreferences().syncChatHistory,
  machine: { id: `home-${name.toLowerCase().replace(/[^a-z0-9-]/gu, '-')}`.slice(0, 128), name },
  connection,
  async project(cwd) {
    const [key, branch] = await Promise.all([
      resolveProjectKey(cwd),
      run('git', ['-C', cwd, 'branch', '--show-current'], { timeout: 3_000 }).then(({ stdout }) => stdout.trim() || null, () => null),
    ])
    return { key, branch }
  },
})
