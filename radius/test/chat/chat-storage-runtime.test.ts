import assert from 'node:assert/strict'
import test from 'node:test'
import { createRecentChatMenuCache } from '../../src/main/lib/chat/recent-chat-menu-cache'
import type { BrowserShellChatConversationIndexEntry } from '../../src/shared/chat/history-contracts'

test('recent-chat cache coalesces refreshes but does not lose writes during an in-flight read', async () => {
  const reads: Array<(entries: BrowserShellChatConversationIndexEntry[]) => void> = []
  let changes = 0
  const cache = createRecentChatMenuCache(() => new Promise(resolve => reads.push(resolve)), () => { changes++ }, error => assert.fail(String(error)))
  assert.deepEqual(cache.get(), [])
  const pending = cache.refresh()
  assert.equal(cache.refresh(), pending)
  reads[0]([])
  await new Promise(resolve => setImmediate(resolve))
  const latest = [{ conversationId: 'saved-during-query' }] as BrowserShellChatConversationIndexEntry[]
  reads[1](latest)
  await pending
  assert.equal(cache.get(), latest)
  assert.equal(reads.length, 2)
  assert.equal(changes, 2)
})

test('recent-chat cache retains its last good snapshot after failure and ignores late results after shutdown', async () => {
  let changes = 0, reject = false
  const errors: unknown[] = []
  const entries = [{ conversationId: 'existing' }] as BrowserShellChatConversationIndexEntry[]
  const cache = createRecentChatMenuCache(async () => { if (reject) throw Error('offline'); return entries },
    () => { changes++ }, error => errors.push(error))
  await cache.refresh()
  reject = true
  await cache.refresh()
  assert.equal(cache.get(), entries)
  assert.equal(errors.length, 1)
  reject = false
  const pending = cache.refresh()
  cache.stop()
  await pending
  await cache.refresh()
  assert.equal(changes, 1)
})
