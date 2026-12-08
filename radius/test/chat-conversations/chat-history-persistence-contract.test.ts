import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const CHAT_SESSION_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/chat/host/hooks/use-browser-shell-chat-session.ts'),
  'utf8',
)
const CHAT_HISTORY_SOURCE = readFileSync(
  join(process.cwd(), 'src/main/lib/chat/chat-history-ipc.ts'),
  'utf8',
)
const CHAT_HISTORY_STORE_SOURCE = readFileSync(
  join(process.cwd(), 'src/main/lib/chat/chat-history-store.ts'),
  'utf8',
)

test('browser-shell chat session keeps persistence context stable across renders', () => {
  assert.match(CHAT_SESSION_SOURCE, /const persistenceContext = React\.useMemo/)
  assert.match(CHAT_SESSION_SOURCE, /persistenceContext,\n\s+\}\)/)
  assert.doesNotMatch(CHAT_SESSION_SOURCE, /persistenceContext:\s*\{\s*persistenceRootPath:/)
})

test('chat history IPC delegates to asynchronous storage without opening SQLite on main', () => {
  assert.match(CHAT_HISTORY_SOURCE, /storage\.loadHistory\(request\)/)
  assert.match(CHAT_HISTORY_SOURCE, /await storage\.saveHistory\(request\)/)
  assert.doesNotMatch(CHAT_HISTORY_SOURCE, /openAgentChatDatabase|new SqliteChat/)
  const worker = readFileSync(join(process.cwd(), 'src/main/lib/chat/chat-storage-service.ts'), 'utf8')
  assert.match(worker, /new SqliteChatConversationIndexStore\(db\)/)
  assert.match(worker, /new SqliteChatHistoryStore\(db, index\)/)
})

test('chat history saves through a serialized SQLite transaction', () => {
  assert.match(CHAT_HISTORY_STORE_SOURCE, /const historySaveQueues = new Map/)
  assert.match(CHAT_HISTORY_STORE_SOURCE, /this\.db\.transaction/)
  assert.match(CHAT_HISTORY_STORE_SOURCE, /this\.upsertSession\.run/)
  assert.match(CHAT_HISTORY_STORE_SOURCE, /this\.deleteMessages\.run/)
  assert.match(CHAT_HISTORY_STORE_SOURCE, /this\.insertMessage\.run/)
  assert.match(CHAT_HISTORY_STORE_SOURCE, /stringifyHistoryMessage\(message\)/)
})

test('chat history keys prefer durable persistence roots over volatile scope ids', () => {
  assert.match(CHAT_HISTORY_STORE_SOURCE, /request\.persistenceRootPath\?\.trim\(\) \|\| request\.scopeId/)
  assert.match(CHAT_HISTORY_STORE_SOURCE, /scopeHash: hashPart\(persistenceRootPath\)/)
  assert.match(CHAT_HISTORY_STORE_SOURCE, /sessionHash: hashPart\(request\.sessionId\)/)
})
