import {
  parseCloudHistoryChatList, parseCloudHistoryChatPage,
  type CloudHistoryChatPage, type CloudHistoryChatSummary,
} from '@inspector/contracts/cloud-history'
import type { PulledChat } from '../../lib/chat/chat-pull'

export interface HistoryPullDeps {
  connection(): Promise<{ url: string; token: string } | null>
  /** The key of a local folder, to tell whether a chat belongs to it. */
  projectKey(cwd: string): Promise<string>
  busy(conversationId: string): Promise<boolean>
  save(chat: PulledChat): Promise<{ added: number }>
  fetch?: typeof fetch
}

const MAX_PAGES = 100
// A computer that crashed or lost its network never reports the end of its turn.
const STALE_MS = 6 * 3_600_000
const failure = (code: string, message: string) => Object.assign(new Error(message), { code })

export function createHistoryPull(deps: HistoryPullDeps) {
  const send = deps.fetch ?? fetch

  async function get(path: string, query: Record<string, string | null | undefined>): Promise<unknown> {
    const connection = await deps.connection()
    if (!connection) throw failure('CAPABILITY_UNAVAILABLE', 'Sign in to Radius to use synced chats.')
    const url = new URL(`${connection.url}/v1/history/${path}`)
    for (const [key, value] of Object.entries(query)) if (value) url.searchParams.set(key, value)
    const response = await send(url, {
      headers: { authorization: `Bearer ${connection.token}` }, signal: AbortSignal.timeout(30_000),
    })
    if (response.status === 404) throw failure('CHAT_NOT_FOUND', 'No synced chat has that id.')
    if (!response.ok) throw failure('INTERNAL_ERROR', `Synced chats are not available (${response.status}).`)
    return await response.json()
  }

  return {
    async list(project?: string): Promise<CloudHistoryChatSummary[]> {
      return parseCloudHistoryChatList(await get('chats', { project })).chats
    },

    /** Copies a synced chat into a local project folder, where any agent can continue it. */
    async pull(chatId: string, projectPath: string): Promise<{ conversationId: string; projectPath: string; added: number }> {
      let chat: CloudHistoryChatSummary | undefined
      const turns: CloudHistoryChatPage['turns'] = []
      let cursor: string | null = null
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const next: CloudHistoryChatPage = parseCloudHistoryChatPage(await get('chat', { id: chatId, cursor }))
        if (next.chat.chatId !== chatId) throw failure('INTERNAL_ERROR', 'The server returned a different chat.')
        chat = next.chat
        turns.push(...next.turns)
        cursor = next.nextCursor
        if (!cursor) break
      }
      if (cursor || !chat) throw failure('INTERNAL_ERROR', 'This chat is too long to copy.')
      const key = await deps.projectKey(projectPath)
      // A folder without a git remote has a different key on every computer.
      if (key !== chat.projectKey && !chat.projectKey.startsWith('local/') && chat.projectKey !== 'global') {
        throw failure('INVALID_REQUEST', `This chat is about ${chat.projectKey}, but the folder is ${key}. Use --project-path with a checkout of it.`)
      }
      if ((chat.status === 'working' || chat.status === 'needs_input') && Date.now() - chat.statusAtMs < STALE_MS) {
        throw failure('COMMAND_CONFLICT', `This chat is still running on ${chat.machineName}. Stop it there or wait for it to finish.`)
      }
      if (await deps.busy(chatId)) throw failure('COMMAND_CONFLICT', 'This chat is running on this Mac.')
      const { added } = await deps.save({ chat, turns, projectPath })
      return { conversationId: chatId, projectPath, added }
    },
  }
}
