import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { electronSourceTest as test } from '../helpers/electron-source'

const repoRoot = resolve(import.meta.dirname, '../..')
const workspaceRoot = resolve(repoRoot, '..')
const electronSourceRoot = process.env.INSPECTOR_ELECTRON_SRC_ROOT

function readRepoFile(path: string): string {
  return readFileSync(resolve(repoRoot, path), 'utf8')
}

function readWorkspaceFile(path: string): string {
  const electronWorkspacePrefix = 'electron-dev/src/'
  if (electronSourceRoot && path.startsWith(electronWorkspacePrefix)) {
    return readFileSync(resolve(electronSourceRoot, path.slice(electronWorkspacePrefix.length)), 'utf8')
  }
  return readFileSync(resolve(workspaceRoot, path), 'utf8')
}

function sliceBetween(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`)
  return source.slice(start, end)
}

// Invariant under test: split members are always contiguous in the native
// strip order (a split occupies one logical strip position), and Radius tab
// traversal steps over slots — one stop per split — instead of raw strip ids.

test('fork splitTabs flattens the strip to slot-major order when a split forms', () => {
  const source = readWorkspaceFile('electron-dev/src/electron/lib/renderer/web-contents/web-contents.ts')
  const splitTabs = sliceBetween(source, '\n  splitTabs(', '\n  splitTabWithNewTab(')
  const compiler = sliceBetween(
    source,
    'function compileNativeTabStripTransactionPlan(',
    'function liveHandles()',
  )

  assert.match(splitTabs, /webContents\.applyTabTransaction\(\{/)
  assert.match(splitTabs, /type: 'splitTabs'/)
  assert.match(compiler, /stagedLayout = splitTabLayoutWithTab\(/)
  assert.match(compiler, /type: 'splitTabs'/)
  assert.match(compiler, /layoutJson: JSON\.stringify\(stagedLayout\)/)
  assert.ok(
    compiler.indexOf('stagedLayout = splitTabLayoutWithTab(') <
      compiler.indexOf("type: 'splitTabs'"),
    'splitTabs must stage slot-major layout before emitting the native command',
  )
})

test('fork placements snap to split-block boundaries', () => {
  const source = readWorkspaceFile('electron-dev/src/electron/lib/renderer/web-contents/web-contents.ts')

  // The snap helper exists and refuses to land strictly inside a split block.
  assert.match(source, /function snapPlacementIndexToSplitBlockBoundary\(/)
  assert.match(source, /function splitBlockSlotIdByTabId\(/)

  const resolvePlacement = sliceBetween(
    source,
    'function resolvePlacementIndex(',
    'function snapMoveToIndexTarget(',
  )
  // index / {index} placements snap forward past the block end.
  const indexSnaps = resolvePlacement.match(/snapPlacementIndexToSplitBlockBoundary\(/g) ?? []
  assert.ok(indexSnaps.length >= 3, 'index, before, and after placements must all snap')
  // before-style placements snap back to the block start.
  assert.match(resolvePlacement, /snapPlacementIndexToSplitBlockBoundary\(refIndex, baseHandles, 'backward'\)/)
  assert.match(resolvePlacement, /snapPlacementIndexToSplitBlockBoundary\(refIndex \+ 1, baseHandles\)/)

  // Adoption indexes (tear-out drops, popup insertion) respect the same
  // boundary rule.
  const fromId = sliceBetween(source, '\n  fromId(', '\n  fromIds(')
  assert.match(fromId, /snapPlacementIndexToSplitBlockBoundary\(options\.index, currentWindowHandles\(\)\)/)
  const fromIds = sliceBetween(source, '\n  fromIds(', 'getAll(options')
  assert.match(fromIds, /snapPlacementIndexToSplitBlockBoundary\(index, currentWindowHandles\(\)\)/)
})

test('Cmd+Shift+[/] traversal delegates slot stepping and focus memory to the fork', () => {
  const source = readRepoFile('src/renderer/features/tabs/context/tabs-context.tsx')
  const traversal = sliceBetween(
    source,
    'const switchToAdjacentTab',
    "useBrowserShortcut('tabs.new'",
  )
  const runtime = readRepoFile('src/renderer/features/tabs/hooks/use-contentview-runtime.ts')

  assert.match(traversal, /runtime\.switchToAdjacentTabSlot\(direction\)/)
  assert.doesNotMatch(traversal, /runtime\.tabSlots/)
  assert.doesNotMatch(traversal, /lastActiveTabIdBySlotIdRef/)
  assert.match(runtime, /activateAdjacentTabSlot\(/)
  assert.match(runtime, /recordBenchmarkDuration\(`\$\{benchmarkPrefix\}\.nativeActivation`/)
  assert.match(runtime, /commitTabSlotActivation\(\s*activationOutcome,\s*switchStartedAtMs,\s*'switchAdjacentTabSlot'/)
})

test('group-collapse adoption keeps split partners adjacent to their grouped anchor', () => {
  const source = readRepoFile('src/renderer/features/tabs/lib/toggle-tab-group-collapsed.ts')
  const toggle = sliceBetween(
    source,
    'export function toggleTabGroupCollapsed',
    'const previousGroups = tabGroupsRef.current',
  )

  assert.match(toggle, /findSlotContainingTab\(tabSlots, missingTabId\)/)
  assert.match(
    toggle,
    /index: anchorGroupIndex !== undefined \? anchorGroupIndex \+ 1 : group\.tabIds\.length/,
  )
  // The old end-of-group bulk append (which tore split blocks apart) is gone.
  assert.doesNotMatch(toggle, /tabs: missingSplitTabIds,/)
})

test('post-split group membership is folded from the committed native snapshot', () => {
  const runtime = readRepoFile('src/renderer/features/tabs/hooks/use-contentview-runtime.ts')
  const model = readRepoFile('src/renderer/features/tabs/workspace/tab-workspace-model.ts')
  const fold = sliceBetween(
    model,
    '  private foldCommittedSplitSnapshot(',
    '  /**\n   * Stage-B write-through pathfinder: rename a workspace group.',
  )

  assert.match(fold, /projectGroupsFromCommittedSnapshot\(snapshot, before\.groups\)/)
  assert.doesNotMatch(runtime, /addSplitPairToExistingGroup/)
  assert.doesNotMatch(runtime, /runtime\.add-split-pair-to-existing-group/)
})

test('session restore folds Electron order without a renderer-side split reorder repair', () => {
  const runtime = readRepoFile('src/renderer/features/tabs/hooks/use-contentview-runtime.ts')
  const restoreService = readRepoFile(
    'src/renderer/features/tabs/runtime/renderer-tab-session-restore-service.ts',
  )

  assert.doesNotMatch(runtime, /normalizeRestoredSplitBlockOrder/)
  assert.doesNotMatch(restoreService, /\.reorder\(/)
  assert.match(
    restoreService,
    /binding\.tabManager\.foldNativeSnapshotOrder\(restored\.snapshot\.ids, restored\.handles\)/,
  )
  assert.match(
    restoreService,
    /binding\.tabManager\.foldNativeSnapshotOrder\(\s*nativeSnapshot\.ids,/,
  )
})
