import type { TabSlotsState } from './tab-slots'
import type { PersistedTabChatRestoreMetadata, PersistedTabGroupsSnapshot, TabGroup } from '../groups/tab-groups'
import type { TabManager } from '@renderer/features/tabs/runtime/tab-manager'
import type { WebContentsObservedState } from './tab-manager'
import type { BrowserWebContentsHandle } from '../runtime/renderer-browser-tab-projector'
import type { BrowserShellTabSessionSnapshot } from '@shared/tabs/tab-session'

export type RestoredTabEntry = { tabId: number; chat?: PersistedTabChatRestoreMetadata }

type WorkspaceModel = ReturnType<typeof import('@renderer/features/tabs/workspace/tab-workspace-model').getRendererTabWorkspaceModel>
type ContentRuntimeService = typeof import('@renderer/features/tabs/runtime/renderer-tab-content-runtime-service').rendererTabContentRuntimeService

export type StartupRestoreDeps = {
  enabled: boolean
  webContentsReady: boolean
  initialUrl: string
  initialLoadUrl: string
  offTheRecord: boolean
  restoreSnapshot: PersistedTabGroupsSnapshot | null
  onRestoreSnapshotConsumed?: () => void
  onRestoredTabSnapshotEntries?: (entries: RestoredTabEntry[]) => void
  didAttemptRestoreRef: { current: boolean }
  tabGroupsRef: { current: readonly TabGroup[] }
  manager: TabManager
  workspaceModel: WorkspaceModel
  browserPresentation: { reset(state: unknown): void }
  rendererTabContentRuntimeService: ContentRuntimeService
  getWindowSession(): ReturnType<typeof import('@renderer/browser-runtime/window-session').getWindowSession>
  getWebContentsNamespace(): ElectronWebContentsNamespace
  getCurrentWindowWebContentsHandles(): readonly ElectronWebContents[] | null
  consumeInitialTabSessionSnapshot(): PersistedTabGroupsSnapshot | null
  parsePersistedSnapshotValue(value: unknown): PersistedTabGroupsSnapshot | null
  pinnedTabIdsFromNativeSnapshot(snapshot: unknown): number[]
  startImportedTabsRestoreProbe(
    snapshot: BrowserShellTabSessionSnapshot | null | undefined,
    handles: readonly ElectronWebContents[],
    activeTabId: number | null,
    source: string,
    observedState: (handle: ElectronWebContents) => WebContentsObservedState | undefined,
  ): void
  chatRestoreMetadataFromNativeMetadata(metadata: unknown): PersistedTabChatRestoreMetadata | undefined
  isNewtabUrl(url: string): boolean
  isChatPageUrl(url: string): boolean
  isMainOwnedWindow(): boolean
  hasPendingTabTearOut(): boolean
  recordBenchmarkEvent(name: string, payload?: unknown): void
  logSidebarDragDebug(event: string, payload?: unknown): void
  summarizeRuntimeTabIds(ids: readonly number[], limit?: number): unknown
  summarizeRuntimeTabGroups(groups: readonly TabGroup[], limit?: number): unknown
  scheduleActiveContentViewFocus(request: {
    focusMode?: string
    reason: string
    targetTabId?: number | null
    targetUrl?: string | null
  }): void
  stageActiveTabCursor(tabId: number | null): void
  foldWorkspaceSplits(slots: TabSlotsState): void
  foldWorkspaceGroups(groups: TabGroup[]): void
  setEditingTabGroupId(groupId: string | null): void
  EMPTY_TAB_SLOTS: TabSlotsState
  createInitialBrowserState(initialUrl: string): unknown
}

/** Adopt the session this window starts with: main-owned projection, prepopulated native tabs, or a bootstrapped empty window. */
export function runStartupRestore({
  enabled,
  webContentsReady,
  initialUrl,
  initialLoadUrl,
  offTheRecord,
  restoreSnapshot,
  onRestoreSnapshotConsumed,
  onRestoredTabSnapshotEntries,
  didAttemptRestoreRef,
  tabGroupsRef,
  manager,
  workspaceModel,
  browserPresentation,
  rendererTabContentRuntimeService,
  getWindowSession,
  getWebContentsNamespace,
  getCurrentWindowWebContentsHandles,
  consumeInitialTabSessionSnapshot,
  parsePersistedSnapshotValue,
  pinnedTabIdsFromNativeSnapshot,
  startImportedTabsRestoreProbe,
  chatRestoreMetadataFromNativeMetadata,
  isNewtabUrl,
  isChatPageUrl,
  isMainOwnedWindow,
  hasPendingTabTearOut,
  recordBenchmarkEvent,
  logSidebarDragDebug,
  summarizeRuntimeTabIds,
  summarizeRuntimeTabGroups,
  scheduleActiveContentViewFocus,
  stageActiveTabCursor,
  foldWorkspaceSplits,
  foldWorkspaceGroups,
  setEditingTabGroupId,
  EMPTY_TAB_SLOTS,
  createInitialBrowserState,
}: StartupRestoreDeps): void {
  if (!enabled) {
    browserPresentation.reset(createInitialBrowserState(initialUrl))
    stageActiveTabCursor(null)
    foldWorkspaceSplits(EMPTY_TAB_SLOTS)
    foldWorkspaceGroups([])
    setEditingTabGroupId(null)
    rendererTabContentRuntimeService.resetTearOutSourceWindowState()
    workspaceModel.clearAutoLastTabReplacement()
    didAttemptRestoreRef.current = false
    return
  }
  if (!webContentsReady) return
  if (hasPendingTabTearOut()) return
  if (rendererTabContentRuntimeService.isTearOutSourceClosePending()) return
  // Bootstrap once per enabled window, not when closing its last tab leaves
  // it empty and a later settings/presentation change reruns this effect.
  if (didAttemptRestoreRef.current) return
  if (isMainOwnedWindow()) {
    // Main has already restored/initialized this native window. Even an
    // empty authorized snapshot is an observation, not permission for React
    // to create a replacement or replay persisted state.
    const native = getWindowSession().getNativeSnapshot()
    const adopted = rendererTabContentRuntimeService.adoptStartupTabSession(native.handles)
    if (!adopted) throw Error('[browser-shell] Main session projection adapter was unavailable')
    didAttemptRestoreRef.current = true
    const metadataById = new Map(native.states.map(state => [state.id, state.metadata]))
    onRestoredTabSnapshotEntries?.(native.ids.map(tabId => {
      const chat = chatRestoreMetadataFromNativeMetadata(metadataById.get(tabId))
      return chat ? { tabId, chat } : { tabId }
    }))
    onRestoreSnapshotConsumed?.()
    return
  }
  recordBenchmarkEvent('startupRestore.begin', {
    managedTabCount: manager.size(),
    projectedGroupCount: workspaceModel.getLatest().groups.length,
  })
  if (manager.size() > 0) {
    // Native events can populate the manager/layout before this effect.
    // Still run one-shot startup adoption: ordinary snapshot folds omit
    // preserved-empty project sidecars so later events cannot resurrect
    // deleted folders. Do not replay a saved payload over this newer native
    // state; adoption reads its complete groups, order and active selection.
    const managedHandles = manager.list()
    const nativeWindowSnapshot = getWebContentsNamespace().getCurrentWindowSnapshot(
      managedHandles[0],
    )
    recordBenchmarkEvent('startupRestore.prepopulated', {
      managedTabCount: managedHandles.length,
      nativeTabCount: nativeWindowSnapshot.ids.length,
      nativeGroupCount: nativeWindowSnapshot.groups.length,
      nativeRevision: nativeWindowSnapshot.revision,
    })
    didAttemptRestoreRef.current = true
    const adopted = rendererTabContentRuntimeService.adoptStartupTabSession(
      nativeWindowSnapshot.handles,
    )
    if (!adopted) {
      throw new Error(
        '[browser-shell] native startup restore adoption service was unavailable',
      )
    }
    return
  }
  const initialSnapshot = consumeInitialTabSessionSnapshot()
  const explicitSnapshot = initialSnapshot ?? parsePersistedSnapshotValue(restoreSnapshot)
  const nativeWindowHandles = getCurrentWindowWebContentsHandles()
  if (nativeWindowHandles && nativeWindowHandles.length > 0) {
    didAttemptRestoreRef.current = true
    const explicitActiveIndex = explicitSnapshot?.tabs.findIndex((tab) => tab.id === explicitSnapshot.activeTabId) ?? 0
    const normalizedExplicitActiveIndex = explicitActiveIndex >= 0 ? explicitActiveIndex : 0
    logSidebarDragDebug('restore:adopt-native-handles:start', {
      explicitActiveIndex: normalizedExplicitActiveIndex,
      explicitGroupCount: explicitSnapshot?.groups.length ?? 0,
      explicitSnapshotSource: initialSnapshot ? 'initial-argument' : explicitSnapshot ? 'restore-prop' : 'none',
      explicitTabCount: explicitSnapshot?.tabs.length ?? 0,
      managerSizeBefore: manager.size(),
      nativeHandleIds: summarizeRuntimeTabIds(nativeWindowHandles.map((handle) => handle.id)),
      nativeHandles: nativeWindowHandles.slice(0, 12).map((handle) => ({
        groupId: (handle as BrowserWebContentsHandle).groupId ?? null,
        highlighted: Boolean((handle as BrowserWebContentsHandle).highlighted),
        id: handle.id,
        pinned: Boolean((handle as BrowserWebContentsHandle).pinned),
        url: handle.url,
      })),
    })
    const adopted = rendererTabContentRuntimeService.adoptStartupTabSession(
      nativeWindowHandles,
      explicitSnapshot,
    )
    if (!adopted) {
      throw new Error(
        '[browser-shell] native startup restore adoption service was unavailable',
      )
    }
    const restoredIds = adopted.restoredTabIds
    const restoredActiveId = adopted.activeTabId
    const resolvedSnapshot = adopted.persistedSnapshot
    const restoredChatEntries = restoredIds.map((tabId): RestoredTabEntry => {
      const index = nativeWindowHandles.findIndex((handle) => handle.id === tabId)
      const handle = nativeWindowHandles[index]
      const observedState = handle ? manager.observedState(handle) : undefined
      const chat = chatRestoreMetadataFromNativeMetadata(
        resolvedSnapshot?.tabs[index]?.metadata ??
        observedState?.metadata ??
        (handle as BrowserWebContentsHandle | undefined)?.metadata,
      )
      return chat ? { tabId, chat } : { tabId }
    })
    onRestoredTabSnapshotEntries?.(restoredChatEntries)
    startImportedTabsRestoreProbe(
      resolvedSnapshot,
      nativeWindowHandles,
      restoredActiveId,
      'adopt-native-handles',
      (handle) => manager.observedState(handle),
    )
    const restoredPinnedTabIds = pinnedTabIdsFromNativeSnapshot(adopted.nativeSnapshot)
    logSidebarDragDebug('restore:adopt-native-handles:native-groups', {
      nativeGroupCount: adopted.nativeSnapshot.groups.length,
      nativeNextGroups: summarizeRuntimeTabGroups(adopted.snapshot.groups),
      previousGroupCount: tabGroupsRef.current.length,
      restoredActiveId,
      restoredIds: summarizeRuntimeTabIds(restoredIds),
      restoredPinnedTabIds: summarizeRuntimeTabIds(restoredPinnedTabIds),
    })
    const restoredActiveHandle = nativeWindowHandles.find(
      (handle) => handle.id === restoredActiveId,
    ) ?? null
    if (
      restoredActiveHandle &&
      (isNewtabUrl(restoredActiveHandle.url) || isChatPageUrl(restoredActiveHandle.url))
    ) {
      scheduleActiveContentViewFocus({
        focusMode: 'chat-composer',
        reason: 'window-restore',
        targetTabId: restoredActiveId,
        targetUrl: restoredActiveHandle.url,
      })
    }
    logSidebarDragDebug('restore:adopt-native-handles:complete', {
      restoredActiveId,
      restoredIds: summarizeRuntimeTabIds(restoredIds),
      restoredPinnedTabIds: summarizeRuntimeTabIds(restoredPinnedTabIds),
    })
    if (resolvedSnapshot?.tabs.length) {
      onRestoreSnapshotConsumed?.()
    }
    return
  }
  didAttemptRestoreRef.current = true
  const bootstrapped = rendererTabContentRuntimeService.bootstrapEmptyTabSession({
    initialUrl: initialLoadUrl,
    offTheRecord,
    persistedSnapshot: explicitSnapshot,
  })
  if (!bootstrapped) {
    throw new Error('[browser-shell] native startup bootstrap service was unavailable')
  }
  if (bootstrapped.persistedSnapshot?.groups.length) onRestoreSnapshotConsumed?.()
  return undefined
}
