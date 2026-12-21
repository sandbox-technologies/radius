import assert from 'node:assert/strict'
import test from 'node:test'
import { runStartupRestore, type StartupRestoreDeps } from '../../src/renderer/features/tabs/lib/startup-restore.ts'

for (const empty of [false, true]) test(`managed startup attaches a cached projection without legacy bootstrap, empty=${empty}`, () => {
  const native = { ids: empty ? [] : [12, 11], handles: empty ? [] : [{ id: 12 }, { id: 11 }],
    states: [{ id: 11, metadata: { chat: { conversationId: 'native-conversation' } } }, { id: 12 }] }
  const calls: unknown[] = []
  const didAttemptRestoreRef = { current: false }
  const forbidden = new Proxy({}, { get: (_target, name) => { throw Error('Legacy dependency read: ' + String(name)) } })
  const run = () => runStartupRestore({
    enabled: true, webContentsReady: true, didAttemptRestoreRef,
    hasPendingTabTearOut: () => false,
    isMainOwnedWindow: () => true, getWindowSession: () => ({ getNativeSnapshot: () => native }),
    rendererTabContentRuntimeService: {
      isTearOutSourceClosePending: () => false,
      adoptStartupTabSession: (handles: unknown, ...extra: unknown[]) => {
        assert.equal(handles, native.handles)
        assert.deepEqual(extra, [], 'never replay saved props over the window session')
        calls.push('adopt'); return { nativeSnapshot: native }
      },
    },
    chatRestoreMetadataFromNativeMetadata: (metadata?: { chat?: unknown }) => metadata?.chat,
    onRestoredTabSnapshotEntries: (entries: unknown) => { calls.push(JSON.parse(JSON.stringify(entries))) },
    onRestoreSnapshotConsumed: () => { calls.push('consumed') },
    manager: forbidden, workspaceModel: forbidden, browserPresentation: forbidden,
    getWebContentsNamespace: () => { assert.fail('managed startup must not make a synchronous native window read') },
    consumeInitialTabSessionSnapshot: () => { assert.fail('saved restore policy belongs to main') },
    restoreSnapshot: { tabs: [{ id: 'stale' }] },
  } as unknown as StartupRestoreDeps)
  run()
  assert.equal(didAttemptRestoreRef.current, true)
  assert.deepEqual(calls, ['adopt', empty ? [] : [{ tabId: 12 }, { tabId: 11, chat: { conversationId: 'native-conversation' } }], 'consumed'])
  run()
  assert.equal(calls.length, 3, 'a later render does not repeat startup adoption')
})
