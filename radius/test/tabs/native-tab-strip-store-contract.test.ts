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
  assert.notEqual(start, -1, 'missing start marker: ' + startMarker)
  const end = source.indexOf(endMarker, start)
  assert.notEqual(end, -1, 'missing end marker: ' + endMarker)
  return source.slice(start, end)
}

function assertIncludes(source: string, needle: string, message?: string): void {
  assert.notEqual(source.indexOf(needle), -1, message ?? 'missing source fragment: ' + needle)
}

function assertNotIncludes(source: string, needle: string, message?: string): void {
  assert.equal(source.indexOf(needle), -1, message ?? 'unexpected source fragment: ' + needle)
}

function assertOrder(source: string, markers: string[], message: string): void {
  let previous = -1
  for (const marker of markers) {
    const index = source.indexOf(marker)
    assert.notEqual(index, -1, message + ': missing ' + marker)
    assert.ok(index > previous, message + ': out of order ' + marker)
    previous = index
  }
}

test('fork exposes the chrome-tuple tab-strip store with stable snapshot semantics', () => {
  const source = readWorkspaceFile('electron-dev/src/electron/lib/renderer/web-contents/web-contents.ts')

  assert.match(source, /export interface WebContentsTabStripSnapshot \{/)
  assert.match(source, /const tabStripStoreListeners = new Set<\(\) => void>\(\)/)
  assert.match(source, /get tabStripStore\(\)/)

  const update = sliceBetween(source, 'function updateTabStripStore', 'const tabStripStore = {')
  assert.match(update, /if \(next\.revision < previous\.revision\) return/)
  assert.match(update, /const candidateActive = next\.activeTabId \?\? previous\.activeTabId/)
  assert.doesNotMatch(update, /ids\[0\]/)
  assert.match(update, /tabStripSnapshot = \{/)

  const dispatch = sliceBetween(
    source,
    'function dispatchCurrentWindowWebContentsListeners',
    'function makeCurrentWindowChangedDetails',
  )
  assert.match(dispatch, /updateTabStripStore\(\{/)

  const transaction = sliceBetween(
    source,
    '  applyTabTransaction(transaction: WebContentsTabTransaction): WebContentsTabTransactionResult {',
    '  getTabLayout(anchor?: WebContentsRef): WebContentsTabLayoutState {',
  )
  assert.match(transaction, /updateTabStripStoreFromSnapshot\(snapshot\)/)
})

test('Radius declares the native tab-strip store on the webContents namespace', () => {
  const source = readRepoFile('src/renderer/global.d.ts')
  assert.match(source, /readonly tabStripStore: \{/)
  assert.match(source, /getSnapshot\(\): \{/)
  assert.match(source, /activeTabId: number \| null/)
})

test('native selection is authoritative for active and highlighted state', () => {
  const holder = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.cc',
  )

  const currentActive = sliceBetween(
    holder,
    'int32_t WebContentsHolder::CurrentWindowActiveWcIdForEmbedder',
    'void WebContentsHolder::EnsureHighlightedForEmbedder',
  )
  assertIncludes(currentActive, 'GetTabStripSelectionSnapshotForEmbedder')
  assertIncludes(currentActive, 'selection_snapshot->active_wc_id')
  assertNotIncludes(currentActive, 'highlighted()')

  const selectionEffects = sliceBetween(
    holder,
    'bool WebContentsHolder::ApplyTabStripModelSelectionSideEffects(',
    'bool WebContentsHolder::ApplyTabStripModelSelectionStateDeferred(',
  )
  assertOrder(
    selectionEffects,
    ['highlighted_ = selected;', 'PushActiveTabLiveState();'],
    'publish selection only after updating the local highlight',
  )
  const liveState = sliceBetween(
    holder,
    'void WebContentsHolder::PushActiveTabLiveState()',
    'void WebContentsHolder::PushAutoDiscardableLiveState()',
  )
  assertIncludes(liveState, 'GetPresentationTarget(web_contents_.get())')
  // A retained Space can preserve its selection without being foreground.
  assertIncludes(
    liveState.replace(/\s+/g, ''),
    'SetIsActiveTab(web_contents_,highlighted_&&(!presentation||!presentation->window||presentation->active))',
  )
  assertIncludes(selectionEffects, 'FocusTabLayoutForEmbedder(')
  assertNotIncludes(selectionEffects, 'SetHighlighted(')
})

test('each live browser tab has one native owner and detached ownership is holder-local', () => {
  const holder = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.cc',
  )
  const header = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.h',
  )

  assertIncludes(header, 'Native tabs are owned by exactly one tabs::TabModel')
  assertIncludes(header, 'std::unique_ptr<tabs::TabModel> parked_owning_tab_model_;')
  assertNotIncludes(header, 'DetachedOwningTabModelsByHolderId')
  assertNotIncludes(holder, 'DetachedOwningTabModelsByHolderId')

  const close = sliceBetween(
    holder,
    'void WebContentsHolder::DestroyImpl(',
    'void WebContentsHolder::FinishDeferredGuestTeardown(',
  )
  assertOrder(
    close,
    [
      'CHECK_EQ(tab_strip_models.size(), 1u)',
      'tab_strip_model->DetachTabAtForInsertion(model_index);',
      'CHECK(detached_tab_model->OwnsWebContents());',
      'holder->ParkOwningTabModel(std::move(detached_tab_model));',
    ],
    'closing native tab ownership handoff',
  )
  assertNotIncludes(close, 'ReconcileLiveHolderTabsIntoModelForDestruction')
})

test('native order, pin, selection, and lifecycle paths have no holder-order authority', () => {
  const holder = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.cc',
  )
  const header = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.h',
  )

  assertNotIncludes(holder, 'TabOrderByEmbedder')
  assertNotIncludes(header, 'TabOrderByEmbedder')
  assertNotIncludes(holder, 'WriteTabOrderFallbackForEmbedder')
  assertNotIncludes(holder, 'ReconcileTabOrderForEmbedder')
  assertNotIncludes(holder, 'sync_order_fallback')

  const move = sliceBetween(
    holder,
    'bool WebContentsHolder::MoveToIndexWithTabStripModel(',
    'bool WebContentsHolder::SetPinnedWithTabStripModel(',
  )
  assertIncludes(move, 'tab_strip_model->MoveWebContentsAt(')
  assertIncludes(move, 'MirrorTabStripModelStateToHolders(')

  const pin = sliceBetween(
    holder,
    'bool WebContentsHolder::SetPinnedWithTabStripModel(',
    'bool WebContentsHolder::ActivateWithTabStripModel(',
  )
  assertIncludes(pin, 'tab_strip_model->SetTabPinned(')
  assertIncludes(pin, 'MirrorTabStripModelStateToHolders(')

  const activation = sliceBetween(
    holder,
    'bool WebContentsHolder::ActivateWithTabStripModel(',
    'bool WebContentsHolder::SetSelectionWithTabStripModel(',
  )
  assertIncludes(activation, 'tab_strip_model->ActivateTabAt(')
  assertIncludes(activation, 'ApplyTabStripModelSelectionSideEffects(')
})

test('session restore requires the authoritative native model and inserts every tab into it', () => {
  const holder = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.cc',
  )
  const restore = sliceBetween(
    holder,
    'WebContentsHolder::RestoreWindowSession(',
    'WebContentsHolder* WebContentsHolder::FromId(',
  )

  assertOrder(
    restore,
    [
      'BrowserContextForPartition(options.partition,',
      'EnsureAuthoritativeBrowserWindowForContext(embedder,',
      'authoritative_restore_browser->GetTabStripModel()',
      'const bool can_restore = restore_browser_context &&',
      'InsertHolderTabIntoModel(',
      'MirrorTabStripModelStateToHolders(',
    ],
    'native session restore',
  )
  assertNotIncludes(restore, 'TabOrderByEmbedder')
  assertNotIncludes(restore, 'WriteTabOrderFallbackForEmbedder')
  assertIncludes(restore, 'authoritativeTabStripModelUnavailable')
})

test('live group details come from TabGroupModel while sidecars represent only durable empty projects', () => {
  const holder = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.cc',
  )
  const header = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.h',
  )

  const sidecar = sliceBetween(
    header,
    'struct TabGroupSidecarEntry {',
    'static std::map<int32_t, TabGroupSidecarEntry>& TabGroupSidecarById();',
  )
  assertIncludes(sidecar, 'metadata_json')
  assertIncludes(sidecar, 'explicit_preserve_when_empty')
  assertIncludes(sidecar, 'preserved_empty_order_index')
  assertIncludes(sidecar, 'preserved_empty_window_id')
  assertNotIncludes(sidecar, 'unsupported_live_display')
  assertNotIncludes(sidecar, 'removed_event_')
  assertNotIncludes(sidecar, 'persistent_group_key')

  const details = sliceBetween(
    holder,
    'WebContentsHolder::BuildTabGroupDetails(int32_t group_id)',
    'base::Value::Dict WebContentsHolder::BuildTabGroupValue(',
  )
  assertOrder(
    details,
    [
      'ResolveSupportedLiveTabGroupModelData(group_id)',
      'ProjectSupportedLiveTabGroupDetailsFromResolvedModelData(',
      'TabGroupSidecarHasPreservedEmptyRecord(*sidecar_snapshot)',
    ],
    'live group before preserved-empty projection',
  )
  assertIncludes(details, 'Chromium has no empty TabGroup collection')
  assertNotIncludes(details, 'UnsupportedLive')
})

test('group enumeration merges native live collections with explicit empty project records', () => {
  const holder = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.cc',
  )
  const groups = sliceBetween(
    holder,
    'WebContentsHolder::GetTabGroupsForAnchor(int32_t anchor_wc_id)',
    'std::string WebContentsHolder::GetTabGroupMetadataJson(',
  )

  assertIncludes(groups, 'return GetTabGroupsForEmbedder(anchor->native_embedder_web_contents())')
  assertIncludes(groups, 'WebContentsHolder::GetTabGroupsForEmbedder(content::WebContents* embedder)')
  assertIncludes(groups, 'PeekNativeWindow(embedder)')
  assertIncludes(groups, 'browser->GetTabStripModel()')
  assertIncludes(groups, 'browser->GetSessionID().id()')
  assertIncludes(groups, 'tab_strip_model->GetTabGroupForTab(index)')
  assertIncludes(groups, 'native_group->visual_data()')
  assertIncludes(groups, 'entry.preserved_empty_window_id == window_id')
  assertIncludes(groups, 'entry.preserved_empty_browser_context == browser_context')
  assertIncludes(groups, 'TabGroupSidecarHasPreservedEmptyRecord(entry)')
  assertIncludes(groups, 'empty_group_ids.erase(holder->group_id())')
  assertNotIncludes(groups, 'GetExtensionTabGroupDetailsForBrowserContext(')
  assertIncludes(groups, 'Empty Sol project groups are semantic window records')
  assertNotIncludes(groups, 'FirstLiveHolderForTabGroupFromHolderFallback')
  const service = readWorkspaceFile('electron-dev/src/electron/shell/browser/api/electron_api_web_contents_service.cc')
  const projection = sliceBetween(service, 'base::Value::List CurrentWindowTabGroupsValue(', 'bool IsProjectGroupOrderTrace(')
  assertOrder(projection, [
    'GetTabGroupsForEmbedder(embedder)',
    'groups.Append(CurrentWindowTabGroupToValue(details))',
    'std::string CurrentWindowTabGroupsJson(',
    'JsonFromValue(base::Value(CurrentWindowTabGroupsValue(embedder)))',
  ], 'serialize the canonical group collection')
  assertNotIncludes(projection, 'GetIdsForEmbedder(')
})

test('live group mutations require Chromium and empty-project mutations stay sidecar-only', () => {
  const holder = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.cc',
  )

  const group = sliceBetween(
    holder,
    'bool WebContentsHolder::GroupTabs(',
    'bool WebContentsHolder::CreateEmptyTabGroup(',
  )
  assertIncludes(group, 'GetAuthoritativeTabStripModelForEmbedder(embedder)')
  assertIncludes(group, 'tab_strip_model->AddToGroupForRestore(')
  assertIncludes(group, 'MirrorTabStripModelGroupStateToHolders(')
  assertIncludes(group, 'Authoritative TabStripModel rejected the requested group mutation')
  assertNotIncludes(group, 'SetGroupId(group_id)')

  const ungroup = sliceBetween(
    holder,
    'bool WebContentsHolder::UngroupTabs(',
    'std::vector<WebContentsHolder::ExtensionTabGroupDetails>',
  )
  assertIncludes(ungroup, 'plan.tab_strip_model->RemoveFromGroup(plan.indices);')
  assertIncludes(ungroup, 'Authoritative TabStripModel rejected ungroup mutation')
  assertNotIncludes(ungroup, 'holder->SetGroupId(-1)')

  const move = sliceBetween(
    holder,
    'bool WebContentsHolder::MoveTabGroup(',
    'bool WebContentsHolder::DeleteTabGroup(',
  )
  assertIncludes(move, 'tab_strip_model->MoveGroupTo(')
  assertIncludes(move, 'Failed to move group with authoritative TabStripModel')
  assertNotIncludes(move, 'StageUnsupported')

  const remove = sliceBetween(
    holder,
    'bool WebContentsHolder::DeleteTabGroup(',
    'content::WebContents* WebContentsHolder::EmbedderForExtensionWindowId(',
  )
  assertIncludes(remove, 'Live tab group has no authoritative native collection')
  assertIncludes(remove, 'tab_strip_model->RemoveFromGroup(model_indices);')
  assertIncludes(remove, 'NotifyPreservedEmptyTabGroupDeleted(')
  assertNotIncludes(remove, 'holder->SetGroupId(-1)')

  const crossWindow = sliceBetween(
    holder,
    'bool WebContentsHolder::MoveTabGroupToEmbedder(',
    'bool WebContentsHolder::GroupExtensionTabs(',
  )
  assertIncludes(crossWindow, 'Tab group move requires authoritative TabStripModels')
  assertIncludes(crossWindow, 'source_model->DetachTabAtForInsertion(')
  assertIncludes(crossWindow, 'target_model->AddToGroupForRestore(')
  assertNotIncludes(crossWindow, 'SetEmbedderWebContents(target_embedder)')
})

test('persistent group identity is one canonical metadata marker', () => {
  const holder = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.cc',
  )

  const writeMarker = sliceBetween(
    holder,
    'std::string MetadataJsonWithPersistentTabGroupId(',
    'std::string PersistentTabGroupIdFromMetadataJson(',
  )
  assertIncludes(holder, 'kPersistentTabGroupMetadataKey[] = "electronPersistentTabGroup"')
  assertIncludes(writeMarker, 'marker.Set("id", persistent_group_id)')
  assertIncludes(writeMarker, 'root.Set(kPersistentTabGroupMetadataKey')

  const readMarker = sliceBetween(
    holder,
    'std::string PersistentTabGroupIdFromMetadataJson(',
    'bool MetadataRequestsPreserveWhenEmpty(',
  )
  assertIncludes(readMarker, 'FindDict(kPersistentTabGroupMetadataKey)')
  assertIncludes(readMarker, 'FindString("id")')

  const getter = sliceBetween(
    holder,
    'std::string WebContentsHolder::GetTabGroupPersistentKey(',
    'bool WebContentsHolder::UpdateTabGroup(',
  )
  assertIncludes(getter, 'PersistentTabGroupIdFromMetadataJson(metadata->metadata_json)')
  assertNotIncludes(holder, 'persistent_group_key')
})

test('native model observers publish structural changes; sidecar-only changes publish explicitly', () => {
  const holder = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/api/electron_api_web_contents_holder.cc',
  )
  const browserWindow = readWorkspaceFile(
    'electron-dev/src/electron/shell/browser/browser_window/electron_browser_window_interface.cc',
  )

  const observer = sliceBetween(
    browserWindow,
    'void ElectronBrowserWindowInterface::ScheduleCurrentWindowModelObserverEmit(',
    'void ElectronBrowserWindowInterface::OnTabStripModelDestroyed(',
  )
  assertOrder(observer, [
    '++native_model_revision_;',
    'NotifyNativePresentationChanged(change);',
    'ScheduleCurrentWindowWebContentsChanged(embedder);',
    'OnTabStripModelChanged(',
    'ScheduleCurrentWindowModelObserverEmit(observation);',
  ], 'publish native revision before deferred renderer notification and forward model changes')
  assertIncludes(observer, 'OnTabPinnedStateChanged(')
  assertIncludes(observer, 'TabGroupedStateChanged(')
  assertIncludes(observer, 'OnTabGroupChanged(')
  assert.match(observer, /ScheduleCurrentWindowModelObserverEmit\(\);/)

  for (const [startMarker, endMarker] of [
    [
      'bool WebContentsHolder::UngroupTabs(',
      'std::vector<WebContentsHolder::ExtensionTabGroupDetails>',
    ],
    [
      'bool WebContentsHolder::MoveTabGroupToEmbedder(',
      'bool WebContentsHolder::GroupExtensionTabs(',
    ],
  ] as const) {
    assertNotIncludes(
      sliceBetween(holder, startMarker, endMarker),
      'NotifyCurrentWindowWebContentsChanged(',
    )
  }

  const emptyCreate = sliceBetween(
    holder,
    'bool WebContentsHolder::CreateEmptyTabGroup(',
    'bool WebContentsHolder::UngroupTabs(',
  )
  assertIncludes(emptyCreate, 'NotifyPreservedEmptyTabGroupChanged(')
  assertIncludes(emptyCreate, 'NotifyCurrentWindowWebContentsChanged(embedder)')
})
