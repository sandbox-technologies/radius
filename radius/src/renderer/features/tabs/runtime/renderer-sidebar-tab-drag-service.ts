import type { TabGroupMembershipTarget } from '../groups/tab-groups'
import { isMainOwnedWindow, moveMainWindowTabs } from '@renderer/browser-runtime/window-session'
import { captureSidebarVisualDebugState, logSidebarDragDebug, logSidebarDragDebugAlways } from '../lib/sidebar-drag-debug-log'
import {
  SidebarNativeTransactionSnapshotGate,
} from '../lib/sidebar-native-transaction-snapshot-gate'
import { recordBenchmarkEvent } from '../lib/benchmark-diagnostics'
import type {
  MoveTabToSidebarSlotOptions,
  MoveTabToSidebarSlotResult,
} from './browser-tab-model'
import type {
  SlotMoveOutcome,
  TabWorkspaceModel,
} from '../workspace/tab-workspace-model'

export type RendererSidebarTabDragCommit = {
  onBeforeAuthoritativeSnapshotFold?: () => void
  outcome: SlotMoveOutcome
}

export interface RendererSidebarTabDragRuntimeBinding {
  workspaceModel: Pick<TabWorkspaceModel, 'moveTabsToSlot'>
  foldNativeSnapshot: (
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ) => void
  presentCommitted: (commit: RendererSidebarTabDragCommit) => void
}

type SidebarDragTimeout = ReturnType<typeof setTimeout>

function snapshotIsNewer(
  candidate: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  reference: BrowserShellElectronWebContentsCurrentWindowSnapshot,
): boolean {
  return candidate.revision > reference.revision || (
    candidate.revision === reference.revision &&
    candidate.layoutRevision > reference.layoutRevision
  )
}

/**
 * Window-lifetime owner for sidebar drag commits and their event/reply gate.
 *
 * AppKit or the legacy DOM may own the live drag projection. This service owns
 * only the semantic release: it creates the operation identity, asks the
 * workspace model for one Electron-backed commit, quarantines the matching
 * observer echo, and publishes the authoritative reply before resolving.
 */
export class RendererSidebarTabDragService {
  private owner: object | null = null
  private binding: RendererSidebarTabDragRuntimeBinding | null = null
  private transactionSequence = 0
  private transactionSnapshotGate =
    new SidebarNativeTransactionSnapshotGate<BrowserShellElectronWebContentsCurrentWindowSnapshot>()
  private readonly transactionTimeouts = new Map<string, SidebarDragTimeout>()

  constructor(
    private readonly transactionTimeoutMs = 15_000,
    private readonly scheduleTimeout: (
      callback: () => void,
      delayMs: number,
    ) => SidebarDragTimeout = (callback, delayMs) => setTimeout(callback, delayMs),
    private readonly cancelTimeout: (timeout: SidebarDragTimeout) => void = (timeout) => {
      clearTimeout(timeout)
    },
  ) {}

  bind(owner: object, binding: RendererSidebarTabDragRuntimeBinding): () => boolean {
    const abandonedSnapshots = this.owner !== null && this.owner !== owner
      ? this.drainTransactionGate()
      : []
    this.owner = owner
    this.binding = binding
    for (const snapshot of abandonedSnapshots) binding.foldNativeSnapshot(snapshot)
    return () => this.release(owner)
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    const binding = this.binding
    const abandonedSnapshots = this.drainTransactionGate()
    for (const snapshot of abandonedSnapshots) binding?.foldNativeSnapshot(snapshot)
    this.owner = null
    this.binding = null
    return true
  }

  quarantineNativeSnapshot(
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ): boolean {
    return this.binding !== null && this.transactionSnapshotGate.quarantine(snapshot)
  }

  readonly moveTabToSidebarSlot = async (
    tabIds: readonly number[],
    newIndex: number,
    targetGroup: TabGroupMembershipTarget,
    options: MoveTabToSidebarSlotOptions = {},
  ): Promise<MoveTabToSidebarSlotResult | null> => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return null
    if (isMainOwnedWindow()) {
      // Relinquish the transient preview at release. Native observations can
      // arrive before the acknowledgement and must never be quarantined or
      // replaced by a renderer-generated layout/order in a managed window.
      options.onBeforeAuthoritativeSnapshotFold?.()
      return moveMainWindowTabs({ tabIds, index: newIndex, targetGroup,
        expectedRevision: options.expectedRevision, anchorTabId: options.anchorTabId,
        anchorPosition: options.anchorPosition, targetPinned: options.targetPinned,
        targetPinnedIndex: options.targetPinnedIndex,
      })
    }
    const uniqueTabIds = Array.from(new Set(tabIds))
    const primaryTabId = uniqueTabIds[0]
    if (primaryTabId === undefined) return null
    const operationId = options.operationId ?? this.nextOperationId(primaryTabId)
    const transactionSnapshotGate = this.transactionSnapshotGate
    transactionSnapshotGate.begin(operationId)
    this.armTransactionTimeout(operationId, transactionSnapshotGate)
    logSidebarDragDebug('runtime:move-tab-to-sidebar-slot', {
      anchorTabId: options.anchorTabId ?? null,
      newIndex,
      targetGroup,
      uniqueTabIds,
    })

    let outcome: SlotMoveOutcome | null
    try {
      outcome = await binding.workspaceModel.moveTabsToSlot(
        uniqueTabIds,
        newIndex,
        targetGroup,
        {
          operationId,
          expectedRevision: options.expectedRevision,
          anchorTabId: options.anchorTabId,
          anchorPosition: options.anchorPosition,
          targetPinned: options.targetPinned,
          targetPinnedIndex: options.targetPinnedIndex,
        },
      )
    } catch (error) {
      this.clearTransactionTimeout(operationId)
      const quarantinedSnapshot = transactionSnapshotGate.fail(operationId)
      if (this.owner === owner && this.binding && quarantinedSnapshot) {
        this.binding.foldNativeSnapshot(quarantinedSnapshot)
      }
      throw error
    }
    if (this.owner !== owner || !this.binding) {
      this.clearTransactionTimeout(operationId)
      transactionSnapshotGate.fail(operationId)
      return null
    }
    if (!outcome) {
      this.clearTransactionTimeout(operationId)
      const quarantinedSnapshot = transactionSnapshotGate.fail(operationId)
      if (quarantinedSnapshot) {
        recordBenchmarkEvent('nativeWindowSnapshot.transactionReplyFailedAfterEvent', {
          operationId,
          revision: quarantinedSnapshot.revision,
        })
        logSidebarDragDebugAlways('native-window-snapshot:released-after-transaction-failure', {
          ids: quarantinedSnapshot.ids,
          operationId,
          revision: quarantinedSnapshot.revision,
        })
        this.binding.foldNativeSnapshot(quarantinedSnapshot)
      }
      return null
    }

    const currentBinding = this.binding
    const committedSnapshot = outcome.committedSnapshot
    try {
      currentBinding.presentCommitted({
        onBeforeAuthoritativeSnapshotFold: options.onBeforeAuthoritativeSnapshotFold,
        outcome,
      })
    } catch (error) {
      console.error('[browser-shell] failed to present committed sidebar transaction', {
        error,
        operationId,
      })
      this.clearTransactionTimeout(operationId)
      const quarantinedSnapshot = transactionSnapshotGate.fail(operationId)
      currentBinding.foldNativeSnapshot(committedSnapshot)
      if (quarantinedSnapshot && snapshotIsNewer(quarantinedSnapshot, committedSnapshot)) {
        currentBinding.foldNativeSnapshot(quarantinedSnapshot)
      }
      return {
        acceptedRevision: committedSnapshot.revision ?? 0,
        acceptedLayoutRevision: committedSnapshot.layoutRevision ?? 0,
      }
    }
    this.clearTransactionTimeout(operationId)
    const completion = transactionSnapshotGate.complete(operationId, committedSnapshot)
    recordBenchmarkEvent(
      completion.status === 'equivalent'
        ? 'nativeWindowSnapshot.transactionEchoDeduped'
        : completion.status === 'diverged'
          ? 'nativeWindowSnapshot.transactionEchoDiverged'
          : 'nativeWindowSnapshot.transactionReplyWonRace',
      {
        operationId,
        revision: committedSnapshot.revision,
      },
    )
    logSidebarDragDebugAlways('native-transaction:authoritative-presentation-folded', () => ({
      ids: committedSnapshot.ids,
      operationId,
      quarantinedEventStatus: completion.status,
      revision: committedSnapshot.revision,
      visualRows: captureSidebarVisualDebugState(),
    }))
    if (
      completion.status === 'diverged' &&
      snapshotIsNewer(completion.snapshot, committedSnapshot)
    ) {
      console.error('[browser-shell] sidebar transaction event/reply snapshots diverged', {
        eventRevision: completion.snapshot.revision,
        operationId,
        replyRevision: committedSnapshot.revision,
      })
      this.binding.foldNativeSnapshot(completion.snapshot)
    }
    return {
      acceptedRevision: committedSnapshot.revision ?? 0,
      acceptedLayoutRevision: committedSnapshot.layoutRevision ?? 0,
    }
  }

  private nextOperationId(tabId: number): string {
    this.transactionSequence += 1
    return `sidebar-drop-${tabId}-${this.transactionSequence}`
  }

  private armTransactionTimeout(
    operationId: string,
    gate: SidebarNativeTransactionSnapshotGate<BrowserShellElectronWebContentsCurrentWindowSnapshot>,
  ): void {
    this.clearTransactionTimeout(operationId)
    const timeout = this.scheduleTimeout(() => {
      this.transactionTimeouts.delete(operationId)
      if (this.transactionSnapshotGate !== gate) return
      const snapshot = gate.fail(operationId)
      if (!snapshot || !this.binding) return
      recordBenchmarkEvent('nativeWindowSnapshot.transactionGateTimedOut', {
        operationId,
        revision: snapshot.revision,
      })
      this.binding.foldNativeSnapshot(snapshot)
    }, this.transactionTimeoutMs)
    if (typeof timeout === 'object' && timeout && 'unref' in timeout) {
      timeout.unref()
    }
    this.transactionTimeouts.set(operationId, timeout)
  }

  private clearTransactionTimeout(operationId: string): void {
    const timeout = this.transactionTimeouts.get(operationId)
    if (timeout === undefined) return
    this.transactionTimeouts.delete(operationId)
    this.cancelTimeout(timeout)
  }

  private drainTransactionGate(): BrowserShellElectronWebContentsCurrentWindowSnapshot[] {
    for (const timeout of this.transactionTimeouts.values()) this.cancelTimeout(timeout)
    this.transactionTimeouts.clear()
    const snapshots = this.transactionSnapshotGate.drain()
    this.transactionSnapshotGate =
      new SidebarNativeTransactionSnapshotGate<BrowserShellElectronWebContentsCurrentWindowSnapshot>()
    return snapshots
  }
}
