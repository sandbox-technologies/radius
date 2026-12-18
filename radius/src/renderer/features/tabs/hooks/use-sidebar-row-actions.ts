import { rendererTabContentRuntimeService } from '../runtime/renderer-tab-content-runtime-service'
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
} from 'react'

import type { TabsSidebarRowActions } from '@renderer/features/tabs/components/tabs-sidebar-row-types'
import type { BrowserTabSelectionOptions } from '@renderer/features/tabs/hooks/use-contentview-runtime'
import type { BrowserTab } from '@renderer/features/tabs/hooks/use-contentview-runtime'
import { useTabFinderTargetStateGetter } from '@renderer/features/tabs/hooks/use-tab-finder-target-state'
import { useTabHoverCardActions } from '@renderer/features/tabs/hooks/use-tab-hover-card-actions'
import type { TabHoverCardPayload } from '@renderer/features/tabs/runtime/tab-hover-card-controller'
import { getBrowserTabChromeTitle } from '@renderer/features/tabs/lib/browser-tab-title'
import {
  buildTabHoverCardPreviewItems,
  getTabHoverCardDisplayHost,
} from '@renderer/features/tabs/lib/tab-hover-card-preview-items'
import {
  addBookmarkToFolder,
  listBookmarkFoldersForTab,
  openBookmarkEditorForTab,
  type HoverCardBookmarksHost,
} from '@renderer/features/tabs/lib/tab-hover-card-actions'
import type { TabSlotView } from '@renderer/features/tabs/lib/tab-slots'
import { isProjectFolderTabGroup } from '@shared/tabs/tab-group-observation'
import {
  getScreenPointFromMouse,
  getScreenRect,
} from '@renderer/features/tabs/lib/sidebar-screen-geometry'
import {
  buildGroupContextMenuShowRequest,
  buildTabContextMenuShowRequest,
} from '@renderer/features/tabs/lib/tab-context-menu-request'
import { logSidebarDragDebug } from '@renderer/features/tabs/lib/sidebar-drag-debug-log'
import { copyTabGroupLinks } from '@renderer/features/tabs/lib/copy-tab-group-links'
import type { TabGroup } from '@renderer/features/tabs/groups/tab-groups'
import { runWithBookmarkPopoverAnchor } from '@renderer/features/bookmarks/lib/bookmark-popover-anchor'

type SidebarTabHoverCard = {
  hide: () => void
  requestShow: (element: HTMLElement, options: TabHoverCardPayload & { placement: 'right' }) => void
  scheduleHide: () => void
}

type SidebarDragSessionRef = {
  current: unknown
}

type UseSidebarRowActionsOptions = {
  activeTabId: number | null
  addTab: () => void | Promise<unknown>
  addTabToRight: (tabId: number) => void | Promise<unknown>
  addTabToGroupRight: (groupId: string) => Promise<number | null>
  addTabToGroup: (tabId: number, groupId: string) => void
  beginTabTearOutPreview: (
    tabId: number,
    pointer: { x: number; y: number },
    tabRect: { x: number; y: number; width: number; height: number },
    options?: { alphaOverride?: number; initialPhase?: 'reordering' | 'lifting'; orientation?: 'horizontal' | 'vertical' },
  ) => Promise<{ previewSessionId: string } | null>
  cancelEditingTabTitle: (tabId: number) => void
  changeEditingTabTitle: (tabId: number, value: string) => void
  closeOtherTabs: (tabId: number) => void | Promise<unknown>
  closeTabsOutsideGroup: (groupId: string) => void | Promise<unknown>
  closeTabsToRight: (tabId: number) => void | Promise<unknown>
  closeTabsToRightOfGroup: (groupId: string) => void | Promise<unknown>
  commitEditingTabTitle: (tabId: number, value: string) => void
  consumeGroupHeaderClickSuppression: (groupId: string) => boolean
  commitTabTearOut: (previewSessionId: string, tabId: number) => Promise<void>
  createGroupWithTab: (tabId: number) => void
  createWorktreeFromProjectGroup: (group: TabGroup) => void
  deleteWorktreeFromProjectGroup: (group: TabGroup) => void
  deleteTabGroup: (groupId: string) => void
  dragSessionRef: SidebarDragSessionRef
  duplicateTab: (tabId: number) => void | Promise<unknown>
  getWebContentsById: (tabId: number) => unknown
  removeTab: (tabId: number) => void | Promise<boolean>
  renameTab: (tabId: number) => void
  renameTabGroup: (groupId: string, name: string) => void
  reorderTabBlock: (tabIds: readonly number[], newIndex: number) => void
  reload: (options?: { tabId?: number | null }) => void
  restoreLastRecentlyClosedEntry: () => void | Promise<unknown>
  separateTabFromSplit: (
    tabId: number,
    options?: { wholeSplit?: boolean },
  ) => void | Promise<void>
  moveSplitTab: (tabId: number, direction: 'left' | 'right') => void | Promise<void>
  setActiveTab: (tabId: number, options?: BrowserTabSelectionOptions) => void | Promise<void>
  setEditingTabGroupId: (groupId: string | null) => void
  setTabGroupPinned: (groupId: string, pinned: boolean) => void
  setTabMuted: (tabId: number, muted: boolean) => boolean | Promise<boolean>
  setTabPinned: (tabId: number, pinned: boolean) => void
  setHoveredGroupId: Dispatch<SetStateAction<string | null>>
  splitTabWithNewTab: (direction?: 'left' | 'right') => Promise<number | null>
  stopTabMediaCapture: (options?: { tabId?: number | null }) => boolean
  tabs: readonly BrowserTab[]
  tabGroups: readonly TabGroup[]
  tabById: ReadonlyMap<number, BrowserTab>
  tabHoverCard: SidebarTabHoverCard
  tabSlots: readonly TabSlotView[]
  toggleTabGroupCollapsed: (groupId: string) => void
  ungroupTab: (tabId: number) => void
  ungroupTabGroup: (groupId: string) => void
}

export function useSidebarRowActions({
  activeTabId,
  addTab,
  addTabToRight,
  addTabToGroup,
  addTabToGroupRight,
  beginTabTearOutPreview,
  cancelEditingTabTitle,
  changeEditingTabTitle,
  closeOtherTabs,
  closeTabsOutsideGroup,
  closeTabsToRight,
  closeTabsToRightOfGroup,
  commitEditingTabTitle,
  consumeGroupHeaderClickSuppression,
  commitTabTearOut,
  createGroupWithTab,
  createWorktreeFromProjectGroup,
  deleteWorktreeFromProjectGroup,
  deleteTabGroup,
  dragSessionRef,
  duplicateTab,
  getWebContentsById,
  removeTab,
  renameTab,
  renameTabGroup,
  reorderTabBlock,
  reload,
  restoreLastRecentlyClosedEntry,
  separateTabFromSplit,
  moveSplitTab,
  setActiveTab,
  setEditingTabGroupId,
  setTabGroupPinned,
  setTabMuted,
  setTabPinned,
  setHoveredGroupId,
  splitTabWithNewTab,
  stopTabMediaCapture,
  tabs,
  tabGroups,
  tabById,
  tabHoverCard,
  tabSlots,
  toggleTabGroupCollapsed,
  ungroupTab,
  ungroupTabGroup,
}: UseSidebarRowActionsOptions) {
  const getFinderTargetState = useTabFinderTargetStateGetter()
  const tabHoverCardActions = useTabHoverCardActions()
  const activeTabIdRef = useRef(activeTabId)
  activeTabIdRef.current = activeTabId
  const groupContextMenuStateRef = useRef({ tabGroups, tabById })
  useLayoutEffect(() => {
    groupContextMenuStateRef.current = { tabGroups, tabById }
  }, [tabGroups, tabById])

  const handleSelectTab = useCallback(
    (tabId: number, options?: BrowserTabSelectionOptions) => {
      // Pointer-down already performs the authoritative native activation so
      // drag can begin from the selected tab. The browser-generated click
      // that follows must not replay the same activation transaction.
      if (activeTabIdRef.current === tabId) return
      void setActiveTab(tabId, options)
    },
    [setActiveTab],
  )

  const handleCloseTab = useCallback(
    (tabId: number, event: ReactMouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      event.preventDefault()
      void removeTab(tabId)
    },
    [removeTab],
  )

  const handleNewTab = useCallback(() => {
    void addTab()
  }, [addTab])

  const handleAddTabToGroupRight = useCallback(async (groupId: string) => {
    const tabId = await addTabToGroupRight(groupId)
    if (tabId !== null) {
      await Promise.resolve(setActiveTab(tabId))
    }
    return tabId
  }, [addTabToGroupRight, setActiveTab])

  const handleGroupNameCommit = useCallback(
    (group: TabGroup, value: string) => {
      void renameTabGroup(group.id, value || group.name)
      setEditingTabGroupId(null)
    },
    [renameTabGroup, setEditingTabGroupId],
  )

  const handleDeleteGroup = useCallback(
    (group: TabGroup) => {
      // Managed (project) groups are durable projections of conversation
      // membership. Closing one closes its member tabs only — the project
      // record, conversation history, and `conversation.projectId` stay
      // intact, and the group prunes naturally when its tabs go away.
      if (group.managed) {
        for (const tabId of group.tabIds) {
          void removeTab(tabId)
        }
        return
      }
      deleteTabGroup(group.id)
    },
    [deleteTabGroup, removeTab],
  )

  const handleShowTabContextMenu = useCallback(
    async (event: ReactMouseEvent<HTMLElement>, tabId: number, group: TabGroup | null) => {
      event.preventDefault()
      event.stopPropagation()
      tabHoverCard.hide()
      const point = getScreenPointFromMouse(event)
      const sourceRect = getScreenRect(event.currentTarget.getBoundingClientRect())
      const actionAnchorRect = event.currentTarget.getBoundingClientRect()
      const tab = tabById.get(tabId) ?? null
      const bookmarkHost = getWebContentsById(tabId) as HoverCardBookmarksHost | null
      const bookmarkFolders = await listBookmarkFoldersForTab(bookmarkHost)
      const result = await window.browserShell.showTabContextMenu(
        buildTabContextMenuShowRequest({
          tabId,
          tab,
          tabs,
          tabSlots,
          groups: tabGroups,
          bookmarkFolders,
          group,
          finderTargetState: getFinderTargetState(),
          screenX: point.x,
          screenY: point.y,
        }),
      )
      logSidebarDragDebug('context-menu:tab-action', {
        action: result.action,
        groupId: group?.id ?? null,
        groupManaged: group?.managed ?? false,
        groupPinned: group?.pinned ?? false,
        handledInMain: result.handledInMain ?? false,
        tabId,
        tabOwnPinned: tabById.get(tabId)?.pinned === true,
      })
      const tabSlot = tabSlots.find((slot) => slot.leaves.some((leaf) => leaf.tabId === tabId)) ?? null
      const focusedLeaf = tabSlot?.leaves.find((leaf) => leaf.tabId === tabId) ?? null
      const focusTargetTab = async () => {
        await Promise.resolve(setActiveTab(tabId, focusedLeaf ? { focusedCellId: focusedLeaf.id } : undefined))
      }
      const moveTab = async (direction: 'left' | 'right') => {
        if (tabSlot && tabSlot.leaves.length > 1) {
          await focusTargetTab()
          await Promise.resolve(moveSplitTab(tabId, direction))
          return
        }
        const index = tabs.findIndex((candidate) => candidate.tabId === tabId)
        if (index < 0) return
        reorderTabBlock([tabId], direction === 'left' ? index - 1 : index + 1)
      }
      const addSplit = async (direction: 'left' | 'right') => {
        await focusTargetTab()
        await splitTabWithNewTab(direction)
      }
      const runHoverCardAction = (buttonId: 'split') => {
        if (!tab) return
        tabHoverCardActions.getActionPayload(tab).onActionButton?.({
          action: 'click',
          anchorRect: actionAnchorRect,
          anchorCoordinateSpace: 'view',
          buttonId,
          splitMenuPlacement: 'left',
          tabId,
        })
      }
      if (result.action === 'new-tab') {
        void addTab()
      } else if (result.action === 'new-tab-to-right') {
        void addTabToRight(tabId)
      } else if (result.action === 'move-tab-left') {
        void moveTab('left')
      } else if (result.action === 'move-tab-right') {
        void moveTab('right')
      } else if (result.action === 'add-left-split') {
        void addSplit('left')
      } else if (result.action === 'add-right-split') {
        void addSplit('right')
      } else if (result.action === 'separate-tab-from-split') {
        void separateTabFromSplit(tabId)
      } else if (result.action === 'unsplit-tabs') {
        void separateTabFromSplit(tabId, { wholeSplit: true })
      } else if (result.action === 'reload-tab') {
        reload({ tabId })
      } else if (result.action === 'duplicate-tab') {
        void duplicateTab(tabId)
            } else if (result.action === 'open-as-split') {
        runHoverCardAction('split')
      } else if (result.action === 'rename-tab') {
        renameTab(tabId)
      } else if (result.action === 'bookmark-tab') {
        void runWithBookmarkPopoverAnchor(
          actionAnchorRect,
          (anchor) => openBookmarkEditorForTab(bookmarkHost, tab, anchor),
        )
      } else if (result.action === 'bookmark-tab-in-folder' && result.targetBookmarkFolderId) {
        void addBookmarkToFolder(bookmarkHost, tab, result.targetBookmarkFolderId)
      } else if (result.action === 'copy-tab-url') {
        const url = tabById.get(tabId)?.url?.trim()
        if (url) void navigator.clipboard.writeText(url)
      } else if (result.action === 'pin-tab') {
        setTabPinned(tabId, true)
      } else if (result.action === 'unpin-tab') {
        if (group?.pinned && !group.managed) {
          logSidebarDragDebug('context-menu:unpin-pinned-group-tab', {
            groupId: group.id,
            groupTabIds: group.tabIds,
            tabId,
            tabOwnPinned: tabById.get(tabId)?.pinned === true,
          })
          ungroupTab(tabId)
          if (tabById.get(tabId)?.pinned === true) {
            setTabPinned(tabId, false)
          }
        } else {
          setTabPinned(tabId, false)
        }
      } else if (result.action === 'mute-tab') {
        if (!result.handledInMain) setTabMuted(tabId, true)
      } else if (result.action === 'unmute-tab') {
        if (!result.handledInMain) setTabMuted(tabId, false)
      } else if (result.action === 'stop-media-capture') {
        stopTabMediaCapture({ tabId })
      } else if (result.action === 'close-tab') {
        void removeTab(tabId)
      } else if (result.action === 'close-other-tabs') {
        void closeOtherTabs(tabId)
      } else if (result.action === 'close-tabs-to-right') {
        void closeTabsToRight(tabId)
      } else if (result.action === 'reopen-closed-tab') {
        void restoreLastRecentlyClosedEntry()
      } else if (result.action === 'new-group-with-tab') {
        createGroupWithTab(tabId)
      } else if (result.action === 'add-tab-to-group' && result.targetGroupId) {
        addTabToGroup(tabId, result.targetGroupId)
      } else if (result.action === 'move-tab-to-space' && result.targetSpaceId) {
        await rendererTabContentRuntimeService.moveToSpace({ tabId }, result.targetSpaceId, point, sourceRect)
      } else if (result.action === 'move-tab-to-new-window') {
        void beginTabTearOutPreview(tabId, point, sourceRect, {
          alphaOverride: 0,
          initialPhase: 'lifting',
          orientation: 'vertical',
        }).then((preview) => {
          if (preview) void commitTabTearOut(preview.previewSessionId, tabId)
        })
      } else if (result.action === 'new-tab-in-group' && group) {
        void handleAddTabToGroupRight(group.id)
      } else if (result.action === 'create-worktree' && group) {
        createWorktreeFromProjectGroup(group)
      } else if (result.action === 'delete-worktree' && group) {
        deleteWorktreeFromProjectGroup(group)
      } else if (result.action === 'rename-group' && group && (!group.managed || isProjectFolderTabGroup(group))) {
        setEditingTabGroupId(group.id)
      } else if (result.action === 'toggle-group-collapsed' && group) {
        toggleTabGroupCollapsed(group.id)
      } else if (result.action === 'pin-group' && group && !group.managed) {
        setTabGroupPinned(group.id, true)
      } else if (result.action === 'unpin-group' && group && !group.managed) {
        setTabGroupPinned(group.id, false)
      } else if (result.action === 'ungroup-tab' && !group?.managed) {
        ungroupTab(tabId)
      } else if (result.action === 'ungroup-group' && group && !group.managed) {
        ungroupTabGroup(group.id)
      } else if ((result.action === 'delete-group' || result.action === 'close-group') && group && !group.managed) {
        deleteTabGroup(group.id)
      }
    },
    [
      addTab,
      addTabToGroup,
      addTabToRight,
      beginTabTearOutPreview,
      closeOtherTabs,
      closeTabsToRight,
      commitTabTearOut,
      createGroupWithTab,
      createWorktreeFromProjectGroup,
      deleteWorktreeFromProjectGroup,
      deleteTabGroup,
      duplicateTab,
      getFinderTargetState,
      getWebContentsById,
      handleAddTabToGroupRight,
      reload,
      removeTab,
      renameTab,
      reorderTabBlock,
      restoreLastRecentlyClosedEntry,
      separateTabFromSplit,
      moveSplitTab,
      setActiveTab,
      setEditingTabGroupId,
      setTabGroupPinned,
      setTabMuted,
      setTabPinned,
      splitTabWithNewTab,
      stopTabMediaCapture,
      tabs,
      tabGroups,
      tabById,
      tabHoverCard,
      tabHoverCardActions,
      tabSlots,
      toggleTabGroupCollapsed,
      ungroupTab,
      ungroupTabGroup,
    ],
  )

  const handleShowGroupContextMenu = useCallback(
    async (event: ReactMouseEvent<HTMLElement>, group: TabGroup) => {
      event.preventDefault()
      event.stopPropagation()
      const point = getScreenPointFromMouse(event)
      const sourceRect = getScreenRect(event.currentTarget.getBoundingClientRect())
      const result = await window.browserShell.showTabContextMenu(
        buildGroupContextMenuShowRequest({
          group,
          finderTargetState: getFinderTargetState(),
          screenX: point.x,
          screenY: point.y,
        }),
      )
      if (result.action === 'new-tab-in-group') {
        void handleAddTabToGroupRight(group.id)
      } else if (result.action === 'move-group-to-space' && result.targetSpaceId) {
        await rendererTabContentRuntimeService.moveToSpace({ groupId: group.id }, result.targetSpaceId, point, sourceRect)
      } else if (result.action === 'copy-group-links') {
        await copyTabGroupLinks(group.id, groupContextMenuStateRef.current)
      } else if (result.action === 'create-worktree') {
        createWorktreeFromProjectGroup(group)
      } else if (result.action === 'delete-worktree') {
        deleteWorktreeFromProjectGroup(group)
      } else if (result.action === 'rename-group' && (!group.managed || isProjectFolderTabGroup(group))) {
        setEditingTabGroupId(group.id)
      } else if (result.action === 'toggle-group-collapsed') {
        toggleTabGroupCollapsed(group.id)
      } else if (result.action === 'pin-group' && !group.managed) {
        setTabGroupPinned(group.id, true)
      } else if (result.action === 'unpin-group' && !group.managed) {
        setTabGroupPinned(group.id, false)
      } else if (result.action === 'mute-group') {
        group.tabIds.forEach((id) => setTabMuted(id, true))
      } else if (result.action === 'unmute-group') {
        group.tabIds.forEach((id) => setTabMuted(id, false))
      } else if (result.action === 'stop-media-capture') {
        group.tabIds.forEach((id) => stopTabMediaCapture({ tabId: id }))
      } else if (result.action === 'close-other-tabs') {
        void closeTabsOutsideGroup(group.id)
      } else if (result.action === 'close-tabs-to-right') {
        void closeTabsToRightOfGroup(group.id)
      } else if (result.action === 'ungroup-group' && !group.managed) {
        ungroupTabGroup(group.id)
      } else if ((result.action === 'delete-group' || result.action === 'close-group') && !group.managed) {
        deleteTabGroup(group.id)
      }
    },
    [
      closeTabsOutsideGroup,
      closeTabsToRightOfGroup,
      deleteTabGroup,
      createWorktreeFromProjectGroup,
      deleteWorktreeFromProjectGroup,
      getFinderTargetState,
      handleAddTabToGroupRight,
      setEditingTabGroupId,
      setTabGroupPinned,
      setTabMuted,
      stopTabMediaCapture,
      toggleTabGroupCollapsed,
      ungroupTabGroup,
    ],
  )

  const handleGroupMouseEnter = useCallback((groupId: string) => {
    if (dragSessionRef.current) return
    setHoveredGroupId(groupId)
  }, [dragSessionRef, setHoveredGroupId])

  const handleGroupMouseLeave = useCallback((groupId: string) => {
    setHoveredGroupId((currentGroupId) => (currentGroupId === groupId ? null : currentGroupId))
  }, [setHoveredGroupId])

  const handleTabMouseEnter = useCallback(
    (
      element: HTMLElement,
      tab: BrowserTab,
      options: {
        anchorOffsetX?: number
        anchorOffsetY?: number | 'anchor-height'
        anchorOrigin?: 'bottom-right' | 'element'
        items?: TabHoverCardPayload['items']
      } = {},
    ) => {
      if (dragSessionRef.current) return
      const actionPayload = tabHoverCardActions.getActionPayload(tab)
      const isStackedPreview = (options.items?.length ?? 0) > 1
      const items = options.items ?? buildTabHoverCardPreviewItems([tab])
      tabHoverCard.requestShow(element, {
        anchorOffsetX: options.anchorOffsetX,
        anchorOffsetY: options.anchorOffsetY,
        anchorOrigin: options.anchorOrigin,
        tabId: tab.tabId,
        title: getBrowserTabChromeTitle(tab),
        url: tab.url || '',
        displayHost: isStackedPreview ? undefined : getTabHoverCardDisplayHost(tab),
        favicon: tab.favicons[0],
        items,
        ...actionPayload,
        showBookmarkAction: isStackedPreview
          ? false
          : actionPayload.showBookmarkAction,
        // Sidebar lays tabs out vertically. Open to the right so the card
        // floats over the contentview instead of the next tab row.
        placement: 'right',
      })
    },
    [dragSessionRef, tabHoverCard, tabHoverCardActions],
  )

  const handleTabMouseLeave = useCallback(
    () => {
      tabHoverCard.scheduleHide()
    },
    [tabHoverCard],
  )

  const handleToggleTabMuted = useCallback((tabId: number, muted: boolean) => {
    setTabMuted(tabId, !muted)
  }, [setTabMuted])

  const handleRenameTab = useCallback((tabId: number) => {
    tabHoverCard.hide()
    renameTab(tabId)
  }, [renameTab, tabHoverCard])

  const rowActions: TabsSidebarRowActions = useMemo(() => ({
    addTabToGroupRight: handleAddTabToGroupRight,
    cancelEditingTabTitle,
    cancelGroupEditing: () => setEditingTabGroupId(null),
    changeEditingTabTitle,
    closeTab: handleCloseTab,
    commitEditingTabTitle,
    consumeGroupHeaderClickSuppression,
    deleteGroup: handleDeleteGroup,
    groupMouseEnter: handleGroupMouseEnter,
    groupMouseLeave: handleGroupMouseLeave,
    groupNameCommit: handleGroupNameCommit,
    renameTab: handleRenameTab,
    selectTab: handleSelectTab,
    showGroupContextMenu: handleShowGroupContextMenu,
    showTabContextMenu: handleShowTabContextMenu,
    tabMouseEnter: handleTabMouseEnter,
    tabMouseLeave: handleTabMouseLeave,
    toggleGroupCollapsed: toggleTabGroupCollapsed,
    toggleTabMuted: handleToggleTabMuted,
  }), [
    handleAddTabToGroupRight,
    cancelEditingTabTitle,
    changeEditingTabTitle,
    handleCloseTab,
    commitEditingTabTitle,
    consumeGroupHeaderClickSuppression,
    handleDeleteGroup,
    handleGroupMouseEnter,
    handleGroupMouseLeave,
    handleGroupNameCommit,
    handleRenameTab,
    handleSelectTab,
    handleShowGroupContextMenu,
    handleShowTabContextMenu,
    handleTabMouseEnter,
    handleTabMouseLeave,
    handleToggleTabMuted,
    setEditingTabGroupId,
    toggleTabGroupCollapsed,
  ])

  return {
    handleNewTab,
    rowActions,
  }
}
