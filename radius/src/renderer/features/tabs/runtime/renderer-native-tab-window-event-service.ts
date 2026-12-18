import { recordBenchmarkDuration } from '../lib/benchmark-diagnostics'
import { getWindowSession } from '@renderer/browser-runtime/window-session'
import { enqueueWindowProjection } from '@renderer/browser-runtime/window-projection-queue'
import type { WebContentsObservedState } from './tab-manager'
import {
  compareNativeWindowSnapshotToProjection,
  type RendererNativeTabStructuralComparison,
  type RendererNativeTabStructuralProjection,
} from './renderer-native-tab-snapshot-policy'

export interface RendererAcceptedNativeTabProjection {
  ids: readonly number[]
  known: boolean
  revision: number
  statesById: ReadonlyMap<number, WebContentsObservedState>
}

export interface RendererNativeTabCloseProjectionOptions {
  closedTabIds: readonly number[]
  ids: readonly number[]
  revision: number
  states?: readonly (ElectronWebContentsObservedState & { id: number })[]
}

export interface RendererNativeTabWindowStatePort {
  canAcceptSnapshot: (
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
    workspace: { nativeRevision: number; nativeLayoutRevision: number; orderedTabIds: readonly number[] },
  ) => boolean
  getAcceptedNativeGroupIds: () => readonly number[] | null
  subscribeAcceptedNativeGroups: (listener: () => void) => () => void
  getAcceptedRevision: () => number
  noteAcceptedRevision: (...revisions: Array<number | null | undefined>) => number
  getFoldedSnapshotRevision: () => number
  hasFoldedSnapshot: () => boolean
  noteFoldedSnapshotRevision: (revision: number | null | undefined) => number
  readAcceptedProjection: (
    fallback: RendererAcceptedNativeTabProjection,
  ) => RendererAcceptedNativeTabProjection
  acceptCompleteSnapshot: (
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ) => RendererAcceptedNativeTabProjection | null
  acceptCreateProjection: (
    ids: readonly number[],
    states: readonly (WebContentsObservedState & { id: number })[],
    revision: number | null,
  ) => RendererAcceptedNativeTabProjection | null
  acceptPromotedOrder: (
    ids: readonly number[],
    revision: number,
    activeTabId?: number | null,
  ) => boolean | null
  acceptCloseProjection: (
    options: RendererNativeTabCloseProjectionOptions,
  ) => RendererAcceptedNativeTabProjection | null
  compareSnapshotToCurrentProjection: (
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ) => RendererNativeTabStructuralComparison | null
}

export interface RendererNativeTabWindowEventBinding {
  enabled: boolean
  getStructuralProjection?: () => RendererNativeTabStructuralProjection
  onSnapshotAfterReconcile?: (
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ) => void
  onSnapshotReconcile: (
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ) => void
  prepareSnapshotReconcile: (
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
    context: { coalesced: boolean; pendingRevision: number | null },
  ) => boolean
  revalidateSnapshot: (
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ) => boolean
  onWindowChanged: (
    webContentsIds: number[],
    details: BrowserShellElectronWebContentsCurrentWindowChangedDetails,
  ) => void
}

interface RendererNativeTabWindowEventServiceDependencies {
  now?: () => number
  queueMicrotask?: (callback: () => void) => void
  requestAnimationFrame?: (callback: () => void) => void
  subscribeSnapshot?: (
    listener: (snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot) => void,
  ) => (() => void) | null | undefined
  subscribeWindowChanged?: (
    listener: (
      webContentsIds: number[],
      details: BrowserShellElectronWebContentsCurrentWindowChangedDetails,
    ) => void,
  ) => (() => void) | null | undefined
}

function defaultSubscribeSnapshot(
  listener: (snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot) => void,
): (() => void) | null | undefined {
  if (
    typeof window === 'undefined'
    || !window.webContents
    || typeof window.webContents.onCurrentWindowSnapshotChanged !== 'function'
  ) {
    return null
  }
  return getWindowSession().subscribeNativeSnapshots(listener)
}

function defaultSubscribeWindowChanged(
  listener: (
    webContentsIds: number[],
    details: BrowserShellElectronWebContentsCurrentWindowChangedDetails,
  ) => void,
): (() => void) | null | undefined {
  if (
    typeof window === 'undefined'
    || !window.webContents
    || typeof window.webContents.onCurrentWindowChanged !== 'function'
  ) {
    return null
  }
  return getWindowSession().subscribeNativeWindowChanges(listener)
}

function orderedIdsEqual(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false
  return left.every((id, index) => id === right[index])
}

function statesForIds(
  ids: readonly number[],
  statesById: ReadonlyMap<number, WebContentsObservedState>,
): Map<number, WebContentsObservedState> {
  const next = new Map<number, WebContentsObservedState>()
  for (const id of ids) {
    const state = statesById.get(id)
    if (state) next.set(id, state)
  }
  return next
}

/**
 * Owns Electron's complete current-window event stream outside React.
 *
 * Snapshot policy remains injected while the remaining projection code is
 * migrated, but subscription lifetime, latest-snapshot coalescing, stale-owner
 * fencing, and the post-reconcile frame boundary belong to this window service.
 */
export class RendererNativeTabWindowEventService {
  private owner: object | null = null
  private binding: RendererNativeTabWindowEventBinding | null = null
  private generation = 0
  private acceptedRevision = 0
  private foldedSnapshotRevision = 0
  private hasFoldedSnapshotValue = false
  private projectionKnown = false
  private projectionIds: readonly number[] = []
  private projectionRevision = 0
  private projectionStatesById = new Map<number, WebContentsObservedState>()
  private acceptedNativeGroupIds: readonly number[] | null = null
  private readonly nativeGroupListeners = new Set<() => void>()
  private readonly statePorts = new WeakMap<object, RendererNativeTabWindowStatePort>()
  private pendingSnapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot | null = null
  private reconcileScheduled = false
  private unsubscribeSnapshot: (() => void) | null = null
  private unsubscribeWindowChanged: (() => void) | null = null
  private readonly now: () => number
  private readonly queueTask: (callback: () => void) => void
  private readonly requestFrame: (callback: () => void) => void
  private readonly subscribeSnapshot: NonNullable<
    RendererNativeTabWindowEventServiceDependencies['subscribeSnapshot']
  >
  private readonly subscribeWindowChanged: NonNullable<
    RendererNativeTabWindowEventServiceDependencies['subscribeWindowChanged']
  >

  constructor(
    dependencies: RendererNativeTabWindowEventServiceDependencies = {},
  ) {
    this.now = dependencies.now ?? (() => globalThis.performance?.now?.() ?? Date.now())
    this.queueTask = dependencies.queueMicrotask ?? enqueueWindowProjection
    this.requestFrame = dependencies.requestAnimationFrame ?? ((callback) => {
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => callback())
        return
      }
      globalThis.setTimeout(callback, 0)
    })
    this.subscribeSnapshot = dependencies.subscribeSnapshot ?? defaultSubscribeSnapshot
    this.subscribeWindowChanged = dependencies.subscribeWindowChanged ?? defaultSubscribeWindowChanged
  }

  bind(owner: object, binding: RendererNativeTabWindowEventBinding): void {
    if (this.owner === owner) {
      this.binding = binding
      this.syncSubscriptions(owner, this.generation)
      return
    }

    this.clear()
    this.owner = owner
    this.binding = binding
    this.generation += 1
    this.acceptedRevision = 0
    this.foldedSnapshotRevision = 0
    this.hasFoldedSnapshotValue = false
    this.syncSubscriptions(owner, this.generation)
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.clear()
    this.owner = null
    this.binding = null
    this.generation += 1
    this.acceptedRevision = 0
    this.foldedSnapshotRevision = 0
    this.hasFoldedSnapshotValue = false
    return true
  }

  forOwner(owner: object): RendererNativeTabWindowStatePort {
    const current = this.statePorts.get(owner)
    if (current) return current
    const ownsState = () => this.owner === owner
    const port: RendererNativeTabWindowStatePort = {
      canAcceptSnapshot: (snapshot, workspace) => {
        // acceptCompleteSnapshot returns the current projection even on a
        // rejected update. Check before changing handles or folding raw IDs.
        if (!ownsState() || snapshot.revision < Math.max(this.acceptedRevision,
          this.projectionRevision, workspace.nativeRevision)) return false
        if (snapshot.revision === workspace.nativeRevision &&
            snapshot.layoutRevision < workspace.nativeLayoutRevision) return false
        const useProjection = this.projectionKnown && this.projectionRevision >= workspace.nativeRevision
        const ids = useProjection ? this.projectionIds : workspace.orderedTabIds
        const revision = useProjection ? this.projectionRevision : workspace.nativeRevision
        if (!useProjection && !revision && !ids.length) return snapshot.membershipComplete === true
        return (snapshot.revision > revision && snapshot.membershipComplete === true)
          || orderedIdsEqual(snapshot.ids, ids)
      },
      getAcceptedNativeGroupIds: () => ownsState() ? this.acceptedNativeGroupIds : null,
      subscribeAcceptedNativeGroups: (listener) => {
        const notify = () => { if (ownsState()) listener() }
        this.nativeGroupListeners.add(notify)
        return () => { this.nativeGroupListeners.delete(notify) }
      },
      getAcceptedRevision: () => ownsState() ? this.getAcceptedRevision() : 0,
      noteAcceptedRevision: (...revisions) => (
        ownsState() ? this.noteAcceptedRevision(...revisions) : 0
      ),
      getFoldedSnapshotRevision: () => ownsState() ? this.getFoldedSnapshotRevision() : 0,
      hasFoldedSnapshot: () => ownsState() && this.hasFoldedSnapshot(),
      noteFoldedSnapshotRevision: (revision) => (
        ownsState() ? this.noteFoldedSnapshotRevision(revision) : 0
      ),
      readAcceptedProjection: (fallback) => (
        ownsState() ? this.readAcceptedProjection(fallback) : fallback
      ),
      acceptCompleteSnapshot: (snapshot) => (
        ownsState() ? this.acceptCompleteSnapshot(snapshot) : null
      ),
      acceptCreateProjection: (ids, states, revision) => (
        ownsState() ? this.acceptCreateProjection(ids, states, revision) : null
      ),
      acceptPromotedOrder: (ids, revision, activeTabId) => (
        ownsState() ? this.acceptPromotedOrder(ids, revision, activeTabId) : null
      ),
      acceptCloseProjection: (options) => (
        ownsState() ? this.acceptCloseProjection(options) : null
      ),
      compareSnapshotToCurrentProjection: (snapshot) => {
        const projection = ownsState()
          ? this.binding?.getStructuralProjection?.()
          : null
        return projection
          ? compareNativeWindowSnapshotToProjection(snapshot, projection)
          : null
      },
    }
    this.statePorts.set(owner, port)
    return port
  }

  private getAcceptedRevision(): number {
    return this.acceptedRevision
  }

  private noteAcceptedRevision(...revisions: Array<number | null | undefined>): number {
    for (const revision of revisions) {
      if (typeof revision === 'number' && Number.isFinite(revision)) {
        this.acceptedRevision = Math.max(this.acceptedRevision, revision)
      }
    }
    return this.acceptedRevision
  }

  private getFoldedSnapshotRevision(): number {
    return this.foldedSnapshotRevision
  }

  private hasFoldedSnapshot(): boolean {
    return this.hasFoldedSnapshotValue
  }

  private noteFoldedSnapshotRevision(revision: number | null | undefined): number {
    if (typeof revision === 'number' && Number.isFinite(revision)) {
      this.foldedSnapshotRevision = Math.max(this.foldedSnapshotRevision, revision)
      this.hasFoldedSnapshotValue = true
    }
    return this.foldedSnapshotRevision
  }

  private readAcceptedProjection(
    fallback: RendererAcceptedNativeTabProjection,
  ): RendererAcceptedNativeTabProjection {
    if (
      fallback.known &&
      (!this.projectionKnown || fallback.revision > this.projectionRevision)
    ) {
      this.projectionKnown = true
      this.projectionIds = [...fallback.ids]
      this.projectionRevision = fallback.revision
      this.projectionStatesById = statesForIds(fallback.ids, fallback.statesById)
      this.setAcceptedNativeGroupIds(null)
    } else if (
      fallback.known &&
      fallback.revision === this.projectionRevision &&
      orderedIdsEqual(fallback.ids, this.projectionIds)
    ) {
      this.projectionStatesById = statesForIds(
        this.projectionIds,
        new Map([...this.projectionStatesById, ...fallback.statesById]),
      )
    }
    return this.projectionKnown ? this.currentProjection() : fallback
  }

  private acceptCompleteSnapshot(
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ): RendererAcceptedNativeTabProjection {
    if (
      this.projectionKnown &&
      (
        snapshot.revision < this.projectionRevision ||
        (
          snapshot.revision === this.projectionRevision &&
          !orderedIdsEqual(snapshot.ids, this.projectionIds)
        )
      )
    ) {
      return this.currentProjection()
    }
    this.projectionKnown = true
    this.projectionIds = [...snapshot.ids]
    this.projectionRevision = snapshot.revision
    this.projectionStatesById = statesForIds(
      snapshot.ids,
      new Map(snapshot.states.map((state) => [state.id, state as WebContentsObservedState])),
    )
    this.setAcceptedNativeGroupIds(snapshot.membershipComplete === false ? null : (
      snapshot.groups.map((group) => group.id).filter((id) => Number.isSafeInteger(id) && id >= 0)
    ))
    return this.currentProjection()
  }

  private acceptCreateProjection(
    ids: readonly number[],
    states: readonly (WebContentsObservedState & { id: number })[],
    revision: number | null,
  ): RendererAcceptedNativeTabProjection | null {
    if (revision === null) {
      // Electron sends compact creates before its revisioned snapshot. Only
      // admit a pure insertion, never invent an order or advance the clock.
      const added = new Set(states.map(state => state.id))
      if (!added.size || added.size !== states.length || new Set(ids).size !== ids.length
        || ids.some(id => !Number.isSafeInteger(id) || id <= 0)
        || ids.length !== this.projectionIds.length + added.size
        || !orderedIdsEqual(ids.filter(id => !added.has(id)), this.projectionIds)) return null
    } else if (
      this.projectionKnown &&
      (
        !Number.isFinite(revision) ||
        revision < this.projectionRevision ||
        (
          revision === this.projectionRevision &&
          !orderedIdsEqual(ids, this.projectionIds)
        )
      )
    ) {
      return this.currentProjection()
    }
    this.projectionKnown = true
    this.projectionIds = [...ids]
    this.projectionRevision = revision !== null && Number.isFinite(revision)
      ? revision
      : this.projectionRevision
    const nextStates = new Map(this.projectionStatesById)
    for (const state of states) nextStates.set(state.id, state)
    this.projectionStatesById = statesForIds(ids, nextStates)
    // Compact mutation replies do not carry preserved empty groups. Wait for
    // the complete native snapshot instead of guessing membership or querying
    // Electron synchronously on a source publication.
    this.setAcceptedNativeGroupIds(null)
    return this.currentProjection()
  }

  private acceptPromotedOrder(
    ids: readonly number[],
    revision: number,
    activeTabId?: number | null,
  ): boolean {
    if (
      !this.projectionKnown ||
      ids.length === 0 ||
      !Number.isFinite(revision) ||
      revision < this.projectionRevision ||
      (
        revision === this.projectionRevision &&
        !orderedIdsEqual(ids, this.projectionIds)
      )
    ) return false
    this.projectionIds = [...ids]
    this.projectionRevision = revision
    this.projectionStatesById = statesForIds(
      ids,
      new Map([...this.projectionStatesById].map(([tabId, state]) => [
          tabId,
          typeof activeTabId === 'number'
            ? { ...state, highlighted: tabId === activeTabId }
            : state,
        ])),
    )
    return true
  }

  private acceptCloseProjection(
    options: RendererNativeTabCloseProjectionOptions,
  ): RendererAcceptedNativeTabProjection {
    if (
      this.projectionKnown &&
      (
        !Number.isFinite(options.revision) ||
        options.revision < this.projectionRevision ||
        (
          options.revision === this.projectionRevision &&
          !orderedIdsEqual(options.ids, this.projectionIds)
        )
      )
    ) {
      return this.currentProjection()
    }
    this.projectionKnown = true
    this.projectionIds = [...options.ids]
    this.projectionRevision = Number.isFinite(options.revision)
      ? options.revision
      : this.projectionRevision
    if (options.states) {
      this.projectionStatesById = statesForIds(
        options.ids,
        new Map(options.states.map((state) => [state.id, state as WebContentsObservedState])),
      )
    } else {
      this.projectionStatesById = statesForIds(options.ids, this.projectionStatesById)
    }
    this.setAcceptedNativeGroupIds(null)
    return this.currentProjection()
  }

  private syncSubscriptions(owner: object, generation: number): void {
    const binding = this.currentBinding(owner, generation)
    if (!binding?.enabled) {
      this.clear()
      return
    }
    if (!this.unsubscribeWindowChanged) {
      this.unsubscribeWindowChanged = this.subscribeWindowChanged((webContentsIds, details) => {
        this.currentBinding(owner, generation)?.onWindowChanged(webContentsIds, details)
      }) ?? null
    }
    if (!this.unsubscribeSnapshot) {
      this.unsubscribeSnapshot = this.subscribeSnapshot((snapshot) => {
        this.handleSnapshot(owner, generation, snapshot)
      }) ?? null
    }
  }

  private handleSnapshot(
    owner: object,
    generation: number,
    snapshot: BrowserShellElectronWebContentsCurrentWindowSnapshot,
  ): void {
    const binding = this.currentBinding(owner, generation)
    if (!binding?.enabled) return
    const shouldReconcile = binding.prepareSnapshotReconcile(snapshot, {
      coalesced: this.reconcileScheduled,
      pendingRevision: this.pendingSnapshot?.revision ?? null,
    })
    if (!shouldReconcile) {
      if (
        this.pendingSnapshot &&
        this.pendingSnapshot.revision < this.acceptedProjectionHighWater()
      ) {
        this.pendingSnapshot = null
      }
      return
    }

    this.pendingSnapshot = snapshot
    if (this.reconcileScheduled) return
    const scheduledAtMs = this.now()
    this.reconcileScheduled = true
    this.queueTask(() => {
      const current = this.currentBinding(owner, generation)
      if (!current?.enabled) return
      this.reconcileScheduled = false
      const pendingSnapshot = this.pendingSnapshot
      this.pendingSnapshot = null
      recordBenchmarkDuration('nativeWindowSnapshot.reconcileMicrotaskDelay', scheduledAtMs, {
        pendingIdsCount: pendingSnapshot?.ids.length ?? null,
        pendingRevision: pendingSnapshot?.revision ?? null,
      })
      if (
        !pendingSnapshot ||
        pendingSnapshot.revision < this.acceptedProjectionHighWater() ||
        current.revalidateSnapshot(pendingSnapshot)
      ) return
      current.onSnapshotReconcile(pendingSnapshot)
      this.requestFrame(() => {
        this.currentBinding(owner, generation)?.onSnapshotAfterReconcile?.(pendingSnapshot)
      })
    })
  }

  private currentBinding(
    owner: object,
    generation: number,
  ): RendererNativeTabWindowEventBinding | null {
    return this.owner === owner && this.generation === generation ? this.binding : null
  }

  private acceptedProjectionHighWater(): number {
    return Math.max(
      this.acceptedRevision,
      this.foldedSnapshotRevision,
      this.projectionRevision,
    )
  }

  private clear(): void {
    this.unsubscribeSnapshot?.()
    this.unsubscribeSnapshot = null
    this.unsubscribeWindowChanged?.()
    this.unsubscribeWindowChanged = null
    this.pendingSnapshot = null
    this.reconcileScheduled = false
    this.projectionKnown = false
    this.projectionIds = []
    this.projectionRevision = 0
    this.projectionStatesById = new Map()
    this.setAcceptedNativeGroupIds(null)
  }

  private setAcceptedNativeGroupIds(ids: readonly number[] | null): void {
    if (ids === this.acceptedNativeGroupIds || (
      ids && this.acceptedNativeGroupIds && orderedIdsEqual(ids, this.acceptedNativeGroupIds)
    )) return
    this.acceptedNativeGroupIds = ids
    for (const listener of this.nativeGroupListeners) listener()
  }

  private currentProjection(): RendererAcceptedNativeTabProjection {
    return {
      ids: this.projectionIds,
      known: this.projectionKnown,
      revision: this.projectionRevision,
      statesById: this.projectionStatesById,
    }
  }
}

export const rendererNativeTabWindowEventService =
  new RendererNativeTabWindowEventService()
