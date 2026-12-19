import {
  buildTabGroupsFromNativeSnapshots,
  mergeNativeAndProductTabGroups,
  nativeTabGroupTitleProperties,
  pruneTabGroups,
  type TabGroup,
} from '../groups/tab-groups'
import {
  cloneTabSlotsState,
  focusedLeaf,
  setActiveTab,
  type TabSlotsState,
} from '../lib/tab-slots'
import type {
  PendingTearOutAdoption,
  TearOutTabLayoutNode,
  TearOutTabLayoutState,
  TearOutTabSnapshot,
} from '@shared/tabs/tab-tearout'
import type { TabManager, WebContentsHandle } from './tab-manager'
import type { TabWorkspaceModel } from '../workspace/tab-workspace-model'
import { isMainOwnedWindow } from '@renderer/browser-runtime/window-session'

type RendererTabTearOutAdoptionManager = Pick<
  TabManager,
  'adopt' | 'foldNativeSnapshotOrder' | 'list'
>

type RendererTabTearOutAdoptionHost = {
  consumePendingTabTearOut: () => Promise<PendingTearOutAdoption | null>
  hasPendingTabTearOut: () => boolean
  markTabTearOutTargetAdopted: (
    request: { previewSessionId: string; transferToken: string },
  ) => Promise<void>
  markTabTearOutTargetFailed: (
    request: { previewSessionId: string; transferToken: string },
  ) => Promise<boolean>
  onTabTearOutPendingAdoption: (
    callback: (payload: { previewSessionId: string }) => void,
  ) => () => void
}

type RendererTabTearOutAdoptionNativeWindow = {
  transferTabsIntoCurrentWindow: (
    tabs: ReadonlyArray<BrowserShellElectronWebContentsRef>,
    options?: BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowOptions,
  ) => BrowserShellElectronWebContentsTransferTabsIntoCurrentWindowResult
  getCurrentWindowSnapshot: () => BrowserShellElectronWebContentsCurrentWindowSnapshot
  resolveHandlesById: (
    ids: readonly number[],
    knownHandles: readonly WebContentsHandle[],
  ) => readonly WebContentsHandle[] | null
}

export interface RendererTabTearOutAdoptionRuntimeBinding {
  browserShell: RendererTabTearOutAdoptionHost
  markSourceTabsAdopted: (tabIds: readonly number[]) => void
  nativeWindow: RendererTabTearOutAdoptionNativeWindow
  now: () => number
  tabManager: RendererTabTearOutAdoptionManager
  workspaceModel: Pick<TabWorkspaceModel, 'foldNativeCommit' | 'getLatest'>
}

type NativeAdoptionResult = {
  handles: readonly WebContentsHandle[]
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot
}

/**
 * Window-lifetime receiver for cross-window tab tear-out handoffs.
 *
 * The service owns transfer-token idempotency and the single authoritative
 * workspace fold. Electron atomically transfers the tabs, replaces prewarmed
 * placeholders, restores group/layout state, and activates the requested tab
 * in one revision-fenced mutation. Presentation observes the resulting
 * TabWorkspaceModel and TabManager generations; it is not part of adoption
 * success or acknowledgement.
 */
export class RendererTabTearOutAdoptionService {
  private owner: object | null = null
  private binding: RendererTabTearOutAdoptionRuntimeBinding | null = null
  private activeConsume: { owner: object; promise: Promise<boolean> } | null = null
  private readonly completedTransferKeys = new Set<string>()
  private pendingAvailabilityCleanup: (() => void) | null = null
  private pendingAvailabilityHost: RendererTabTearOutAdoptionHost | null = null

  bind(owner: object, binding: RendererTabTearOutAdoptionRuntimeBinding): () => boolean {
    const shouldBindAvailability =
      this.owner !== owner || this.pendingAvailabilityHost !== binding.browserShell
    if (shouldBindAvailability) this.clearPendingAvailabilitySubscription()
    this.owner = owner
    this.binding = binding
    if (shouldBindAvailability) {
      this.pendingAvailabilityHost = binding.browserShell
      this.pendingAvailabilityCleanup = binding.browserShell.onTabTearOutPendingAdoption(() => {
        this.consumeAvailableForOwner(owner)
      })
      this.consumeAvailableForOwner(owner)
    }
    return () => this.release(owner)
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.clearPendingAvailabilitySubscription()
    this.owner = null
    this.binding = null
    return true
  }

  readonly consumePendingAdoption = (): Promise<boolean> => {
    const owner = this.owner
    if (!owner || !this.binding) return Promise.resolve(false)
    if (this.activeConsume?.owner === owner) return this.activeConsume.promise

    const promise = this.consumeForOwner(owner).finally(() => {
      if (this.activeConsume?.promise === promise) this.activeConsume = null
    })
    this.activeConsume = { owner, promise }
    return promise
  }

  private currentBinding(owner: object): RendererTabTearOutAdoptionRuntimeBinding | null {
    return this.owner === owner ? this.binding : null
  }

  private clearPendingAvailabilitySubscription(): void {
    this.pendingAvailabilityCleanup?.()
    this.pendingAvailabilityCleanup = null
    this.pendingAvailabilityHost = null
  }

  private consumeAvailableForOwner(owner: object): void {
    const binding = this.currentBinding(owner)
    if (!binding || !binding.browserShell.hasPendingTabTearOut()) return
    void this.consumePendingAdoption().catch((error) => {
      console.error('[browser-shell] failed to consume pending tab tear-out adoption', error)
    })
  }

  private async consumeForOwner(owner: object): Promise<boolean> {
    const initialBinding = this.currentBinding(owner)
    if (!initialBinding) return false
    const pending = await initialBinding.browserShell.consumePendingTabTearOut()
    const binding = this.currentBinding(owner)
    if (!pending || !binding) return false

    const transferKey = `${pending.previewSessionId}:${pending.transferToken}`
    if (this.completedTransferKeys.has(transferKey)) {
      await binding.browserShell.markTabTearOutTargetAdopted({
        previewSessionId: pending.previewSessionId,
        transferToken: pending.transferToken,
      })
      return true
    }

    let nativeTransferred = Boolean(pending.nativeCommit)
    try {
      if (isMainOwnedWindow() && !pending.nativeCommit) throw Error('Managed tab transfers must commit on main before adapter attachment')
      const result = pending.nativeCommit ? this.observeMainCommit(binding, pending)
        : pending.group
        ? this.adoptGroup(binding, pending)
        : this.adoptTabBlock(binding, pending)
      if (!result) {
        await binding.browserShell.markTabTearOutTargetFailed(pending)
        return false
      }
      nativeTransferred = true
      if (!this.currentBinding(owner)) return false

      const committed = this.foldTargetCommit(binding, result)
      if (!committed) return false
      this.rememberCompletedTransfer(transferKey)
      await binding.browserShell.markTabTearOutTargetAdopted({
        previewSessionId: pending.previewSessionId,
        transferToken: pending.transferToken,
      })
      return true
    } catch (error) {
      console.error('[browser-shell] failed to adopt pending tab tear-out', error)
      if (!nativeTransferred) {
        // Main verifies that every tab still belongs to the source before it
        // cancels the handoff. Never close a target after a committed transfer
        // merely because its presentation/ACK failed.
        await binding.browserShell.markTabTearOutTargetFailed(pending).catch((reportError) => {
          console.error('[browser-shell] failed to report rejected tab tear-out', reportError)
        })
      }
      return false
    }
  }

  private observeMainCommit(binding: RendererTabTearOutAdoptionRuntimeBinding,
    pending: PendingTearOutAdoption): NativeAdoptionResult {
    const receipt = pending.nativeCommit
    const expected = (pending.group?.tabs ?? pending.tabs ?? (pending.tab ? [pending.tab] : [])).map(tab => tab.webContentsId)
    if (!receipt || !Number.isSafeInteger(receipt.revision)
      || JSON.stringify(receipt.tabIds) !== JSON.stringify(expected)) throw Error('Invalid main transfer receipt')
    const snapshot = binding.nativeWindow.getCurrentWindowSnapshot()
    if (!snapshot.membershipComplete || snapshot.revision < receipt.revision
      || receipt.tabIds.some(id => !snapshot.ids.includes(id))) throw Error('The main transfer projection is not available')
    const handles = liveTransferredHandles(snapshot.handles, receipt.tabIds)
    if (!handles) throw Error('The main transfer projection has incomplete handles')
    return { snapshot, handles }
  }

  private adoptGroup(
    binding: RendererTabTearOutAdoptionRuntimeBinding,
    pending: PendingTearOutAdoption,
  ): NativeAdoptionResult | null {
    const pendingGroup = pending.group
    if (!pendingGroup) return null
    const webContentsIds = pendingGroup.tabs
      .map((tab) => tab.webContentsId)
      .filter((tabId) => Number.isFinite(tabId))
    if (webContentsIds.length === 0) {
      console.error('[browser-shell] failed to adopt pending torn-out group: no live tabs', {
        groupId: pendingGroup.id,
        previewSessionId: pending.previewSessionId,
      })
      return null
    }

    const targetSnapshot = binding.nativeWindow.getCurrentWindowSnapshot()
    const replaceCurrentTabs = pending.insertionIndex === undefined
    const insertionIndex = pending.insertionIndex === undefined
      ? targetSnapshot.ids.length
      : clampInsertionIndex(pending.insertionIndex, targetSnapshot.ids.length)
    const targetLayout = mergedTransferLayout(
      targetSnapshot.layout as TabSlotsState,
      pending.layout,
      insertionIndex,
      replaceCurrentTabs,
    )
    const groupRecord: TabGroup = {
      collapsed: pendingGroup.collapsed,
      ...(pendingGroup.color ? { color: pendingGroup.color } : {}),
      createdAt: binding.now(),
      id: pendingGroup.id,
      ...(typeof pendingGroup.nativeGroupId === 'number'
        ? { nativeGroupId: pendingGroup.nativeGroupId }
        : {}),
      name: pendingGroup.name,
      tabIds: webContentsIds,
    }
    const transferred = binding.nativeWindow.transferTabsIntoCurrentWindow(webContentsIds, {
      ...(pending.insertionIndex === undefined
        ? {}
        : { index: insertionIndex }),
      expectedRevision: targetSnapshot.revision,
      ...(pending.sourceRevision === undefined
        ? {}
        : { expectedSourceRevision: pending.sourceRevision }),
      replaceCurrentTabs,
      activeTab: activeTransferredTabId(pendingGroup.tabs, pending.layout) ?? webContentsIds[0],
      group: {
        ...(typeof pendingGroup.nativeGroupId === 'number' && pendingGroup.nativeGroupId > 0
          ? { groupId: pendingGroup.nativeGroupId }
          : {}),
        collapsed: pendingGroup.collapsed,
        ...(pendingGroup.color ? { color: pendingGroup.color } : {}),
        ...nativeTabGroupTitleProperties(groupRecord, [...binding.workspaceModel.getLatest().groups, groupRecord]),
        ...(pendingGroup.metadata !== undefined ? { metadata: pendingGroup.metadata } : {}),
      },
      ...(targetLayout ? { layout: targetLayout } : {}),
      ...(pending.nativeTransferToken ? { transferToken: pending.nativeTransferToken } : {}),
      cause: { source: 'radius', label: 'runtime.transfer-pending-tearout-group' },
    })
    const handles = liveTransferredHandles(transferred.handles, webContentsIds)
    if (!handles || !webContentsIds.every((tabId) => transferred.snapshot.ids.includes(tabId))) {
      console.error('[browser-shell] failed to transfer pending torn-out group', {
        groupId: pendingGroup.id,
        previewSessionId: pending.previewSessionId,
      })
      return null
    }
    return { handles, snapshot: transferred.snapshot }
  }

  private adoptTabBlock(
    binding: RendererTabTearOutAdoptionRuntimeBinding,
    pending: PendingTearOutAdoption,
  ): NativeAdoptionResult | null {
    if (!pending.tab) {
      console.error('[browser-shell] failed to adopt pending torn-out tab', {
        previewSessionId: pending.previewSessionId,
        webContentsId: null,
      })
      return null
    }

    const pendingTabs = pending.tabs && pending.tabs.length > 1
      ? pending.tabs
      : [pending.tab]
    const webContentsIds = pendingTabs
      .map((tab) => tab.webContentsId)
      .filter((tabId) => Number.isFinite(tabId))
    if (webContentsIds.length === 0) {
      console.error('[browser-shell] failed to adopt pending torn-out tab', {
        previewSessionId: pending.previewSessionId,
        webContentsId: pending.tab.webContentsId,
      })
      return null
    }

    const targetSnapshot = binding.nativeWindow.getCurrentWindowSnapshot()
    const replaceCurrentTabs = pending.insertionIndex === undefined
    const insertionIndex = pending.insertionIndex === undefined
      ? targetSnapshot.ids.length
      : clampInsertionIndex(pending.insertionIndex, targetSnapshot.ids.length)
    const targetLayout = mergedTransferLayout(
      targetSnapshot.layout as TabSlotsState,
      pending.layout,
      insertionIndex,
      replaceCurrentTabs,
    )
    const transferred = binding.nativeWindow.transferTabsIntoCurrentWindow(webContentsIds, {
      ...(pending.insertionIndex === undefined
        ? {}
        : { index: insertionIndex }),
      expectedRevision: targetSnapshot.revision,
      ...(pending.sourceRevision === undefined
        ? {}
        : { expectedSourceRevision: pending.sourceRevision }),
      replaceCurrentTabs,
      activeTab: activeTransferredTabId(pendingTabs, pending.layout)
        ?? pending.tab.webContentsId,
      ...(targetLayout ? { layout: targetLayout } : {}),
      ...(pending.nativeTransferToken ? { transferToken: pending.nativeTransferToken } : {}),
      cause: { source: 'radius', label: 'runtime.transfer-pending-tearout-tab' },
    })
    const handles = liveTransferredHandles(transferred.handles, webContentsIds)
    if (!handles || !webContentsIds.every((tabId) => transferred.snapshot.ids.includes(tabId))) {
      console.error('[browser-shell] failed to transfer pending torn-out tab', {
        previewSessionId: pending.previewSessionId,
        webContentsId: pending.tab.webContentsId,
      })
      return null
    }
    return { handles, snapshot: transferred.snapshot }
  }

  private foldTargetCommit(
    binding: RendererTabTearOutAdoptionRuntimeBinding,
    result: NativeAdoptionResult,
  ): boolean {
    let nativeSnapshot = result.snapshot
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const previous = binding.workspaceModel.getLatest()
      const knownHandles = [
        ...binding.tabManager.list(),
        ...result.handles,
        ...nativeSnapshot.handles,
      ]
      const snapshotHandles = binding.nativeWindow.resolveHandlesById(
        nativeSnapshot.ids,
        knownHandles,
      ) ?? result.handles
      for (const handle of snapshotHandles) binding.tabManager.adopt(handle)

      const activeTabId = activeTabIdFromSnapshot(
        nativeSnapshot,
        focusedLeaf(previous.splits)?.tabId ?? null,
      ) ?? nativeSnapshot.ids[0] ?? null
      const layoutBase = cloneTabSlotsState(nativeSnapshot.layout as TabSlotsState)
      const splits = activeTabId === null ? layoutBase : setActiveTab(layoutBase, activeTabId)
      const nativeGroups = nativeSnapshot.groups.length > 0
        ? buildTabGroupsFromNativeSnapshots(
            nativeSnapshot.states.map((state) => ({
              tabId: state.id,
              groupId: typeof state.groupId === 'number' ? state.groupId : -1,
            })),
            nativeSnapshot.groups,
            previous.groups,
          )
        : pruneTabGroups(previous.groups, nativeSnapshot.ids)
      const groups = mergeNativeAndProductTabGroups(
        previous.groups,
        nativeGroups,
        nativeSnapshot.ids,
      )
      const accepted = binding.workspaceModel.foldNativeCommit({
        revision: nativeSnapshot.revision,
        layoutRevision: nativeSnapshot.layoutRevision,
        ids: nativeSnapshot.ids,
        statesById: new Map(nativeSnapshot.states.map((state) => [state.id, state])),
        activeTabId,
        cause: { source: 'radius', label: 'runtime.adopt-pending-tearout' },
      }, { groups, splits })
      if (!accepted) {
        nativeSnapshot = binding.nativeWindow.getCurrentWindowSnapshot()
        continue
      }

      binding.tabManager.foldNativeSnapshotOrder(nativeSnapshot.ids, snapshotHandles)
      binding.markSourceTabsAdopted(snapshotHandles.map((handle) => handle.id))
      return true
    }
    console.error('[browser-shell] refused stale torn-out tab snapshot after authoritative refresh')
    return false
  }

  private rememberCompletedTransfer(transferKey: string): void {
    this.completedTransferKeys.add(transferKey)
    if (this.completedTransferKeys.size <= 128) return
    const oldest = this.completedTransferKeys.values().next().value
    if (typeof oldest === 'string') this.completedTransferKeys.delete(oldest)
  }
}

function clampInsertionIndex(index: number, tabCount: number): number {
  return Math.max(0, Math.min(tabCount, index))
}

function mergedTransferLayout(
  targetLayout: TabSlotsState,
  transferLayout: TearOutTabLayoutState | undefined,
  insertionIndex: number,
  replaceCurrentTabs: boolean,
): TearOutTabLayoutState | undefined {
  if (!transferLayout) return undefined
  if (replaceCurrentTabs || targetLayout.slots.length === 0) {
    return cloneTabSlotsState(transferLayout as TabSlotsState) as TearOutTabLayoutState
  }

  const target = cloneTabSlotsState(targetLayout)
  const transfer = cloneTabSlotsState(transferLayout as TabSlotsState)
  let tabOffset = 0
  let slotIndex = target.slots.length
  for (let index = 0; index < target.slots.length; index += 1) {
    const slot = target.slots[index]
    if (!slot) continue
    if (insertionIndex <= tabOffset) {
      slotIndex = index
      break
    }
    tabOffset += tabIdsForLayoutNode(slot.root).length
    if (insertionIndex < tabOffset) {
      slotIndex = index + 1
      break
    }
  }
  return {
    slots: [
      ...target.slots.slice(0, slotIndex),
      ...transfer.slots,
      ...target.slots.slice(slotIndex),
    ],
    activeSlotId: transfer.activeSlotId,
    focusedCellId: transfer.focusedCellId,
  }
}

function tabIdsForLayoutNode(node: TearOutTabLayoutNode): number[] {
  return node.kind === 'leaf'
    ? [node.tabId]
    : node.children.flatMap(tabIdsForLayoutNode)
}

function liveTransferredHandles(
  handles: readonly WebContentsHandle[],
  expectedTabIds: readonly number[],
): readonly WebContentsHandle[] | null {
  const liveHandles = handles.filter((handle) => handle && !handle.isDestroyed)
  const liveIds = new Set(liveHandles.map((handle) => handle.id))
  return expectedTabIds.every((tabId) => liveIds.has(tabId)) ? liveHandles : null
}

function activeTransferredTabId(
  tabs: readonly TearOutTabSnapshot[],
  layout: TearOutTabLayoutState | undefined,
): number | null {
  const focusedTabId = layout?.focusedCellId
    ? tabIdForLayoutCell(layout.slots.flatMap((slot) => [slot.root]), layout.focusedCellId)
    : null
  if (focusedTabId !== null && tabs.some((tab) => tab.webContentsId === focusedTabId)) {
    return focusedTabId
  }
  return tabs.find((tab) => tab.active)?.webContentsId ?? null
}

function tabIdForLayoutCell(
  nodes: readonly TearOutTabLayoutNode[],
  cellId: string,
): number | null {
  for (const node of nodes) {
    if (node.kind === 'leaf') {
      if (node.id === cellId) return node.tabId
      continue
    }
    const childTabId = tabIdForLayoutCell(node.children, cellId)
    if (childTabId !== null) return childTabId
  }
  return null
}

function activeTabIdFromSnapshot(
  snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  focusedSlotTabId: number | null,
): number | null {
  if (snapshot.activeTabId !== null && snapshot.ids.includes(snapshot.activeTabId)) {
    return snapshot.activeTabId
  }
  const highlighted = snapshot.states.filter((state) => state.highlighted === true)
  if (
    highlighted.length > 1 &&
    focusedSlotTabId !== null &&
    highlighted.some((state) => state.id === focusedSlotTabId)
  ) {
    return focusedSlotTabId
  }
  return highlighted[0]?.id ?? null
}
