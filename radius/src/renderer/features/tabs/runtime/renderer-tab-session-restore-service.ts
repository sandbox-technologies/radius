import type { NewtabPresentationSeed } from '@shared/internal-pages/newtab-presentation-seed'
import type { BrowserShellTabSessionSnapshot } from '@shared/tabs/tab-session'
import {
  mergeNativeAndProductTabGroups,
  buildTabGroupsFromNativeSnapshots,
  nativeMetadataForGroup,
  restoreTabLayoutFromSnapshot,
  restoreTabGroupsFromSnapshot,
  type NativeTabGroupSnapshot,
  type TabGroup,
} from '../groups/tab-groups'
import {
  cloneTabSlotsState,
  tabSlotsStateEqual,
  type TabSlotsState,
} from '../lib/tab-slots'
import { recordBenchmarkEvent } from '../lib/benchmark-diagnostics'
import type { TabWorkspaceModel, WorkspaceSnapshot } from '../workspace/tab-workspace-model'
import { isNativeTabRevisionConflict } from '../workspace/native-tab-transaction-errors'
import type { TabManager, WebContentsHandle } from './tab-manager'
import {
  faviconTabsFromNativeSnapshot,
  nativeGroupIdForHandle,
  resolvePersistedSnapshotLoadUrls,
  restoredNativeTabGroupsFromSession,
  restoredObservedStateForTab,
  runtimeTabIdForPersistedActiveTab,
  tabSlotsForRestoredNativeOrder,
} from './tab-session-restore-helpers'

export type RendererNativeTabSessionRestoreResult = {
  handles: readonly WebContentsHandle[]
  active: WebContentsHandle | null
  activeIndex: number
  groups: readonly NativeTabGroupSnapshot[]
  groupIdMap: Readonly<Record<string, number>>
  layout: unknown
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
  errors: readonly string[]
}

export interface RendererTabSessionRestoreRuntimeBinding {
  /** Managed windows attach only a cached main-session projection. Presence
   * disables every renderer restore/bootstrap/reconciliation mutation. */
  nativeProjectionSnapshot?: () => BrowserShellElectronWebContentsCurrentWindowSnapshot
  tabManager: Pick<TabManager, 'adopt' | 'batch' | 'foldNativeSnapshotOrder' | 'list' | 'open'> & {
    readonly partition?: string
    readonly allowChromeHistory: boolean
    readonly allowChromeSettings: boolean
    readonly allowChromeWebUI: boolean
    readonly browserName: string
    readonly browserLogo: string
  }
  workspaceModel: Pick<TabWorkspaceModel, 'getLatest' | 'publishCoherent' | 'restoreCommittedSnapshot'>
  getContentViewKeybindingsPreloadPath: () => string | undefined
  getContentWebPreferences: () => string
  getNewtabPresentationSeed: () => NewtabPresentationSeed | null
  applyNativeTransaction: (
    transaction: BrowserShellElectronWebContentsTabTransaction,
  ) => BrowserShellElectronWebContentsTabTransactionResult
  getCurrentWindowSnapshot: (
    anchor?: WebContentsHandle | null,
  ) => BrowserShellElectronWebContentsCurrentWindowSnapshot
  restoreNativeSession: (
    snapshot: BrowserShellTabSessionSnapshot,
    options: {
      partition?: string
      allowPopups: boolean
      allowChromeHistory: boolean
      allowChromeSettings: boolean
      allowChromeWebUI: boolean
      browserName: string
      browserLogo: string
      webPreferences: string
      preloadPath?: string
      maxTabs?: number
    },
  ) => RendererNativeTabSessionRestoreResult
  warmFavicons: (
    tabs: BrowserShellTabSessionSnapshot['tabs'],
    handles: readonly WebContentsHandle[],
  ) => void
  onCommitted: (outcome: RendererTabSessionRestoreOutcome) => void
}

export type RendererTabSessionRestoreOutcome = {
  activeTabId: number | null
  kind: 'runtime-restore' | 'startup-adoption' | 'startup-bootstrap'
  nativeSnapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
  restoredTabIds: readonly number[]
  snapshot: WorkspaceSnapshot
}

export type RendererStartupTabSessionAdoptionOutcome = RendererTabSessionRestoreOutcome & {
  createdTabId: number | null
  persistedSnapshot: BrowserShellTabSessionSnapshot | null
}

function mergeRestoreGroupContext(
  previousGroups: readonly TabGroup[],
  restoredGroups: readonly TabGroup[],
): TabGroup[] {
  const byId = new Map<string, TabGroup>()
  for (const group of previousGroups) byId.set(group.id, group)
  for (const group of restoredGroups) byId.set(group.id, group)
  return [...byId.values()]
}

function nativeActiveTabId(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  fallbackTabId: number | null,
): number | null {
  if (snapshot.activeTabId !== null && snapshot.ids.includes(snapshot.activeTabId)) {
    return snapshot.activeTabId
  }
  return snapshot.states.find((state) => state.highlighted === true)?.id ?? fallbackTabId
}

function serializableValuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true
  try {
    return JSON.stringify(left) === JSON.stringify(right)
  } catch {
    return false
  }
}

// Rebase only fields untouched since the first read. A concurrent native change
// wins over persisted state; a rejected transaction has applied no repairs.
function startupRestoreRepairs(
  snapshot: BrowserShellTabSessionSnapshot | null,
  handles: readonly WebContentsHandle[],
  restoredTabIds: readonly number[],
  persistedGroups: readonly TabGroup[],
  nativeSnapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  baseline: BrowserShellElectronWebContentsCurrentWindowSnapshot,
): BrowserShellElectronWebContentsTabTransactionOperation[] {
  const repairOperations: BrowserShellElectronWebContentsTabTransactionOperation[] = []
  const baselineStateById = new Map(baseline.states.map((state) => [state.id, state]))
  const membershipUnchanged = serializableValuesEqual(nativeSnapshot.ids, baseline.ids)
  const nativeStateById = new Map(nativeSnapshot.states.map((state) => [state.id, state]))

  if (snapshot) {
    for (const [index, handle] of handles.entries()) {
      const metadata = snapshot.tabs[index]?.metadata
      if (
        nativeSnapshot.ids.includes(handle.id) &&
        !handle.isDestroyed &&
        metadata !== undefined &&
        serializableValuesEqual(nativeStateById.get(handle.id)?.metadata, baselineStateById.get(handle.id)?.metadata) &&
        !serializableValuesEqual(nativeStateById.get(handle.id)?.metadata, metadata)
      ) {
        repairOperations.push({ type: 'setTabMetadata', tab: handle, metadata })
      }
    }

    const persistedLayout = restoreTabLayoutFromSnapshot(snapshot, restoredTabIds)
    if (
      membershipUnchanged &&
      nativeSnapshot.layoutRevision === baseline.layoutRevision &&
      persistedLayout &&
      !tabSlotsStateEqual(nativeSnapshot.layout as TabSlotsState, persistedLayout)
    ) {
      repairOperations.push({
        type: 'setLayout',
        layout: persistedLayout as BrowserShellElectronWebContentsTabLayoutState,
        anchor: handles[0],
      })
    }

    const nativeGroupIdByTabId = new Map(
      nativeSnapshot.states.map((state) => [state.id, state.groupId ?? -1]),
    )
    for (const [index, group] of persistedGroups.entries()) {
      if (group.managed === true || group.tabIds.length === 0) continue
      if (!membershipUnchanged || group.tabIds.some((id) =>
        nativeStateById.get(id)?.groupId !== baselineStateById.get(id)?.groupId,
      )) continue
      if (!serializableValuesEqual(
        nativeSnapshot.groups.find((candidate) => candidate.id === group.nativeGroupId),
        baseline.groups.find((candidate) => candidate.id === group.nativeGroupId),
      )) continue
      const nativeGroupIds = new Set(
        group.tabIds
          .map((tabId) => nativeGroupIdByTabId.get(tabId) ?? -1)
          .filter((groupId) => groupId > 0),
      )
      if (
        nativeGroupIds.size === 1 &&
        group.tabIds.every((tabId) => (nativeGroupIdByTabId.get(tabId) ?? -1) > 0)
      ) {
        continue
      }
      repairOperations.push({
        type: 'groupTabs',
        tabs: group.tabIds,
        options: {
          ...(typeof group.nativeGroupId === 'number' && group.nativeGroupId > 0
            ? { groupId: group.nativeGroupId }
            : {}),
          collapsed: group.collapsed,
          title: group.name,
          metadata: nativeMetadataForGroup(group, persistedGroups),
          ...(group.color && group.color !== 'grey' ? { color: group.color } : {}),
        },
        ref: `restored-group-${index}`,
      })
    }
  }
  return repairOperations
}

/**
 * Materializes a persisted tab session with one Electron restore operation,
 * then folds the returned authoritative order/groups/layout into the workspace
 * model before any compatibility presentation callback runs.
 */
export class RendererTabSessionRestoreService {
  private owner: object | null = null
  private binding: RendererTabSessionRestoreRuntimeBinding | null = null
  private restoreInFlight = false

  bind(owner: object, binding: RendererTabSessionRestoreRuntimeBinding): () => boolean {
    this.owner = owner
    this.binding = binding
    return () => this.release(owner)
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.owner = null
    this.binding = null
    return true
  }

  readonly restore = async (
    persistedSnapshot: BrowserShellTabSessionSnapshot,
  ): Promise<RendererTabSessionRestoreOutcome | null> => {
    const binding = this.binding
    const owner = this.owner
    if (binding?.nativeProjectionSnapshot) throw Error('Managed tab restoration belongs to the main window session')
    if (!binding || !owner || this.restoreInFlight) return null
    this.restoreInFlight = true
    try {
      const snapshot = resolvePersistedSnapshotLoadUrls(
        persistedSnapshot,
        binding.getNewtabPresentationSeed(),
      )
      if (snapshot.tabs.length === 0 && snapshot.groups.length === 0) return null
      const restored = binding.restoreNativeSession(snapshot, {
        partition: binding.tabManager.partition,
        allowPopups: true,
        allowChromeHistory: binding.tabManager.allowChromeHistory,
        allowChromeSettings: binding.tabManager.allowChromeSettings,
        allowChromeWebUI: binding.tabManager.allowChromeWebUI,
        browserName: binding.tabManager.browserName,
        browserLogo: binding.tabManager.browserLogo,
        webPreferences: binding.getContentWebPreferences(),
        preloadPath: binding.getContentViewKeybindingsPreloadPath(),
        ...(snapshot.tabs.length > 0 ? { maxTabs: snapshot.tabs.length } : {}),
      })
      recordBenchmarkEvent('recentlyClosed.restore.nativeResult', {
        diagnostics: (restored as RendererNativeTabSessionRestoreResult & {
          diagnostics?: Record<string, unknown>
        }).diagnostics ?? null,
        errors: restored.errors,
        restoredIds: restored.handles.map((handle) => handle.id),
      })
      if (snapshot.tabs.length > 0 && restored.handles.length === 0) {
        throw new Error('[browser-shell] native tab session restore returned no handles')
      }

      const restoredTabIds = restored.handles.map((handle) => handle.id)
      const restoredActiveTabId = restored.active?.id ??
        restoredTabIds[restored.activeIndex] ??
        runtimeTabIdForPersistedActiveTab(snapshot, restoredTabIds) ??
        restored.snapshot.activeTabId ??
        restoredTabIds[0] ??
        null
      binding.tabManager.batch(() => {
        for (const [index, handle] of restored.handles.entries()) {
          const tab = snapshot.tabs[index]
          binding.tabManager.adopt(handle, {
            initialObservedState: tab
              ? restoredObservedStateForTab(
                  tab,
                  handle.id,
                  handle.id === restoredActiveTabId,
                  nativeGroupIdForHandle(handle),
                )
              : undefined,
            seedFromNative: false,
          })
        }
        binding.tabManager.foldNativeSnapshotOrder(restored.snapshot.ids, restored.handles)
      })
      binding.warmFavicons(snapshot.tabs, restored.handles)

      const before = binding.workspaceModel.getLatest()
      const persistedGroups = restoreTabGroupsFromSnapshot(snapshot, restoredTabIds)
      const nativeGroups = restored.snapshot.groups.length > 0
        ? restoredNativeTabGroupsFromSession(
            restored.snapshot.handles,
            restored.snapshot.groups,
            before.groups,
            restored.snapshot.states,
          )
        : []
      const groups = mergeNativeAndProductTabGroups(
        mergeRestoreGroupContext(before.groups, persistedGroups),
        nativeGroups,
        restored.snapshot.ids,
      )
      const splits = cloneTabSlotsState(restored.snapshot.layout as TabSlotsState)
      binding.workspaceModel.restoreCommittedSnapshot(restored.snapshot, {
        activeTabId: restoredActiveTabId,
        groups,
        splits,
        cause: { source: 'native', label: 'workspace.restore.recently-closed' },
      })
      binding.workspaceModel.publishCoherent()

      const current = this.currentBinding(owner)
      if (!current) {
        return {
          activeTabId: restoredActiveTabId,
          kind: 'runtime-restore',
          nativeSnapshot: restored.snapshot,
          restoredTabIds,
          snapshot: binding.workspaceModel.getLatest(),
        }
      }
      const outcome = {
        activeTabId: restoredActiveTabId,
        kind: 'runtime-restore' as const,
        nativeSnapshot: restored.snapshot,
        restoredTabIds,
        snapshot: current.workspaceModel.getLatest(),
      }
      current.onCommitted(outcome)
      return outcome
    } catch (error) {
      console.warn('[browser-shell] failed to materialize restored tab session', error)
      return null
    } finally {
      this.restoreInFlight = false
    }
  }

  readonly adoptPrecreated = (
    handles: readonly WebContentsHandle[],
    persistedSnapshot: BrowserShellTabSessionSnapshot | null = null,
  ): RendererStartupTabSessionAdoptionOutcome | null => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return null
    if (binding.nativeProjectionSnapshot) return this.adoptManagedProjection(owner, binding)
    if (handles.length === 0) return null

    const snapshot = persistedSnapshot
      ? resolvePersistedSnapshotLoadUrls(
          persistedSnapshot,
          binding.getNewtabPresentationSeed(),
        )
      : null
    const restoredTabIds = handles.map((handle) => handle.id)
    let nativeSnapshot = binding.getCurrentWindowSnapshot(handles[0])
    const persistedGroups = snapshot
      ? restoreTabGroupsFromSnapshot(snapshot, restoredTabIds)
      : []
    const baseline = nativeSnapshot
    let rebased = false
    for (let attempt = 0; ; attempt += 1) {
      const operations = startupRestoreRepairs(
        snapshot, handles, restoredTabIds, persistedGroups, nativeSnapshot, baseline,
      )
      if (operations.length === 0) break
      try {
        nativeSnapshot = binding.applyNativeTransaction({
          source: 'radius',
          expectedRevision: nativeSnapshot.revision,
          label: 'renderer.startup.restore-reconcile',
          operations,
        }).snapshot
        break
      } catch (error) {
        if (!isNativeTabRevisionConflict(error) || attempt >= 2) throw error
        if (!this.currentBinding(owner)) return null
        rebased = true
        nativeSnapshot = binding.getCurrentWindowSnapshot()
      }
    }
    if (!this.currentBinding(owner)) return null

    const restoredActiveTabId = !rebased && snapshot?.tabs.length
      ? runtimeTabIdForPersistedActiveTab(snapshot, restoredTabIds) ?? restoredTabIds[0] ?? null
      : nativeActiveTabId(nativeSnapshot, nativeSnapshot.ids[0] ?? null)
    const finalNativeStateById = new Map(nativeSnapshot.states.map((state) => [state.id, state]))
    binding.tabManager.batch(() => {
      for (const [index, handle] of handles.entries()) {
        if (!nativeSnapshot.ids.includes(handle.id) || handle.isDestroyed) continue
        const tab = rebased ? undefined : snapshot?.tabs[index]
        binding.tabManager.adopt(handle, {
          initialObservedState: tab
            ? restoredObservedStateForTab(
                tab,
                handle.id,
                handle.id === restoredActiveTabId,
                finalNativeStateById.get(handle.id)?.groupId ?? nativeGroupIdForHandle(handle),
              )
            : undefined,
          seedFromNative: !tab,
        })
      }
      binding.tabManager.foldNativeSnapshotOrder(
        nativeSnapshot.ids,
        [...nativeSnapshot.handles, ...handles],
      )
    })
    // Profile-persistent tabs can be restored entirely by Electron, without
    // a Radius session payload. Their native metadata still needs decoding
    // from Chromium's favicon database before AppKit can draw the icons.
    // Include dormant handles absent from the manager and match by native ID:
    // snapshot state order need not equal handle order.
    binding.warmFavicons(
      faviconTabsFromNativeSnapshot(nativeSnapshot.handles, nativeSnapshot.states),
      nativeSnapshot.handles,
    )

    const before = binding.workspaceModel.getLatest()
    const nativeGroups = nativeSnapshot.groups.length > 0
      ? restoredNativeTabGroupsFromSession(
          nativeSnapshot.handles,
          nativeSnapshot.groups,
          mergeRestoreGroupContext(before.groups, persistedGroups),
          nativeSnapshot.states,
        )
      : []
    const groups = mergeNativeAndProductTabGroups(
      mergeRestoreGroupContext(before.groups, persistedGroups),
      nativeGroups,
      nativeSnapshot.ids,
    )
    const splits = tabSlotsForRestoredNativeOrder(
      nativeSnapshot.layout as TabSlotsState,
      nativeSnapshot.ids,
      restoredActiveTabId,
      before.splits,
    )
    binding.workspaceModel.restoreCommittedSnapshot(nativeSnapshot, {
      activeTabId: restoredActiveTabId,
      groups,
      splits,
      cause: { source: 'native', label: 'workspace.restore.adopt-native-handles' },
    })
    binding.workspaceModel.publishCoherent()

    const current = this.currentBinding(owner)
    const outcome = {
      activeTabId: restoredActiveTabId,
      createdTabId: null,
      kind: 'startup-adoption' as const,
      restoredTabIds: restoredTabIds.filter((id) => nativeSnapshot.ids.includes(id)),
      snapshot: (current ?? binding).workspaceModel.getLatest(),
      nativeSnapshot,
      persistedSnapshot: rebased && snapshot ? {
        ...snapshot,
        tabs: snapshot.tabs.map((tab, index) => ({
          ...tab,
          metadata: finalNativeStateById.get(handles[index]?.id)?.metadata,
        })),
      } : snapshot,
    }
    current?.onCommitted(outcome)
    return outcome
  }

  private adoptManagedProjection(owner: object, binding: RendererTabSessionRestoreRuntimeBinding): RendererStartupTabSessionAdoptionOutcome | null {
    const read = binding.nativeProjectionSnapshot
    if (!read) throw Error('The main window session projection is unavailable')
    const native = read()
    if (this.currentBinding(owner) !== binding) return null
    if (!native.membershipComplete || !native.validation?.valid || !Array.isArray(native.layout?.slots)) {
      throw Error('The main window session must provide a complete native projection')
    }
    const states = new Map(native.states.map(state => [state.id, state]))
    if (native.ids.some(id => !states.has(id))
      || native.activeTabId !== null && !native.ids.includes(native.activeTabId)) {
      throw Error('The main window session projection has inconsistent native identities')
    }
    // Only native metadata may describe a group at late attachment. Neither
    // stale saved props nor a former renderer generation can resurrect one.
    const groups = buildTabGroupsFromNativeSnapshots(native.ids.map(tabId => ({
      tabId, groupId: states.get(tabId)?.groupId ?? -1,
    })), native.groups, [], { includePreservedEmptyProjectGroups: true })
    const splits = cloneTabSlotsState(native.layout as TabSlotsState)
    binding.tabManager.batch(() => {
      for (const handle of native.handles) {
        const state = states.get(handle.id)
        if (state && native.ids.includes(handle.id) && !handle.isDestroyed) {
          binding.tabManager.adopt(handle, { initialObservedState: state, seedFromNative: false })
        }
      }
      binding.tabManager.foldNativeSnapshotOrder(native.ids, native.handles)
    })
    binding.workspaceModel.restoreCommittedSnapshot(native, {
      activeTabId: native.activeTabId, groups, splits,
      cause: { source: 'native', label: 'workspace.main-session.attach' },
    })
    binding.workspaceModel.publishCoherent()
    binding.warmFavicons(faviconTabsFromNativeSnapshot(native.handles, native.states), native.handles)
    const outcome: RendererStartupTabSessionAdoptionOutcome = {
      activeTabId: native.activeTabId, createdTabId: null, kind: 'startup-adoption',
      restoredTabIds: [...native.ids], snapshot: binding.workspaceModel.getLatest(),
      nativeSnapshot: native, persistedSnapshot: null,
    }
    this.currentBinding(owner)?.onCommitted(outcome)
    return outcome
  }

  readonly bootstrapEmptyWindow = (options: {
    initialUrl: string
    offTheRecord: boolean
    persistedSnapshot?: BrowserShellTabSessionSnapshot | null
  }): RendererStartupTabSessionAdoptionOutcome | null => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return null
    if (binding.nativeProjectionSnapshot) throw Error('Managed startup belongs to the main window session')

    const persistedSnapshot = options.persistedSnapshot
      ? resolvePersistedSnapshotLoadUrls(
          options.persistedSnapshot,
          binding.getNewtabPresentationSeed(),
        )
      : null
    if (!options.offTheRecord && persistedSnapshot?.tabs.length) {
      const native = binding.getCurrentWindowSnapshot()
      const diagnostics = {
        expectedTabs: persistedSnapshot.tabs.length,
        expectedGroups: persistedSnapshot.groups.length,
        nativeTabs: native.ids.length,
        nativeHandles: native.handles.length,
        managedTabs: binding.tabManager.list().length,
        nativeRevision: native.revision,
        membershipComplete: native.membershipComplete,
        nativeValid: native.validation.valid,
      }
      // Counts and revision only: keep URLs, titles, project paths and metadata
      // out of the error while preserving evidence of the constructor/adoption seam.
      throw Object.assign(new Error(
        `[browser-shell] native startup restore invariant failed: expected ${persistedSnapshot.tabs.length} ` +
        'constructor-precreated tabs but the authoritative native model is empty; ' +
        JSON.stringify(diagnostics),
      ), { code: 'NATIVE_STARTUP_RESTORE_EMPTY', diagnostics })
    }

    const created = binding.tabManager.open(options.initialUrl)
    const nativeSnapshot = binding.getCurrentWindowSnapshot(created)
    binding.tabManager.foldNativeSnapshotOrder(nativeSnapshot.ids, [
      ...nativeSnapshot.handles,
      created,
    ])

    const before = binding.workspaceModel.getLatest()
    const persistedGroups = !options.offTheRecord && persistedSnapshot
      ? restoreTabGroupsFromSnapshot(persistedSnapshot, [])
      : []
    const groupContext = mergeRestoreGroupContext(before.groups, persistedGroups)
    const nativeGroups = nativeSnapshot.groups.length > 0
      ? restoredNativeTabGroupsFromSession(
          nativeSnapshot.handles,
          nativeSnapshot.groups,
          groupContext,
          nativeSnapshot.states,
        )
      : []
    const groups = mergeNativeAndProductTabGroups(
      groupContext,
      nativeGroups,
      nativeSnapshot.ids,
    )
    const activeTabId = nativeActiveTabId(nativeSnapshot, created.id)
    const splits = tabSlotsForRestoredNativeOrder(
      nativeSnapshot.layout as TabSlotsState,
      nativeSnapshot.ids,
      activeTabId,
      before.splits,
    )
    binding.workspaceModel.restoreCommittedSnapshot(nativeSnapshot, {
      activeTabId,
      groups,
      splits,
      cause: { source: 'native', label: 'workspace.restore.bootstrap-empty-window' },
    })
    binding.workspaceModel.publishCoherent()

    const current = this.currentBinding(owner)
    const outcome = {
      activeTabId,
      createdTabId: created.id,
      kind: 'startup-bootstrap' as const,
      restoredTabIds: [created.id],
      snapshot: (current ?? binding).workspaceModel.getLatest(),
      nativeSnapshot,
      persistedSnapshot: options.offTheRecord ? null : persistedSnapshot,
    }
    current?.onCommitted(outcome)
    return outcome
  }

  private currentBinding(owner: object): RendererTabSessionRestoreRuntimeBinding | null {
    return this.owner === owner ? this.binding : null
  }
}

export const rendererTabSessionRestoreService = new RendererTabSessionRestoreService()
