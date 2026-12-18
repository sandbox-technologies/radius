import { equalBrowserWireValue } from './window-session'
import { AppKitProjectionCache, freezeAppKitProjection, projectAppKitWindow, projectNativeGroups, type WindowPresentation } from '@shared/browser-runtime/appkit-projection'
import type { BrowserWindowCommand, BrowserWindowCloseBatchResult } from '@shared/browser-runtime/window-session'
import type { NativeBrowserShellCommandResult, NativeBrowserShellIntent, NativeBrowserShellState, NativeBrowserShellTabGroup } from '@shared/native-shell/contracts'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { BrowserWindowSession } from './window-session'
import { isProjectFolderTabGroup, tabGroupFromNativeShellPresentation, type TabGroup } from '@shared/tabs/tab-group-observation'
import { tabGroupProjectContext } from '@shared/tabs/tab-project-context'
import { basicGroupMenu, basicSectionMenu, basicTabCommand, basicTabMenu } from './basic-tab-menu'
import { nativeProductGroups } from './tab-creation-policy'
import type { NativeBrowserShellContextMenuRequest } from '../features/native-shell/native-browser-shell-bridge'
import type { TabContextMenuShowResponse } from '@shared/tabs/tab-context-menu'
import { NativeSplitResizeSessionService, nativeSplitResizeLayoutAvailable } from '@shared/native-shell/split-resize-session'
import { nativeTabMoveStructure } from './tab-move-fence'
import { isChatComposerSurfaceUrl } from '@shared/tabs/chat-composer-surface'

export interface AppKitPort {
  show(state: NativeBrowserShellState, onIntent: (intent: NativeBrowserShellIntent) => void): boolean
  update(state: NativeBrowserShellState): boolean
  hide(shellId: string): boolean
  acknowledge(result: NativeBrowserShellCommandResult): boolean
  forward(intent: NativeBrowserShellIntent): void
  showTabMenu?(request: NativeBrowserShellContextMenuRequest): TabContextMenuShowResponse | null
}

/** Window-owned chrome. A renderer is an optional, replaceable presentation provider. */
export class MainAppKitAdapter {
  private off: (() => void) | null = null
  private shown = false
  private revision = 0
  private publishedContent: NativeBrowserShellState | undefined
  private readonly projection = new AppKitProjectionCache()
  private supplemental: NativeBrowserShellState | null = null
  private state: NativeBrowserShellState | null = null
  private sidebar: { sidebarWidth?: number; sidebarCollapsed?: boolean } = {}
  private readonly pending = new Map<string, NativeBrowserShellIntent>()
  private readonly seen = new Set<string>()
  private readonly splitResize = new NativeSplitResizeSessionService()
  private readonly moveFences = new Map<string, string>()
  private readonly emptyProjectGroups = new Map<string, NativeBrowserShellTabGroup>()
  private readonly closedProjectGroupIds = new Set<string>()
  private readonly closedProjectIds = new Set<string>()
  private lastNativeProjectGroups = new Map<string, TabGroup>()
  private readonly emptyProjectGroupListeners = new Set<() => void>()
  private emptyProjectGroupsDigest = '[]'

  constructor(private readonly session: BrowserWindowSession, private readonly port: AppKitPort,
    private readonly presentation: () => WindowPresentation,
    private readonly onError: (error: unknown) => void = console.error) {}

  start(): void {
    if (this.off) return
    this.off = this.session.subscribe(() => { this.publish() })
    if (!this.shown) { this.off(); this.off = null; throw Error('Main-owned native shell failed to attach') }
  }

  present = (state: NativeBrowserShellState): boolean => {
    if (!this.off) return false
    if (this.supplemental?.shellId === state.shellId && state.revision < this.supplemental.revision) return false
    if (this.supplemental?.shellId !== state.shellId) this.detach()
    // The renderer owns the incoming envelope. Own an immutable copy before
    // retaining row identities across later native selection observations.
    // Its next full envelope usually repeats the same background-row extras;
    // retain equal owned rows so that echo does not invalidate every row cache.
    const previousTabs = new Map(this.supplemental?.tabs.map(tab => [tab.tabId, tab]) ?? [])
    const retained = state.tabs.map(tab => {
      const previous = previousTabs.get(tab.tabId)
      return previous && equalBrowserWireValue(previous, tab) ? previous : null
    })
    const owned = structuredClone({ ...state, tabs: state.tabs.filter((_, index) => retained[index] === null) })
    let index = 0
    const changed = owned.tabs
    owned.tabs = retained.map(tab => tab ?? changed[index++])
    this.supplemental = freezeAppKitProjection(owned)
    return this.publish()
  }

  detach = (shellId?: string): boolean => {
    if (shellId !== undefined && shellId !== this.supplemental?.shellId) return false
    this.supplemental = null
    for (const intent of this.pending.values()) this.reply(intent, 'rejected', 'The UI capability disconnected.')
    this.pending.clear()
    return !this.off || this.publish()
  }

  getEmptyProjectGroups(): ReadonlyArray<NativeBrowserShellTabGroup> {
    return this.state?.tabGroups.filter(group => group.tabIds.length === 0 && isProjectFolderTabGroup(group)) ?? []
  }

  getEmptyProjectGroup(groupId: string): NativeBrowserShellTabGroup | undefined {
    return this.getEmptyProjectGroups().find(group => group.id === groupId)
  }

  dismissProjectGroup(groupId: string): boolean {
    const empty = this.emptyProjectGroups.get(groupId)
      ?? this.state?.tabGroups.find(group => group.id === groupId && isProjectFolderTabGroup(group))
    const native = this.lastNativeProjectGroups.get(groupId)
    const projectId = empty?.projectId ?? native?.projectId
    const deletedEmpty = this.emptyProjectGroups.delete(groupId)
    if (projectId) {
      this.closedProjectIds.add(projectId)
      for (const [id, candidate] of this.emptyProjectGroups) {
        if (candidate.projectId === projectId) this.emptyProjectGroups.delete(id)
      }
    }
    this.closedProjectGroupIds.add(groupId)
    if (!deletedEmpty && !empty && !native) return false
    return this.off ? this.publish() : true
  }

  restoreDismissedProjectGroup(groupId: string): void {
    const removedGroup = this.closedProjectGroupIds.delete(groupId)
    const projectId = this.lastNativeProjectGroups.get(groupId)?.projectId
    const removedProject = projectId ? this.closedProjectIds.delete(projectId) : false
    if (!removedGroup && !removedProject) return
    if (this.off) this.publish()
  }

  updateEmptyProjectGroup(
    groupId: string,
    updater: (group: NativeBrowserShellTabGroup) => NativeBrowserShellTabGroup,
  ): boolean {
    const existing = this.emptyProjectGroups.get(groupId) ?? this.getEmptyProjectGroup(groupId)
    if (!existing) return false
    this.closedProjectGroupIds.delete(groupId)
    if (existing.projectId) this.closedProjectIds.delete(existing.projectId)
    this.emptyProjectGroups.set(groupId, updater({ ...existing, tabIds: [] }))
    return this.off ? this.publish() : true
  }

  subscribeEmptyProjectGroups(listener: () => void): () => void {
    this.emptyProjectGroupListeners.add(listener)
    return () => { this.emptyProjectGroupListeners.delete(listener) }
  }

  acknowledge = (result: NativeBrowserShellCommandResult): boolean => {
    const intent = this.pending.get(result.commandId)
    if (!intent || result.shellId !== this.supplemental?.shellId) return false
    this.pending.delete(result.commandId)
    return this.port.acknowledge({ ...result, shellId: intent.shellId, sourceRevision: intent.sourceRevision,
      sourceNativeRevision: intent.sourceNativeRevision, sourceNativeLayoutRevision: intent.sourceNativeLayoutRevision })
  }

  dispose(): void {
    this.off?.(); this.off = null
    this.detach()
    if (this.shown && this.state) this.port.hide(this.state.shellId)
    this.shown = false
    this.state = null
    this.publishedContent = undefined
    this.seen.clear()
    this.splitResize.reset()
    this.moveFences.clear()
    this.emptyProjectGroups.clear()
    this.closedProjectGroupIds.clear()
    this.closedProjectIds.clear()
    this.lastNativeProjectGroups.clear()
    this.emptyProjectGroupListeners.clear()
    this.emptyProjectGroupsDigest = '[]'
    this.projection.clear()
  }

  get presentedTabs(): ReadonlyArray<NativeBrowserShellState['tabs'][number]> {
    return this.state?.tabs ?? []
  }

  refresh(force = false): void { if (this.off) this.publish(force) }

  private syncEmptyProjectGroups(model: BrowserWindowModel): void {
    const current = new Map<string, TabGroup>()
    for (const group of nativeProductGroups(model)) {
      if (!isProjectFolderTabGroup(group)) continue
      const previous = this.lastNativeProjectGroups.get(group.id)
      const isNewOrReplacedNativeGroup = !previous || previous.nativeGroupId !== group.nativeGroupId
      current.set(group.id, group)
      this.emptyProjectGroups.delete(group.id)
      if (isNewOrReplacedNativeGroup) {
        this.closedProjectGroupIds.delete(group.id)
        if (group.projectId) this.closedProjectIds.delete(group.projectId)
      }
    }
    for (const [groupId, previous] of this.lastNativeProjectGroups) {
      if (current.has(groupId)) continue
      if (this.closedProjectGroupIds.has(groupId)) continue
      this.emptyProjectGroups.set(groupId, {
        id: previous.id,
        managed: true,
        pinned: previous.pinned === true,
        name: previous.name,
        tabIds: [],
        color: previous.color,
        collapsed: previous.collapsed,
        kind: previous.kind,
        projectId: previous.projectId,
        workspaceKind: previous.workspaceKind,
        nativeOrderIndex: previous.nativeOrderIndex,
      })
    }
    this.lastNativeProjectGroups = current
  }

  private effectiveSupplemental(): NativeBrowserShellState | null {
    if (!this.supplemental || (this.closedProjectGroupIds.size === 0 && this.closedProjectIds.size === 0)) {
      return this.supplemental
    }
    const filtered = this.supplemental.tabGroups.filter(group =>
      !this.closedProjectGroupIds.has(group.id)
      && !(group.projectId && this.closedProjectIds.has(group.projectId)))
    return filtered.length === this.supplemental.tabGroups.length
      ? this.supplemental
      : { ...this.supplemental, tabGroups: filtered }
  }

  private publish(force = false): boolean {
    const model = this.session.getSnapshot().model
    this.syncEmptyProjectGroups(model)
    const next = projectAppKitWindow(
      model,
      this.presentation(),
      this.revision + 1,
      this.effectiveSupplemental(),
      this.projection,
      [...this.emptyProjectGroups.values()],
    )
    Object.assign(next, this.sidebar)
    // Ignore counters synthesized by projectAppKitWindow for each publication.
    const content = freezeAppKitProjection({ ...next, revision: 0,
      singlePaneLayout: { ...next.singlePaneLayout, layoutRevision: 0 },
      splitPaneToolbars: next.splitPaneToolbars.map(toolbar => ({ ...toolbar, presentationRevision: 0, layoutRevision: 0 })) })
    if (!force && this.shown && equalBrowserWireValue(content, this.publishedContent)) return true
    const accepted = this.shown ? this.port.update(next) : this.port.show(next, this.dispatch)
    if (accepted) {
      this.revision = next.revision
      this.publishedContent = content
      this.shown = true; this.state = next
      const nextEmptyDigest = JSON.stringify(this.getEmptyProjectGroups())
      if (nextEmptyDigest !== this.emptyProjectGroupsDigest) {
        this.emptyProjectGroupsDigest = nextEmptyDigest
        for (const listener of this.emptyProjectGroupListeners) listener()
      }
      // AppKit may hold a drag's older published revision while unrelated
      // loading/freeze observations arrive. Retain only a bounded digest of
      // that native placement state, not snapshots or a second tab store.
      const key = `${model.revision}:${model.layoutRevision}`
      if (!this.moveFences.has(key)) this.moveFences.set(key, nativeTabMoveStructure(model))
      while (this.moveFences.size > 128) this.moveFences.delete(this.moveFences.keys().next().value as string)
    }
    return accepted
  }

  private reply(intent: NativeBrowserShellIntent, status: NativeBrowserShellCommandResult['status'], message: string | null,
    revisions?: { revision: number; layoutRevision: number }): void {
    if (!this.shown) return
    this.port.acknowledge({ protocolVersion: intent.protocolVersion, shellId: intent.shellId,
      commandId: intent.commandId, sourceRevision: intent.sourceRevision,
      sourceNativeRevision: intent.sourceNativeRevision, sourceNativeLayoutRevision: intent.sourceNativeLayoutRevision,
      status, message, acceptedRevision: revisions?.revision ?? null, acceptedLayoutRevision: revisions?.layoutRevision ?? null })
  }

  private readonly dispatch = (intent: NativeBrowserShellIntent): void => {
    if (process.env.RADIUS_NATIVE_SHELL_TRACE === '1') console.info('[main-appkit:intent]', {
      action: intent.action, commandId: intent.commandId, shown: this.shown,
      shellMatches: intent.shellId === this.state?.shellId, duplicate: this.seen.has(intent.commandId),
      sourceNativeRevision: intent.sourceNativeRevision, sourceNativeLayoutRevision: intent.sourceNativeLayoutRevision,
      ...(intent.action === 'tab-tear-out' ? {
        operationId: intent.operationId, phase: intent.phase, sequence: intent.sequence,
      } : {}),
    })
    if (!this.shown || !this.state || intent.shellId !== this.state.shellId || this.seen.has(intent.commandId)) return
    this.seen.add(intent.commandId)
    if (this.seen.size > 2048) for (const id of [...this.seen].slice(0, 1024)) this.seen.delete(id)
    const model = this.session.getSnapshot().model
    if (intent.sourceRevision > this.state.revision || intent.sourceNativeRevision > model.revision
      || intent.sourceNativeLayoutRevision > model.layoutRevision
      || ('tabId' in intent && !model.ids.includes(intent.tabId))) {
      this.reply(intent, 'rejected', 'This browser state is no longer available.'); return
    }
    if ((intent.action === 'reorder-tab' || intent.action === 'reorder-group')
      && !this.moveFences.has(`${intent.sourceNativeRevision}:${intent.sourceNativeLayoutRevision}`)) {
      this.reply(intent, 'rejected', 'The captured native placement state is no longer available.'); return
    }
    let command: BrowserWindowCommand | null = null
    switch (intent.action) {
      case 'resize-split': {
        if (!nativeSplitResizeLayoutAvailable({ nativeLayoutRevision: model.layoutRevision, splitLayout: model.layout }, intent) ||
          !this.splitResize.apply(intent) || model.activeTabId === null) {
          this.splitResize.reject(intent.sessionId)
          this.reply(intent, 'rejected', `The native split resize session is stale or invalid (${intent.phase}; `
            + `model ${intent.sourceNativeRevision}/${model.revision}; layout ${intent.sourceNativeLayoutRevision}/${model.layoutRevision}).`)
          return
        }
        if (intent.phase !== 'commit') { this.reply(intent, 'accepted', null); return }
        // AppKit already owns transient viewport geometry. Commit only weights;
        // native reads its own layout and retains topology, focus and metadata.
        // Do not fence unrelated model publications (or re-read the whole model
        // to rebase them): native atomically checks the captured layout revision.
        void this.session.execute({ type: 'transaction', plan: {
          operations: [{ type: 'setSplitSizes', anchorWcId: model.activeTabId, splitId: intent.splitId,
            sizes: [...intent.sizes], expectedLayoutRevision: intent.sourceNativeLayoutRevision }] } }).then(result => {
          const accepted = result as { revision: number; layoutRevision: number }
          if (!Number.isSafeInteger(accepted?.revision) || !Number.isSafeInteger(accepted?.layoutRevision)) {
            throw Error('Native resize did not return committed revisions')
          }
          this.reply(intent, 'accepted', null, accepted)
        }).catch(error => {
          this.splitResize.reject(intent.sessionId)
          this.onError(error)
          this.reply(intent, 'failed', error instanceof Error ? error.message : String(error))
        })
        return
      }
      case 'new-tab': command = { type: 'capability', capability: 'omnibox', command: 'new-tab' }; break
      case 'tab-tear-out': command = { type: 'capability', capability: 'tear-out', command: 'intent', argument: intent }; break
      case 'reorder-tab': command = { type: 'capability', capability: 'tab-moves', command: 'move', argument: {
        tabIds: intent.tabIds, index: intent.index, expectedRevision: intent.sourceNativeRevision,
        expectedStructure: this.moveFences.get(`${intent.sourceNativeRevision}:${intent.sourceNativeLayoutRevision}`),
        anchorTabId: intent.targetTabId, anchorPosition: intent.targetPosition,
        targetGroup: intent.targetGroupId ? { groupId: intent.targetGroupId,
          ...(intent.targetGroupTabIndex === null ? {} : { tabIndex: intent.targetGroupTabIndex }) } : null,
        ...(intent.targetGroupId ? {} : { targetPinned: intent.targetPinned, targetPinnedIndex: intent.targetPinnedIndex }),
      } }; break
      case 'reorder-group': command = { type: 'capability', capability: 'tab-moves', command: 'move-group', argument: {
        groupId: intent.groupId, index: intent.index, expectedRevision: intent.sourceNativeRevision,
        expectedStructure: this.moveFences.get(`${intent.sourceNativeRevision}:${intent.sourceNativeLayoutRevision}`),
        options: { pinned: intent.targetPinned, ...(intent.targetSectionIndex === null ? {}
          : intent.targetPinned ? { pinnedGroupIndex: intent.targetSectionIndex } : { normalGroupOrderIndex: intent.targetSectionIndex }) },
      } }; break
      case 'open-tab-search': command = { type: 'capability', capability: 'omnibox', command: 'search-tabs' }; break
      case 'focus-address': command = { type: 'capability', capability: 'omnibox', command: 'focus-address', argument: { tabId: intent.tabId } }; break
      case 'open-split-menu':
        command = { type: 'capability', capability: 'splits', command: 'show', argument: {
          tabId: intent.tabId, cellId: intent.cellId, anchorRect: intent.anchorRect, coordinateSpace: 'view',
          expectedLayoutRevision: intent.sourceNativeLayoutRevision,
        } }
        break
      case 'split-menu-command': {
        const argument = { tabId: intent.tabId, cellId: intent.cellId,
          expectedRevision: intent.sourceNativeRevision, expectedLayoutRevision: intent.sourceNativeLayoutRevision }
        const action = intent.command
        const operation = action === 'select' ? 'split' : action === 'separate-tab-from-split' ? 'separate'
          : action === 'move-tab-left' || action === 'move-tab-right' ? 'move' : 'open-picker'
        command = { type: 'capability', capability: 'splits', command: operation, argument: {
          ...argument,
          ...(operation === 'separate' ? {} : { direction: action === 'move-tab-left' || action === 'add-left-split' ? 'left'
            : action === 'add-up-split' ? 'up' : action === 'add-down-split' ? 'down' : 'right' }),
          ...(operation === 'split' ? { targetTabId: intent.targetTabId } : {}),
        } }
        break
      }
      case 'clear-tabs': command = { type: 'capability', capability: 'tabs', command: 'clear',
        argument: { expectedRevision: intent.sourceNativeRevision } }; break
      case 'activate-tab': command = { type: 'select', target: { kind: 'tab', tabId: intent.tabId } }; break
      case 'focus-split-cell': command = { type: 'select', target: { kind: 'tab', tabId: intent.tabId, cellId: intent.cellId } }; break
      case 'close-tab': command = { type: 'close', tabId: intent.tabId }; break
      case 'close-split-cell': command = { type: 'close-cell', tabId: intent.tabId, cellId: intent.cellId }; break
      case 'navigate-back': command = { type: 'back', tabId: intent.tabId }; break
      case 'navigate-forward': command = { type: 'forward', tabId: intent.tabId }; break
      case 'reload-active-tab': command = { type: 'reload-or-stop', tabId: intent.tabId }; break
      case 'tab-command':
        if (intent.command === 'rename-tab' && !isChatComposerSurfaceUrl(model.states.find(tab => tab.id === intent.tabId)?.url)) {
          command = { type: 'capability', capability: 'tab-metadata', command: 'set-title',
            argument: { tabId: intent.tabId, title: intent.value } }
          break
        }
        if (intent.command === 'new-group') {
          command = { type: 'capability', capability: 'tab-groups', command: 'create',
            argument: { tabId: intent.tabId, expectedRevision: intent.sourceNativeRevision } }
          break
        }
        if (intent.command === 'new-tab-right') {
          command = { type: 'capability', capability: 'tab-creation', command: 'open', argument: { afterTabId: intent.tabId } }
          break
        }
        command = basicTabCommand(intent.tabId, intent.command)
        if (command) break
        this.forwardOptional(intent)
        return
      case 'group-command': {
        if (['rename-group', 'pin-group', 'unpin-group', 'ungroup'].includes(intent.command)) {
          if (intent.command === 'ungroup') this.closedProjectGroupIds.add(intent.groupId)
          command = { type: 'capability', capability: 'tab-groups',
            command: intent.command === 'rename-group' ? 'rename' : intent.command === 'ungroup' ? 'ungroup' : 'set-pinned',
            argument: { groupId: intent.groupId, expectedRevision: intent.sourceNativeRevision,
              ...(intent.command === 'rename-group' ? { name: intent.value } : intent.command === 'ungroup' ? {} : { pinned: intent.command === 'pin-group' }) } }
          break
        }
        const groups = projectNativeGroups(model, this.supplemental)
          .filter(group => group.presentation.id === intent.groupId)
        if (groups.length === 1) {
          if (intent.command === 'close-group') this.closedProjectGroupIds.add(intent.groupId)
          command = intent.command === 'new-tab-in-group'
            ? { type: 'capability', capability: 'group-creation', command: 'open',
              argument: { groupId: intent.groupId, expectedRevision: intent.sourceNativeRevision } }
            : { type: intent.command === 'close-group' ? 'close-group' : 'toggle-group-collapsed', groupId: groups[0].nativeGroupId }
          break
        }
        const emptyProjectGroup = groups.length === 0
          ? this.getEmptyProjectGroup(intent.groupId)
          : undefined
        if (!emptyProjectGroup) {
          this.reply(intent, 'rejected', 'The native group is no longer uniquely owned by this window.'); return
        }
        if (intent.command === 'new-tab-in-group') {
          const project = tabGroupProjectContext(tabGroupFromNativeShellPresentation(emptyProjectGroup), undefined).groupProject
          if (!project?.projectPath) {
            this.reply(intent, 'rejected', 'The project folder for this empty group is unavailable.'); return
          }
          command = {
            type: 'capability',
            capability: 'workspace-creation',
            command: 'open',
            argument: {
              workspace: {
                rootPath: project.projectPath,
                label: emptyProjectGroup.name,
                ...(emptyProjectGroup.workspaceKind ? { kind: emptyProjectGroup.workspaceKind } : {}),
              },
              groupId: emptyProjectGroup.id,
              pinned: emptyProjectGroup.pinned === true,
              collapsed: emptyProjectGroup.collapsed === true,
            },
          }
          break
        }
        if (intent.command === 'toggle-collapsed') {
          this.updateEmptyProjectGroup(emptyProjectGroup.id, group => ({ ...group, collapsed: !group.collapsed }))
          if (this.supplemental?.tabGroups.some(group => group.id === emptyProjectGroup.id)) {
            this.forwardOptional(intent)
          } else {
            this.reply(intent, 'accepted', null)
          }
          return
        }
        this.dismissProjectGroup(emptyProjectGroup.id)
        if (this.supplemental?.tabGroups.some(group => group.id === emptyProjectGroup.id)) {
          this.forwardOptional(intent)
        } else {
          this.reply(intent, 'accepted', null)
        }
        return
      }
      case 'open-tab-context-menu': {
        if (this.supplemental) { this.forwardOptional(intent); return }
        try {
          const response = this.port.showTabMenu?.(basicTabMenu(this.state, intent))
          if (!response) throw Error('The native tab menu is unavailable')
          // AppKit routes supported menu items back as fenced tab-command
          // intents. Do not execute a second mutation from their menu reply.
          if (!response.handledInNative && response.action === 'reload-tab') command = { type: 'reload', tabId: intent.tabId }
          else if (!response.handledInNative && response.action !== null) throw Error('Unexpected native tab menu action')
        } catch (error) {
          this.onError(error)
          this.reply(intent, 'failed', error instanceof Error ? error.message : String(error))
          return
        }
        break
      }
      case 'open-group-context-menu': {
        if (this.supplemental) { this.forwardOptional(intent); return }
        try {
          const group = projectNativeGroups(model, null).filter(group => group.presentation.id === intent.groupId)
          if (group.length !== 1) throw Error('The native group is no longer uniquely owned by this window')
          const product = nativeProductGroups(model).find(item => item.nativeGroupId === group[0].nativeGroupId)
          const response = this.port.showTabMenu?.(basicGroupMenu(this.state, intent,
            product?.kind === 'project-chat' && Boolean(product.projectId)))
          if (!response) throw Error('The native group menu is unavailable')
          if (!response.handledInNative && response.action !== null) {
            if (response.action !== 'close-other-tabs' && response.action !== 'close-tabs-to-right' && response.action !== 'delete-group') throw Error('Unexpected native group menu action')
            command = { type: response.action === 'delete-group' ? 'close-group' : response.action === 'close-other-tabs' ? 'close-outside-group' : 'close-right-of-group', groupId: group[0].nativeGroupId }
          }
        } catch (error) {
          this.onError(error)
          this.reply(intent, 'failed', error instanceof Error ? error.message : String(error))
          return
        }
        break
      }
      case 'open-section-context-menu': {
        if (this.supplemental) { this.forwardOptional(intent); return }
        try {
          const response = this.port.showTabMenu?.(basicSectionMenu(this.state, intent))
          if (!response) throw Error('The native project menu is unavailable')
          // AppKit emits a revision-fenced new-worktree-in-section intent.
          // The menu response must never replay that mutation.
          if (!response.handledInNative && response.action !== null) throw Error('Unexpected native project menu action')
        } catch (error) {
          this.onError(error)
          this.reply(intent, 'failed', error instanceof Error ? error.message : String(error))
          return
        }
        break
      }
      case 'new-worktree-in-section': {
        const section = this.state.tabSections.find(section => section.id === intent.sectionId)
        if (!section) { this.reply(intent, 'rejected', 'The native project section is no longer available.'); return }
        command = { type: 'capability', capability: 'worktree-creation', command: 'create',
          argument: { rootPath: section.rootPath, afterGroupIds: section.groupIds, promptForName: false } }
        break
      }
      case 'set-sidebar-collapsed': this.sidebar.sidebarCollapsed = intent.collapsed; this.publish(); break
      case 'resize-sidebar': this.sidebar.sidebarWidth = Math.max(this.state.sidebarMinimumWidth, intent.width); this.publish(); break
      case 'hover-tab':
      case 'leave-tab': break
      default:
        this.forwardOptional(intent)
        return
    }
    if (!command) { this.reply(intent, 'accepted', null); return }
    void this.session.execute(command).then(result => {
      if (command.type === 'select') {
        const receipt = result as { revision: number; layoutRevision: number }
        if (!Number.isSafeInteger(receipt?.revision) || !Number.isSafeInteger(receipt?.layoutRevision)) {
          throw Error('Native selection did not return committed revisions')
        }
        this.reply(intent, 'accepted', null, receipt)
        return
      }
      if (command.type === 'capability' && command.capability === 'worktree-creation') {
        const response = result as { status?: string; message?: string } | null
        if (response?.status === 'rejected') throw Error(response.message ?? 'Worktree creation was rejected')
        if (!response || !['completed', 'cancelled'].includes(response.status ?? '')) throw Error('Invalid worktree creation receipt')
      }
      if (command.type === 'capability' && command.capability === 'tab-moves') {
        const receipt = result as { acceptedRevision?: number; acceptedLayoutRevision?: number } | null
        if (!receipt || !Number.isSafeInteger(receipt.acceptedRevision) || Number(receipt.acceptedRevision) < 0
          || !Number.isSafeInteger(receipt.acceptedLayoutRevision) || Number(receipt.acceptedLayoutRevision) < 0) throw Error('Invalid native move receipt')
        this.reply(intent, 'accepted', null, { revision: receipt.acceptedRevision as number, layoutRevision: receipt.acceptedLayoutRevision as number })
        return
      }
      if (command.type === 'capability' && command.capability === 'tab-groups' &&
        result && typeof result === 'object' && 'warning' in result && typeof result.warning === 'string') {
        this.onError(new Error(result.warning))
        this.reply(intent, 'failed', result.warning)
        return
      }
      const cancelled = command.type === 'capability' && command.capability === 'tabs' && command.command === 'clear'
        ? (result as BrowserWindowCloseBatchResult).blockedTabIds.length > 0
        : command.type === 'close' ? (result as { closed: boolean }).closed === false
        : (command.type === 'close-other' || command.type === 'close-right'
          || command.type === 'close-outside-group' || command.type === 'close-right-of-group' || command.type === 'close-group' || command.type === 'close-cell')
          && ((result as BrowserWindowCloseBatchResult).blockedTabIds.length > 0
            || command.type === 'close-group' && (result as BrowserWindowCloseBatchResult).groupRemoved !== true)
      this.reply(intent, cancelled ? 'rejected' : 'accepted', cancelled
        ? command.type === 'close' ? 'The page declined to close.' : 'The native close batch did not close every target.' : null)
      if (cancelled && intent.action === 'group-command' && intent.command === 'close-group') {
        this.closedProjectGroupIds.delete(intent.groupId)
        this.publish()
      }
    }).catch(error => {
      if (intent.action === 'group-command' && (intent.command === 'close-group' || intent.command === 'ungroup')) {
        this.closedProjectGroupIds.delete(intent.groupId)
        this.publish()
      }
      this.onError(error); this.reply(intent, 'failed', error instanceof Error ? error.message : String(error))
    })
  }

  private forwardOptional(intent: NativeBrowserShellIntent): void {
    if (this.supplemental && this.pending.size < 256) {
      this.pending.set(intent.commandId, intent)
      this.port.forward({ ...intent, shellId: this.supplemental.shellId, sourceRevision: this.supplemental.revision })
    } else this.reply(intent, 'rejected', 'This optional capability has not attached.')
  }
}
