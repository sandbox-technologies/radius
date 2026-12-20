import assert from 'node:assert/strict'
import test from 'node:test'
import { runStartupRestore, type StartupRestoreDeps } from '../../src/renderer/features/tabs/lib/startup-restore.ts'

// Exercise the standalone (non-main-owned) startup branch, including its one-shot guard.
// Managed cached attachment has separate coverage.
function fixture(managedCount: number, hasLayout: boolean, adoptionAvailable = true) {
  const handles = [1, 2, 3].map(id => ({ id }))
  const snapshot = { handles, ids: [1, 2, 3], states: [], groups: [{ id: 7 }, { id: 8 }], revision: 4 }
  const attempts: unknown[][] = []
  const ref = { current: false }
  const context = {
    enabled: true, webContentsReady: true,
    isMainOwnedWindow: () => false,
    hasPendingTabTearOut: () => false,
    rendererTabContentRuntimeService: {
      isTearOutSourceClosePending: () => false,
      adoptStartupTabSession: (...args: unknown[]) => { attempts.push(args); return adoptionAvailable ? { nativeSnapshot: snapshot } : null },
    },
    didAttemptRestoreRef: ref,
    manager: { size: () => managedCount, list: () => handles.slice(0, managedCount) },
    workspaceModel: { getLatest: () => ({ groups: [], splits: { slots: hasLayout ? [{}] : [] } }) },
    getWebContentsNamespace: () => ({ getCurrentWindowSnapshot: () => snapshot }),
    recordBenchmarkEvent: () => {},
    warmRestoredTabFavicons: () => {},
    faviconTabsFromNativeSnapshot: () => [],
    foldCommittedNativeSnapshotRef: { current: () => {} },
    consumeInitialTabSessionSnapshot: () => { throw new Error('Do not replay a stale session over committed native state') },
  } as unknown as StartupRestoreDeps
  return { attempts, handles, effect: () => runStartupRestore(context) }
}

for (const managedCount of [1, 3]) for (const hasLayout of [false, true]) {
  test(`prepopulated startup adopts all native handles once (${managedCount} managed, layout=${hasLayout})`, () => {
    const f = fixture(managedCount, hasLayout)
    f.effect()
    assert.equal(f.attempts.length, 1, 'Existing native layout must not bypass empty-project startup adoption')
    assert.deepEqual(f.attempts[0], [f.handles], 'Adopt authoritative native handles without replaying persisted positional metadata')
    f.effect()
    assert.equal(f.attempts.length, 1, 'Later effects must not resurrect a deleted project sidecar')
  })
}

test('prepopulated startup fails explicitly when native adoption is unavailable', () => {
  const f = fixture(1, true, false)
  assert.throws(() => f.effect(), /native startup restore adoption service was unavailable/)
})
