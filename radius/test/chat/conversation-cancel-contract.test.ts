import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const repoRoot = join(import.meta.dirname, '../../..')

/**
 * The composer's stop button only knows the chat id, and the live turn may be
 * an agent-initiated one the renderer never started (a background-task
 * follow-up). Stop therefore cancels by conversation: every hop of that chain
 * must stay wired or stop silently regresses to "only cancels host-started
 * turns" (the square button never reverts).
 */
test('stop cancels by conversation so agent-initiated turns are reachable', async () => {
  const [contractsSource, mainSource, preloadSource, bridgeSource, serviceSource] = await Promise.all([
    readFile(join(repoRoot, 'radius/src/shared/chat/contracts.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/main/index.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/preload/lib/browser-shell.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/renderer/features/tabs/hooks/chat-command-bridge.ts'), 'utf8'),
    readFile(join(repoRoot, 'radius/src/main/lib/chat/chat-turn-service.ts'), 'utf8'),
  ])

  assert.match(contractsSource, /type: 'cancel'; conversationId: string/)
  assert.match(mainSource, /ipcMain\.handle\(CHAT_WRITE_CHANNEL/)
  assert.match(preloadSource, /ipcRenderer\.invoke\(CHAT_WRITE_CHANNEL, write\)/)
  assert.doesNotMatch(bridgeSource, /chatConversationCancel/)
  const runtime = await readFile(join(repoRoot, 'radius/src/main/lib/chat/chat-turn-runtime.ts'), 'utf8')
  assert.match(runtime, /await this\.cancelConversation\(write.conversationId\)/)

  // Service side: conversation cancel enumerates every active turn of the
  // conversation and funnels through the same per-turn cancel as cancelTurn.
  assert.match(serviceSource, /cancelConversation\(conversationId: string\): void/)
  assert.match(serviceSource, /active\.conversationId === conversationId/)
  const cancelActiveTurnCalls = serviceSource.match(/this\.cancelActiveTurn\(active\)/g) ?? []
  assert.ok(cancelActiveTurnCalls.length >= 2, 'cancelTurn and cancelConversation share cancelActiveTurn')
})
