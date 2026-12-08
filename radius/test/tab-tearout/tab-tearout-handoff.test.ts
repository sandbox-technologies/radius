import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

function readRuntimeSource(): string {
  const repoRoot = resolve(import.meta.dirname, '../..')
  return readFileSync(
    resolve(repoRoot, 'src/renderer/features/tabs/hooks/use-contentview-runtime.ts'),
    'utf8',
  )
}

function readTearOutServiceSource(): string {
  const repoRoot = resolve(import.meta.dirname, '../..')
  return readFileSync(
    resolve(repoRoot, 'src/renderer/features/tabs/runtime/renderer-tab-tear-out-service.ts'),
    'utf8',
  )
}

function readTearOutAdoptionServiceSource(): string {
  const repoRoot = resolve(import.meta.dirname, '../..')
  return readFileSync(
    resolve(repoRoot, 'src/renderer/features/tabs/runtime/renderer-tab-tear-out-adoption-service.ts'),
    'utf8',
  )
}

function readMainTearOutSource(): string {
  const repoRoot = resolve(import.meta.dirname, '../..')
  return readFileSync(
    resolve(repoRoot, 'src/main/features/tabs/tab-tearout.ts'),
    'utf8',
  )
}

function readTearOutTargetSource(): string {
  const repoRoot = resolve(import.meta.dirname, '../..')
  return readFileSync(
    resolve(repoRoot, 'src/main/features/tabs/tab-tearout-target.ts'),
    'utf8',
  )
}

function readSidebarOverlayBridgeSource(): string {
  const repoRoot = resolve(import.meta.dirname, '../..')
  return readFileSync(
    resolve(repoRoot, 'src/main/features/sidebar/native-sidebar-overlay-bridge.ts'),
    'utf8',
  )
}

function readSidebarOverlayAddonSource(): string {
  const repoRoot = resolve(import.meta.dirname, '../..')
  return readFileSync(
    resolve(repoRoot, 'native/macos-sidebar-overlay/src/sidebar_overlay_bridge.mm'),
    'utf8',
  )
}

function readRendererGlobalsSource(): string {
  const repoRoot = resolve(import.meta.dirname, '../..')
  return readFileSync(resolve(repoRoot, 'src/renderer/global.d.ts'), 'utf8')
}

function sliceBetween(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker)
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`)
  return source.slice(start, end)
}

test('single-tab tear-out target adoption delegates to one atomic native transfer', () => {
  const runtimeSource = readRuntimeSource()
  const serviceSource = readTearOutAdoptionServiceSource()
  const adoptionSource = sliceBetween(
    serviceSource,
    '  private adoptTabBlock(',
    '  private foldTargetCommit(',
  )

  assert.match(adoptionSource, /binding\.nativeWindow\.transferTabsIntoCurrentWindow\(/)
  assert.match(adoptionSource, /pending\.tab\.webContentsId/)
  assert.match(adoptionSource, /expectedRevision: targetSnapshot\.revision/)
  assert.match(adoptionSource, /expectedSourceRevision: pending\.sourceRevision/)
  assert.match(adoptionSource, /replaceCurrentTabs/)
  assert.match(adoptionSource, /activeTab:/)
  assert.match(adoptionSource, /layout: targetLayout/)
  assert.match(adoptionSource, /runtime\.transfer-pending-tearout-tab/)
  assert.match(adoptionSource, /snapshot: transferred\.snapshot/)
  assert.match(serviceSource, /onTabTearOutPendingAdoption/)
  assert.match(serviceSource, /hasPendingTabTearOut/)
  assert.match(serviceSource, /this\.consumeAvailableForOwner\(owner\)/)
  assert.doesNotMatch(runtimeSource, /consumePendingTearOutAdoption/)
  assert.doesNotMatch(runtimeSource, /adoptPendingTearOutTab/)
  assert.doesNotMatch(adoptionSource, /tabSlotsFromTabIds/)
  assert.doesNotMatch(adoptionSource, /tabManager\.move/)
  assert.doesNotMatch(adoptionSource, /applyTabTransaction/)
  assert.doesNotMatch(adoptionSource, /adoptTabsIntoCurrentWindow/)
})

test('renderer globals expose the complete atomic cross-window transfer contract', () => {
  const globalsSource = readRendererGlobalsSource()
  const optionsSource = sliceBetween(
    globalsSource,
    '  interface BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowOptions {',
    '  interface BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowResult',
  )

  for (const field of [
    'index?: number',
    'expectedRevision?: number',
    'expectedSourceRevision?: number',
    'replaceCurrentTabs?: boolean',
    'activeTab?: BrowserShellElectronWebContentsRef',
    'group?: {',
    'layout?: BrowserShellElectronWebContentsTabLayoutState',
    'cause?: BrowserShellElectronWebContentsCurrentWindowOperationCauseInput',
  ]) {
    assert.match(optionsSource, new RegExp(field.replace(/[?{}]/g, '\\$&')))
  }
  assert.match(
    globalsSource,
    /transferTabsIntoCurrentWindow\([\s\S]*?BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowResult/,
  )
  const adoptionSource = readTearOutAdoptionServiceSource()
  assert.match(adoptionSource, /this\.observeMainCommit\(binding, pending\)/)
  assert.match(adoptionSource, /nativeCommitted|nativeCommit/)
})

test('native target sidebars own tear-out geometry and phantom presentation', () => {
  const mainSource = readMainTearOutSource()
  const targetSource = readTearOutTargetSource()
  const overlayBridgeSource = readSidebarOverlayBridgeSource()
  const overlayAddonSource = readSidebarOverlayAddonSource()
  const publishSource = sliceBetween(
    mainSource,
    'function publishTearOutTargetPresentation(',
    'export function queuePendingTabAdoption(',
  )
  const hitTestSource = sliceBetween(
    mainSource,
    '  function hitTestTargetWindow(',
    '  function watchAdoptionTarget(',
  )

  assert.match(mainSource, /getNativeBrowserShellTearOutTargetLayout/)
  assert.match(mainSource, /updateNativeBrowserShellTearOutTarget/)
  assert.match(publishSource, /nativeLayout !== undefined/)
  assert.match(publishSource, /const handled = updateNativeBrowserShellTearOutTarget/)
  assert.match(publishSource, /setNativeTargetOverlaySession\(event\.previewSessionId, true\)/)
  assert.match(publishSource, /setNativeTargetOverlaySession\(event\.previewSessionId, false\)/)
  assert.match(overlayBridgeSource, /setSuppressedForNativeTarget/)
  assert.match(overlayAddonSource, /applyNativeTargetSuppression/)
  assert.match(overlayAddonSource, /setSidebarOverlaySuppressedForNativeTarget/)
  assert.match(hitTestSource, /nativeLayout === undefined/)
  assert.match(hitTestSource, /return cached\.layout/)
  assert.match(hitTestSource, /if \(!layout\) continue/)
  assert.match(hitTestSource, /hitTestTearOutTargetLayout\(layout, pointer\)/)
  assert.match(targetSource, /tabInsertionIndexForTearOutTarget\(layout, insertionIndex\)/)
  assert.match(mainSource, /insertionIndex: crossWindowHover\.tabInsertionIndex/)
})

test('new-window single-tab tear-out delegates prewarm replacement to the atomic primitive', () => {
  const serviceSource = readTearOutAdoptionServiceSource()
  const adoptionSource = sliceBetween(
    serviceSource,
    '  private adoptTabBlock(',
    '  private foldTargetCommit(',
  )

  assert.match(adoptionSource, /const replaceCurrentTabs = pending\.insertionIndex === undefined/)
  assert.match(adoptionSource, /replaceCurrentTabs,/)
  assert.doesNotMatch(adoptionSource, /tabManager\.close/)
  assert.doesNotMatch(adoptionSource, /closePrewarmedTargetHandles/)
})

test('committed tear-out windows start empty and pending ownership suppresses automatic new-tab creation', () => {
  const mainSource = readMainTearOutSource()
  const helperSource = sliceBetween(
    mainSource,
    '      const targetWindow = createWindow({',
    '      if (transferNative) await commitNativeAdoption',
  )

  assert.match(helperSource, /browserTabSessionWindow:/)
  assert.match(helperSource, /version: 3/)
  assert.match(helperSource, /tabs: \[\], groups: \[\], activeTabId: null/)
  assert.match(helperSource, /profileId: session\.sourceProfileId \?\? undefined/)
  assert.match(helperSource, /beforeLoad:/)
  assert.match(helperSource, /pendingAdoptions\.set\(targetWindow\.id/)
  const main = readFileSync(resolve(import.meta.dirname, '../../src/main/index.ts'), 'utf8')
  assert.match(main, /initializeEmptyWindow: chromeStyle === 'browser' && !hasPendingTabTearOut\(createdWindow\.id\)/)
})

test('single-tab tear-out folds active tab, groups, and split layout from the native snapshot', () => {
  const serviceSource = readTearOutAdoptionServiceSource()
  const snapshotSource = sliceBetween(
    serviceSource,
    '  private foldTargetCommit(',
    '  private rememberCompletedTransfer(',
  )

  assert.match(snapshotSource, /binding\.tabManager\.adopt\(handle\)/)
  assert.match(snapshotSource, /binding\.tabManager\.foldNativeSnapshotOrder\(nativeSnapshot\.ids, snapshotHandles\)/)
  assert.match(
    snapshotSource,
    /activeTabIdFromSnapshot\(\s*nativeSnapshot,\s*focusedLeaf\(previous\.splits\)\?\.tabId \?\? null,\s*\)/,
  )
  assert.match(snapshotSource, /statesById: new Map\(nativeSnapshot\.states\.map/)
  assert.match(snapshotSource, /cloneTabSlotsState\(nativeSnapshot\.layout as TabSlotsState\)/)
  assert.match(snapshotSource, /setActiveTab\(layoutBase, activeTabId\)/)
  assert.match(snapshotSource, /buildTabGroupsFromNativeSnapshots\(/)
  assert.match(snapshotSource, /mergeNativeAndProductTabGroups\(/)
  assert.match(snapshotSource, /foldNativeCommit\([\s\S]*?\{ groups, splits \}\)/)
  assert.doesNotMatch(snapshotSource, /presentTargetProjection|refreshTabPresentation/)
})

test('external pending adoption reveals a hidden standalone window only after renderer adoption', () => {
  const tearOutSource = readMainTearOutSource()
  const adoptedHandlerSource = sliceBetween(
    tearOutSource,
    'ipcMain.handle(TEAROUT_TARGET_ADOPTED_CHANNEL',
    'ipcMain.handle(TEAROUT_CONSUME_PENDING_CHANNEL',
  )

  assert.match(adoptedHandlerSource, /request\.previewSessionId\.startsWith\('external:'\)/)
  assert.match(adoptedHandlerSource, /BrowserWindow\.fromWebContents\(event\.sender\)/)
  assert.match(adoptedHandlerSource, /pending\.previewSessionId !== request\.previewSessionId/)
  assert.match(adoptedHandlerSource, /pending\.transferToken !== request\.transferToken/)
  assert.match(adoptedHandlerSource, /!adoptingWindow\.isVisible\(\)/)
  assert.match(adoptedHandlerSource, /adoptingWindow\.show\(\)/)
})

test('pending adoption remains recoverable until the owner-checked target acknowledgement', () => {
  const tearOutSource = readMainTearOutSource()
  const consumeSource = sliceBetween(
    tearOutSource,
    'ipcMain.handle(TEAROUT_CONSUME_PENDING_CHANNEL',
    'ipcMain.on(TEAROUT_HAS_PENDING_CHANNEL',
  )
  const adoptedSource = sliceBetween(
    tearOutSource,
    'ipcMain.handle(TEAROUT_TARGET_ADOPTED_CHANNEL',
    'ipcMain.handle(TEAROUT_CONSUME_PENDING_CHANNEL',
  )

  assert.match(consumeSource, /const pending = pendingAdoptions\.get\(window\.id\) \?\? null/)
  assert.match(consumeSource, /return pending/)
  assert.doesNotMatch(consumeSource, /pendingAdoptions\.delete/)
  assert.match(adoptedSource, /pendingAdoptions\.get\(adoptingWindow\.id\)/)
  assert.match(adoptedSource, /expectedAdoptingWindowId/)
  assert.match(adoptedSource, /pendingAdoptions\.delete\(adoptingWindow\.id\)/)
})

test('main preserves source revision and split layout in both pending-adoption routes', () => {
  const tearOutSource = readMainTearOutSource()
  const commitSource = sliceBetween(
    tearOutSource,
    '  async function commitPreview(',
    'ipcMain.handle(TEAROUT_TARGET_ADOPTED_CHANNEL',
  )

  assert.equal((commitSource.match(/layout: request\.layout/g) ?? []).length, 2)
  assert.equal((commitSource.match(/sourceRevision: request\.sourceRevision/g) ?? []).length, 2)
})

test('contentview runtime uses the handoff path instead of the old disabled cancel fallback', () => {
  const runtimeSource = readRuntimeSource()
  const serviceSource = readTearOutServiceSource()
  const commitSource = sliceBetween(
    serviceSource,
    '  readonly commitTabTearOut = async (',
    '  readonly commitTabGroupTearOut = async (',
  )

  assert.doesNotMatch(commitSource, /binding\.tabManager\.removeWithoutDestroy\(handle\)/)
  assert.match(commitSource, /binding\.browserShell\.commitTabTearOut\(\{/)
  assert.match(commitSource, /sourceRevision: workspace\.nativeRevision/)
  assert.match(commitSource, /layout: transferLayout/)
  assert.match(commitSource, /tab: tabSnapshot/)
  assert.doesNotMatch(commitSource, /cancelTabTearOutPreview/)
  assert.doesNotMatch(commitSource, /tab tear-out commit is disabled/)
  assert.match(
    runtimeSource,
    /const commitTabTearOut = rendererTabContentRuntimeService\.commitTabTearOut/,
  )
  assert.match(commitSource, /Keep the live handle/)
})

test('group tear-out target adoption uses one atomic transfer with group identity', () => {
  const serviceSource = readTearOutAdoptionServiceSource()
  const groupSource = sliceBetween(
    serviceSource,
    '  private adoptGroup(',
    '  private adoptTabBlock(',
  )

  assert.match(groupSource, /transferTabsIntoCurrentWindow\(webContentsIds/)
  assert.match(groupSource, /groupId: pendingGroup\.nativeGroupId/)
  assert.match(groupSource, /nativeTabGroupTitleProperties\(groupRecord, \[\.\.\.binding\.workspaceModel\.getLatest\(\)\.groups, groupRecord\]\)/)
  assert.match(groupSource, /runtime\.transfer-pending-tearout-group/)
  assert.match(groupSource, /snapshot: transferred\.snapshot/)
  assert.doesNotMatch(groupSource, /tabManager\.open\(/)
  assert.doesNotMatch(groupSource, /initialObservedState/)
  assert.doesNotMatch(groupSource, /moveTabGroupToCurrentWindow/)
  assert.doesNotMatch(groupSource, /applyTabTransaction/)
})

test('group tear-out new-window adoption delegates prewarm replacement to the atomic primitive', () => {
  const serviceSource = readTearOutAdoptionServiceSource()
  const groupSource = sliceBetween(
    serviceSource,
    '  private adoptGroup(',
    '  private adoptTabBlock(',
  )

  assert.match(groupSource, /const replaceCurrentTabs = pending\.insertionIndex === undefined/)
  assert.match(groupSource, /replaceCurrentTabs,/)
  assert.doesNotMatch(groupSource, /tabManager\.close/)
  assert.doesNotMatch(groupSource, /closePrewarmedTargetHandles/)
})

test('group tear-out retains live handles until a native transfer commits', () => {
  const serviceSource = readTearOutServiceSource()
  const detachSource = sliceBetween(
    serviceSource,
    '  readonly commitTabGroupTearOut = async (',
    '  private buildTabSnapshot(',
  )

  assert.doesNotMatch(detachSource, /binding\.tabManager\.removeWithoutDestroy\(handle\)/)
  assert.doesNotMatch(detachSource, /removeTabFromSlots\(nextSplits, tabId\)/)
  assert.doesNotMatch(detachSource, /tabManager\.close\(handle\)/)
  assert.doesNotMatch(detachSource, /window\.close\(\)/)
  assert.match(detachSource, /const closeSourceWindow = !targetSpaceId && binding\.tabManager\.list\(\)/)
  assert.match(detachSource, /this\.sourceClosePending = closeSourceWindow/)
  assert.match(detachSource, /closeSourceWindow,/)
  assert.match(detachSource, /sourceRevision: workspace\.nativeRevision/)
})
