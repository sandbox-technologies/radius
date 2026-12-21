import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const CHAT_SESSION_SOURCE = readFileSync(
  join(process.cwd(), 'src/renderer/features/tabs/hooks/chat-command-bridge.ts'),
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

test('readiness does not read or write provider history', () => {
  const activation = CHAT_SESSION_SOURCE.slice(CHAT_SESSION_SOURCE.indexOf('const bindLiveSession'), CHAT_SESSION_SOURCE.indexOf('const ensureCommandSession'))
  assert.match(activation, /const handleReady/)
  assert.doesNotMatch(activation, /prepareProviderHistory|loadChatHistory|saveChatHistory|persistSessionSoon/)
})

test('chat history IPC delegates to asynchronous storage without opening SQLite on main', () => {
  assert.match(CHAT_HISTORY_SOURCE, /storage\.loadHistory\(request\)/)
  assert.doesNotMatch(CHAT_HISTORY_SOURCE, /await storage\.saveHistory\(request\)/)
  assert.doesNotMatch(CHAT_HISTORY_SOURCE, /openAgentChatDatabase|new SqliteChat/)
  const worker = readFileSync(join(process.cwd(), 'src/main/lib/chat/chat-storage-service.ts'), 'utf8')
  assert.match(worker, /new SqliteChatConversationIndexStore\(db\)/)
  assert.match(worker, /new SqliteChatHistoryStore\(db, index\)/)
})

test('history reads the journal and writes only session metadata', () => {
  assert.match(CHAT_HISTORY_STORE_SOURCE, /providerHistory\(this\.db, request\.sessionId\)/)
  assert.match(CHAT_HISTORY_STORE_SOURCE, /this\.upsertSession\.run/)
  // The store still reads legacy snapshots. Only schema migration may update them.
  assert.doesNotMatch(CHAT_HISTORY_STORE_SOURCE,
    /(?:INSERT(?: OR \w+)? INTO|REPLACE INTO|UPDATE(?: OR \w+)?|DELETE FROM)\s+chat_messages\b|insertMessage|deleteMessages/i)
})

test('chat history keys prefer durable persistence roots over volatile scope ids', () => {
  assert.match(CHAT_HISTORY_STORE_SOURCE, /request\.persistenceRootPath\?\.trim\(\) \|\| request\.scopeId/)
  assert.match(CHAT_HISTORY_STORE_SOURCE, /scopeHash: hashPart\(persistenceRootPath\)/)
  assert.match(CHAT_HISTORY_STORE_SOURCE, /sessionHash: hashPart\(request\.sessionId\)/)
})
