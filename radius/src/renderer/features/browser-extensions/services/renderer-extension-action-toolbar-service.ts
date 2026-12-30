import type {
  BrowserShellExtensionActionContextMenuShowResponse,
  BrowserShellExtensionActionExecuteResponse,
  BrowserShellExtensionActionMetadata,
  BrowserShellExtensionActionPopupAnchorRect,
  BrowserShellExtensionActionPopupClosedEvent,
  BrowserShellExtensionActionsChangedEvent,
  BrowserShellExtensionSidePanelChangedEvent,
  BrowserShellExtensionSidePanelState,
} from '@shared/browser-extensions/action-contracts'

import {
  extensionManagementUrl,
  extensionTooltipLabel,
  rememberExtensionActionIcons,
} from '../lib/action-display'

const ACTION_REFRESH_INTERVAL_MS = 1_500

export interface RendererExtensionActionToolbarTarget {
  browserTabId: number
  openUrl: (url: string) => Promise<unknown> | unknown
  tabId: number
}

export interface RendererExtensionActionToolbarSnapshot {
  actions: readonly BrowserShellExtensionActionMetadata[]
  browserTabId: number | null
  executingExtensionId: string | null
  openPopupExtensionId: string | null
  openSidePanelExtensionId?: string | null
  pinnedActions: readonly BrowserShellExtensionActionMetadata[]
  revision: number
  tabId: number | null
  visibleActions: readonly BrowserShellExtensionActionMetadata[]
}

export interface RendererExtensionActionToolbarHost {
  clearInterval: (timer: number) => void
  execute: (request: {
    extensionId: string
    tabId: number
  }) => Promise<BrowserShellExtensionActionExecuteResponse>
  hidePopup: (request?: { extensionId?: string | null }) => Promise<boolean>
  inspectPopup: (request?: { extensionId?: string | null }) => Promise<{
    success: boolean
    error?: string
  }>
  list: (request: { tabId: number }) => Promise<{
    supported: boolean
    actions: BrowserShellExtensionActionMetadata[]
    error?: string
  }>
  onChanged: (
    listener: (event: BrowserShellExtensionActionsChangedEvent) => void,
  ) => () => void
  onPopupClosed: (
    listener: (event: BrowserShellExtensionActionPopupClosedEvent) => void,
  ) => () => void
  getSidePanel?: (request?: { tabId?: number | null }) => Promise<BrowserShellExtensionSidePanelState>
  onSidePanelChanged?: (
    listener: (event: BrowserShellExtensionSidePanelChangedEvent) => void,
  ) => () => void
  remove: (request: { extensionId: string }) => Promise<boolean>
  reportError: (message: string, error?: unknown) => void
  screenOrigin: () => { x: number; y: number }
  setInterval: (callback: () => void, delay: number) => number
  setPinned: (request: { extensionId: string; pinned: boolean }) => Promise<{
    success: boolean
    error?: string
  }>
  showContextMenu: (request: {
    extensionId: string
    extensionName: string
    screenX: number
    screenY: number
    actions: Array<{
      extensionId: string
      extensionName: string
      title: string
      enabled: boolean
      pinned: boolean
    }>
    pinned: boolean
    canInspectPopup: boolean
    canReadSiteData: boolean
  }) => Promise<BrowserShellExtensionActionContextMenuShowResponse>
  showPopup: (request: {
    extensionId: string
    extensionName: string
    type: BrowserShellExtensionActionMetadata['type']
    tabId: number
    windowId: number
    popupUrl: string
    popupSurface?: BrowserShellExtensionActionMetadata['popupSurface'] | null
    anchorRect: BrowserShellExtensionActionPopupAnchorRect
  }) => Promise<{ success: boolean; error?: string }>
}

const EMPTY_SNAPSHOT: RendererExtensionActionToolbarSnapshot = Object.freeze({
  actions: Object.freeze([]),
  browserTabId: null,
  executingExtensionId: null,
  openPopupExtensionId: null,
  pinnedActions: Object.freeze([]),
  revision: 0,
  tabId: null,
  visibleActions: Object.freeze([]),
})

function actionIdentity(action: BrowserShellExtensionActionMetadata): string {
  return `${action.extensionId}:${action.type}:${action.tabId ?? 'default'}`
}

function actionsEqual(
  left: readonly BrowserShellExtensionActionMetadata[],
  right: readonly BrowserShellExtensionActionMetadata[],
): boolean {
  return left.length === right.length && left.every((action, index) => {
    const candidate = right[index]
    return candidate !== undefined && JSON.stringify(action) === JSON.stringify(candidate)
  })
}

function orderedActions(
  actions: readonly BrowserShellExtensionActionMetadata[],
): BrowserShellExtensionActionMetadata[] {
  return [...actions].sort((left, right) => (
    left.toolbarOrder - right.toolbarOrder || actionIdentity(left).localeCompare(actionIdentity(right))
  ))
}

/**
 * Window-scoped, non-React coordinator for Chromium extension actions.
 *
 * It mirrors one browser target and translates AppKit commands back to the
 * existing Electron APIs. Chromium remains the source of truth. The
 * window-scoped registry below composes one independently fenced worker per
 * ready split pane.
 */
export class RendererExtensionActionToolbarService {
  private active = false
  private generation = 0
  private listeners = new Set<() => void>()
  private refreshTimer: number | null = null
  private target: RendererExtensionActionToolbarTarget | null = null
  private unsubscribeChanged: (() => void) | null = null
  private unsubscribePopupClosed: (() => void) | null = null
  private unsubscribeSidePanelChanged: (() => void) | null = null
  private snapshot: RendererExtensionActionToolbarSnapshot = EMPTY_SNAPSHOT

  constructor(private readonly host: RendererExtensionActionToolbarHost) {}

  readonly getSnapshot = (): RendererExtensionActionToolbarSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  updateTarget(target: RendererExtensionActionToolbarTarget | null): boolean {
    const targetChanged = this.target?.tabId !== target?.tabId ||
      this.target?.browserTabId !== target?.browserTabId
    if (!target) {
      if (!this.target && !this.active) return false
      this.target = null
      this.stop()
      return true
    }
    if (!targetChanged && this.target) {
      this.target.openUrl = target.openUrl
      return false
    }
    const openPopupExtensionId = this.snapshot.openPopupExtensionId
    this.target = target
    if (!this.active) this.start()
    this.generation += 1
    if (openPopupExtensionId) void this.host.hidePopup({ extensionId: openPopupExtensionId })
    this.replace({
      ...EMPTY_SNAPSHOT,
      browserTabId: target.browserTabId,
      revision: this.snapshot.revision + 1,
      tabId: target.tabId,
    })
    void this.refresh()
    return true
  }

  releaseTarget(): boolean {
    return this.updateTarget(null)
  }

  async execute(
    extensionId: string,
    anchorRect: BrowserShellExtensionActionPopupAnchorRect,
  ): Promise<boolean> {
    const target = this.target
    const action = this.snapshot.visibleActions.find((candidate) => (
      candidate.extensionId === extensionId
    ))
    if (!target || !action?.enabled || this.snapshot.executingExtensionId) {
      this.host.reportError(
        '[browser-shell] extension action execute rejected before dispatch',
        {
          requestedExtensionId: extensionId,
          targetTabId: target?.tabId ?? null,
          targetBrowserTabId: target?.browserTabId ?? null,
          visibleExtensionIds: this.snapshot.visibleActions.map((candidate) => candidate.extensionId),
          actionEnabled: action?.enabled ?? null,
          executingExtensionId: this.snapshot.executingExtensionId,
        },
      )
      return false
    }
    const generation = this.generation
    this.replace({ ...this.snapshot, executingExtensionId: extensionId })
    try {
      const response = await this.host.execute({
        extensionId,
        tabId: target.browserTabId,
      })
      if (!this.isCurrent(generation, target)) return false
      if (!response.success || !response.result) {
        this.host.reportError(
          '[browser-shell] extension action execute failed',
          response.error ?? extensionId,
        )
        return false
      }
      const popupShown = await this.presentPopup(response, anchorRect, generation, target)
      await this.refresh()
      return popupShown
    } catch (error) {
      if (this.isCurrent(generation, target)) {
        this.host.reportError('[browser-shell] extension action execute failed', error)
      }
      return false
    } finally {
      if (this.isCurrent(generation, target)) {
        this.replace({ ...this.snapshot, executingExtensionId: null })
      }
    }
  }

  async openContextMenu(
    extensionId: string,
    point: { x: number; y: number },
  ): Promise<boolean> {
    const target = this.target
    const action = this.snapshot.visibleActions.find((candidate) => (
      candidate.extensionId === extensionId
    ))
    if (!target || !action) return false
    const generation = this.generation
    const origin = this.host.screenOrigin()
    try {
      const response = await this.host.showContextMenu({
        extensionId,
        extensionName: extensionTooltipLabel(action),
        screenX: Math.round(origin.x + point.x),
        screenY: Math.round(origin.y + point.y),
        actions: this.snapshot.visibleActions.map((candidate) => ({
          extensionId: candidate.extensionId,
          extensionName: extensionTooltipLabel(candidate),
          title: candidate.title,
          enabled: candidate.enabled,
          pinned: candidate.pinned,
        })),
        pinned: action.pinned,
        canInspectPopup: this.snapshot.openPopupExtensionId === extensionId,
        canReadSiteData: false,
      })
      if (!this.isCurrent(generation, target)) return false
      await this.applyContextMenuResult(action, response)
      return true
    } catch (error) {
      if (this.isCurrent(generation, target)) {
        this.host.reportError('[browser-shell] extension action context menu failed', error)
      }
      return false
    }
  }

  private start(): void {
    if (this.active) return
    this.active = true
    this.unsubscribeChanged = this.host.onChanged((event) => {
      if (event.action) rememberExtensionActionIcons([event.action])
      if (
        event.reason === 'extension-unloaded' &&
        event.extensionId === this.snapshot.openPopupExtensionId
      ) {
        void this.host.hidePopup({ extensionId: event.extensionId })
        this.replace({ ...this.snapshot, openPopupExtensionId: null })
      }
      void this.refresh()
    })
    this.unsubscribePopupClosed = this.host.onPopupClosed((event) => {
      if (
        !event.extensionId ||
        event.extensionId === this.snapshot.openPopupExtensionId
      ) {
        this.replace({ ...this.snapshot, openPopupExtensionId: null })
      }
    })
    this.unsubscribeSidePanelChanged = this.host.onSidePanelChanged?.(() => {
      void this.refresh()
    }) ?? null
    this.refreshTimer = this.host.setInterval(() => {
      void this.refresh()
    }, ACTION_REFRESH_INTERVAL_MS)
  }

  private stop(): void {
    this.generation += 1
    if (this.refreshTimer !== null) this.host.clearInterval(this.refreshTimer)
    this.refreshTimer = null
    this.unsubscribeChanged?.()
    this.unsubscribeChanged = null
    this.unsubscribePopupClosed?.()
    this.unsubscribePopupClosed = null
    this.unsubscribeSidePanelChanged?.()
    this.unsubscribeSidePanelChanged = null
    if (this.snapshot.openPopupExtensionId) {
      void this.host.hidePopup({ extensionId: this.snapshot.openPopupExtensionId })
    }
    this.active = false
    this.replace({ ...EMPTY_SNAPSHOT, revision: this.snapshot.revision + 1 })
  }

  private async refresh(): Promise<void> {
    const target = this.target
    if (!target) return
    const generation = this.generation
    try {
      const [response, sidePanelState] = await Promise.all([
        this.host.list({ tabId: target.browserTabId }),
        this.host.getSidePanel
          ? this.host.getSidePanel({ tabId: target.browserTabId }).catch(() => null)
          : Promise.resolve(null),
      ])
      if (!this.isCurrent(generation, target)) return
      if (!response.supported) {
        this.publishActions([], null)
        return
      }
      if (response.error) {
        this.host.reportError('[browser-shell] extension action list failed', response.error)
      }
      rememberExtensionActionIcons(response.actions)
      this.publishActions(
        orderedActions(response.actions),
        sidePanelState?.panel?.extensionId ?? null,
      )
    } catch (error) {
      if (!this.isCurrent(generation, target)) return
      this.host.reportError('[browser-shell] extension action list failed', error)
      this.publishActions([], null)
    }
  }

  private publishActions(
    actions: readonly BrowserShellExtensionActionMetadata[],
    openSidePanelExtensionId: string | null = this.snapshot.openSidePanelExtensionId ?? null,
  ): void {
    const target = this.target
    if (!target) return
    const visibleActions = actions.filter((action) => action.visible)
    const pinnedActions = visibleActions.filter((action) => action.pinned)
    const openPopupExtensionId = visibleActions.some((action) => (
      action.extensionId === this.snapshot.openPopupExtensionId &&
      action.enabled && action.hasPopup
    )) ? this.snapshot.openPopupExtensionId : null
    if (
      actionsEqual(this.snapshot.actions, actions) &&
      this.snapshot.browserTabId === target.browserTabId &&
      this.snapshot.tabId === target.tabId &&
      this.snapshot.openPopupExtensionId === openPopupExtensionId &&
      (this.snapshot.openSidePanelExtensionId ?? null) === openSidePanelExtensionId
    ) return
    this.replace({
      actions,
      browserTabId: target.browserTabId,
      executingExtensionId: this.snapshot.executingExtensionId,
      openPopupExtensionId,
      openSidePanelExtensionId,
      pinnedActions,
      revision: this.snapshot.revision + 1,
      tabId: target.tabId,
      visibleActions,
    })
  }

  private async presentPopup(
    response: BrowserShellExtensionActionExecuteResponse,
    anchorRect: BrowserShellExtensionActionPopupAnchorRect,
    generation: number,
    target: RendererExtensionActionToolbarTarget,
  ): Promise<boolean> {
    const result = response.result
    if (!result || result.action !== 'popup' || !result.popupUrl) {
      await this.host.hidePopup()
      if (this.isCurrent(generation, target)) {
        this.replace({ ...this.snapshot, openPopupExtensionId: null })
      }
      return true
    }
    const popupResponse = await this.host.showPopup({
      extensionId: result.extensionId,
      extensionName: result.extensionName,
      type: result.type,
      tabId: result.tabId,
      windowId: result.windowId,
      popupUrl: result.popupUrl,
      popupSurface: result.popupSurface,
      anchorRect,
    })
    if (!this.isCurrent(generation, target)) return false
    if (!popupResponse.success) {
      this.host.reportError(
        '[browser-shell] extension action popup failed',
        popupResponse.error ?? result.extensionId,
      )
      this.replace({ ...this.snapshot, openPopupExtensionId: null })
      return false
    }
    this.replace({ ...this.snapshot, openPopupExtensionId: result.extensionId })
    return true
  }

  private async applyContextMenuResult(
    fallbackAction: BrowserShellExtensionActionMetadata,
    response: BrowserShellExtensionActionContextMenuShowResponse,
  ): Promise<void> {
    const action = response.extensionId
      ? this.snapshot.visibleActions.find((candidate) => (
          candidate.extensionId === response.extensionId
        )) ?? fallbackAction
      : fallbackAction
    switch (response.action) {
      case 'pin':
      case 'unpin': {
        const pinned = response.action === 'pin'
        const result = await this.host.setPinned({ extensionId: action.extensionId, pinned })
        if (!result.success) {
          this.host.reportError(
            '[browser-shell] extension action pinning failed',
            result.error ?? action.extensionId,
          )
        }
        if (!pinned) await this.host.hidePopup({ extensionId: action.extensionId })
        await this.refresh()
        break
      }
      case 'remove':
        await this.host.hidePopup({ extensionId: action.extensionId })
        await this.host.remove({ extensionId: action.extensionId })
        await this.refresh()
        break
      case 'manage':
      case 'view-web-permissions':
        await this.host.hidePopup({ extensionId: action.extensionId })
        await this.target?.openUrl(extensionManagementUrl(action))
        break
      case 'inspect-popup': {
        const result = await this.host.inspectPopup({ extensionId: action.extensionId })
        if (!result.success) {
          this.host.reportError(
            '[browser-shell] extension action popup inspection failed',
            result.error ?? action.extensionId,
          )
        }
        break
      }
      case null:
        break
    }
  }

  private isCurrent(
    generation: number,
    target: RendererExtensionActionToolbarTarget,
  ): boolean {
    return this.active && this.generation === generation && this.target === target
  }

  private replace(snapshot: RendererExtensionActionToolbarSnapshot): void {
    if (snapshot === this.snapshot) return
    this.snapshot = snapshot
    for (const listener of this.listeners) listener()
  }
}

interface RendererExtensionActionToolbarRegistryEntry {
  service: RendererExtensionActionToolbarService
  unsubscribe: () => void
}

/**
 * Window-scoped collection of per-tab extension action projections.
 *
 * Chromium remains authoritative for each action list and popup. The registry
 * only keeps independent target lifetimes so inactive split panes do not lose
 * their toolbar state when focus moves.
 */
export class RendererExtensionActionToolbarRegistry {
  private activeTabId: number | null = null
  private batching = false
  private commandInFlight = false
  private pendingPublication = false
  private readonly entries = new Map<number, RendererExtensionActionToolbarRegistryEntry>()
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly createService: () => RendererExtensionActionToolbarService = () => (
      new RendererExtensionActionToolbarService(createWindowHost())
    ),
  ) {}

  readonly getSnapshot = (): RendererExtensionActionToolbarSnapshot => (
    this.activeTabId === null
      ? EMPTY_SNAPSHOT
      : this.entries.get(this.activeTabId)?.service.getSnapshot() ?? EMPTY_SNAPSHOT
  )

  readonly getSnapshotForTab = (tabId: number): RendererExtensionActionToolbarSnapshot => (
    this.entries.get(tabId)?.service.getSnapshot() ?? EMPTY_SNAPSHOT
  )

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  updateTarget(target: RendererExtensionActionToolbarTarget | null): boolean {
    return this.updateTargets(target ? [target] : [], target?.tabId ?? null)
  }

  updateTargets(
    targets: readonly RendererExtensionActionToolbarTarget[],
    activeTabId: number | null,
  ): boolean {
    const targetsByTabId = new Map<number, RendererExtensionActionToolbarTarget>()
    for (const target of targets) targetsByTabId.set(target.tabId, target)

    let changed = false
    this.batching = true
    try {
      for (const [tabId, entry] of this.entries) {
        if (targetsByTabId.has(tabId)) continue
        entry.unsubscribe()
        entry.service.releaseTarget()
        this.entries.delete(tabId)
        changed = true
      }

      for (const target of targetsByTabId.values()) {
        let entry = this.entries.get(target.tabId)
        if (!entry) {
          const service = this.createService()
          entry = {
            service,
            unsubscribe: service.subscribe(this.publish),
          }
          this.entries.set(target.tabId, entry)
          changed = true
        }
        changed = entry.service.updateTarget(target) || changed
      }

      const nextActiveTabId = activeTabId !== null && targetsByTabId.has(activeTabId)
        ? activeTabId
        : null
      if (this.activeTabId !== nextActiveTabId) {
        this.activeTabId = nextActiveTabId
        changed = true
      }
    } finally {
      this.batching = false
    }
    if (changed || this.pendingPublication) {
      this.pendingPublication = false
      this.publish()
    }
    return changed
  }

  releaseTarget(): boolean {
    return this.updateTargets([], null)
  }

  async execute(
    tabId: number,
    extensionId: string,
    anchorRect: BrowserShellExtensionActionPopupAnchorRect,
  ): Promise<boolean> {
    if (this.commandInFlight) {
      console.warn('[browser-shell] extension action registry rejected concurrent command', {
        extensionId,
        tabId,
      })
      return false
    }
    const service = this.entries.get(tabId)?.service
    if (!service) {
      console.warn('[browser-shell] extension action registry target is unavailable', {
        extensionId,
        tabId,
        availableTabIds: [...this.entries.keys()],
      })
      return false
    }
    this.commandInFlight = true
    try {
      return await service.execute(extensionId, anchorRect)
    } finally {
      this.commandInFlight = false
    }
  }

  async openContextMenu(
    tabId: number,
    extensionId: string,
    point: { x: number; y: number },
  ): Promise<boolean> {
    if (this.commandInFlight) return false
    const service = this.entries.get(tabId)?.service
    if (!service) return false
    this.commandInFlight = true
    try {
      return await service.openContextMenu(extensionId, point)
    } finally {
      this.commandInFlight = false
    }
  }

  private readonly publish = (): void => {
    if (this.batching) {
      this.pendingPublication = true
      return
    }
    for (const listener of this.listeners) listener()
  }
}

function createWindowHost(): RendererExtensionActionToolbarHost {
  return {
    clearInterval: (timer) => window.clearInterval(timer),
    execute: (request) => window.browserShell.extensionActions.execute(request),
    hidePopup: (request) => window.browserShell.extensionActions.hidePopup(request),
    inspectPopup: (request) => window.browserShell.extensionActions.inspectPopup(request),
    list: (request) => window.browserShell.extensionActions.list(request),
    onChanged: (listener) => window.browserShell.extensionActions.onChanged(listener),
    onPopupClosed: (listener) => window.browserShell.extensionActions.onPopupClosed(listener),
    getSidePanel: (request) => window.browserShell.extensionActions.getSidePanel(request),
    onSidePanelChanged: (listener) => window.browserShell.extensionActions.onSidePanelChanged(listener),
    remove: (request) => window.browserShell.extensions.remove(request),
    reportError: (message, error) => console.warn(message, error),
    screenOrigin: () => ({ x: window.screenX, y: window.screenY }),
    setInterval: (callback, delay) => window.setInterval(callback, delay),
    setPinned: (request) => window.browserShell.extensionActions.setPinned(request),
    showContextMenu: (request) => window.browserShell.extensionActions.showContextMenu(request),
    showPopup: (request) => window.browserShell.extensionActions.showPopup(request),
  }
}

export const rendererExtensionActionToolbarService =
  new RendererExtensionActionToolbarRegistry()
