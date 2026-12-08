import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'

// Execute the actual fork namespace method with a deterministic transport.
// This verifies API routing/results, not Chromium prompt UI acceptance.
const engineRoot = process.env.INSPECTOR_ELECTRON_SRC_ROOT
const source = engineRoot
  ? readFileSync(resolve(engineRoot, 'electron/lib/renderer/web-contents/web-contents.ts'), 'utf8')
  : ''
const start = source.indexOf('  async closeTabs(')
const end = source.indexOf('  async closeActiveTab(', start)
if (engineRoot) assert(start >= 0 && end > start)
const code = ts.transpileModule(
  'module.exports = { ' + source.slice(start, end) + ' }',
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText

function fixture(reply = {
  closedTabIds: [1, 2], closedReasons: ['stashed-for-restore', 'destroyed'],
  blockedTabId: -1, reason: '', activeTabId: 3, revision: 11, layoutRevision: 5,
}) {
  const calls: Array<{ name: string; args: unknown[] }> = []
  const destroyed: number[] = []
  const handles = [1, 2, 3].map(id => ({
    id, _markDestroyedFromNativeClose: () => destroyed.push(id),
    close: async () => { throw new Error('must use browser-owned batch') },
  }))
  const snapshot = { ids: [3], states: [], revision: 11, layoutRevision: 5, activeTabId: 3 }
  const module = { exports: {} as { closeTabs: (
    tabs: readonly number[], options: BrowserShellElectronWebContentsCloseTabsOptions,
  ) => Promise<BrowserShellElectronWebContentsCloseTabsResult> } }
  const binding = {
    getAllInCurrentWindow: () => [1, 2, 3],
    closeTabsFastIfNoBeforeUnload: (...args: unknown[]) => {
      calls.push({ name: 'fast', args })
      return { ...reply, closedTabIds: [], blockedTabId: 1, reason: 'beforeunload-required' }
    },
    closeTabsWithBeforeUnload: async (...args: unknown[]) => {
      calls.push({ name: 'prompt', args })
      return reply
    },
  }
  runInNewContext(code, {
    module, Map, Set, Object, Number,
    wcIdFromRef: (value: number | { id: number }) => typeof value === 'number' ? value : value.id,
    handleFromRef: (value: number | { id: number }) => handles.find(h => h.id === (typeof value === 'number' ? value : value.id)),
    getBinding: () => binding,
    validateExpectedCurrentWindowRevision: () => {},
    validateExpectedCurrentWindowLayoutRevision: () => {},
    normalizeCurrentWindowOperationCause: (cause: unknown) => cause,
    stringifyCurrentWindowOperationCause: JSON.stringify,
    traceProjectGroupOrder: () => {},
    normalizeCurrentWindowWebContentsIds: (ids: number[]) => ids,
    tabCommandErrorCode: (reason: string) => reason.includes('stale') ? 'REVISION_CONFLICT' : 'OTHER',
    tabCommandError: (reason: string) => new Error(reason),
    webContentsNowMs: () => 10,
    readNativeCloseAck: (reply: unknown) => reply,
    currentWindowHandles: () => [handles[2]],
    createCurrentWindowSnapshot: () => snapshot,
    commitAndEmitCurrentWindowSnapshot: () => snapshot,
  })
  return { run: module.exports.closeTabs, calls, destroyed }
}

test('fenced batch close honors waitForBeforeUnload instead of returning the fast precheck', { skip: !engineRoot }, async () => {
  const f = fixture()
  const result = await f.run([1, 2, 1], { waitForBeforeUnload: true, expectedRevision: 10, expectedLayoutRevision: 4, nextActiveTab: 3 })
  assert.deepEqual(f.calls.map(c => c.name), ['prompt'])
  assert.deepEqual(Array.from(f.calls[0].args[0] as number[]), [1, 2])
  assert.deepEqual(f.calls[0].args.slice(2), [3, 10, 4])
  assert.deepEqual(Array.from(result.closedTabIds), [1, 2])
  assert.equal(result.blockedTabIds.length, 0)
  assert.deepEqual(f.destroyed, [1, 2])
  assert.deepEqual(result.snapshot.ids, [3])
})

test('cancelled prompt preserves the closed prefix and does not retry the blocked member', { skip: !engineRoot }, async () => {
  const f = fixture({ closedTabIds: [1], closedReasons: ['destroyed'], blockedTabId: 2,
    reason: 'beforeunload-cancelled', activeTabId: 2, revision: 11, layoutRevision: 5 })
  const result = await f.run([1, 2, 3], { waitForBeforeUnload: true, expectedRevision: 10 })
  assert.deepEqual(f.calls.map(c => c.name), ['prompt'])
  assert.deepEqual(Array.from(result.closedTabIds), [1])
  assert.deepEqual(Array.from(result.blockedTabIds), [2])
  assert.equal(result.results[2].reason, 'beforeunload-cancelled')
  assert.deepEqual(f.destroyed, [1])
})

test('browser-process revision rejection remains an error with no fallback close', { skip: !engineRoot }, async () => {
  const f = fixture({ closedTabIds: [], closedReasons: [], blockedTabId: 1,
    reason: 'Tab strip close expected revision is stale', activeTabId: 3, revision: 11, layoutRevision: 5 })
  await assert.rejects(f.run([1, 2], { waitForBeforeUnload: true, expectedRevision: 10 }), /stale/)
  assert.deepEqual(f.calls.map(c => c.name), ['prompt'])
  assert.deepEqual(f.destroyed, [])
})

test('explicit no-beforeunload fast close keeps its compact fast transport', { skip: !engineRoot }, async () => {
  const f = fixture()
  const result = await f.run([1], { waitForBeforeUnload: false, chromePhase: 'fast-if-no-beforeunload', expectedRevision: 10 })
  assert.deepEqual(f.calls.map(c => c.name), ['fast'])
  assert.deepEqual(Array.from(result.blockedTabIds), [1])
})
