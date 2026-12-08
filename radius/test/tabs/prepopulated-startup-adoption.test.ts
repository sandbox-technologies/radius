import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

// Exercise the standalone (non-main-owned) startup effect's early branch,
// including its one-shot guard. Managed cached attachment has separate coverage.
const source = readFileSync(new URL('../../src/renderer/features/tabs/hooks/use-contentview-runtime.ts', import.meta.url), 'utf8')
const tree = ts.createSourceFile('runtime.ts', source, ts.ScriptTarget.Latest, true)
let callback: ts.ArrowFunction | undefined
function visit(node: ts.Node): void {
  if (ts.isCallExpression(node) && node.expression.getText(tree) === 'React.useEffect') {
    const candidate = node.arguments[0]
    if (candidate && ts.isArrowFunction(candidate)
      && candidate.getText(tree).includes('consumeInitialTabSessionSnapshot()')) callback = candidate
  }
  ts.forEachChild(node, visit)
}
visit(tree)
assert(callback, 'Locate the real startup adoption effect')
const code = ts.transpileModule(`(${callback.getText(tree)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

function fixture(managedCount: number, hasLayout: boolean, adoptionAvailable = true) {
  const handles = [1, 2, 3].map(id => ({ id }))
  const snapshot = { handles, ids: [1, 2, 3], states: [], groups: [{ id: 7 }, { id: 8 }], revision: 4 }
  const attempts: unknown[][] = []
  const ref = { current: false }
  const context = {
    enabled: true, webContentsReady: true,
    isMainOwnedWindow: () => false,
    window: { browserShell: { hasPendingTabTearOut: () => false } },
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
  }
  return { attempts, handles, effect: vm.runInNewContext(code, context) as () => void }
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
