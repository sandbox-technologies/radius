import type {
  BrowserShellRecentlyClosedTabGroupRecordRequest,
  BrowserShellRecentlyClosedTabRecordRequest,
} from '@shared/tabs/recently-closed'
import { closeMainWindowGroupPeers, isMainOwnedWindow } from '@renderer/browser-runtime/window-session'
import type { NativeActiveTabCloseCommittedPayload } from '@shared/tabs/native-active-close'
import type { TabGroup } from '../groups/tab-groups'
import type { WebContentsHandle } from './tab-manager'
import {
  closeDiagnosticError,
  rendererTabCloseDiagnostics,
  summarizeCloseHandles,
  summarizeCloseOutcome,
  summarizeCloseWorkspace,
  type TabCloseDiagnostics,
} from './tab-close-diagnostics'
import type {
  TabWorkspaceModel,
  WorkspaceCloseOutcome,
} from '../workspace/tab-workspace-model'

export type RendererTabCloseOptions = {
  /** Page-requested closes must end the browsing context, not retain it for undo. */
  recordRecentlyClosed?: boolean
  causeLabel?: string
  nextActiveTabId?: number
  expectedLayoutRevision?: number
  expectedRevision?: number
}

export type RendererTabCloseCommitContext = {
  closedTabIds: readonly number[]
  causeLabel: string
  outcome: WorkspaceCloseOutcome
}

export type RendererLastTabReplacement = {
  outcome: string
  tabId: number | null
}

export type RendererActiveTabCloseResult = {
  status: 'blocked' | 'closed' | 'deduplicated' | 'failed' | 'unavailable'
  outcome: WorkspaceCloseOutcome | null
  replacement: RendererLastTabReplacement | null
  error?: unknown
}

export type RendererActiveTabCloseOptions = RendererTabCloseOptions & {
  activeTabId: number
  closeWindowOnLastTab?: boolean
  operationId?: string
  onAccepted?: (outcome: WorkspaceCloseOutcome) => void
  onBeforeClose?: (context: {
    phase: 'initial' | 'beforeunload-retry'
    tabId: number
    tabIndex: number
  }) => void
}

export interface RendererTabCloseRuntimeBinding {
  workspaceModel: Pick<
    TabWorkspaceModel,
    | 'closeActiveTab'
    | 'closeTabs'
    | 'dissolveGroup'
    | 'getLatest'
    | 'markAutoLastTabReplacement'
    | 'adoptCommittedClose'
    | 'publishCoherent'
  >
  getNativeRevision: () => number
  resolveHandles: (tabIds: readonly number[]) => readonly WebContentsHandle[] | null
  prepareRecentlyClosed: (
    handle: WebContentsHandle,
    tabIndex: number,
  ) => BrowserShellRecentlyClosedTabRecordRequest | null
  stashRecentlyClosed: (
    handle: WebContentsHandle,
    request: BrowserShellRecentlyClosedTabRecordRequest | null,
  ) => void
  recordRecentlyClosed: (
    request: BrowserShellRecentlyClosedTabRecordRequest | null,
  ) => Promise<void> | void
  prepareRecentlyClosedGroup: (
    group: TabGroup,
    handles: readonly WebContentsHandle[],
    orderedTabIds: readonly number[],
  ) => BrowserShellRecentlyClosedTabGroupRecordRequest | null
  recordRecentlyClosedGroup: (
    request: BrowserShellRecentlyClosedTabGroupRecordRequest,
  ) => Promise<void> | void
  onCommitted: (context: RendererTabCloseCommitContext) => void
  activateRetainedTab: (tabId: number) => Promise<void>
  afterDerivedClose: () => void
  canAdoptNativeActiveClose: () => boolean
  closeWindow: () => void
  closeWindowOnLastTab: () => boolean
  createLastTabReplacement: () => Promise<RendererLastTabReplacement>
  onLastTabReplacement?: (context: {
    replacement: RendererLastTabReplacement
    sourceTabId: number
  }) => void
  onNativeActiveCloseCommitted?: (
    payload: NativeActiveTabCloseCommittedPayload,
    outcome: WorkspaceCloseOutcome,
  ) => void
  subscribeNativeActiveClose: (
    listener: (payload: NativeActiveTabCloseCommittedPayload) => void,
  ) => (() => void) | null
  onDeduplicated?: (tabIds: readonly number[], causeLabel: string) => void
}

type CloseAttempt = {
  binding: RendererTabCloseRuntimeBinding
  owner: object
  reservedTabIds: readonly number[]
}

/**
 * Window-lifetime owner for ordinary multi-tab close lifecycle.
 *
 * Electron/TabWorkspaceModel remain authoritative for which tabs actually
 * close and for the committed successor/order/group/split snapshot. This
 * service owns only the renderer-side command lifecycle around that native
 * transaction: overlap suppression, recently-closed preparation, and
 * compatibility presentation callbacks while the remaining React shell is
 * being removed.
 */
export class RendererTabCloseService {
  private owner: object | null = null
  private binding: RendererTabCloseRuntimeBinding | null = null
  private readonly closingTabIds = new Set<number>()
  private nativeActiveCloseCleanup: (() => void) | null = null

  constructor(private readonly diagnostics: TabCloseDiagnostics = rendererTabCloseDiagnostics) {}

  bind(owner: object, binding: RendererTabCloseRuntimeBinding): () => boolean {
    if (this.owner !== owner) {
      this.nativeActiveCloseCleanup?.()
      this.nativeActiveCloseCleanup = null
    }
    this.owner = owner
    this.binding = binding
    this.nativeActiveCloseCleanup ??= binding.subscribeNativeActiveClose((payload) => {
      this.adoptNativeActiveClose(owner, payload)
    })
    return () => this.release(owner)
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.nativeActiveCloseCleanup?.()
    this.nativeActiveCloseCleanup = null
    this.owner = null
    this.binding = null
    return true
  }

  readonly isClosing = (tabId: number): boolean => this.closingTabIds.has(tabId)

  reserve(tabIds: readonly number[]): readonly number[] {
    const reservedTabIds: number[] = []
    for (const tabId of new Set(tabIds)) {
      if (this.closingTabIds.has(tabId)) continue
      this.closingTabIds.add(tabId)
      reservedTabIds.push(tabId)
    }
    return reservedTabIds
  }

  releaseReserved(tabIds: readonly number[]): void {
    for (const tabId of tabIds) this.closingTabIds.delete(tabId)
  }

  readonly closeTabs = async (
    tabIds: readonly number[],
    options: RendererTabCloseOptions = {},
  ): Promise<BrowserShellElectronWebContentsCloseTabsResult | null> => {
    const outcome = await this.performClose(tabIds, options)
    return outcome?.closeResult ?? null
  }

  readonly closeTab = async (
    tabId: number,
    options: RendererTabCloseOptions = {},
  ): Promise<boolean> => (await this.requestCloseTab(tabId, options)).closed

  readonly requestCloseTab = async (
    tabId: number,
    options: RendererTabCloseOptions = {},
  ): Promise<ElectronWebContentsCloseResult> => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) {
      this.recordUnavailableClose(tabId, options, 'runtime-unbound')
      return { closed: false, reason: 'runtime-unbound' }
    }
    const workspaceBeforeClose = binding.workspaceModel.getLatest()
    if (!workspaceBeforeClose.orderedTabIds.includes(tabId)) {
      this.recordUnavailableClose(tabId, options, 'tab-not-in-workspace')
      return { closed: false, reason: 'tab-not-in-workspace' }
    }
    if (workspaceBeforeClose.orderedTabIds.length > 1) {
      const outcome = await this.performClose([tabId], {
        causeLabel: options.causeLabel ?? 'runtime.close-tab',
        recordRecentlyClosed: options.recordRecentlyClosed,
        ...(options.expectedLayoutRevision !== undefined
          ? { expectedLayoutRevision: options.expectedLayoutRevision }
          : {}),
        ...(options.expectedRevision !== undefined
          ? { expectedRevision: options.expectedRevision }
          : {}),
      })
      if (!outcome?.closedTabIds.includes(tabId)) {
        return outcome?.closeResult.results?.[tabId] ?? { closed: false, reason: 'close-unavailable' }
      }
      this.currentBinding(owner)?.afterDerivedClose()
      return { closed: true }
    }
    const result = await this.closeActiveTab({
      activeTabId: tabId,
      causeLabel: options.causeLabel ?? 'runtime.close-tab.last',
      recordRecentlyClosed: options.recordRecentlyClosed,
      closeWindowOnLastTab: binding.closeWindowOnLastTab(),
      ...(options.expectedLayoutRevision !== undefined
        ? { expectedLayoutRevision: options.expectedLayoutRevision }
        : {}),
      ...(options.expectedRevision !== undefined
        ? { expectedRevision: options.expectedRevision }
        : options.expectedLayoutRevision === undefined
          ? { expectedRevision: binding.getNativeRevision() }
          : {}),
    })
    return result.outcome?.closeResult.results?.[tabId] ?? {
      closed: result.status === 'closed',
      reason: result.status,
    }
  }

  readonly closeActiveTab = async (
    options: RendererActiveTabCloseOptions,
  ): Promise<RendererActiveTabCloseResult> => {
    const binding = this.binding
    const owner = this.owner
    const diagnostic = this.diagnostics.begin({
      path: options.causeLabel ?? 'runtime.close-active-tab',
      tabIds: [options.activeTabId], closingTabIds: [...this.closingTabIds],
      expectedRevision: options.expectedRevision,
      expectedLayoutRevision: options.expectedLayoutRevision,
    })
    const unavailable = (reason: string): RendererActiveTabCloseResult => {
      this.diagnostics.finish(diagnostic, reason)
      return { status: 'unavailable', outcome: null, replacement: null }
    }
    if (!binding || !owner) {
      return unavailable('runtime-unbound')
    }
    const { activeTabId } = options
    diagnostic.before = summarizeCloseWorkspace(binding.workspaceModel.getLatest())
    if (!binding.workspaceModel.getLatest().orderedTabIds.includes(activeTabId)) {
      return unavailable('tab-not-in-workspace')
    }
    const reservedTabIds = this.reserve([activeTabId])
    if (reservedTabIds.length === 0) {
      this.diagnostics.finish(diagnostic, 'deduplicated')
      binding.onDeduplicated?.([activeTabId], options.causeLabel ?? 'runtime.close-active-tab')
      return { status: 'deduplicated', outcome: null, replacement: null }
    }

    try {
      diagnostic.phase = 'resolve-handles'
      const handles = binding.resolveHandles([activeTabId])
      diagnostic.handles = summarizeCloseHandles(handles)
      const handle = handles?.find((candidate) => candidate.id === activeTabId) ?? null
      if (!handle) return unavailable('handle-unavailable')
      let recentlyClosedRequest: BrowserShellRecentlyClosedTabRecordRequest | null = null
      const causeLabel = options.causeLabel ?? 'runtime.close-active-tab'
      diagnostic.phase = 'native-close-active-tab'
      const outcome = await binding.workspaceModel.closeActiveTab({
        activeTabId,
        cause: {
          source: 'radius',
          label: causeLabel,
          ...(options.operationId ? { operationId: options.operationId } : {}),
        },
        closeWindowOnLastTab: options.closeWindowOnLastTab ?? binding.closeWindowOnLastTab(),
        ...(options.expectedRevision !== undefined
          ? { expectedRevision: options.expectedRevision }
          : {}),
        beforeClose: (_closingTabId, context) => {
          diagnostic.phase = context.phase
          options.onBeforeClose?.({
            phase: context.phase,
            tabId: activeTabId,
            tabIndex: context.tabIndex,
          })
          if (options.recordRecentlyClosed === false || binding.closeWindowOnLastTab()) return undefined
          if (recentlyClosedRequest === null) {
            const prepared = binding.prepareRecentlyClosed(handle, context.tabIndex)
            recentlyClosedRequest = prepared ? { ...prepared, active: true } : null
          }
          if (context.phase === 'beforeunload-retry') {
            binding.stashRecentlyClosed(handle, recentlyClosedRequest)
          }
          return recentlyClosedRequest?.restoreToken
            ? { restoreToken: recentlyClosedRequest.restoreToken }
            : undefined
        },
      })
      diagnostic.result = summarizeCloseOutcome(outcome)
      if (!outcome) return unavailable('workspace-close-unavailable')
      if (!outcome.closedTabIds.includes(activeTabId)) {
        this.diagnostics.finish(diagnostic, 'native-blocked')
        return { status: 'blocked', outcome, replacement: null }
      }

      diagnostic.phase = 'after-native-commit'
      this.diagnostics.finish(diagnostic, 'closed')
      options.onAccepted?.(outcome)
      void binding.recordRecentlyClosed(recentlyClosedRequest)
      const current = this.currentBinding(owner)
      if (!current) return { status: 'closed', outcome, replacement: null }
      current.onCommitted({
        closedTabIds: outcome.closedTabIds,
        causeLabel,
        outcome,
      })
      current.afterDerivedClose()
      if (outcome.lastTabDisposition === 'close-window') {
        current.closeWindow()
        return { status: 'closed', outcome, replacement: null }
      }
      if (outcome.lastTabDisposition !== 'replace') {
        return { status: 'closed', outcome, replacement: null }
      }

      diagnostic.phase = 'last-tab-replacement'
      const replacement = await current.createLastTabReplacement()
      if (replacement.tabId !== null) {
        current.workspaceModel.markAutoLastTabReplacement(replacement.tabId)
      }
      current.onLastTabReplacement?.({ replacement, sourceTabId: activeTabId })
      return { status: 'closed', outcome, replacement }
    } catch (error) {
      diagnostic.error = closeDiagnosticError(error)
      this.diagnostics.finish(diagnostic, 'exception')
      console.warn('[browser-shell] failed to close active tab', error)
      return { status: 'failed', outcome: null, replacement: null, error }
    } finally {
      diagnostic.ownerChanged = this.owner !== owner
      diagnostic.durationMs = Date.now() - diagnostic.startedAt
      this.releaseReserved(reservedTabIds)
    }
  }

  readonly closeOtherTabs = async (tabId: number): Promise<void> => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return
    const orderedTabIds = binding.workspaceModel.getLatest().orderedTabIds
    if (!orderedTabIds.includes(tabId)) return
    await this.performClose(
      orderedTabIds.filter((candidate) => candidate !== tabId),
      { causeLabel: 'runtime.close-other-tabs' },
    )
    const current = this.currentBinding(owner)
    if (!current) return
    await this.activateIfRetained(current, tabId)
    current.afterDerivedClose()
  }

  readonly closeTabsToRight = async (tabId: number): Promise<void> => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return
    const orderedTabIds = binding.workspaceModel.getLatest().orderedTabIds
    const tabIndex = orderedTabIds.indexOf(tabId)
    if (tabIndex < 0) return
    await this.performClose(
      orderedTabIds.slice(tabIndex + 1),
      { causeLabel: 'runtime.close-tabs-to-right' },
    )
    const current = this.currentBinding(owner)
    if (!current) return
    await this.activateIfRetained(current, tabId)
    current.afterDerivedClose()
  }

  readonly closeTabsOutsideGroup = async (
    groupTabIds: readonly number[],
  ): Promise<void> => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return
    const orderedTabIds = binding.workspaceModel.getLatest().orderedTabIds
    const groupTabIdSet = new Set(groupTabIds)
    const retainedTabId = orderedTabIds.find((tabId) => groupTabIdSet.has(tabId)) ?? null
    if (retainedTabId === null) return
    await this.performClose(
      orderedTabIds.filter((tabId) => !groupTabIdSet.has(tabId)),
      { causeLabel: 'runtime.close-tabs-outside-group' },
    )
    const current = this.currentBinding(owner)
    if (!current) return
    await this.activateIfRetained(current, retainedTabId)
    current.afterDerivedClose()
  }

  readonly closeTabsToRightOfGroup = async (
    groupTabIds: readonly number[],
  ): Promise<void> => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return
    const orderedTabIds = binding.workspaceModel.getLatest().orderedTabIds
    const groupTabIdSet = new Set(groupTabIds)
    const lastGroupIndex = orderedTabIds.reduce((lastIndex, tabId, index) => (
      groupTabIdSet.has(tabId) ? index : lastIndex
    ), -1)
    if (lastGroupIndex < 0) return
    const retainedTabId = orderedTabIds.find((tabId) => groupTabIdSet.has(tabId)) ?? null
    await this.performClose(
      orderedTabIds.slice(lastGroupIndex + 1),
      { causeLabel: 'runtime.close-tabs-to-right-of-group' },
    )
    const current = this.currentBinding(owner)
    if (!current) return
    if (retainedTabId !== null) await this.activateIfRetained(current, retainedTabId)
    current.afterDerivedClose()
  }

  readonly deleteTabGroup = async (groupId: string): Promise<void> => {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return
    if (isMainOwnedWindow()) return closeMainWindowGroupPeers(groupId, 'members')
    const workspaceBeforeClose = binding.workspaceModel.getLatest()
    const group = workspaceBeforeClose.groups.find((candidate) => candidate.id === groupId)
    if (!group) {
      binding.afterDerivedClose()
      return
    }

    const groupTabIdSet = new Set(group.tabIds)
    const liveGroupTabIds = workspaceBeforeClose.orderedTabIds.filter((tabId) => (
      groupTabIdSet.has(tabId)
    ))
    if (liveGroupTabIds.length === 0) {
      binding.workspaceModel.dissolveGroup(groupId)
      binding.afterDerivedClose()
      return
    }

    const reservedTabIds = this.reserve(liveGroupTabIds)
    if (reservedTabIds.length !== liveGroupTabIds.length) {
      const alreadyClosingTabIds = liveGroupTabIds.filter((tabId) => !reservedTabIds.includes(tabId))
      binding.onDeduplicated?.(alreadyClosingTabIds, 'runtime.delete-tab-group')
      this.releaseReserved(reservedTabIds)
      return
    }

    try {
      const handlesToClose = binding.resolveHandles(liveGroupTabIds)
      if (!handlesToClose || handlesToClose.length !== liveGroupTabIds.length) return
      const recentlyClosedGroup = binding.prepareRecentlyClosedGroup(
        group,
        handlesToClose,
        workspaceBeforeClose.orderedTabIds,
      )
      for (const [index, handle] of handlesToClose.entries()) {
        binding.stashRecentlyClosed(handle, recentlyClosedGroup?.tabs[index] ?? null)
      }

      const outcome = await binding.workspaceModel.closeTabs(liveGroupTabIds, {
        cause: { source: 'radius', label: 'runtime.delete-tab-group.close-tabs' },
        expectedRevision: binding.getNativeRevision(),
      })
      if (!outcome) return
      const closedTabIdSet = new Set(outcome.closedTabIds)
      const closedTabIds = liveGroupTabIds.filter((tabId) => closedTabIdSet.has(tabId))
      if (closedTabIds.length === 0) return

      const closedAllGroupTabs = liveGroupTabIds.every((tabId) => closedTabIdSet.has(tabId))
      if (recentlyClosedGroup && closedAllGroupTabs) {
        void binding.recordRecentlyClosedGroup(recentlyClosedGroup)
      } else if (recentlyClosedGroup) {
        for (const [index, handle] of handlesToClose.entries()) {
          if (!closedTabIdSet.has(handle.id)) continue
          void binding.recordRecentlyClosed(recentlyClosedGroup.tabs[index] ?? null)
        }
      }

      if (closedAllGroupTabs) binding.workspaceModel.dissolveGroup(groupId)
      const committedOutcome = closedAllGroupTabs
        ? { ...outcome, snapshot: binding.workspaceModel.getLatest() }
        : outcome
      const current = this.currentBinding(owner)
      if (!current) return
      current.onCommitted({
        closedTabIds,
        causeLabel: closedAllGroupTabs
          ? 'runtime.delete-tab-group'
          : 'runtime.delete-tab-group.partial',
        outcome: committedOutcome,
      })
      current.afterDerivedClose()
      if (closedAllGroupTabs && committedOutcome.snapshot.orderedTabIds.length === 0 &&
          current.closeWindowOnLastTab()) {
        current.closeWindow()
      }
    } catch (error) {
      console.warn('[browser-shell] failed to close tab group', error)
    } finally {
      this.releaseReserved(reservedTabIds)
    }
  }

  private beginClose(
    tabIds: readonly number[],
    causeLabel: string,
  ): CloseAttempt | null {
    const binding = this.binding
    const owner = this.owner
    if (!binding || !owner) return null
    const requestedTabIds = Array.from(new Set(tabIds))
    const alreadyClosingTabIds = requestedTabIds.filter((tabId) => this.closingTabIds.has(tabId))
    if (alreadyClosingTabIds.length > 0) {
      binding.onDeduplicated?.(alreadyClosingTabIds, causeLabel)
    }
    const reservedTabIds = this.reserve(requestedTabIds)
    if (reservedTabIds.length === 0) return null
    return { binding, owner, reservedTabIds }
  }

  private async performClose(
    tabIds: readonly number[],
    options: RendererTabCloseOptions,
  ): Promise<WorkspaceCloseOutcome | null> {
    const causeLabel = options.causeLabel ?? 'runtime.close-tabs'
    const diagnostic = this.diagnostics.begin({
      path: causeLabel, tabIds, closingTabIds: [...this.closingTabIds],
      expectedRevision: options.expectedRevision,
      expectedLayoutRevision: options.expectedLayoutRevision,
    })
    const attempt = this.beginClose(tabIds, causeLabel)
    if (!attempt) {
      this.diagnostics.finish(diagnostic, this.binding && this.owner ? 'deduplicated' : 'runtime-unbound')
      return null
    }
    const { binding, owner, reservedTabIds } = attempt
    const reservedTabIdSet = new Set(reservedTabIds)

    try {
      const workspaceBeforeClose = binding.workspaceModel.getLatest()
      diagnostic.before = summarizeCloseWorkspace(workspaceBeforeClose)
      const liveClosingTabIds = workspaceBeforeClose.orderedTabIds.filter((tabId) => (
        reservedTabIdSet.has(tabId)
      ))
      if (liveClosingTabIds.length === 0) {
        this.diagnostics.finish(diagnostic, 'tab-not-in-workspace')
        return null
      }

      diagnostic.phase = 'resolve-handles'
      const handlesToClose = binding.resolveHandles(liveClosingTabIds)
      diagnostic.handles = summarizeCloseHandles(handlesToClose)
      if (!handlesToClose || handlesToClose.length === 0) {
        this.diagnostics.finish(diagnostic, 'handle-unavailable')
        return null
      }

      diagnostic.phase = 'prepare-recently-closed'
      const recentlyClosedRequestsByTabId = new Map<
        number,
        BrowserShellRecentlyClosedTabRecordRequest | null
      >()
      for (const handle of handlesToClose) {
        const request = options.recordRecentlyClosed === false || binding.closeWindowOnLastTab()
          ? null
          : binding.prepareRecentlyClosed(
            handle,
            workspaceBeforeClose.orderedTabIds.indexOf(handle.id),
          )
        recentlyClosedRequestsByTabId.set(handle.id, request)
        if (request) binding.stashRecentlyClosed(handle, request)
      }

      diagnostic.phase = 'native-close-tabs'
      diagnostic.expectedRevision = options.expectedRevision ?? (
        options.expectedLayoutRevision === undefined ? binding.getNativeRevision() : undefined
      )
      const outcome = await binding.workspaceModel.closeTabs(liveClosingTabIds, {
        cause: { source: 'radius', label: causeLabel },
        ...(options.nextActiveTabId !== undefined ? { nextActiveTabId: options.nextActiveTabId } : {}),
        ...(options.expectedLayoutRevision !== undefined
          ? { expectedLayoutRevision: options.expectedLayoutRevision }
          : {}),
        ...(options.expectedRevision !== undefined
          ? { expectedRevision: options.expectedRevision }
          : diagnostic.expectedRevision !== undefined
            ? { expectedRevision: diagnostic.expectedRevision }
            : {}),
      })
      diagnostic.result = summarizeCloseOutcome(outcome)
      if (!outcome) {
        this.diagnostics.finish(diagnostic, 'workspace-close-unavailable')
        return null
      }

      const closedTabIds = outcome.closedTabIds.filter((tabId) => reservedTabIdSet.has(tabId))
      const acceptedIds = new Set(closedTabIds)
      const liveIdsBeforeClose = new Set(workspaceBeforeClose.orderedTabIds)
      // Preparation precedes the native transaction, so every member of a
      // bulk close sees the original group. When no member survives (including
      // canceled closes), each accepted record needs the definition: history
      // can reopen any member first, and batch timestamps can tie.
      for (const group of workspaceBeforeClose.groups) {
        const members = group.tabIds.filter(id => liveIdsBeforeClose.has(id))
        if (members.length === 0 || members.some(id => !acceptedIds.has(id))) continue
        for (const memberId of members) {
          const request = recentlyClosedRequestsByTabId.get(memberId)
          if (!request) continue
          recentlyClosedRequestsByTabId.set(memberId, {
            ...request,
            closingGroup: {
              groupId: group.id,
              title: group.name,
              collapsed: group.collapsed,
              ...(group.color ? { color: group.color } : {}),
            },
          })
        }
      }
      this.diagnostics.finish(diagnostic,
        liveClosingTabIds.every((tabId) => closedTabIds.includes(tabId)) ? 'closed' : 'native-blocked')
      diagnostic.phase = 'after-native-commit'
      for (const closedTabId of closedTabIds) {
        void binding.recordRecentlyClosed(
          recentlyClosedRequestsByTabId.get(closedTabId) ?? null,
        )
      }
      if (closedTabIds.length > 0) {
        this.currentBinding(owner)?.onCommitted({ closedTabIds, causeLabel, outcome })
      }
      return outcome
    } catch (error) {
      diagnostic.error = closeDiagnosticError(error)
      this.diagnostics.finish(diagnostic, 'exception')
      console.warn('[browser-shell] failed to close tab batch', error)
      return null
    } finally {
      diagnostic.ownerChanged = this.owner !== owner
      diagnostic.durationMs = Date.now() - diagnostic.startedAt
      this.releaseReserved(reservedTabIds)
    }
  }

  private recordUnavailableClose(tabId: number, options: RendererTabCloseOptions, reason: string): void {
    const diagnostic = this.diagnostics.begin({
      path: options.causeLabel ?? 'runtime.close-tab',
      tabIds: [tabId], closingTabIds: [...this.closingTabIds],
      expectedRevision: options.expectedRevision,
      expectedLayoutRevision: options.expectedLayoutRevision,
    })
    this.diagnostics.finish(diagnostic, reason)
  }

  private async activateIfRetained(
    binding: RendererTabCloseRuntimeBinding,
    tabId: number,
  ): Promise<void> {
    if (!binding.workspaceModel.getLatest().orderedTabIds.includes(tabId)) return
    await binding.activateRetainedTab(tabId)
  }

  private adoptNativeActiveClose(
    owner: object,
    payload: NativeActiveTabCloseCommittedPayload,
  ): void {
    const binding = this.currentBinding(owner)
    if (!binding || !binding.canAdoptNativeActiveClose() || payload.result.closed !== true) return
    const tabId = Number(payload.request.tabId)
    if (!Number.isInteger(tabId) || tabId <= 0) return
    const before = binding.workspaceModel.getLatest()
    if (!before.orderedTabIds.includes(tabId)) return
    const orderedTabIds = before.orderedTabIds.filter((candidate) => candidate !== tabId)
    const activeTabId = Number.isInteger(payload.result.activeTabId) &&
      payload.result.activeTabId > 0
      ? payload.result.activeTabId
      : null
    if (activeTabId !== null && !orderedTabIds.includes(activeTabId)) return

    const closeResult: BrowserShellElectronWebContentsCloseTabsResult = {
      acceptedRevision: payload.result.revision,
      acceptedLayoutRevision: payload.result.layoutRevision,
      snapshotDeferred: true,
      activeTabId,
      closedTabIds: [tabId],
      blockedTabIds: [],
      ids: orderedTabIds,
      results: {
        [tabId]: { closed: true },
      },
      timing: {
        serviceTotalMs: payload.result.serviceTotalMs,
        restoreRegistrationMs: payload.result.restoreRegistrationMs,
        nativeMutationMs: payload.result.nativeMutationMs,
        ackStateMs: payload.result.ackStateMs,
        totalMs: payload.result.serviceTotalMs,
      },
    }
    const outcome = binding.workspaceModel.adoptCommittedClose(closeResult, {
      cause: { source: 'radius', label: 'main-native-close-shortcut' },
    })
    if (!outcome) return
    binding.workspaceModel.publishCoherent()
    const current = this.currentBinding(owner)
    if (!current) return
    current.onCommitted({
      closedTabIds: [tabId],
      causeLabel: 'main-native-close-shortcut',
      outcome,
    })
    current.onNativeActiveCloseCommitted?.(payload, outcome)
  }

  private currentBinding(owner: object): RendererTabCloseRuntimeBinding | null {
    return this.owner === owner ? this.binding : null
  }
}

export const rendererTabCloseService = new RendererTabCloseService()
