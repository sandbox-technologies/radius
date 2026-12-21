import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('agent-initiated turns acquire desktop leases and completion releases them', async () => {
  const desktop = await readFile(new URL('../../src/main/lib/chat/chat-turn-runtime.ts', import.meta.url), 'utf8')
  const daemon = await readFile(new URL('../../src/main/radiusd/radiusd.ts', import.meta.url), 'utf8')
  assert.match(daemon, /turns\.announceActiveTurns\(\)/)
  assert.match(desktop, /if \(!lease \|\| controls.has\(lease.turnId\)\) return/)
  assert.match(desktop, /adoptBrowserHarnessControlLease\(lease, effect.provider[,)]/)
  assert.match(desktop, /refreshBrowserHarnessControlLease\(lease\)/)
  assert.match(desktop, /clearInterval\(control.heartbeat\)/)
  assert.match(desktop, /releaseBrowserHarnessControlLease\(lease\)/)
  assert.match(desktop, /control.conversationId !== request.conversationId/)
  assert.match(desktop, /control\?\.attachments.get\(request.attachmentId\) === sender/)
})
