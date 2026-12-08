import assert from 'node:assert/strict'
import test from 'node:test'
import { mainWindowTabContextArgument } from '../../src/renderer/browser-runtime/tab-context-adapter'

test('context adapter sends only Radius context fields and their observed base', () => {
  const base = { opaque: 'old', radius: { tab: { titleOverride: 'Old' }, tabExtras: { profileId: 'owned' } } }
  const desired = { opaque: 'replace-attempt', radius: { tab: { titleOverride: 'Wrong' },
    tabExtras: { profileId: 'owned', browsingSessionId: 'new' }, chat: { conversationId: 'chat' } },
    electronPersistentTab: { kind: 'group', groupId: 'UI-plan' } }
  assert.deepEqual(mainWindowTabContextArgument(1, base, desired), { tabId: 1,
    baseExtras: { profileId: 'owned' }, extras: { profileId: 'owned', browsingSessionId: 'new' },
    baseChat: null, chat: { conversationId: 'chat' } })
})

test('unchanged chat fields are omitted, including when key order differs', () => {
  const base = { radius: { chat: { conversationId: 'chat', profileId: 'owned' } } }
  const desired = { radius: { chat: { profileId: 'owned', conversationId: 'chat' } } }
  assert.deepEqual(mainWindowTabContextArgument(1, base, desired), { tabId: 1, baseExtras: null, extras: null })
})

test('chat removal is explicit and carries its observed binding', () => {
  assert.deepEqual(mainWindowTabContextArgument(1, { radius: { chat: { conversationId: 'old' } } }, {}),
    { tabId: 1, baseExtras: null, extras: null, baseChat: { conversationId: 'old' }, chat: null })
})
