import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NativeBrowserShellApplicationController,
  type NativeBrowserShellApplicationBinding,
  type NativeBrowserShellApplicationEnvironment,
  type NativeBrowserShellApplicationServices,
} from '../../src/renderer/features/native-shell/native-browser-shell-application-controller.ts'
import type { NativeBrowserShellSessionBinding } from '../../src/renderer/features/native-shell/native-browser-shell-session.ts'
import type { BrowserUpdatePresentation } from '../../src/shared/updates/presentation.ts'
import {
  NativeBrowserShellTabsSource,
  type NativeBrowserShellTabsSourceSnapshot,
} from '../../src/renderer/features/native-shell/native-browser-shell-tabs-source.ts'
import {
  NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  type NativeBrowserShellIntent,
} from '../../src/shared/native-shell/contracts.ts'
import { NativeSplitPaneToolbarStore } from '../../src/renderer/features/native-shell/native-split-pane-toolbar-store.ts'

function tabsSnapshot(
  overrides: Partial<NativeBrowserShellTabsSourceSnapshot> = {},
): NativeBrowserShellTabsSourceSnapshot {
  return {
    workspaceRevision: 1,
    nativeRevision: 2,
    nativeLayoutRevision: 3,
    tabs: [],
    tabGroups: [],
    tabGroupSections: [],
    tabSlots: [],
    splitLayout: { slots: [], activeSlotId: null, focusedCellId: null },
    activeTabId: null,
    closeTabs: async () => null,
    loadAddress: async () => null,
    ...overrides,
  } as unknown as NativeBrowserShellTabsSourceSnapshot
}

function intent(
  action: NativeBrowserShellIntent['action'],
  extras: Record<string, unknown> = {},
): NativeBrowserShellIntent {
  return {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId: `command-${action}`,
    sourceRevision: 1,
    sourceNativeRevision: 2,
    sourceNativeLayoutRevision: 3,
    shellId: 'application-controller-test',
    action,
    ...extras,
  } as NativeBrowserShellIntent
}

function binding(
  source: NativeBrowserShellTabsSource,
  overrides: Partial<NativeBrowserShellApplicationBinding> = {},
): NativeBrowserShellApplicationBinding {
  return {
    nativeSplitControlEnabled: false,
    onUnavailable: () => {},
    tabsSource: source,
    ...overrides,
  }
}

test('application controller owns source subscriptions, snapshot publication, and routing', async () => {
  const calls: string[] = []
  const headerSplitDirections: unknown[] = []
  const splitCommandCalls: Array<{
    action: string
    sourceCellId: string | null | undefined
    sourceNativeLayoutRevision: number | undefined
    sourceNativeRevision: number | undefined
    sourceTabId: number
    targetTabId: number | null
  }> = []
  const sessionUpdates: NativeBrowserShellSessionBinding[] = []
  const services: NativeBrowserShellApplicationServices = {
    contextMenu: { openGroup: () => {}, openTab: () => {} },
    hoverCard: {
      dispose: () => calls.push('dispose-hover'),
      hide: () => calls.push('hide-hover'),
      hover: () => {},
      leave: () => {},
      start: () => calls.push('start-hover'),
    },
    profileMenu: { open: async () => {} },
    project: {
      addProject: async () => ({ status: 'cancelled' }),
      createWorktreeInSection: async () => ({ status: 'cancelled' }),
    },
    splitCommands: {
      apply: async (response, request) => {
        splitCommandCalls.push({
          action: response.action,
          sourceCellId: request.sourceCellId,
          sourceNativeLayoutRevision: request.sourceNativeLayoutRevision,
          sourceNativeRevision: request.sourceNativeRevision,
          sourceTabId: request.sourceTabId,
          targetTabId: response.tabId,
        })
        return true
      },
    },
    splitMenu: { dispose: () => calls.push('dispose-split'), open: async () => {} },
    tabSearch: { dispose: () => calls.push('dispose-search'), open: () => calls.push('search') },
  }
  const sharedListeners = new Set<() => void>()
  const paneSurfaceListeners = new Set<() => void>()
  const bookmarkListeners = new Set<() => void>()
  const bookmarkBarListeners = new Set<() => void>()
  const permissionListeners = new Set<() => void>()
  const siteToolbarListeners = new Set<() => void>()
  const pwaToolbarListeners = new Set<() => void>()
  const extensionToolbarListeners = new Set<() => void>()
  const terminalToolbarListeners = new Set<() => void>()
  const projectGitDiffToolbarListeners = new Set<() => void>()
  const chatShellListeners = new Set<() => void>()
  const contentFullscreenListeners = new Set<() => void>()
  const downloadsListeners = new Set<() => void>()
  const downloadsViewAllListeners = new Set<() => void>()
  const updateListeners = new Set<() => void>()
  let updateRetains = 0, updateReleases = 0, updateActions = 0
  let updatePresentation: BrowserUpdatePresentation = {
    visible: true, busy: false, label: 'Update', tooltip: 'Update button preview',
  }
  let downloadsRetains = 0
  let downloadsReleases = 0
  let openedDownloads = 0
  const addedTabUrls: Array<string | undefined> = []
  const newTabDestinations: Array<(url: string) => void> = []
  let contentFullscreenWebContentsId: number | null = null
  const projectsById = {
    'project-1': {
      id: 'project-1',
      rootPath: '/tmp/project-one',
      label: 'Project One',
      kind: 'project' as const,
      createdAt: 1,
      lastUsedAt: 1,
    },
  }
  const sidebarListeners = new Set<() => void>()
  let sidebarCollapsed = false
  let singlePaneLayoutSnapshot = {
    layoutRevision: 1,
    enabled: false,
    targetWebContentsId: null as number | null,
    bookmarksVisible: false,
    extensionToolbarVisible: false,
    terminalActionVisible: false,
    terminalActionEnabled: false,
    diffActionVisible: false,
    diffActionEnabled: false,
    pwaInstallActionVisible: false,
    pwaInstallActionEnabled: false,
    pwaInstallAppName: null as string | null,
    bookmarkActionVisible: false,
    bookmarkActionEnabled: false,
    bookmarkActionBookmarked: false,
    permissionPromptHost: null as string | null,
    permissionPromptId: null as string | null,
    permissionPromptKind: null as string | null,
    siteMenuVisible: false,
    siteActionEnabled: false,
    siteActionMenuOpen: false,
    siteActionPrivateBrowsing: false,
  }
  const focusedSplitPaneToolbarStore = new NativeSplitPaneToolbarStore()
  const omniboxUpdates: Array<{
    activeTabId: number | null
    enabled: boolean
    nativeTargetCellId: string | null | undefined
    sourceNativeLayoutRevision: number | undefined
    webContentsId: number | null
  }> = []
  const omniboxReleases: string[] = []
  const splitPickerTargets: number[] = []
  let createTabInGroupFromOmnibox: NativeBrowserShellTabsSourceSnapshot['addTabToGroupRight'] | undefined
  const openedBookmarkTabIds: number[] = []
  const bookmarkBarCommands: string[] = []
  const loadedAddresses: Array<{ tabId: number | null | undefined; url: string }> = []
  const openedPermissionPromptIds: string[] = []
  const openedSiteMenuTabIds: number[] = []
  const installedPwaTabIds: number[] = []
  const openedDiffTabIds: number[] = []
  const executedExtensionActions: Array<{ extensionId: string; tabId: number }> = []
  const focusedSplitTargets: Array<{ cellId: string; tabId: number }> = []
  const pwaTargets: Array<{ activeTabId: number | null; tabIds: number[] }> = []
  const extensionTargets: Array<{
    activeTabId: number | null
    browserTabIds: number[]
    tabIds: number[]
  }> = []
  const terminalTargets: Array<{ activeTabId: number | null; tabIds: number[] }> = []
  const projectGitDiffTargets: Array<{ activeTabId: number | null; tabIds: number[] }> = []
  const extensionSplitSnapshots = new Map<number, Array<{
    extensionId: string
    extensionName: string
    title: string
    enabled: boolean
    visible: boolean
    pinned: boolean
    toolbarOrder: number
    badgeText: string
    badgeBackgroundColor: [number, number, number, number]
    badgeTextColor: [number, number, number, number]
    hasPopup: boolean
    popupUrl: string
    tabId: number
    windowId: number
  }>>()
  const pwaSplitSnapshots = new Map<number, {
    appName: string
    enabled: boolean
    visible: boolean
  }>()
  const projectGitDiffSplitSnapshots = new Map<number, {
    enabled: boolean
    visible: boolean
  }>()
  const bookmarkTargets: Array<{ activeTabId: number | null; tabIds: number[] }> = []
  let bookmarkActiveTabId: number | null = null
  const permissionTargetTabIds: Array<number | null> = []
  const siteTargetTabIds: Array<number | null> = []
  const singlePaneInputs: Array<{
    activeTabId: number | null
    presentation: {
      ready: boolean
      bookmarksVisible: boolean
      bookmarkActionBookmarked: boolean
      bookmarkActionEnabled: boolean
      bookmarkActionVisible: boolean
      permissionPromptHost: string | null
      permissionPromptId: string | null
      permissionPromptKind: string | null
      chatActionVisible: boolean
      diffActionVisible: boolean
      diffActionEnabled: boolean
      pwaInstallActionVisible: boolean
      pwaInstallActionEnabled: boolean
      pwaInstallAppName: string | null
      diffDockOpen: boolean
      extensionToolbarVisible: boolean
      siteMenuVisible: boolean
      siteActionEnabled: boolean
      siteActionMenuOpen: boolean
      siteActionPrivateBrowsing: boolean
      terminalActionVisible: boolean
      terminalActionEnabled: boolean
    }
  }> = []
  const focusedSplitPaneToolbarInputs: Array<Parameters<
    NativeBrowserShellApplicationEnvironment['focusedSplitPaneToolbar']['update']
  >[0]> = []
  const findTargetWebContentsIds: Array<number | null> = []
  const chooserTargetWebContentsIds: number[][] = []
  const nativeKeybindingTargetWebContentsIds: number[][] = []
  const permissionPromptTargets: Array<Array<{
    cellId: string | null
    tabId: number
    webContentsId: number | null
  }>> = []
  let findStarts = 0
  let findStops = 0
  let chooserStarts = 0
  let chooserStops = 0
  let permissionPromptStarts = 0
  let permissionPromptStops = 0
  let passwordPromptStarts = 0
  let passwordPromptStops = 0
  let nativeKeybindingReleases = 0
  const environment: NativeBrowserShellApplicationEnvironment = {
    appearance: {
      getSnapshot: () => ({ preference: 'light', resolvedTheme: 'light', revision: 1 }),
      subscribe: (listener) => {
        sharedListeners.add(listener)
        return () => sharedListeners.delete(listener)
      },
    },
    paneSurfaces: {
      getPresentation: (tab) => ({
        addressBar: {
          displayPathLabel: null,
          displayPathLabelTrailingSlash: false,
          displaySubtitle: null,
          displayTitle: null,
          loadProgress: 1,
          loading: false,
          url: tab?.url ?? '',
          zoomCommand: null,
          zoomOccurredAtMs: null,
          zoomPercent: null,
          zoomSequence: null,
        },
        bookmarksVisible: false,
        diffDockOpen: false,
      }),
      subscribe: (listener) => {
        paneSurfaceListeners.add(listener)
        return () => paneSurfaceListeners.delete(listener)
      },
    },
    nativeWebContentsKeybindings: {
      release: () => { nativeKeybindingReleases += 1 },
      updateTargets: (targets) => {
        nativeKeybindingTargetWebContentsIds.push(targets.flatMap((target) => (
          typeof target?.id === 'number' ? [target.id] : []
        )))
      },
    },
    bookmarks: {
      getSnapshot: () => ({
        bookmarkable: bookmarkActiveTabId !== null,
        isBookmarked: bookmarkActiveTabId === 44,
        revision: 1,
        tabId: bookmarkActiveTabId,
      }),
      getSnapshotForTab: (tabId) => ({
        bookmarkable: true,
        isBookmarked: tabId === 44,
        revision: 1,
        tabId,
      }),
      openPopover: async (tabId) => {
        openedBookmarkTabIds.push(tabId)
        return true
      },
      release: () => {
        bookmarkActiveTabId = null
        return true
      },
      subscribe: (listener) => {
        bookmarkListeners.add(listener)
        return () => bookmarkListeners.delete(listener)
      },
      updateTargets: (targets, activeTabId) => {
        bookmarkActiveTabId = activeTabId
        bookmarkTargets.push({ activeTabId, tabIds: targets.map((target) => target.tabId) })
        return true
      },
    },
    bookmarkBar: {
      bookmarkUrl: (bookmarkId) => bookmarkId === 'bookmark-1'
        ? 'https://bookmark.example/'
        : null,
      execute: async (_tabId, _bookmarkId, command) => {
        bookmarkBarCommands.push(command)
        return true
      },
      getSnapshot: () => ({
        items: [{
          type: 'bookmark' as const,
          id: 'bookmark-1',
          title: 'Bookmark',
          url: 'https://bookmark.example/',
          faviconUrl: null,
          children: [],
        }],
        revision: 1,
        visibility: 'always' as const,
      }),
      release: () => {},
      subscribe: (listener) => {
        bookmarkBarListeners.add(listener)
        return () => bookmarkBarListeners.delete(listener)
      },
      updateTargets: () => true,
    },
    permissions: {
      getSnapshot: () => ({
        cellId: null,
        host: singlePaneLayoutSnapshot.permissionPromptHost,
        kind: singlePaneLayoutSnapshot.permissionPromptKind as never,
        promptId: singlePaneLayoutSnapshot.permissionPromptId,
        revision: 1,
        tabId: singlePaneLayoutSnapshot.permissionPromptId ? 44 : null,
      }),
      getPrompt: (tabId, cellId) => tabId === 44 && cellId === 'cell-44'
        ? {
            cellId,
            host: 'left.example.test',
            kind: 'camera' as const,
            promptId: 'permission-left',
            tabId,
          }
        : null,
      openPopover: async (_tabId, promptId) => {
        openedPermissionPromptIds.push(promptId)
        return true
      },
      releaseTarget: () => {},
      subscribe: (listener) => {
        permissionListeners.add(listener)
        return () => permissionListeners.delete(listener)
      },
      updateTarget: (tabId) => {
        permissionTargetTabIds.push(tabId)
      },
    },
    extensionActions: {
      execute: async (tabId, extensionId) => {
        executedExtensionActions.push({ extensionId, tabId })
        return true
      },
      getSnapshot: () => ({
        actions: [],
        browserTabId: null,
        executingExtensionId: null,
        openPopupExtensionId: null,
        pinnedActions: [],
        revision: 1,
        tabId: null,
        visibleActions: [],
      }),
      getSnapshotForTab: (tabId) => {
        const actions = extensionSplitSnapshots.get(tabId) ?? []
        return {
          actions,
          browserTabId: actions.length > 0 ? tabId : null,
          executingExtensionId: null,
          openPopupExtensionId: null,
          pinnedActions: actions.filter((action) => action.visible && action.pinned),
          revision: 1,
          tabId: actions.length > 0 ? tabId : null,
          visibleActions: actions.filter((action) => action.visible),
        }
      },
      openContextMenu: async () => true,
      releaseTarget: () => false,
      subscribe: (listener) => {
        extensionToolbarListeners.add(listener)
        return () => extensionToolbarListeners.delete(listener)
      },
      updateTargets: (targets, activeTabId) => {
        extensionTargets.push({
          activeTabId,
          browserTabIds: targets.map((target) => target.browserTabId),
          tabIds: targets.map((target) => target.tabId),
        })
        return true
      },
    },
    terminalToolbar: {
      getSnapshot: () => ({
        enabled: false,
        revision: 1,
        tabId: null,
        visible: false,
      }),
      getSnapshotForTab: (tabId) => ({
        enabled: tabId === 44,
        revision: 1,
        tabId: tabId === 44 ? tabId : null,
        visible: tabId === 44,
      }),
      releaseTarget: () => false,
      subscribe: (listener) => {
        terminalToolbarListeners.add(listener)
        return () => terminalToolbarListeners.delete(listener)
      },
      toggle: () => true,
      updateTargets: (targets, activeTabId) => {
        terminalTargets.push({ activeTabId, tabIds: targets.map((target) => target.tabId) })
        return true
      },
    },
    projectGitDiffToolbar: {
      getSnapshot: () => ({
        enabled: singlePaneLayoutSnapshot.diffActionEnabled,
        opening: false,
        revision: 1,
        tabId: singlePaneLayoutSnapshot.diffActionVisible ? 44 : null,
        visible: singlePaneLayoutSnapshot.diffActionVisible,
      }),
      getSnapshotForTab: (tabId) => {
        const splitSnapshot = projectGitDiffSplitSnapshots.get(tabId)
        return {
          enabled: splitSnapshot?.enabled ?? (
            tabId === 44 && singlePaneLayoutSnapshot.diffActionEnabled
          ),
          opening: false,
          revision: 1,
          tabId: splitSnapshot?.visible || (
            tabId === 44 && singlePaneLayoutSnapshot.diffActionVisible
          ) ? tabId : null,
          visible: splitSnapshot?.visible ?? (
            tabId === 44 && singlePaneLayoutSnapshot.diffActionVisible
          ),
        }
      },
      open: async (tabId) => {
        openedDiffTabIds.push(tabId)
        return true
      },
      releaseTarget: () => false,
      subscribe: (listener) => {
        projectGitDiffToolbarListeners.add(listener)
        return () => projectGitDiffToolbarListeners.delete(listener)
      },
      updateTargets: (targets, activeTabId) => {
        projectGitDiffTargets.push({
          activeTabId,
          tabIds: targets.map((target) => target.tabId),
        })
        return true
      },
    },
    siteToolbar: {
      getSnapshot: () => ({ menuOpen: false, revision: 1, tabId: 44 }),
      openMenu: async (tabId) => {
        openedSiteMenuTabIds.push(tabId)
        return true
      },
      release: () => {},
      subscribe: (listener) => {
        siteToolbarListeners.add(listener)
        return () => siteToolbarListeners.delete(listener)
      },
      updateTarget: (target) => {
        siteTargetTabIds.push(target?.tabId ?? null)
      },
    },
    chatShell: {
      getFinderTargetState: () => ({
        conversationsByScopeId: {},
        conversationHistoryByScopeId: {},
        projectsById: {},
        tabExtrasById: {},
      }),
      getSnapshot: () => ({
        preserveActiveStreamingChat: false,
        projectsById,
      }),
      subscribe: (listener) => {
        chatShellListeners.add(listener)
        return () => chatShellListeners.delete(listener)
      },
    },
    contentFullscreen: {
      getSnapshot: () => contentFullscreenWebContentsId,
      subscribe: (listener) => {
        contentFullscreenListeners.add(listener)
        return () => contentFullscreenListeners.delete(listener)
      },
    },
    downloads: {
      getSnapshot: () => ({
        activeDownloadProgress: 0.42,
        downloadProgress: 0.42,
        downloadProgressCompletionMs: 0,
        downloads: [],
        hasActiveDownload: true,
        isDownloadIconShimmering: false,
        isDownloadProgressCompleting: false,
        recentDownloads: [],
        shouldShowDownloadsButton: true,
        showDownloadProgress: true,
      }),
      open: async () => {
        openedDownloads += 1
        return true
      },
      onViewAll: (listener) => {
        downloadsViewAllListeners.add(listener)
        return () => downloadsViewAllListeners.delete(listener)
      },
      release: () => { downloadsReleases += 1 },
      retain: () => { downloadsRetains += 1 },
      subscribe: (listener) => {
        downloadsListeners.add(listener)
        return () => downloadsListeners.delete(listener)
      },
    },
    updates: {
      getSnapshot: () => updatePresentation,
      subscribe: (listener) => { updateListeners.add(listener); return () => { updateListeners.delete(listener) } },
      retain: () => { updateRetains += 1 },
      release: () => { updateReleases += 1 },
      runUpdate: async () => { updateActions += 1; return true },
    },
    findInPage: {
      start: () => { findStarts += 1 },
      stop: () => { findStops += 1 },
      updateTarget: (target) => {
        findTargetWebContentsIds.push(target.targetWebContentsId)
      },
    },
    passwordSavePrompt: {
      start: () => { passwordPromptStarts += 1 },
      stop: () => { passwordPromptStops += 1 },
    },
    chooserDialogs: {
      start: () => { chooserStarts += 1 },
      stop: () => { chooserStops += 1 },
      updateTargets: (targets) => {
        chooserTargetWebContentsIds.push(targets.flatMap((target) => (
          typeof target?.id === 'number' ? [target.id] : []
        )))
      },
    },
    permissionPromptSessions: {
      start: () => { permissionPromptStarts += 1 },
      stop: () => { permissionPromptStops += 1 },
      updateTargets: (targets) => {
        permissionPromptTargets.push(targets.map((target) => ({
          cellId: target.cellId,
          tabId: target.tabId,
          webContentsId: typeof target.webContents.id === 'number'
            ? target.webContents.id
            : null,
        })))
      },
    },
    getShellId: () => 'application-controller-test',
    getSidebarMinimumWidth: () => 180,
    omnibox: {
      activateForNewTab: async (_owner, navigate) => { newTabDestinations.push(navigate); return true },
      activateForSplit: async (_owner, tabId, cancel) => {
        assert.equal(typeof cancel, 'function')
        splitPickerTargets.push(tabId)
        return true
      },
      release: (_owner, reason) => {
        omniboxReleases.push(reason)
        return true
      },
      update: (_owner, omniboxBinding) => {
        createTabInGroupFromOmnibox = omniboxBinding.createTabInGroup
        omniboxUpdates.push({
          activeTabId: omniboxBinding.activeTabId,
          enabled: omniboxBinding.enabled,
          nativeTargetCellId: omniboxBinding.nativeTargetCellId,
          sourceNativeLayoutRevision: omniboxBinding.sourceNativeLayoutRevision,
          webContentsId: omniboxBinding.webContents?.id ?? null,
        })
      },
    },
    profiles: {
      getSnapshot: () => ({
        currentProfile: {
          id: 'profile-1',
          name: 'Profile',
          avatar: '',
          partition: 'persist:profile-1',
          createdAtMs: 1,
          allowChromeHistory: true,
          allowChromeSettings: true,
          allowChromeWebUI: true,
        },
      }),
      subscribe: (listener) => {
        sharedListeners.add(listener)
        return () => sharedListeners.delete(listener)
      },
    },
    pwaToolbar: {
      getSnapshot: () => ({
        appName: singlePaneLayoutSnapshot.pwaInstallAppName ?? 'app',
        checking: false,
        enabled: singlePaneLayoutSnapshot.pwaInstallActionEnabled,
        installing: false,
        revision: 1,
        tabId: singlePaneLayoutSnapshot.pwaInstallActionVisible ? 44 : null,
        visible: singlePaneLayoutSnapshot.pwaInstallActionVisible,
      }),
      getSnapshotForTab: (tabId) => {
        const splitSnapshot = pwaSplitSnapshots.get(tabId)
        return {
          appName: splitSnapshot?.appName ?? singlePaneLayoutSnapshot.pwaInstallAppName ?? 'app',
          checking: false,
          enabled: splitSnapshot?.enabled ?? (
            tabId === 44 && singlePaneLayoutSnapshot.pwaInstallActionEnabled
          ),
          installing: false,
          revision: 1,
          tabId: splitSnapshot?.visible || (
            tabId === 44 && singlePaneLayoutSnapshot.pwaInstallActionVisible
          ) ? tabId : null,
          visible: splitSnapshot?.visible ?? (
            tabId === 44 && singlePaneLayoutSnapshot.pwaInstallActionVisible
          ),
        }
      },
      install: async (tabId) => {
        installedPwaTabIds.push(tabId)
        return true
      },
      releaseTarget: () => {},
      subscribe: (listener) => {
        pwaToolbarListeners.add(listener)
        return () => pwaToolbarListeners.delete(listener)
      },
      updateTargets: (targets, activeTabId) => {
        pwaTargets.push({ activeTabId, tabIds: targets.map((target) => target.tabId) })
        return true
      },
    },
    projectCommands: {
      attachProjectToBrowserTabAndGroup: async () => ({
        status: 'rejected',
        message: 'Not used by this test.',
      }),
      createWorktreeFromProjectGroup: async () => ({
        status: 'rejected',
        message: 'Not used by this test.',
      }),
      createWorktreeFromProjectSection: async () => ({
        status: 'rejected',
        message: 'Not used by this test.',
      }),
      deleteWorktreeFromProjectGroup: async () => ({
        status: 'rejected',
        message: 'Not used by this test.',
      }),
      renameTabGroup: async () => ({
        status: 'rejected',
        message: 'Not used by this test.',
      }),
    },
    readLegacyCollapsedSectionIds: () => new Set(),
    readLegacySidebarWidth: () => 220,
    resolveFavicon: () => undefined,
    focusedSplitPaneToolbar: {
      getSnapshot: focusedSplitPaneToolbarStore.getSnapshot,
      getPaneSnapshots: focusedSplitPaneToolbarStore.getPaneSnapshots,
      update: (input) => {
        focusedSplitPaneToolbarInputs.push(input)
        return focusedSplitPaneToolbarStore.update(input)
      },
    },
    singlePaneLayout: {
      getSnapshot: () => singlePaneLayoutSnapshot,
      subscribe: (listener) => {
        sharedListeners.add(listener)
        return () => sharedListeners.delete(listener)
      },
      update: (input) => {
        singlePaneInputs.push({
          activeTabId: input.activeTabId,
          presentation: input.presentation,
        })
        return false
      },
    },
    sidebarPresentation: {
      getSnapshot: () => ({ collapsed: sidebarCollapsed, revision: sidebarCollapsed ? 1 : 0 }),
      setCollapsed: (collapsed) => {
        if (sidebarCollapsed === collapsed) return false
        sidebarCollapsed = collapsed
        for (const listener of sidebarListeners) listener()
        return true
      },
      subscribe: (listener) => {
        sidebarListeners.add(listener)
        return () => sidebarListeners.delete(listener)
      },
    },
    subscribeFavicon: (listener) => {
      sharedListeners.add(listener)
      return () => sharedListeners.delete(listener)
    },
  }
  let groupedCreate: {
    groupId: string
    tabExtras?: { projectPath?: string; projectLabel?: string }
    url?: string
  } | null = null
  const initialSourceSnapshot = tabsSnapshot({
    tabGroups: [{
      id: 'project-group-1',
      name: 'Project One',
      tabIds: [],
      collapsed: false,
      pinned: false,
      kind: 'project-chat',
      managed: true,
      projectId: 'project-1',
    }],
    addTabToGroupRight: async (groupId, url, options) => {
      groupedCreate = { groupId, url, tabExtras: options?.tabExtras }
      return 44
    },
    addTab: async (url) => {
      addedTabUrls.push(url)
      return 45
    },
    splitTabWithUrl: async (url, direction, options) => {
      assert.equal(url, 'about:blank')
      assert.equal(direction, 'left')
      assert.equal(options?.anchorTabId, 44)
      return 46
    },
    focusSplitCell: async (cellId) => {
      focusedSplitTargets.push({ cellId, tabId: -1 })
    },
    setActiveTab: async (tabId, options) => {
      focusedSplitTargets.push({
        cellId: options?.focusedCellId ?? '',
        tabId,
      })
    },
  })
  const source = new NativeBrowserShellTabsSource(initialSourceSnapshot)
  let holdSidebar!: () => () => void
  const controller = new NativeBrowserShellApplicationController(
    (_getBinding, hold) => {
      holdSidebar = hold
      return services
    },
    {
      flush: async () => true,
      stop: () => calls.push('stop-session'),
      update: (sessionBinding) => sessionUpdates.push(sessionBinding),
    },
    environment,
  )
  controller.update(binding(source))
  controller.update(binding(source))
  assert.equal(await controller.openNewTabSearch(), true)
  assert.deepEqual(addedTabUrls, [], 'opening the empty-window picker must not commit about:blank')
  assert.equal(newTabDestinations.length, 1)
  newTabDestinations[0]('https://chosen.test/')
  assert.deepEqual(addedTabUrls, ['https://chosen.test/'], 'only a chosen destination creates a tab')
  addedTabUrls.length = 0


  // Updating one toolbar can synchronously notify another while the target
  // set is halfway reconciled. Drain those notifications without recursively
  // entering the whole window projection or publishing intermediate targets.
  const originalBookmarkUpdate = environment.bookmarks.updateTargets
  let notificationsRemaining = 1
  let targetUpdateDepth = 0
  let maximumTargetUpdateDepth = 0
  let targetUpdatePasses = 0
  environment.bookmarks.updateTargets = (...args) => {
    targetUpdateDepth++
    targetUpdatePasses++
    maximumTargetUpdateDepth = Math.max(maximumTargetUpdateDepth, targetUpdateDepth)
    const result = originalBookmarkUpdate(...args)
    if (notificationsRemaining-- > 0) {
      for (const listener of bookmarkListeners) listener()
      for (const listener of permissionListeners) listener()
      for (const listener of extensionToolbarListeners) listener()
      for (const listener of paneSurfaceListeners) listener()
      for (const listener of chatShellListeners) listener()
    }
    targetUpdateDepth--
    return result
  }
  const publicationsBeforeReentrantUpdate = sessionUpdates.length
  source.publish({ ...initialSourceSnapshot, nativeRevision: 3 })
  assert.equal(maximumTargetUpdateDepth, 1, 'toolbar reconciliation must not reenter itself')
  assert.equal(targetUpdatePasses, 1, 'presentation notifications must not repeat target work')
  controller.update(binding(source))
  assert.equal(targetUpdatePasses, 1, 'an unchanged binding must not retarget')
  assert.equal(sessionUpdates.length - publicationsBeforeReentrantUpdate, 2, 'each explicit update publishes only its settled state')
  environment.bookmarks.updateTargets = originalBookmarkUpdate

  const originalSourceSnapshot = initialSourceSnapshot
  let supersedeDuringRefresh = true
  environment.bookmarks.updateTargets = (...args) => {
    if (supersedeDuringRefresh) {
      supersedeDuringRefresh = false
      source.publish({ ...originalSourceSnapshot, nativeRevision: 99 })
    }
    return originalBookmarkUpdate(...args)
  }
  const publicationsBeforeSupersedingUpdate = sessionUpdates.length
  source.publish({ ...initialSourceSnapshot, nativeRevision: 4 })
  assert.equal(sessionUpdates.length - publicationsBeforeSupersedingUpdate, 1)
  assert.equal(sessionUpdates.at(-1)?.state.nativeRevision, 99, 'publish the latest authoritative revision')
  environment.bookmarks.updateTargets = () => { throw new Error('target update failed') }
  assert.throws(() => source.publish(initialSourceSnapshot), /target update failed/)
  environment.bookmarks.updateTargets = originalBookmarkUpdate
  controller.update(binding(source))
  assert.equal(sessionUpdates.at(-1)?.state.nativeRevision, 2, 'an exception must not wedge future refreshes')

  // Add Project creates an ungrouped tab, then attaches it to a new project
  // group. A hold withholds both intermediate snapshots and publishes once.
  const publicationsBeforeHold = sessionUpdates.length
  const release = holdSidebar()
  source.publish({ ...initialSourceSnapshot, nativeRevision: 5 })
  source.publish({ ...initialSourceSnapshot, nativeRevision: 6 })
  assert.equal(sessionUpdates.length, publicationsBeforeHold, 'held snapshots are not published')
  release()
  release()
  assert.equal(sessionUpdates.length - publicationsBeforeHold, 1, 'release publishes the settled state once')
  assert.equal(sessionUpdates.at(-1)?.state.nativeRevision, 6)
  source.publish(initialSourceSnapshot)

  assert.equal(sessionUpdates.at(-1)?.state.profileName, 'Profile')
  assert.equal(sessionUpdates.at(-1)?.state.nativeRevision, 2)
  assert.equal(sessionUpdates.at(-1)?.state.contentFullscreenWebContentsId, null)
  assert.equal(sessionUpdates.at(-1)?.state.browserContentHidden, false)
  assert.deepEqual(sessionUpdates.at(-1)?.state.downloadsPresentation, {
    visible: true,
    showProgress: true,
    progress: 0.42,
    progressCompletionMs: 0,
    shimmering: false,
  })
  assert.equal(downloadsRetains, 1)
  assert.equal(updateRetains, 1)
  assert.deepEqual(sessionUpdates.at(-1)?.state.updatePresentation, updatePresentation)
  assert.equal((await controller.dispatch(intent('run-update'))).status, 'accepted')
  assert.equal(updateActions, 1)
  for (const patch of [{ busy: true }, { busy: false, visible: false }]) {
    updatePresentation = { ...updatePresentation, ...patch }
    for (const listener of updateListeners) listener()
    assert.deepEqual(sessionUpdates.at(-1)?.state.updatePresentation, updatePresentation)
    assert.equal((await controller.dispatch(intent('run-update'))).status, 'rejected')
  }
  assert.equal(updateActions, 1)
  updatePresentation = { visible: true, busy: false, label: 'Restart', tooltip: 'Restart to install update' }
  for (const listener of updateListeners) listener()
  assert.equal(sessionUpdates.at(-1)?.state.updatePresentation.label, 'Restart')
  assert.equal(findStarts, 1)
  assert.equal(chooserStarts, 1)
  assert.equal(permissionPromptStarts, 1)
  assert.equal(passwordPromptStarts, 1)
  assert.equal(findTargetWebContentsIds.at(-1), null)
  assert.deepEqual(chooserTargetWebContentsIds.at(-1), [])
  assert.deepEqual(nativeKeybindingTargetWebContentsIds.at(-1), [])
  assert.deepEqual(permissionPromptTargets.at(-1), [])
  assert.deepEqual(omniboxUpdates.at(-1), {
    activeTabId: null,
    enabled: true,
    nativeTargetCellId: null,
    sourceNativeLayoutRevision: 3,
    webContentsId: null,
  })
  assert.deepEqual(singlePaneInputs.at(-1), {
    activeTabId: null,
    presentation: {
      ready: false,
      bookmarksVisible: false,
      bookmarkActionBookmarked: false,
      bookmarkActionEnabled: false,
      bookmarkActionVisible: false,
      permissionPromptHost: null,
      permissionPromptId: null,
      permissionPromptKind: null,
      diffActionVisible: false,
      diffActionEnabled: false,
      pwaInstallActionVisible: false,
      pwaInstallActionEnabled: false,
      pwaInstallAppName: null,
      diffDockOpen: false,
      extensionToolbarVisible: false,
      extensionActions: [],
      siteMenuVisible: false,
      siteActionEnabled: false,
      siteActionMenuOpen: false,
      siteActionPrivateBrowsing: false,
      terminalActionVisible: false,
      terminalActionEnabled: false,
    },
  })
  assert.equal(focusedSplitPaneToolbarInputs.at(-1)?.focusedCellId, null)
  assert.equal((await controller.dispatch(intent('resize-sidebar', { width: 120 }))).status, 'accepted')
  assert.equal(sessionUpdates.at(-1)?.state.sidebarWidth, 180)
  assert.equal((await controller.dispatch(intent('set-sidebar-collapsed', {
    collapsed: true,
  }))).status, 'accepted')
  assert.equal(sidebarCollapsed, true)
  assert.equal(sessionUpdates.at(-1)?.state.sidebarCollapsed, true)
  contentFullscreenWebContentsId = 44
  for (const listener of contentFullscreenListeners) listener()
  assert.equal(sessionUpdates.at(-1)?.state.contentFullscreen, true)
  assert.equal(sessionUpdates.at(-1)?.state.contentFullscreenWebContentsId, 44)
  contentFullscreenWebContentsId = null
  for (const listener of contentFullscreenListeners) listener()
  for (const listener of chatShellListeners) listener()
  assert.equal(sessionUpdates.at(-1)?.state.browserContentHidden, false)
  for (const listener of chatShellListeners) listener()
  assert.equal((await controller.dispatch(intent('open-tab-search', {
    anchorRect: { x: 0, y: 0, width: 20, height: 20 },
  }))).status, 'accepted')
  assert.equal((await controller.dispatch(intent('open-downloads', {
    anchorRect: { x: 20, y: 0, width: 42, height: 32 },
  }))).status, 'accepted')
  assert.equal(openedDownloads, 1)
  for (const listener of downloadsViewAllListeners) listener()
  await Promise.resolve()
  assert.deepEqual(addedTabUrls, ['chrome://downloads'])
  assert.equal((await controller.dispatch(intent('group-command', {
    command: 'new-tab-in-group',
    groupId: 'project-group-1',
  }))).status, 'accepted')
  assert.deepEqual(groupedCreate, {
    groupId: 'project-group-1',
    tabExtras: {
      projectPath: '/tmp/project-one',
      projectLabel: 'Project One',
      persistenceRootPath: '/tmp/project-one',
      workspaceKind: 'project',
      workspaceId: undefined,
      sourceProjectPath: undefined,
    },
    url: undefined,
  })

  const omniboxWebContents = { id: 44 } as unknown as ReturnType<
    NativeBrowserShellTabsSourceSnapshot['getWebContentsById']
  >
  singlePaneLayoutSnapshot = {
    ...singlePaneLayoutSnapshot,
    bookmarkActionVisible: true,
    bookmarkActionEnabled: true,
    bookmarkActionBookmarked: false,
    bookmarksVisible: true,
    permissionPromptHost: 'example.test',
    permissionPromptId: 'permission-44',
    permissionPromptKind: 'geolocation',
    pwaInstallActionVisible: true,
    pwaInstallActionEnabled: true,
    pwaInstallAppName: 'Example App',
    enabled: true,
    layoutRevision: 2,
    targetWebContentsId: 44,
    siteMenuVisible: true,
    siteActionEnabled: true,
  }
  source.publish(tabsSnapshot({
    activeTabId: 44,
    addTabToGroupRight: async (groupId, url, options) => {
      groupedCreate = { groupId, url, tabExtras: options?.tabExtras }
      return 44
    },
    getWebContentsById: (tabId) => tabId === 44 ? omniboxWebContents : null,
    loadAddress: async (url, options) => {
      loadedAddresses.push({ tabId: options?.tabId, url })
      return url
    },
    nativeRevision: 4,
    tabGroups: [{
      id: 'project-group-1',
      name: 'Project One',
      tabIds: [44],
      collapsed: false,
      pinned: false,
      kind: 'project-chat',
      managed: true,
      projectId: 'project-1',
    }],
    tabs: [{
      active: true,
      audible: false,
      autoDiscardable: true,
      browserOpenerTabId: -1,
      browserTabId: 44,
      browserWindowId: 1,
      canGoBack: false,
      canGoForward: false,
      devToolsOpened: false,
      discarded: false,
      favicons: [],
      frozen: false,
      groupId: -1,
      highlighted: true,
      loadProgress: 1,
      loading: false,
      mediaCapture: {
        beingCaptured: false,
        beingMirrored: false,
        capturingAudio: false,
        capturingDisplay: false,
        capturingTab: false,
        capturingVideo: false,
        capturingWindow: false,
      },
      muted: false,
      needsAttention: false,
      openerTabId: -1,
      pinned: false,
      tabId: 44,
      title: 'Example',
      url: 'https://example.test/',
      webContentsId: 44,
    }] as NativeBrowserShellTabsSourceSnapshot['tabs'],
  }))
  controller.update(binding(source, { nativeSplitControlEnabled: true }))
  assert.equal(sessionUpdates.at(-1)?.state.nativeRevision, 4)
  assert.equal(findTargetWebContentsIds.at(-1), 44)
  assert.deepEqual(nativeKeybindingTargetWebContentsIds.at(-1), [44])
  assert.deepEqual(omniboxUpdates.at(-1), {
    activeTabId: 44,
    enabled: true,
    nativeTargetCellId: null,
    sourceNativeLayoutRevision: 3,
    webContentsId: 44,
  })
  groupedCreate = null
  assert.equal(await controller.addTabToActiveGroupFromShortcut(), 44)
  assert.equal(groupedCreate?.groupId, 'project-group-1')
  assert.equal(groupedCreate?.tabExtras?.projectPath, '/tmp/project-one')
  const capturedProject = { projectPath: '/tmp/worktree', workspaceKind: 'worktree' as const,
    workspaceId: 'captured-worktree', sourceProjectPath: '/tmp/project-one' }
  const terminalUrl = 'radius://terminal/?scopeId=fresh&conversationId=fresh&terminalInstanceId=fresh'
  assert.equal(await createTabInGroupFromOmnibox?.('project-group-1', terminalUrl, { tabExtras: capturedProject }), 44)
  assert.deepEqual(groupedCreate, { groupId: 'project-group-1', url: terminalUrl, tabExtras: capturedProject },
    'native omnibox adapter must preserve the explicit URL and captured project metadata')
  groupedCreate = null
  assert.equal(await createTabInGroupFromOmnibox?.('project-group-1'), 44)
  assert.equal(groupedCreate?.groupId, 'project-group-1')
  assert.equal(groupedCreate?.tabExtras?.projectPath, '/tmp/project-one')
  assert.equal((await controller.dispatch(intent('open-bookmark-editor', {
    tabId: 44,
    cellId: null,
    anchorRect: { x: 700, y: 12, width: 24, height: 24 },
  }))).status, 'accepted')
  assert.deepEqual(openedBookmarkTabIds, [44])
  assert.equal((await controller.dispatch(intent('open-bookmark-bar-item', {
    tabId: 44,
    cellId: null,
    bookmarkId: 'bookmark-1',
  }))).status, 'accepted')
  assert.deepEqual(loadedAddresses, [{
    tabId: 44,
    url: 'https://bookmark.example/',
  }])
  assert.equal((await controller.dispatch(intent('bookmark-bar-command', {
    tabId: 44,
    cellId: null,
    bookmarkId: 'bookmark-1',
    command: 'delete',
  }))).status, 'accepted')
  assert.deepEqual(bookmarkBarCommands, ['delete'])
  assert.equal((await controller.dispatch(intent('open-site-menu', {
    tabId: 44,
    cellId: null,
    anchorRect: { x: 728, y: 12, width: 24, height: 24 },
  }))).status, 'accepted')
  assert.deepEqual(openedSiteMenuTabIds, [44])
  assert.equal((await controller.dispatch(intent('open-permission-prompt', {
    tabId: 44,
    cellId: null,
    promptId: 'permission-44',
    anchorRect: { x: 728, y: 12, width: 24, height: 24 },
  }))).status, 'accepted')
  assert.deepEqual(openedPermissionPromptIds, ['permission-44'])
  assert.equal((await controller.dispatch(intent('install-pwa', {
    tabId: 44,
    cellId: null,
  }))).status, 'accepted')
  assert.deepEqual(installedPwaTabIds, [44])

  singlePaneLayoutSnapshot = {
    ...singlePaneLayoutSnapshot,
    enabled: false,
    targetWebContentsId: null,
    pwaInstallActionVisible: false,
    pwaInstallActionEnabled: false,
  }
  pwaSplitSnapshots.set(44, {
    appName: 'Left App',
    enabled: true,
    visible: true,
  })
  projectGitDiffSplitSnapshots.set(44, { enabled: true, visible: true })
  projectGitDiffSplitSnapshots.set(45, { enabled: true, visible: true })
  extensionSplitSnapshots.set(44, [{
    extensionId: 'extension-left',
    extensionName: 'Left extension',
    title: 'Left extension',
    enabled: true,
    visible: true,
    pinned: false,
    toolbarOrder: 0,
    badgeText: '',
    badgeBackgroundColor: [0, 0, 0, 0],
    badgeTextColor: [255, 255, 255, 255],
    hasPopup: false,
    popupUrl: '',
    tabId: 44,
    windowId: 1,
  }])
  extensionSplitSnapshots.set(45, [{
    extensionId: 'extension-focused',
    extensionName: 'Focused extension',
    title: 'Focused extension',
    enabled: true,
    visible: true,
    pinned: false,
    toolbarOrder: 0,
    badgeText: '',
    badgeBackgroundColor: [0, 0, 0, 0],
    badgeTextColor: [255, 255, 255, 255],
    hasPopup: false,
    popupUrl: '',
    tabId: 45,
    windowId: 1,
  }])
  const splitRoot = {
    kind: 'split' as const,
    id: 'split-44-45',
    axis: 'horizontal' as const,
    children: [
      { kind: 'leaf' as const, id: 'cell-44', tabId: 44 },
      { kind: 'leaf' as const, id: 'cell-45', tabId: 45 },
    ],
    sizes: [0.5, 0.5],
  }
  let checkingHoverDismissal = false
  source.publish(tabsSnapshot({
    activeTabId: 45,
    focusSplitCell: async (cellId) => {
      focusedSplitTargets.push({ cellId, tabId: -1 })
    },
    getWebContentsById: (tabId) => (
      tabId === 44 || tabId === 45
        ? {
            id: tabId,
            browserTabId: tabId + 100,
            getBrowserIdentity: () => { throw new Error('toolbar must use accepted identity') },
          } as unknown as ReturnType<
          NativeBrowserShellTabsSourceSnapshot['getWebContentsById']
        >
        : null
    ),
    nativeLayoutRevision: 4,
    nativeRevision: 5,
    splitTabWithUrl: async (url, direction, options) => {
      assert.equal(url, 'about:blank')
      headerSplitDirections.push(direction)
      assert.equal(options?.anchorTabId, 44)
      return 46
    },
    setActiveTab: async (tabId, options) => {
      if (checkingHoverDismissal) assert.equal(calls.at(-1), 'hide-hover', 'Dismiss before activation begins')
      focusedSplitTargets.push({
        cellId: options?.focusedCellId ?? '',
        tabId,
      })
    },
    splitLayout: {
      slots: [{ id: 'slot-44-45', root: splitRoot }],
      activeSlotId: 'slot-44-45',
      focusedCellId: 'cell-45',
    },
    tabSlots: [{
      slotId: 'slot-44-45',
      root: splitRoot,
      leaves: splitRoot.children,
      active: true,
      split: true,
    }],
    tabs: [
      {
        active: false,
        audible: false,
        browserOpenerTabId: -1,
        browserTabId: 44,
        canGoBack: false,
        canGoForward: false,
        favicons: [],
        highlighted: true,
        loadProgress: 1,
        loading: false,
        muted: false,
        pinned: false,
        tabId: 44,
        title: 'Left',
        url: 'https://left.example.test/',
        webContentsId: 44,
      },
      {
        active: true,
        audible: false,
        browserOpenerTabId: -1,
        browserTabId: 45,
        canGoBack: true,
        canGoForward: false,
        favicons: [],
        highlighted: true,
        loadProgress: 1,
        loading: false,
        muted: false,
        pinned: false,
        tabId: 45,
        title: 'Focused',
        url: 'https://focused.example.test/',
        webContentsId: 45,
      },
    ] as NativeBrowserShellTabsSourceSnapshot['tabs'],
  }))
  checkingHoverDismissal = true
  for (const action of ['activate-tab', 'focus-split-cell'] as const) {
    const before = calls.length
    // Include the already-active pane: it still needs to dismiss its preview.
    const outcome = await controller.dispatch(intent(action, { tabId: 45, cellId: 'cell-45' }))
    assert.equal(outcome.status, 'accepted')
    assert.deepEqual(calls.splice(before), ['hide-hover'])
  }
  checkingHoverDismissal = false
  assert.deepEqual(bookmarkTargets.at(-1), { activeTabId: 45, tabIds: [44, 45] })
  assert.equal(findTargetWebContentsIds.at(-1), 45)
  assert.deepEqual(chooserTargetWebContentsIds.at(-1), [44, 45])
  assert.deepEqual(nativeKeybindingTargetWebContentsIds.at(-1), [44, 45])
  assert.deepEqual(permissionPromptTargets.at(-1), [
    { cellId: 'cell-44', tabId: 44, webContentsId: 44 },
    { cellId: 'cell-45', tabId: 45, webContentsId: 45 },
  ])
  assert.equal(permissionTargetTabIds.at(-1), 45)
  assert.equal(siteTargetTabIds.at(-1), 45)
  assert.equal(sessionUpdates.at(-1)?.state.singlePaneLayout.enabled, false)
  assert.deepEqual(
    sessionUpdates.at(-1)?.state.splitPaneToolbars.map((toolbar) => toolbar.cellId),
    ['cell-44', 'cell-45'],
  )
  const focusedPaneToolbar = sessionUpdates.at(-1)?.state.splitPaneToolbars.find(
    (toolbar) => toolbar.cellId === 'cell-45',
  )
  const inactivePaneToolbar = sessionUpdates.at(-1)?.state.splitPaneToolbars.find(
    (toolbar) => toolbar.cellId === 'cell-44',
  )
  assert.equal(focusedPaneToolbar?.tabId, 45)
  assert.equal(inactivePaneToolbar?.trailingExtensionActionCount, 1)
  assert.equal(inactivePaneToolbar?.extensionToolbarVisible, true)
  assert.equal(inactivePaneToolbar?.extensionActions[0]?.extensionId, 'extension-left',
    'the page-actions dropdown includes unpinned extensions')
  assert.equal(inactivePaneToolbar?.terminalActionVisible, true)
  assert.equal(inactivePaneToolbar?.terminalActionEnabled, true)
  assert.equal(inactivePaneToolbar?.trailingTerminalActionVisible, true)
  assert.equal(inactivePaneToolbar?.diffActionVisible, true)
  assert.equal(inactivePaneToolbar?.diffActionEnabled, true)
  assert.equal(inactivePaneToolbar?.trailingDiffActionVisible, true)
  assert.equal(inactivePaneToolbar?.trailingCloseSplitVisible, true)
  assert.equal(inactivePaneToolbar?.siteMenuVisible, true)
  assert.equal(inactivePaneToolbar?.bookmarkActionVisible, true)
  assert.equal(inactivePaneToolbar?.bookmarkActionEnabled, true)
  assert.equal(inactivePaneToolbar?.bookmarkActionBookmarked, true)
  assert.equal(inactivePaneToolbar?.siteActionEnabled, true)
  assert.equal(inactivePaneToolbar?.permissionPromptHost, 'left.example.test')
  assert.equal(inactivePaneToolbar?.permissionPromptId, 'permission-left')
  assert.equal(inactivePaneToolbar?.permissionPromptKind, 'camera')
  assert.equal(inactivePaneToolbar?.pwaInstallActionVisible, true)
  assert.equal(inactivePaneToolbar?.pwaInstallActionEnabled, true)
  assert.equal(inactivePaneToolbar?.pwaInstallAppName, 'Left App')
  assert.deepEqual(pwaTargets.at(-1), { activeTabId: 45, tabIds: [44, 45] })
  assert.deepEqual(extensionTargets.at(-1), {
    activeTabId: 45,
    browserTabIds: [144, 145],
    tabIds: [44, 45],
  })
  const targetCountBeforePresentation = extensionTargets.length
  for (const listeners of [extensionToolbarListeners, paneSurfaceListeners, chatShellListeners]) {
    for (const listener of listeners) listener()
  }
  assert.equal(extensionTargets.length, targetCountBeforePresentation, 'presentation-only notifications must not retarget panes')

  assert.deepEqual(terminalTargets.at(-1), { activeTabId: 45, tabIds: [44, 45] })
  assert.deepEqual(projectGitDiffTargets.at(-1), { activeTabId: 45, tabIds: [44, 45] })
  assert.deepEqual(omniboxUpdates.at(-1), {
    activeTabId: 45,
    enabled: true,
    nativeTargetCellId: 'cell-45',
    sourceNativeLayoutRevision: 4,
    webContentsId: 45,
  })
  assert.equal((await controller.dispatch(intent('split-menu-command', {
    sourceNativeRevision: 5,
    sourceNativeLayoutRevision: 4,
    tabId: 44,
    cellId: 'cell-44',
    command: 'add-left-split',
    targetTabId: null,
  }))).status, 'accepted')
  assert.deepEqual(splitCommandCalls, [], 'new split creates an engine-owned blank partner before focusing search')
  for (const command of ['add-right-split', 'add-down-split', 'add-up-split'] as const) {
    assert.equal((await controller.dispatch(intent('split-menu-command', {
      sourceNativeRevision: 5, sourceNativeLayoutRevision: 4,
      tabId: 44, cellId: 'cell-44', command, targetTabId: null,
    }))).status, 'accepted')
  }
  assert.deepEqual(headerSplitDirections, ['left', 'right', 'down', 'up'])
  assert.deepEqual(splitPickerTargets.slice(-4), [46, 46, 46, 46], 'every split direction owns a cancellable picker')
  assert.equal((await controller.dispatch(intent('split-menu-command', {
    sourceNativeRevision: 5, sourceNativeLayoutRevision: 3,
    tabId: 44, cellId: 'cell-44', command: 'add-down-split', targetTabId: null,
  }))).status, 'rejected')
  assert.deepEqual(headerSplitDirections, ['left', 'right', 'down', 'up'], 'stale header cannot split a new layout')
  assert.equal((await controller.dispatch(intent('install-pwa', {
    tabId: 44,
    cellId: 'cell-44',
  }))).status, 'accepted')
  assert.deepEqual(installedPwaTabIds, [44, 44])
  assert.deepEqual(focusedSplitTargets.slice(-2), [
    { cellId: 'cell-44', tabId: 44 },
    { cellId: 'cell-44', tabId: -1 },
  ])
  assert.equal((await controller.dispatch(intent('open-project-git-diff', {
    tabId: 44,
    cellId: 'cell-44',
  }))).status, 'accepted')
  assert.deepEqual(openedDiffTabIds, [44])
  assert.deepEqual(focusedSplitTargets.slice(-2), [
    { cellId: 'cell-44', tabId: 44 },
    { cellId: 'cell-44', tabId: -1 },
  ])
  assert.equal((await controller.dispatch(intent('execute-extension-action', {
    tabId: 44,
    cellId: 'cell-44',
    extensionId: 'extension-left',
    anchorRect: { x: 700, y: 12, width: 28, height: 28 },
  }))).status, 'accepted')
  assert.deepEqual(executedExtensionActions, [{ extensionId: 'extension-left', tabId: 44 }])
  assert.deepEqual(focusedSplitTargets.slice(-2), [
    { cellId: 'cell-44', tabId: 44 },
    { cellId: 'cell-44', tabId: -1 },
  ])

  for (const listener of chatShellListeners) listener()
  assert.deepEqual(singlePaneInputs.at(-1), {
    activeTabId: 45,
    presentation: {
      ready: true,
      bookmarksVisible: false,
      bookmarkActionBookmarked: false,
      bookmarkActionEnabled: true,
      bookmarkActionVisible: true,
      permissionPromptHost: null,
      permissionPromptId: null,
      permissionPromptKind: null,
      diffActionVisible: true,
      diffActionEnabled: true,
      pwaInstallActionVisible: false,
      pwaInstallActionEnabled: false,
      pwaInstallAppName: null,
      diffDockOpen: false,
      extensionToolbarVisible: true,
      extensionActions: [{
        extensionId: 'extension-focused',
        extensionName: 'Focused extension',
        title: 'Focused extension',
        enabled: true,
        toolbarOrder: 0,
        badgeText: '',
        badgeBackgroundColor: [0, 0, 0, 0],
        badgeTextColor: [255, 255, 255, 255],
        hasPopup: false,
        popupOpen: false,
        iconUrl: '',
      }],
      siteMenuVisible: true,
      siteActionEnabled: false,
      siteActionMenuOpen: false,
      siteActionPrivateBrowsing: false,
      terminalActionVisible: false,
      terminalActionEnabled: false,
    },
  })
  assert.equal(sessionUpdates.at(-1)?.state.splitPaneToolbars.some(
    (toolbar) => toolbar.cellId === 'cell-45',
  ), true)
  assert.deepEqual(omniboxUpdates.at(-1), {
    activeTabId: 45,
    enabled: true,
    nativeTargetCellId: 'cell-45',
    sourceNativeLayoutRevision: 4,
    webContentsId: 45,
  })

  // A terminal teardown can retire the wrapper, then notify toolbar observers,
  // before Chromium publishes the committed tab removal. Geometry follows the
  // native snapshot through that gap, for split panes as well as a single pane.
  const beforeWrapperRetirement = source.getSnapshot()
  source.publish({ ...beforeWrapperRetirement, getWebContentsById: () => null })
  for (const listener of terminalToolbarListeners) listener()
  assert.equal(singlePaneInputs.at(-1)?.presentation.ready, true)
  assert.equal(sessionUpdates.at(-1)?.state.splitPaneToolbars.length, 2,
    'retiring non-owning wrappers must not remove native split backings')

  // Clear must preserve engine-selected survivors and treat a user's cancelled
  // beforeunload as a handled command, not as the generic red error toast.
  const clearCalls: Array<{ ids: readonly number[]; options: unknown }> = []
  let closeReply: BrowserShellElectronWebContentsCloseTabsResult = {
    acceptedRevision: 8, acceptedLayoutRevision: 6,
    closedTabIds: [44], blockedTabIds: [45],
    results: { 44: { closed: true }, 45: { closed: false, reason: 'beforeunload-cancelled' } },
  }
  source.publish(tabsSnapshot({
    nativeRevision: 7, nativeLayoutRevision: 5,
    activeTabId: 45,
    getWebContentsById: () => null,
    tabs: source.getSnapshot().tabs,
    closeTabs: async (ids, options) => {
      clearCalls.push({ ids, options })
      return closeReply as BrowserShellElectronWebContentsCloseTabsResult
    },
  }))
  const clearOutcome = await controller.dispatch(intent('clear-tabs', {
    sourceNativeRevision: 7, sourceNativeLayoutRevision: 5,
  }))
  assert.equal(clearOutcome.status, 'accepted')
  assert.equal(clearOutcome.acceptedRevision, 8)
  assert.deepEqual(clearCalls, [{
    ids: [44, 45], options: { causeLabel: 'native-shell.clear-tabs', expectedRevision: 7 },
  }])
  closeReply = { ...closeReply, closedTabIds: [], blockedTabIds: [44, 45],
    results: { 44: { closed: false, reason: 'beforeunload-cancelled' }, 45: { closed: false, reason: 'batch-aborted' } } }
  assert.equal((await controller.dispatch(intent('clear-tabs', {
    sourceNativeRevision: 7, sourceNativeLayoutRevision: 5,
  }))).status, 'accepted', 'The unattempted suffix of a user-cancelled batch is not an error toast')
  closeReply = { ...closeReply, results: { 44: { closed: true }, 45: { closed: false, reason: 'tab-state-changed' } } }
  await assert.rejects(controller.dispatch(intent('clear-tabs', {
    sourceNativeRevision: 7, sourceNativeLayoutRevision: 5,
  })), /tab-state-changed/)
  assert.equal(clearCalls.length, 3, 'Never retry a rejected batch automatically')

  const terminalTab = { ...source.getSnapshot().tabs[0], tabId: 44,
    url: 'radius://terminal/?scopeId=test&conversationId=test&terminalInstanceId=test',
    materialized: true }
  const terminalLeaf = { kind: 'leaf' as const, id: 'cell-44', tabId: 44 }
  const terminalSnapshot = tabsSnapshot({
    activeTabId: 44,
    tabs: [terminalTab],
    getWebContentsById: () => null,
    tabSlots: [{ slotId: 'slot-44', root: terminalLeaf, leaves: [terminalLeaf], active: true, split: false }],
    splitLayout: { slots: [{ id: 'slot-44', root: terminalLeaf }], activeSlotId: 'slot-44', focusedCellId: 'cell-44' },
  })
  source.publish(terminalSnapshot)
  for (const listener of terminalToolbarListeners) listener()
  assert.equal(singlePaneInputs.at(-1)?.presentation.ready, true,
    'a toolbar update before the native close commit keeps the terminal backing')
  source.publish({ ...terminalSnapshot, tabs: [{ ...terminalTab, materialized: false }] })
  assert.equal(singlePaneInputs.at(-1)?.presentation.ready, false,
    'native lazy tabs remain unready until materialized')
  source.publish(tabsSnapshot({ getWebContentsById: () => null }))
  assert.equal(singlePaneInputs.at(-1)?.presentation.ready, false,
    'the native empty snapshot removes the old pane')

  controller.willHide()
  controller.stop()

  assert.equal(sharedListeners.size, 0)
  assert.equal(bookmarkListeners.size, 0)
  assert.equal(permissionListeners.size, 0)
  assert.equal(siteToolbarListeners.size, 0)
  assert.equal(pwaToolbarListeners.size, 0)
  assert.equal(chatShellListeners.size, 0)
  assert.equal(downloadsListeners.size, 0)
  assert.equal(downloadsViewAllListeners.size, 0)
  assert.equal(downloadsReleases, 1)
  assert.equal(updateListeners.size, 0)
  assert.equal(updateReleases, 1)
  assert.equal(nativeKeybindingReleases, 1)
  assert.equal(sidebarListeners.size, 0)
  assert.deepEqual(omniboxReleases, ['native-application-stop'])
  assert.equal(findStops, 1)
  assert.equal(chooserStops, 1)
  assert.equal(permissionPromptStops, 1)
  assert.equal(passwordPromptStops, 1)
  assert.deepEqual(calls, [
    'start-hover',
    'search',
    'hide-hover',
    'dispose-split',
    'dispose-search',
    'stop-session',
    'dispose-hover',
  ])
})
