import { readChatPageSource } from '../helpers/chat-page-source.ts'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const bridgePath = new URL('../../src/renderer/features/tabs/hooks/chat-command-bridge.ts', import.meta.url)

test('modern chat page declares surface-owned hydration and does not read snapshot agentRuns', async () => {
  const pageSource = readChatPageSource('use-chat-session.ts', 'use-chat-history.ts')
  assert.match(pageSource, /surfaceOwnedTurnHydration:\s*CHAT_PAGE_SURFACE_OWNED_TURN_HYDRATION_VERSION/)
  assert.doesNotMatch(pageSource, /snapshot\?\.session\?\.agentRuns/)
})

test('visible chat pages start viewport hydration before host visibility replay', async () => {
  const pageSource = readChatPageSource('use-chat-page-bridge.ts')
  assert.match(pageSource, /const documentVisible = useDocumentVisible\(\)/)
  // The document's own visibility is an immediate foreground signal, both
  // before the host replays its payload and on every later tab return, so
  // transcript work never waits on the shell's post-activation effect.
  assert.match(pageSource, /if \(documentVisible\) return true/)
  assert.match(pageSource, /if \(!visibilityState\) return false/)
  assert.match(
    pageSource,
    /isChatPageForegroundForTranscript\(\s*hostVisibilityState,\s*documentVisible,?\s*\)/,
  )
})

test('host bridge keeps historical reduction and agentRuns behind the legacy ready path', async () => {
  const bridgeSource = await readFile(bridgePath, 'utf8')
  assert.match(bridgeSource, /turnHydrationMode:\s*'unknown'\s*\|\s*'surface-owned'\s*\|\s*'legacy'/)
  assert.match(bridgeSource, /if \(turnHydrationMode !== 'legacy'\) return/)
  assert.match(bridgeSource, /const includeLegacyAgentRuns = turnHydrationMode === 'legacy'/)

  const signatureIndex = bridgeSource.indexOf('computeChatSnapshotSignature(signaturePayload,')
  const capIndex = bridgeSource.indexOf('capAgentRunsForSnapshot(rawAgentRuns)')
  assert.ok(signatureIndex >= 0 && capIndex > signatureIndex, 'dedup identity is computed before fallback cloning')
})
