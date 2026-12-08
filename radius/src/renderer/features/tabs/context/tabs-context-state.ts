import { createContext, useContext } from 'react'
import type { BrowserShellBrowserViewContext } from '@shared/chat/contracts'
import type { TabsContextProps } from './tabs-context'

// Context identity and readers must not import the browser-runtime provider.
// Internal chat pages share these components without owning a window runtime.
export const TabsContext = createContext<TabsContextProps | undefined>(undefined)

export type TabsBarContextProps = Pick<
  TabsContextProps,
  | 'tabs'
  | 'tabGroups'
  | 'tabGroupSections'
  | 'projectsById'
  | 'editingTabGroupId'
  | 'tabSlots'
  | 'activeTabId'
  | 'activeCellId'
  | 'getWebContentsById'
  | 'addTab'
  | 'addTabToRight'
  | 'addTabToGroupRight'
  | 'attachProjectToBrowserTabAndGroup'
  | 'beginTabGroupTearOutPreview'
  | 'beginTabTearOutLift'
  | 'beginTabTearOutPreview'
  | 'cancelTabTearOutPreview'
  | 'commitTabTearOut'
  | 'reorderTab'
  | 'reorderTabBlock'
  | 'reorderTabEntryBlock'
  | 'reorderTabGroup'
  | 'moveTabToSidebarSlot'
  | 'returnTabTearOutToDockedReplica'
  | 'setActiveTab'
  | 'setTabPinned'
  | 'splitTabWithTab'
  | 'splitTabWithNewTab'
  | 'moveSplitTab'
  | 'separateTabFromSplit'
  | 'focusSplitCell'
  | 'removeTab'
  | 'closeTabs'
  | 'commitTabGroupTearOut'
  | 'closeOtherTabs'
  | 'closeTabsOutsideGroup'
  | 'closeTabsToRight'
  | 'closeTabsToRightOfGroup'
  | 'createGroupWithTab'
  | 'addTabToGroup'
  | 'duplicateTab'
  | 'createWorktreeFromProjectGroup'
  | 'createWorktreeFromProjectSection'
  | 'deleteWorktreeFromProjectGroup'
  | 'setTabTitleOverride'
  | 'renameTabGroup'
  | 'reload'
  | 'restoreLastRecentlyClosedEntry'
  | 'restoreRecentlyClosedEntry'
  | 'hasRecentlyClosedEntry'
  | 'toggleTabGroupCollapsed'
  | 'setTabGroupPinned'
  | 'setTabMuted'
  | 'ungroupTab'
  | 'ungroupTabGroup'
  | 'stopTabMediaCapture'
  | 'deleteTabGroup'
  | 'setEditingTabGroupId'
  | 'updateTabTearOutPreview'
  | 'popoverPreviewTabId'
  | 'setPopoverPreviewTabId'
  | 'tabSwitcherHighlightedTabId'
>

export const TabsBarContext = createContext<TabsBarContextProps | undefined>(undefined)
export type TabsBarContextStateProps = Pick<
  TabsBarContextProps,
  | 'tabs'
  | 'tabGroups'
  | 'tabGroupSections'
  | 'projectsById'
  | 'editingTabGroupId'
  | 'tabSlots'
  | 'activeTabId'
  | 'activeCellId'
  | 'popoverPreviewTabId'
  | 'tabSwitcherHighlightedTabId'
>
export type TabsBarContextActionProps = Omit<TabsBarContextProps, keyof TabsBarContextStateProps>

export type TabsFrameActionContextProps = Pick<
  TabsContextProps,
  | 'getWebContentsById'
  | 'getContentViewElement'
  | 'subscribeContentViewChange'
  | 'bindContentView'
  | 'setActiveTab'
  | 'setPopoverPreviewTabId'
  | 'focusSplitCell'
  | 'closeSplitCell'
  | 'splitTabWithTab'
  | 'splitTabWithNewTab'
  | 'splitTabWithUrl'
  | 'moveSplitTab'
  | 'separateTabFromSplit'
  | 'setSplitSizes'
  | 'openChatSplit'
  | 'openChatLink'
  | 'loadAddress'
  | 'reload'
  | 'goBack'
  | 'goForward'
  | 'toggleDevTools'
  | 'copyCurrentUrl'
  | 'clearSiteCookies'
  | 'clearSiteCache'
  | 'getAdsBlocked'
  | 'setAdsBlocked'
  | 'getAutoPipEnabled'
  | 'setAutoPipEnabled'
  | 'openAdvancedSettings'
>

export type TabsFrameContextProps = Pick<
  TabsContextProps,
  | 'browser'
  | 'tabs'
  | 'activeTabId'
  | 'activeCellId'
  | 'tabSlots'
> & Pick<
  TabsFrameActionContextProps,
  | 'getWebContentsById'
  | 'getContentViewElement'
  | 'subscribeContentViewChange'
  | 'bindContentView'
  | 'setActiveTab'
  | 'setPopoverPreviewTabId'
  | 'focusSplitCell'
  | 'closeSplitCell'
  | 'splitTabWithTab'
  | 'splitTabWithNewTab'
  | 'splitTabWithUrl'
  | 'moveSplitTab'
  | 'separateTabFromSplit'
  | 'setSplitSizes'
  | 'openChatSplit'
>

export const TabsFrameActionContext = createContext<TabsFrameActionContextProps | undefined>(undefined)
export const TabsFrameContext = createContext<TabsFrameContextProps | undefined>(undefined)
export const ActiveBrowserViewContext = createContext<BrowserShellBrowserViewContext | null | undefined>(undefined)

export function useTabs() {
  const ctx = useContext(TabsContext)
  if (!ctx) throw new Error('useTabs must be used within TabsContextProvider')
  return ctx
}

export function useTabsBar() {
  const ctx = useContext(TabsBarContext)
  if (!ctx) throw new Error('useTabsBar must be used within TabsContextProvider')
  return ctx
}

export function useTabsFrame() {
  const ctx = useContext(TabsFrameContext)
  if (!ctx) throw new Error('useTabsFrame must be used within TabsContextProvider')
  return ctx
}

export function useTabsFrameActions() {
  const ctx = useContext(TabsFrameActionContext)
  if (!ctx) throw new Error('useTabsFrameActions must be used within TabsContextProvider')
  return ctx
}

export function useActiveBrowserViewContext() {
  const ctx = useContext(ActiveBrowserViewContext)
  if (ctx === undefined) {
    throw new Error('useActiveBrowserViewContext must be used within TabsContextProvider')
  }
  return ctx
}
