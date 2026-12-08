import * as React from 'react'
import { executeMainWindowSplit, isMainOwnedWindow } from '@renderer/browser-runtime/window-session'

import { isBookmarkableUrl } from '@renderer/features/bookmarks/lib/url'
import type { BrowserTab } from '@renderer/features/tabs/hooks/use-contentview-runtime'
import type { TabHoverCardActionEvent } from '@renderer/features/tabs/runtime/tab-hover-card-controller'
import {
  applySplitWithTabMenuResponse,
  buildSplitWithTabMenuEntries,
  dispatchTabHoverCardAction,
  isTabBookmarked,
  shouldDirectSplitOpenNewTab,
  splitTabIdsForSourceTab,
  SPLIT_MENU_HOVER_DELAY_MS,
  type HoverCardBookmarksHost,
} from '@renderer/features/tabs/lib/tab-hover-card-actions'
import {
  ensureFaviconDataUri,
  getCachedFaviconDataUri,
} from '@renderer/shared/lib/favicon-cache'
import { useTabsBar } from '@renderer/features/tabs/context/tabs-context'

function generateSplitMenuPromptId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `split-with-tab:${crypto.randomUUID()}`
  }
  return `split-with-tab:${Math.random().toString(36).slice(2)}-${Date.now()}`
}

export function useTabHoverCardActions() {
  const {
    getWebContentsById,
    setActiveTab,
    setPopoverPreviewTabId,
    setTabPinned,
    splitTabWithNewTab,
    splitTabWithTab,
    tabs,
    tabSlots,
    activeTabId,
  } = useTabsBar()
  const tabsRef = React.useRef(tabs)
  tabsRef.current = tabs
  const tabSlotsRef = React.useRef(tabSlots)
  tabSlotsRef.current = tabSlots
  const activeTabIdRef = React.useRef(activeTabId)
  activeTabIdRef.current = activeTabId
  const latestActionsRef = React.useRef({
    getWebContentsById,
    setActiveTab,
    setPopoverPreviewTabId,
    setTabPinned,
    splitTabWithNewTab,
    splitTabWithTab,
  })
  latestActionsRef.current = {
    getWebContentsById,
    setActiveTab,
    setPopoverPreviewTabId,
    setTabPinned,
    splitTabWithNewTab,
    splitTabWithTab,
  }
  const splitMenuTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const splitMenuPromptIdRef = React.useRef<string | null>(null)

  const clearSplitMenuTimer = React.useCallback(() => {
    if (splitMenuTimerRef.current === null) return
    clearTimeout(splitMenuTimerRef.current)
    splitMenuTimerRef.current = null
  }, [])

  const hideOpenSplitMenu = React.useCallback(() => {
    const promptId = splitMenuPromptIdRef.current
    if (!promptId) return
    void window.browserShell.hideSplitWithTabMenu({ promptId })
    splitMenuPromptIdRef.current = null
    latestActionsRef.current.setPopoverPreviewTabId(null)
  }, [])

  const splitSourceWithNewTab = React.useCallback(
    async (sourceTabId: number) => {
      const { setActiveTab, splitTabWithNewTab } = latestActionsRef.current
      await setActiveTab(sourceTabId)
      await splitTabWithNewTab('right')
    },
    [],
  )

  const splitSourceWithActiveTab = React.useCallback(
    async (sourceTabId: number) => {
      if (shouldDirectSplitOpenNewTab(sourceTabId, tabSlotsRef.current, activeTabIdRef.current)) {
        await splitSourceWithNewTab(sourceTabId)
        return
      }
      await latestActionsRef.current.splitTabWithTab(sourceTabId, 'right')
    },
    [splitSourceWithNewTab],
  )

  const splitSourceWithExistingTab = React.useCallback(
    async (sourceTabId: number, selectedTabId: number) => {
      if (sourceTabId === selectedTabId) return
      const { setActiveTab, splitTabWithTab } = latestActionsRef.current
      await setActiveTab(sourceTabId)
      await splitTabWithTab(selectedTabId, 'right')
    },
    [],
  )

  const showSplitMenu = React.useCallback(
    async (event: TabHoverCardActionEvent) => {
      if (isMainOwnedWindow()) {
        await executeMainWindowSplit('show', { tabId: event.tabId, anchorRect: event.anchorRect,
          coordinateSpace: event.anchorCoordinateSpace, placement: event.splitMenuPlacement })
        return
      }
      if (splitMenuPromptIdRef.current) return
      const liveTabs = tabsRef.current
      const sourceTab = liveTabs.find((tab) => tab.tabId === event.tabId)
      if (!sourceTab) return

      const excludedTabIds = splitTabIdsForSourceTab(sourceTab.tabId, tabSlotsRef.current)
      const otherTabs = liveTabs.filter((tab) => !excludedTabIds.has(tab.tabId))
      await Promise.all(otherTabs.map((tab) => ensureFaviconDataUri(tab.favicons[0])))

      const promptId = generateSplitMenuPromptId()
      splitMenuPromptIdRef.current = promptId
      const unsubscribePreview = window.browserShell.onTabSearchHoverPreview((payload) => {
        if (payload.promptId !== promptId) return
        latestActionsRef.current.setPopoverPreviewTabId(payload.tabId)
      })

      try {
        const response = await window.browserShell.showSplitWithTabMenu({
          promptId,
          anchorRect: event.anchorRect,
          coordinateSpace: event.anchorCoordinateSpace,
          placement: event.splitMenuPlacement,
          tabs: buildSplitWithTabMenuEntries(
            sourceTab.tabId,
            liveTabs,
            getCachedFaviconDataUri,
            excludedTabIds,
          ),
        })
        await applySplitWithTabMenuResponse(response, sourceTab.tabId, {
          splitSourceWithExistingTab,
          splitSourceWithNewTab,
        })
      } catch (error) {
        console.error('[browser-shell] split-with-tab menu from hover card failed', error)
      } finally {
        unsubscribePreview()
        if (splitMenuPromptIdRef.current === promptId) {
          splitMenuPromptIdRef.current = null
        }
        latestActionsRef.current.setPopoverPreviewTabId(null)
      }
    },
    [
      splitSourceWithExistingTab,
      splitSourceWithNewTab,
    ],
  )

  const scheduleSplitMenu = React.useCallback(
    (event: TabHoverCardActionEvent) => {
      clearSplitMenuTimer()
      splitMenuTimerRef.current = setTimeout(() => {
        splitMenuTimerRef.current = null
        void showSplitMenu(event)
      }, SPLIT_MENU_HOVER_DELAY_MS)
    },
    [clearSplitMenuTimer, showSplitMenu],
  )

  React.useEffect(() => {
    return () => {
      clearSplitMenuTimer()
      hideOpenSplitMenu()
    }
  }, [clearSplitMenuTimer, hideOpenSplitMenu])

  const handleActionButton = React.useCallback(
    (event: TabHoverCardActionEvent) => {
      void dispatchTabHoverCardAction(event, {
        clearSplitMenuTimer,
        getTabs: () => tabsRef.current,
        getTabSlots: () => tabSlotsRef.current,
        getWebContentsById: (tabId) =>
          latestActionsRef.current.getWebContentsById(tabId) as HoverCardBookmarksHost | null,
        hideOpenSplitMenu,
        scheduleSplitMenu,
        setActiveTab: latestActionsRef.current.setActiveTab,
        setTabPinned: latestActionsRef.current.setTabPinned,
        splitSourceWithActiveTab,
        splitSourceWithNewTab,
      })
    },
    [
      clearSplitMenuTimer,
      hideOpenSplitMenu,
      scheduleSplitMenu,
      splitSourceWithActiveTab,
      splitSourceWithNewTab,
    ],
  )

  const getActionPayload = React.useCallback(
    (tab: BrowserTab) => {
      const showBookmarkAction = isBookmarkableUrl(tab.url)
      return {
        onActionButton: handleActionButton,
        pinned: tab.pinned === true,
        showBookmarkAction,
        resolveBookmarkFilled: showBookmarkAction
          ? () => (
              isTabBookmarked(
                latestActionsRef.current.getWebContentsById(tab.tabId) as HoverCardBookmarksHost | null,
                tab,
              )
            )
          : () => false,
      }
    },
    [handleActionButton],
  )

  return React.useMemo(() => ({ getActionPayload }), [getActionPayload])
}
