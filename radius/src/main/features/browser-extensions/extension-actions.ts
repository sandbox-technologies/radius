import {
  BrowserWindow,
  ipcMain,
  session,
  type IpcMainInvokeEvent,
  type Session,
} from 'electron'

import {
  BrowserSurfacePopupHost,
  type BrowserSurfacePopupDimensions,
  type BrowserSurfacePopupEntry,
} from '../browser-surfaces/browser-surface-popup'
import {
  showExtensionActionContextMenu,
  showExtensionActionsMenu,
} from './lib/action-context-menu'
import {
  errorMessage,
  EXTENSION_ACTION_POPUP_CLOSE_REASONS,
  extensionResourceRootsFromApi,
  isExtensionPopupUrl,
  normalizeAction,
  normalizeAnchorRect,
  normalizeInvocation,
  normalizePopupSurface,
  normalizeSidePanelCloseRequest,
  normalizeSidePanelOpenRequest,
  resolveExtensionSidePanelIconDataUrl,
  tabOptions,
  type ExtensionActionEventsApi,
  type ExtensionActionSession,
  type NormalizedExtensionSidePanelOpenRequest,
  type RawExtensionAction,
  type SessionExtensionsApi,
} from './lib/action-normalization'
import { ExtensionActionSidePanelDispatcher } from './lib/side-panel-controller'
import {
  activeBrowserTabIdForWindow,
  extensionSidePanelController,
  extensionWindowIdForBrowserWindow,
  findBrowserWindowForExtensionSidePanel,
  getExtensionSidePanelStateForWindow,
  setExtensionSidePanelExternalUrlOpener,
} from './lib/side-panel-viewport-host'
import {
  configureExtensionCommandShortcuts,
  refreshBrowserShortcutRegistration,
  type ExtensionCommandShortcut,
} from '@main/lib/browser-shortcuts'
import { toElectronAccelerator } from './extension-command-accelerator'
import {
  findHostBrowserShellWindow,
  getFocusedBrowserShellWindow,
  registerBrowserShellAuxiliaryWindow,
} from '@main/lib/browser-shell-windows'
import {
  EXTENSION_ACTIONS_CHANGED_EVENT,
  EXTENSION_ACTIONS_CLOSE_SIDE_PANEL_CHANNEL,
  EXTENSION_ACTIONS_EXECUTE_CHANNEL,
  EXTENSION_ACTIONS_GET_SIDE_PANEL_CHANNEL,
  EXTENSION_ACTIONS_HIDE_POPUP_CHANNEL,
  EXTENSION_ACTIONS_INSPECT_POPUP_CHANNEL,
  EXTENSION_ACTIONS_LIST_CHANNEL,
  EXTENSION_ACTIONS_POPUP_CLOSED_EVENT,
  EXTENSION_ACTIONS_SET_PINNED_CHANNEL,
  EXTENSION_ACTIONS_SHOW_CONTEXT_MENU_CHANNEL,
  EXTENSION_ACTIONS_SHOW_MENU_CHANNEL,
  EXTENSION_ACTIONS_SHOW_POPUP_CHANNEL,
  type BrowserShellExtensionActionMenuShowRequest,
  type BrowserShellExtensionActionMenuShowResponse,
  type BrowserShellExtensionActionContextMenuShowRequest,
  type BrowserShellExtensionActionContextMenuShowResponse,
  type BrowserShellExtensionActionExecuteRequest,
  type BrowserShellExtensionActionExecuteResponse,
  type BrowserShellExtensionActionHidePopupRequest,
  type BrowserShellExtensionActionInspectPopupRequest,
  type BrowserShellExtensionActionInspectPopupResponse,
  type BrowserShellExtensionActionsChangedEvent,
  type BrowserShellExtensionActionsChangedReason,
  type BrowserShellExtensionActionListRequest,
  type BrowserShellExtensionActionListResponse,
  type BrowserShellExtensionActionMetadata,
  type BrowserShellExtensionActionPopupAnchorRect,
  type BrowserShellExtensionActionPopupClosedEvent,
  type BrowserShellExtensionActionPopupClosedReason,
  type BrowserShellExtensionActionSetPinnedRequest,
  type BrowserShellExtensionActionSetPinnedResponse,
  type BrowserShellExtensionActionShowPopupRequest,
  type BrowserShellExtensionActionShowPopupResponse,
  type BrowserShellExtensionSidePanelCloseRequest,
  type BrowserShellExtensionSidePanelGetRequest,
  type BrowserShellExtensionSidePanelState,
} from '@shared/browser-extensions/action-contracts'
import type { BrowserShellBrowserSurface } from '@shared/browser-surfaces/contracts'

type ExtensionActionPopupMetadata = {
  extensionId: string
  extensionName: string
  popupUrl: string
}

type ExtensionActionPopupEntry =
  BrowserSurfacePopupEntry<ExtensionActionPopupMetadata, BrowserShellExtensionActionPopupClosedReason>

export interface RegisterExtensionActionHandlersOptions {
  allowExtensionsForWindow?: (window: BrowserWindow | null) => boolean
  resolvePartitionForWindow: (window: BrowserWindow | null) => string | undefined
  listProfilePartitions?: () => Array<{ profileId: string; partition: string }>
  getWindowsForProfile?: (profileId: string) => BrowserWindow[]
  openUrlInWindow?: (window: BrowserWindow, url: string, active: boolean) => void
}

export type RefreshExtensionActionSessionListeners = () => void

function getExtensionsApi(
  event: IpcMainInvokeEvent,
  options: RegisterExtensionActionHandlersOptions,
): SessionExtensionsApi | null {
  const sourceWindow = BrowserWindow.fromWebContents(event.sender)
  if (options.allowExtensionsForWindow?.(sourceWindow) === false) return null
  const partition = options.resolvePartitionForWindow(sourceWindow)
  const browserSession = (partition
    ? session.fromPartition(partition)
    : event.sender.session) as ExtensionActionSession
  return browserSession.extensions ?? null
}

function getPopupSession(
  event: IpcMainInvokeEvent,
  options: RegisterExtensionActionHandlersOptions,
  sourceWindow: BrowserWindow,
): Session {
  const partition = options.resolvePartitionForWindow(sourceWindow)
  return partition ? session.fromPartition(partition) : event.sender.session
}

function normalizeExtensionCommand(
  raw: unknown,
  profilePartition?: string,
): ExtensionCommandShortcut | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const accelerator =
    typeof record.accelerator === 'string' ? toElectronAccelerator(record.accelerator.trim()) : ''
  const extensionId = typeof record.extensionId === 'string' ? record.extensionId.trim() : ''
  const commandName = typeof record.commandName === 'string' ? record.commandName.trim() : ''
  const enabled = record.enabled !== false
  if (!accelerator || !extensionId || !commandName || !enabled) return null
  return {
    accelerator,
    extensionId,
    commandName,
    ...(typeof record.extensionName === 'string' ? { extensionName: record.extensionName } : {}),
    ...(typeof record.tabId === 'number' ? { tabId: record.tabId } : {}),
    ...(profilePartition ? { profilePartition } : {}),
  }
}

function shortcutPopupAnchorRect(ownerWindow: BrowserWindow): BrowserShellExtensionActionPopupAnchorRect {
  const bounds = ownerWindow.getContentBounds()
  return {
    x: Math.max(0, bounds.width - 48),
    y: 36,
    width: 32,
    height: 32,
  }
}

function extensionInfoFromUnknown(value: unknown): { extensionId?: string; extensionName?: string } {
  if (!value || typeof value !== 'object') return {}
  const record = value as Record<string, unknown>
  return {
    ...(typeof record.id === 'string' ? { extensionId: record.id } : {}),
    ...(typeof record.name === 'string' ? { extensionName: record.name } : {}),
  }
}

function extensionActionPopupBrowserSurface(
  popupSurface: BrowserShellBrowserSurface | null | undefined,
  fallback: {
    popupUrl: string
    tabId: number
    windowId: number
  },
): BrowserShellBrowserSurface {
  return popupSurface ?? {
    type: 'extension-action-popup',
    url: fallback.popupUrl,
    ownerTabId: fallback.tabId,
    ownerWindowId: fallback.windowId,
  }
}

function sendActionsChanged(
  options: RegisterExtensionActionHandlersOptions,
  profileId: string,
  payload: BrowserShellExtensionActionsChangedEvent,
): void {
  const windows = options.getWindowsForProfile?.(profileId) ?? BrowserWindow.getAllWindows()
  for (const window of windows) {
    if (window.isDestroyed()) continue
    window.webContents.send(EXTENSION_ACTIONS_CHANGED_EVENT, payload)
  }
}

function createLifecycleListener(
  options: RegisterExtensionActionHandlersOptions,
  profileId: string,
  reason: BrowserShellExtensionActionsChangedReason,
  onLifecycle?: (reason: BrowserShellExtensionActionsChangedReason, extensionId?: string) => void,
): (...args: unknown[]) => void {
  return (_event, extension) => {
    const extensionInfo = extensionInfoFromUnknown(extension)
    onLifecycle?.(reason, extensionInfo.extensionId)
    sendActionsChanged(options, profileId, {
      reason,
      profileId,
      ...extensionInfo,
    })
  }
}

function createActionUpdatedListener(
  options: RegisterExtensionActionHandlersOptions,
  profileId: string,
  extensions: ExtensionActionEventsApi,
  onActionUpdated?: (action: BrowserShellExtensionActionMetadata | null) => void,
): (...args: unknown[]) => void {
  return (_event, rawAction) => {
    void (async () => {
      const roots = extensionResourceRootsFromApi(extensions)
      const action = rawAction && typeof rawAction === 'object'
        ? await normalizeAction(rawAction as RawExtensionAction, roots)
        : null
      onActionUpdated?.(action)
      sendActionsChanged(options, profileId, {
        reason: 'action-updated',
        profileId,
        ...(action ? { action, extensionId: action.extensionId, extensionName: action.extensionName } : {}),
      })
    })()
  }
}

function createActionPreferencesUpdatedListener(
  options: RegisterExtensionActionHandlersOptions,
  profileId: string,
): (...args: unknown[]) => void {
  return (_event, rawExtensionId) => {
    const extensionId = typeof rawExtensionId === 'string' && rawExtensionId
      ? rawExtensionId
      : undefined
    sendActionsChanged(options, profileId, {
      reason: 'preferences-updated',
      profileId,
      ...(extensionId ? { extensionId } : {}),
    })
  }
}

export function registerExtensionActionHandlers(
  options: RegisterExtensionActionHandlersOptions,
): RefreshExtensionActionSessionListeners {
  const extensionSessionListeners = new Map<string, {
    api: ExtensionActionEventsApi
    listeners: Array<{ eventName: string; listener: (...args: unknown[]) => void }>
  }>()

  const notifyPopupClosed = (
    entry: ExtensionActionPopupEntry,
    reason: BrowserShellExtensionActionPopupClosedReason,
  ): void => {
    if (entry.ownerWindow.isDestroyed() || entry.ownerWindow.webContents.isDestroyed()) return
    const payload: BrowserShellExtensionActionPopupClosedEvent = {
      extensionId: entry.metadata.extensionId,
      extensionName: entry.metadata.extensionName,
      popupUrl: entry.metadata.popupUrl,
      reason,
    }
    entry.ownerWindow.webContents.send(EXTENSION_ACTIONS_POPUP_CLOSED_EVENT, payload)
  }

  const popupHost = new BrowserSurfacePopupHost<
    ExtensionActionPopupMetadata,
    BrowserShellExtensionActionPopupClosedReason
  >({
    registerAuxiliaryWindow: registerBrowserShellAuxiliaryWindow,
    onClosed: notifyPopupClosed,
    onLoadFailed: (entry, details) => {
      console.warn(
        '[browser-shell] extension action popup failed to load',
        JSON.stringify({
          extensionId: entry.metadata.extensionId,
          errorCode: details.errorCode,
          errorDescription: details.errorDescription,
          validatedURL: details.validatedURL,
        }),
      )
    },
  })

  const closePopupForOwner = (
    ownerWindow: BrowserWindow | null,
    reason: BrowserShellExtensionActionPopupClosedReason,
    extensionId?: string,
  ): boolean => {
    return popupHost.closeForOwner(
      ownerWindow,
      reason,
      (entry) => !extensionId || entry.metadata.extensionId === extensionId,
    )
  }

  const closePopupsForExtension = (
    extensionId: string,
    reason: BrowserShellExtensionActionPopupClosedReason,
  ): void => {
    popupHost.closeWhere((entry) => entry.metadata.extensionId === extensionId, reason)
  }

  const closePopupForActionUpdate = (action: BrowserShellExtensionActionMetadata | null): void => {
    if (!action) return
    popupHost.closeWhere((entry) => {
      if (entry.metadata.extensionId !== action.extensionId) return false
      const stillHostsPopup =
        action.enabled &&
        action.visible &&
        action.hasPopup &&
        action.popupUrl === entry.metadata.popupUrl
      return !stillHostsPopup
    }, 'action-updated')
  }

  const sidePanelDispatcher = new ExtensionActionSidePanelDispatcher()
  setExtensionSidePanelExternalUrlOpener(options.openUrlInWindow ?? null)

  const openNormalizedSidePanel = (
    partition: string,
    extensions: SessionExtensionsApi,
    normalized: NormalizedExtensionSidePanelOpenRequest,
  ): boolean => {
    const ownerWindow = findBrowserWindowForExtensionSidePanel(normalized.windowId, normalized.tabId)
    if (
      !ownerWindow ||
      options.allowExtensionsForWindow?.(ownerWindow) === false ||
      options.resolvePartitionForWindow(ownerWindow) !== partition
    ) {
      return false
    }
    closePopupForOwner(ownerWindow, 'replaced')
    const activeTabId = activeBrowserTabIdForWindow(ownerWindow, normalized.tabId)
    const opened = extensionSidePanelController.open(partition, normalized, { activeTabId })
    if (!opened) return false

    void resolveExtensionSidePanelIconDataUrl(
      normalized.extensionId,
      extensions,
      normalized.tabId,
    ).then((iconUrl) => {
      if (!iconUrl || ownerWindow.isDestroyed()) return
      extensionSidePanelController.updateOpenPanelIcon(
        partition,
        normalized.windowId,
        normalized.tabId,
        normalized.extensionId,
        normalized.url,
        iconUrl,
      )
    })
    return true
  }

  const handleSidePanelOpenRequested = (
    partition: string,
    extensions: SessionExtensionsApi,
    rawRequest: unknown,
  ): boolean => {
    const normalized = normalizeSidePanelOpenRequest(rawRequest)
    if (!normalized) return false
    if (sidePanelDispatcher.shouldDeferOpenRequest(partition, normalized)) {
      return true
    }
    const opened = openNormalizedSidePanel(partition, extensions, normalized)
    if (opened) {
      sidePanelDispatcher.noteOpenHandled()
    }
    return opened
  }

  const handleSidePanelCloseRequested = (
    partition: string,
    rawRequest: unknown,
  ): boolean => {
    const normalized = normalizeSidePanelCloseRequest(rawRequest)
    if (!normalized) return false
    let scopedRequest = normalized
    if (normalized.windowId === undefined && normalized.tabId !== undefined) {
      const ownerWindow = findBrowserWindowForExtensionSidePanel(undefined, normalized.tabId)
      if (ownerWindow) {
        if (
          options.allowExtensionsForWindow?.(ownerWindow) === false ||
          options.resolvePartitionForWindow(ownerWindow) !== partition
        ) {
          return false
        }
        scopedRequest = {
          ...normalized,
          windowId: extensionWindowIdForBrowserWindow(ownerWindow),
        }
      }
    }
    const closed = extensionSidePanelController.closeRequested(partition, scopedRequest)
    if (closed) {
      sidePanelDispatcher.noteCloseHandled()
    }
    return closed
  }

  const focusedExtensionSession = (): {
    ownerWindow: BrowserWindow
    browserSession: ExtensionActionSession
    extensions: ExtensionActionEventsApi
    partition: string
  } | null => {
    const ownerWindow = getFocusedBrowserShellWindow()
    if (!ownerWindow || ownerWindow.isDestroyed()) return null
    if (options.allowExtensionsForWindow?.(ownerWindow) === false) return null
    const partition = options.resolvePartitionForWindow(ownerWindow)
    if (!partition) return null
    const browserSession = session.fromPartition(partition) as ExtensionActionSession
    const extensions = browserSession.extensions as ExtensionActionEventsApi | undefined
    if (!extensions) return null
    return { ownerWindow, browserSession, extensions, partition }
  }

  configureExtensionCommandShortcuts({
    list: () => {
      const focused = focusedExtensionSession()
      if (!focused?.extensions.getAllCommands) return []
      try {
        const rawCommands = focused.extensions.getAllCommands()
        return Array.isArray(rawCommands)
          ? rawCommands
            .map((raw) => normalizeExtensionCommand(raw, focused.partition))
            .filter((command): command is ExtensionCommandShortcut => Boolean(command))
          : []
      } catch (error) {
        console.warn('[browser-shell] extension command shortcut list failed', errorMessage(error))
        return []
      }
    },
    execute: (shortcut) => {
      const focused = focusedExtensionSession()
      const ownerWindow = focused?.ownerWindow ?? findHostBrowserShellWindow()
      if (!ownerWindow || ownerWindow.isDestroyed()) return

      const partition = shortcut.profilePartition
        ?? focused?.partition
        ?? options.resolvePartitionForWindow(ownerWindow)
      if (!partition) return

      const browserSession = session.fromPartition(partition) as ExtensionActionSession
      const extensions = browserSession.extensions as ExtensionActionEventsApi | undefined
      const executeCommand = extensions?.executeCommand
      if (!extensions || !executeCommand) return

      try {
        const targetWindowId = extensionWindowIdForBrowserWindow(ownerWindow)
        const targetTabId = typeof shortcut.tabId === 'number'
          ? shortcut.tabId
          : activeBrowserTabIdForWindow(ownerWindow)
        const visibleBefore =
          extensionSidePanelController.resolveVisibleRecord(targetWindowId, targetTabId)?.entry ?? null
        const { result } = sidePanelDispatcher.runDispatch({
          extensionId: shortcut.extensionId,
          windowId: targetWindowId,
          tabId: targetTabId,
          visibleBefore,
          dispatch: () => executeCommand.call(
            extensions,
            shortcut.extensionId,
            shortcut.commandName,
            typeof shortcut.tabId === 'number' ? { tabId: shortcut.tabId } : undefined,
          ),
          normalizeResult: (rawResult) => (
            rawResult && typeof rawResult === 'object'
              ? normalizeInvocation(rawResult as RawExtensionAction)
              : null
          ),
          closePopup: () => {
            closePopupForOwner(ownerWindow, 'replaced')
          },
          closeVisibleSidePanel: (windowId, tabId, extensionId) => {
            extensionSidePanelController.closeActive(windowId, tabId, extensionId)
          },
          openSidePanel: (targetPartition, normalizedRequest) => {
            openNormalizedSidePanel(targetPartition, extensions, normalizedRequest)
          },
          fallbackOpenFromResult: (invocation) => {
            if (invocation.sidePanelUrl && invocation.sidePanelPath && invocation.sidePanelSurface) {
              handleSidePanelOpenRequested(partition, extensions, {
                extensionId: invocation.extensionId,
                extensionName: invocation.extensionName,
                title: invocation.extensionName,
                windowId: invocation.windowId,
                tabId: invocation.tabId,
                path: invocation.sidePanelPath,
                url: invocation.sidePanelUrl,
                surface: invocation.sidePanelSurface,
              })
            }
          },
        })
        if (result?.action === 'popup' && result.popupUrl) {
          const popupSurface = normalizePopupSurface(result.popupSurface, result.popupUrl)
          void popupHost.show({
            ownerWindow,
            browserSession,
            url: result.popupUrl,
            title: '',
            anchorRect: shortcutPopupAnchorRect(ownerWindow),
            autoSize: true,
            dimensions: popupSurface,
            browserSurface: extensionActionPopupBrowserSurface(popupSurface, {
              popupUrl: result.popupUrl,
              tabId: result.tabId,
              windowId: result.windowId,
            }),
            frame: false,
            lockTitle: true,
            metadata: {
              extensionId: result.extensionId,
              extensionName: result.extensionName,
              popupUrl: result.popupUrl,
            },
            closeReasons: EXTENSION_ACTION_POPUP_CLOSE_REASONS,
          })
        }
      } catch (error) {
        console.warn(
          `[browser-shell] extension command shortcut failed for "${shortcut.extensionId}:${shortcut.commandName}"`,
          errorMessage(error),
        )
      }
    },
  })

  const removeSessionListener = (partition: string): void => {
    const entry = extensionSessionListeners.get(partition)
    if (!entry) return
    for (const { eventName, listener } of entry.listeners) {
      entry.api.removeListener?.(eventName, listener)
    }
    extensionSessionListeners.delete(partition)
  }

  const refreshSessionListeners = (): void => {
    const profiles = options.listProfilePartitions?.() ?? []
    const livePartitions = new Set(profiles.map((profile) => profile.partition))

    for (const partition of Array.from(extensionSessionListeners.keys())) {
      if (!livePartitions.has(partition)) {
        removeSessionListener(partition)
      }
    }

    for (const profile of profiles) {
      if (extensionSessionListeners.has(profile.partition)) continue
      const browserSession = session.fromPartition(profile.partition) as ExtensionActionSession
      const extensions = browserSession.extensions as ExtensionActionEventsApi | undefined
      if (!extensions?.on) continue

      const listeners = [
        {
          eventName: 'extension-action-updated',
          listener: createActionUpdatedListener(
            options,
            profile.profileId,
            extensions,
            closePopupForActionUpdate,
          ),
        },
        {
          eventName: 'extension-action-preferences-updated',
          listener: createActionPreferencesUpdatedListener(options, profile.profileId),
        },
        {
          eventName: 'extension-command-updated',
          listener: () => refreshBrowserShortcutRegistration(),
        },
        {
          eventName: 'extension-command-shortcut-suspension-changed',
          listener: () => refreshBrowserShortcutRegistration(),
        },
        {
          eventName: 'extension-loaded',
          listener: (...args: unknown[]) => {
            refreshBrowserShortcutRegistration()
            createLifecycleListener(options, profile.profileId, 'extension-loaded')(...args)
          },
        },
        {
          eventName: 'extension-ready',
          listener: (...args: unknown[]) => {
            refreshBrowserShortcutRegistration()
            createLifecycleListener(options, profile.profileId, 'extension-ready')(...args)
          },
        },
        {
          eventName: 'extension-side-panel-open-requested',
          listener: (_event: unknown, rawRequest: unknown) => {
            handleSidePanelOpenRequested(profile.partition, extensions, rawRequest)
          },
        },
        {
          eventName: 'extension-side-panel-close-requested',
          listener: (_event: unknown, rawRequest: unknown) => {
            handleSidePanelCloseRequested(profile.partition, rawRequest)
          },
        },
        {
          eventName: 'extension-unloaded',
          listener: (...args: unknown[]) => {
            refreshBrowserShortcutRegistration()
            createLifecycleListener(
              options,
              profile.profileId,
              'extension-unloaded',
              (_reason, extensionId) => {
                if (extensionId) {
                  closePopupsForExtension(extensionId, 'extension-unloaded')
                  extensionSidePanelController.closeForExtension(extensionId, profile.partition)
                }
              },
            )(...args)
          },
        },
      ]

      for (const { eventName, listener } of listeners) {
        extensions.on(eventName, listener)
      }
      extensionSessionListeners.set(profile.partition, { api: extensions, listeners })
    }
  }

  refreshSessionListeners()

  ipcMain.handle(
    EXTENSION_ACTIONS_LIST_CHANNEL,
    async (
      event,
      request: BrowserShellExtensionActionListRequest = {},
    ): Promise<BrowserShellExtensionActionListResponse> => {
      const extensions = getExtensionsApi(event, options)
      if (!extensions?.getAllActions) {
        return {
          supported: false,
          actions: [],
          error: 'Extension actions are not available for this profile.',
        }
      }

      try {
        const rawActions = extensions.getAllActions(tabOptions(request?.tabId))
        const roots = extensionResourceRootsFromApi(extensions)
        const actions = Array.isArray(rawActions)
          ? (await Promise.all(rawActions
            .filter((raw): raw is RawExtensionAction => raw && typeof raw === 'object')
            .map((raw) => normalizeAction(raw, roots))))
            .filter((action): action is BrowserShellExtensionActionMetadata => Boolean(action))
          : []
        return { supported: true, actions }
      } catch (error) {
        return { supported: true, actions: [], error: errorMessage(error) }
      }
    },
  )

  ipcMain.handle(
    EXTENSION_ACTIONS_EXECUTE_CHANNEL,
    (
      event,
      request: BrowserShellExtensionActionExecuteRequest,
    ): BrowserShellExtensionActionExecuteResponse => {
      const extensionId = typeof request?.extensionId === 'string'
        ? request.extensionId.trim()
        : ''
      if (!extensionId) {
        return { success: false, error: 'Extension id is required.' }
      }

      const extensions = getExtensionsApi(event, options)
      const executeAction = extensions?.executeAction
      if (!extensions || !executeAction) {
        return {
          success: false,
          error: 'Extension actions are not available for this profile.',
        }
      }

      try {
        const sourceWindow = BrowserWindow.fromWebContents(event.sender)
        const partition = options.resolvePartitionForWindow(sourceWindow)
        const targetWindowId = sourceWindow && !sourceWindow.isDestroyed()
          ? extensionWindowIdForBrowserWindow(sourceWindow)
          : null
        const targetTabId = activeBrowserTabIdForWindow(sourceWindow, request?.tabId)
        const visibleBefore = targetWindowId !== null
          ? extensionSidePanelController.resolveVisibleRecord(targetWindowId, targetTabId)?.entry ?? null
          : null
        const { result } = sidePanelDispatcher.runDispatch({
          extensionId,
          windowId: targetWindowId,
          tabId: targetTabId,
          visibleBefore,
          dispatch: () => executeAction.call(extensions, extensionId, tabOptions(request?.tabId)),
          normalizeResult: (rawResult) => (
            rawResult && typeof rawResult === 'object'
              ? normalizeInvocation(rawResult as RawExtensionAction)
              : null
          ),
          closePopup: () => {
            closePopupForOwner(sourceWindow, 'replaced')
          },
          closeVisibleSidePanel: (windowId, tabId, targetExtensionId) => {
            extensionSidePanelController.closeActive(windowId, tabId, targetExtensionId)
          },
          openSidePanel: (targetPartition, normalizedRequest) => {
            openNormalizedSidePanel(targetPartition, extensions, normalizedRequest)
          },
          fallbackOpenFromResult: (invocation) => {
            if (
              partition &&
              invocation.sidePanelUrl &&
              invocation.sidePanelPath &&
              invocation.sidePanelSurface
            ) {
              handleSidePanelOpenRequested(partition, extensions, {
                extensionId: invocation.extensionId,
                extensionName: invocation.extensionName,
                title: invocation.extensionName,
                windowId: invocation.windowId,
                tabId: invocation.tabId,
                path: invocation.sidePanelPath,
                url: invocation.sidePanelUrl,
                surface: invocation.sidePanelSurface,
              })
            }
          },
        })
        if (!result) {
          return { success: false, error: 'Extension action returned an invalid result.' }
        }
        return { success: true, result }
      } catch (error) {
        return { success: false, error: errorMessage(error) }
      }
    },
  )

  ipcMain.handle(
    EXTENSION_ACTIONS_SHOW_POPUP_CHANNEL,
    async (
      event,
      request: BrowserShellExtensionActionShowPopupRequest,
    ): Promise<BrowserShellExtensionActionShowPopupResponse> => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (!sourceWindow || sourceWindow.isDestroyed()) {
        return { success: false, error: 'Could not resolve the extension popup owner window.' }
      }
      if (options.allowExtensionsForWindow?.(sourceWindow) === false) {
        return {
          success: false,
          error: 'Extension actions are not available for this profile.',
        }
      }

      const extensionId = typeof request?.extensionId === 'string'
        ? request.extensionId.trim()
        : ''
      const extensionName = typeof request?.extensionName === 'string' && request.extensionName
        ? request.extensionName
        : extensionId
      if (!extensionId) {
        return { success: false, error: 'Extension id is required.' }
      }
      if (!isExtensionPopupUrl(request?.popupUrl)) {
        return { success: false, error: 'Extension popup URL must use chrome-extension://.' }
      }

      closePopupForOwner(sourceWindow, 'replaced')

      const anchorRect = normalizeAnchorRect(request.anchorRect)
      const popupSurface = normalizePopupSurface(request.popupSurface, request.popupUrl)
      const popupSurfaceDimensions: BrowserSurfacePopupDimensions | undefined = popupSurface
      const popupSession = getPopupSession(event, options, sourceWindow)
      try {
        const popupExtensions = (popupSession as ExtensionActionSession).extensions
        popupExtensions?.executeAction?.(extensionId, tabOptions(request.tabId))
      } catch (error) {
        console.warn(
          '[browser-shell] extension action popup target refresh failed',
          JSON.stringify({ extensionId, tabId: request.tabId, error: errorMessage(error) }),
        )
      }
      return popupHost.show({
        ownerWindow: sourceWindow,
        browserSession: popupSession,
        url: request.popupUrl,
        title: '',
        anchorRect,
        requestedWidth: request.width,
        requestedHeight: request.height,
        autoSize: request.autoSize !== false,
        dimensions: popupSurfaceDimensions,
        browserSurface: extensionActionPopupBrowserSurface(popupSurface, {
          popupUrl: request.popupUrl,
          tabId: request.tabId,
          windowId: request.windowId,
        }),
        frame: false,
        lockTitle: true,
        metadata: {
          extensionId,
          extensionName,
          popupUrl: request.popupUrl,
        },
        closeReasons: EXTENSION_ACTION_POPUP_CLOSE_REASONS,
      })
    },
  )

  ipcMain.handle(
    EXTENSION_ACTIONS_HIDE_POPUP_CHANNEL,
    (
      event,
      request: BrowserShellExtensionActionHidePopupRequest = {},
    ): boolean => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      const extensionId = typeof request?.extensionId === 'string'
        ? request.extensionId
        : undefined
      return closePopupForOwner(sourceWindow, 'dismissed', extensionId)
    },
  )

  ipcMain.handle(
    EXTENSION_ACTIONS_INSPECT_POPUP_CHANNEL,
    (
      event,
      request: BrowserShellExtensionActionInspectPopupRequest = {},
    ): BrowserShellExtensionActionInspectPopupResponse => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      const extensionId = typeof request?.extensionId === 'string'
        ? request.extensionId.trim()
        : ''
      const entry = popupHost.findForOwner(
        sourceWindow,
        (candidate) => !extensionId || candidate.metadata.extensionId === extensionId,
      )
      if (!entry) {
        return { success: false, error: 'No open extension popup was found.' }
      }

      const popupWebContents = entry.hostedWebContents ?? entry.popupWindow.webContents
      if (popupWebContents.isDestroyed()) {
        return { success: false, error: 'The extension popup is no longer available.' }
      }

      popupWebContents.openDevTools({ mode: 'detach', activate: true })
      return { success: true }
    },
  )

  ipcMain.handle(
    EXTENSION_ACTIONS_SET_PINNED_CHANNEL,
    (
      event,
      request: BrowserShellExtensionActionSetPinnedRequest,
    ): BrowserShellExtensionActionSetPinnedResponse => {
      const extensionId = typeof request?.extensionId === 'string'
        ? request.extensionId.trim()
        : ''
      if (!extensionId) {
        return { success: false, error: 'Extension id is required.' }
      }

      const extensions = getExtensionsApi(event, options)
      if (!extensions?.setActionPinned) {
        return {
          success: false,
          error: 'Extension action pinning is not available for this profile.',
        }
      }

      try {
        const accepted = extensions.setActionPinned(extensionId, request?.pinned === true)
        return accepted
          ? { success: true }
          : { success: false, error: 'Extension action pinning was rejected.' }
      } catch (error) {
        return { success: false, error: errorMessage(error) }
      }
    },
  )

  ipcMain.handle(
    EXTENSION_ACTIONS_SHOW_MENU_CHANNEL,
    async (
      event,
      request: BrowserShellExtensionActionMenuShowRequest,
    ): Promise<BrowserShellExtensionActionMenuShowResponse> => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (!sourceWindow || sourceWindow.isDestroyed()) {
        return { action: null }
      }

      return showExtensionActionsMenu(sourceWindow, request)
    },
  )

  ipcMain.handle(
    EXTENSION_ACTIONS_SHOW_CONTEXT_MENU_CHANNEL,
    async (
      event,
      request: BrowserShellExtensionActionContextMenuShowRequest,
    ): Promise<BrowserShellExtensionActionContextMenuShowResponse> => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (!sourceWindow || sourceWindow.isDestroyed()) {
        return { action: null }
      }

      return showExtensionActionContextMenu(sourceWindow, request)
    },
  )

  ipcMain.handle(
    EXTENSION_ACTIONS_GET_SIDE_PANEL_CHANNEL,
    (
      event,
      request: BrowserShellExtensionSidePanelGetRequest = {},
    ): BrowserShellExtensionSidePanelState => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      return getExtensionSidePanelStateForWindow(sourceWindow, request?.tabId)
    },
  )

  ipcMain.handle(
    EXTENSION_ACTIONS_CLOSE_SIDE_PANEL_CHANNEL,
    (
      event,
      request: BrowserShellExtensionSidePanelCloseRequest = {},
    ): boolean => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (!sourceWindow || sourceWindow.isDestroyed()) return false
      const windowId = extensionWindowIdForBrowserWindow(sourceWindow)
      const activeTabId = activeBrowserTabIdForWindow(sourceWindow, request?.tabId)
      return extensionSidePanelController.closeActive(
        windowId,
        activeTabId,
        request?.extensionId,
      )
    },
  )

  return refreshSessionListeners
}
