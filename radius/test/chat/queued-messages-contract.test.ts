import { parseConversationMutation } from '../../src/renderer/features/chat/transport/conversation-mutation.ts'
import { readChatPageSource } from '../helpers/chat-page-source.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const repoRoot = join(import.meta.dirname, '../../..')

// Internal chat pages enqueue on the host bridge. The host can keep
// draining a conversation while its page is unmounted. Older hosts without
// a queue projection still use the page-local fallback.
test('backgrounded chat-page tabs keep a live command bridge with own-tab resolution', async () => {
  const [adapterSource, registrySource, bridgeSource] = await Promise.all([
    readFile(join(repoRoot, 'radius/src/renderer/features/tabs/runtime/renderer-chat-internal-page-runtime-service.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/renderer/features/tabs/runtime/renderer-chat-internal-page-bridge-service.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/renderer/features/tabs/hooks/chat-command-bridge.ts'), 'utf8'),
  ])

  // Queue commands ride chat:command. The bridge used to exist only for the
  // ACTIVE tab's webContents, so every command a backgrounded chat page posted
  // was silently dropped. Bridges must exist for every chat-hosting tab.
  assert.match(registrySource, /!isChatPageUrl\(webContentsUrl\) && !isChatPageUrl\(tab\.url\)/)
  assert.match(registrySource, /this\.runtime\.install\(/)
  // The auxiliary (native sidechat) surface binding was removed together with
  // renderer-native-sidechat-surface-service in 41fe041ac7. Each installed
  // bridge still resolves its own tab and its own surface binding.
  assert.match(registrySource, /this\.runtime\.install\(\s*desiredEntry\.webContents,\s*\(\) => this\.tabForEntry\(entry\),/)
  assert.match(registrySource, /\{ getSurfaceBinding: \(\) => entry\.surfaceBinding \}/)
  assert.match(adapterSource, /this\.dependencies\.bridge\.update/)
  assert.doesNotMatch(adapterSource, /new Map<number/)

  // Each bridge resolves ITS OWN tab, never the window's active tab.
  assert.match(bridgeSource, /getTab: \(\) => BrowserTab \| null/)
  assert.doesNotMatch(bridgeSource, /getActiveTab/)
})

test('chat page preserves quote attachments when queueing and editing a message', async () => {
  const surfaceSource = await readFile(
    join(repoRoot, 'radius/src/renderer/internal-pages/chat/use-chat-queue.ts'),
    'utf8',
  )

  assert.match(surfaceSource, /quoteAttachments: \[\.\.\.quoteAttachments\]/)
  assert.match(surfaceSource, /setQuoteAttachments\(\(current\) => \[\.\.\.current, \.\.\.queued\.quoteAttachments\]\)/)
  assert.doesNotMatch(surfaceSource, /browserShellQueuedMessagesStore\.beginDrain/)
})

test('the admission parser keeps send, steer and queue payloads distinct', () => {
  const file = { id: 'f', originalName: 'report.txt' }
  const tab = { kind: 'browser-tab', tabIds: ['tab:1'] }
  for (const type of ['send', 'steer', 'queue'] as const) {
    let reads = 0
    const command = parseConversationMutation({
      type, conversationId: 'chat', text: 'send', inputText: 'raw', expectedTurnId: 'turn',
      preserveDraft: true, resubmit: { messageId: 'user-2', messageIndex: 2 }, codexContextRecovery: 'image-limit',
      get imageAttachments() { reads++; return [file, null] },
      quoteAttachments: [{ id: 'q', text: ' selection ' }, {}], tabAttachments: [tab, null],
    })
    assert.equal(reads, 1)
    assert.equal(command?.type, type)
    assert.deepEqual(structuredClone(command), {
      type, conversationId: 'chat', text: 'send', imageAttachments: [file],
      quoteAttachments: [{ id: 'q', text: 'selection' }], tabAttachments: [tab],
      ...(type === 'queue' ? { inputText: 'raw' } : { preserveDraft: true }),
      ...(type === 'steer' ? { expectedTurnId: 'turn' } : {}),
      ...(type === 'send' ? { resubmit: { messageId: 'user-2', messageIndex: 2 }, codexContextRecovery: 'image-limit' } : {}),
    })
    assert.equal(parseConversationMutation({ type, conversationId: 'chat', text: ' ' }), null)
  }
  for (const type of ['queue-remove', 'queue-steer', 'queue-clear']) {
    const command = { type, conversationId: 'chat', ...(type === 'queue-clear' ? {} : { queuedMessageId: 'message' }) }
    assert.deepEqual(structuredClone(parseConversationMutation(command)), command)
  }
})
