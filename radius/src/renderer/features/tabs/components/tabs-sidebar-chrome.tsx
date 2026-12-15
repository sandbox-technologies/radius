import { ArrowDown, Plus } from 'lucide-react'
import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type PointerEventHandler,
} from 'react'

import { TabsSidebarVisibilityContext } from './tabs-sidebar-visibility'

import Tooltip from '@renderer/components/native-tooltip'
import { DownloadsTrigger } from '@renderer/features/downloads/components/DownloadsTrigger'
import ProfileSwitcherButton from '@renderer/features/profiles/components/profile-switcher-button'
import TabSearchButton from '@renderer/features/tabs/components/tab-search-button'
import { BrowserUpdateButton } from '@renderer/features/updates/components/BrowserUpdateButton'
import type { BrowserTab } from '@renderer/features/tabs/hooks/use-contentview-runtime'
import type { BrowserShellRecentlyClosedEntryType } from '@shared/tabs/recently-closed'
import {
  DEFAULT_SIDEBAR_WIDTH_PX,
  MAX_SIDEBAR_WIDTH_PX,
} from '@renderer/features/tabs/lib/sidebar-width'
import {
  getSidebarProfileSwitcherVariant,
  SIDEBAR_HEADER_MIN_TRAILING_WIDTH_PX,
  SIDEBAR_PROFILE_LABEL_MAX_CHARS,
  SIDEBAR_PROFILE_PILL_NAME_MAX_WIDTH_PX,
} from '@renderer/features/tabs/lib/sidebar-profile-switcher'

type TabsSidebarHeaderProps = {
  activeTabId: number | null
  onAddTab: (url?: string) => void | Promise<unknown>
  onPopoverPreviewTab: (tabId: number | null) => void
  onRestoreRecentlyClosedEntry: (
    target: { id: string; type?: BrowserShellRecentlyClosedEntryType },
  ) => void | Promise<unknown>
  onSelectTab: (tabId: number) => void | Promise<void>
  sidebarWidth: number
  tabs: BrowserTab[]
}

type TabsSidebarFooterProps = {
  footerRef?: Ref<HTMLDivElement>
  onNewTab: () => void
}

type TabsSidebarTabsHeaderProps = {
  clearDisabled: boolean
  clearingTabs: boolean
  headerRef?: Ref<HTMLLIElement>
  onClear: () => void
}

type TabsSidebarResizeHandleProps = {
  onResizePointerDown: PointerEventHandler<HTMLDivElement>
  onResetWidth: (width: number) => void
  sidebarMinimumWidth: number
  sidebarWidth: number
}

export function TabsSidebarHeader({
  activeTabId,
  onAddTab,
  onPopoverPreviewTab,
  onRestoreRecentlyClosedEntry,
  onSelectTab,
  sidebarWidth,
  tabs,
}: TabsSidebarHeaderProps) {
  const collapsed = useContext(TabsSidebarVisibilityContext)
  const trailingRef = useRef<HTMLDivElement | null>(null)
  const [trailingWidth, setTrailingWidth] = useState(SIDEBAR_HEADER_MIN_TRAILING_WIDTH_PX)

  useLayoutEffect(() => {
    const trailingElement = trailingRef.current
    if (!trailingElement) return

    const updateTrailingWidth = () => {
      const nextWidth = Math.ceil(trailingElement.getBoundingClientRect().width)
      setTrailingWidth(Math.max(SIDEBAR_HEADER_MIN_TRAILING_WIDTH_PX, nextWidth))
    }

    updateTrailingWidth()

    const ResizeObserverCtor = window.ResizeObserver
    if (!ResizeObserverCtor) {
      window.addEventListener('resize', updateTrailingWidth)
      return () => window.removeEventListener('resize', updateTrailingWidth)
    }

    const observer = new ResizeObserverCtor(updateTrailingWidth)
    observer.observe(trailingElement)
    return () => observer.disconnect()
  }, [])

  const profileVariant = getSidebarProfileSwitcherVariant({
    collapsed,
    sidebarWidth,
    trailingWidth,
  })
  const updateButtonVariant = sidebarWidth >= 300 ? 'pill' : 'icon'

  return (
    <div className="tabs-sidebar__header">
      <div className="tabs-sidebar__header-actions">
        <ProfileSwitcherButton
          labelMaxLength={SIDEBAR_PROFILE_LABEL_MAX_CHARS}
          nameMaxWidthPx={SIDEBAR_PROFILE_PILL_NAME_MAX_WIDTH_PX}
          variant={profileVariant}
        />
        <div ref={trailingRef} className="tabs-sidebar__header-trailing">
          <BrowserUpdateButton variant={updateButtonVariant} />
          <DownloadsTrigger />
          <TabSearchButton
            tabs={tabs}
            activeTabId={activeTabId}
            onAddTab={onAddTab}
            onRestoreRecentlyClosedEntry={onRestoreRecentlyClosedEntry}
            onSelectTab={onSelectTab}
            onPopoverPreviewTab={onPopoverPreviewTab}
            placement="left"
            shortcutEnabled={!collapsed}
          />
        </div>
      </div>
    </div>
  )
}

export function TabsSidebarFooter({ footerRef, onNewTab }: TabsSidebarFooterProps) {
  return (
    <div ref={footerRef} className="tabs-sidebar__footer">
      <Tooltip title="New chat tab" shortcutId="tabs.new" fullWidth>
        <button
          type="button"
          className="tabs-sidebar__footer-item"
          aria-label="New chat tab"
          onClick={onNewTab}
        >
          <span className="tabs-sidebar__favicon" data-has-image="false">
            <Plus size={15} strokeWidth={2.2} />
          </span>
          <span className="tabs-sidebar__title">New Chat Tab</span>
        </button>
      </Tooltip>
    </div>
  )
}

export function TabsSidebarTabsHeader({
  clearDisabled,
  clearingTabs,
  headerRef,
  onClear,
}: TabsSidebarTabsHeaderProps) {
  return (
    <li ref={headerRef} className="tabs-sidebar__tabs-header">
      <span className="tabs-sidebar__tabs-header-title">Tabs</span>
      <button
        type="button"
        className="tabs-sidebar__tabs-clear"
        aria-busy={clearingTabs ? true : undefined}
        aria-label="Clear tabs"
        disabled={clearDisabled}
        onClick={onClear}
      >
        <ArrowDown size={13} strokeWidth={1.8} aria-hidden="true" />
        <span>Clear</span>
      </button>
    </li>
  )
}

export function TabsSidebarResizeHandle({
  onResizePointerDown,
  onResetWidth,
  sidebarMinimumWidth,
  sidebarWidth,
}: TabsSidebarResizeHandleProps) {
  const collapsed = useContext(TabsSidebarVisibilityContext)
  return (
    <div
      role="separator"
      aria-label="Resize tabs sidebar"
      aria-orientation="vertical"
      aria-valuemin={sidebarMinimumWidth}
      aria-valuemax={MAX_SIDEBAR_WIDTH_PX}
      aria-valuenow={sidebarWidth}
      className="tabs-sidebar__resize-handle"
      onPointerDown={collapsed ? undefined : onResizePointerDown}
      onDoubleClick={() => onResetWidth(DEFAULT_SIDEBAR_WIDTH_PX)}
    />
  )
}
