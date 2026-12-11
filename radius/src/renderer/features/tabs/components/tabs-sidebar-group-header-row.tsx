import { ChevronDown, SquarePen, X } from 'lucide-react'
import { memo } from 'react'
import { projectFolderIconDataUri } from '@inspector/brand-icons/file-icons'

import Tooltip from '@renderer/components/native-tooltip'
import { TabGroupNameInlineEditor } from '@renderer/features/tabs/components/tab-group-name-inline-editor'
import { SidebarGroupFaviconPreview } from '@renderer/features/tabs/components/tabs-sidebar-primitives'
import {
  SIDEBAR_LAYOUT_METRICS,
  sidebarRenderRowKey,
} from '@renderer/features/tabs/lib/sidebar-layout-model'
import {
  resolveSidebarPendingGroupDropSuppressedGroupId,
  resolveSidebarPendingGroupDropVisualGroupId,
} from '@renderer/features/tabs/lib/sidebar-pending-group-drop'
import { sidebarRowDerivedStateEqual } from '@renderer/features/tabs/lib/sidebar-row-memo'
import { isTabGroupVisiblyActive } from '@renderer/features/tabs/lib/tab-slot-active-state'
import { WorkspaceIcon } from '@renderer/features/workspaces/components/workspace-icon'
import type {
  SidebarStyle,
  TabsSidebarGroupHeaderRowItem,
  TabsSidebarRowActions,
  TabsSidebarRowDragHandlers,
  TabsSidebarRowRefs,
  TabsSidebarRowState,
} from '@renderer/features/tabs/components/tabs-sidebar-row-types'

type TabsSidebarGroupHeaderRowProps = {
  actions: TabsSidebarRowActions
  dragHandlers: TabsSidebarRowDragHandlers
  item: TabsSidebarGroupHeaderRowItem
  refs: TabsSidebarRowRefs
  state: TabsSidebarRowState
}

const SIDEBAR_GROUP_BACKGROUND_BOTTOM_PADDING_PX = SIDEBAR_LAYOUT_METRICS.groupBackgroundBottomPadding

// Everything this row reads from the shared row state, scoped to its group.
// The memo comparator below compares two of these, so the header only
// re-renders when its group's slice of the state changed. Any new state
// read in the component body MUST be added here, or the row will render
// stale values.
type GroupHeaderRowDerivedState = {
  groupBackgroundIsSuppressed: boolean
  groupDragVisualOffsetY: number
  groupHasPendingDrop: boolean
  groupHasSwitcherHighlight: boolean
  groupIsActive: boolean
  groupIsAgentClaimed: boolean
  groupIsHovered: boolean
  isDraggingGroup: boolean
  isDraggingTabFromGroup: boolean
  isEditing: boolean
  isNormalGroupDragPreview: boolean
  isTabDragInProgress: boolean
  isTornOutGroup: boolean
}

function deriveGroupHeaderRowState(
  item: TabsSidebarGroupHeaderRowItem,
  state: TabsSidebarRowState,
): GroupHeaderRowDerivedState {
  const isDraggingGroup = state.draggingGroupVisual?.groupId === item.group.id
  return {
    groupBackgroundIsSuppressed:
      resolveSidebarPendingGroupDropSuppressedGroupId(state.pendingGroupDrop) === item.group.id,
    groupDragVisualOffsetY: isDraggingGroup ? state.draggingGroupVisual?.offsetY ?? 0 : 0,
    groupHasPendingDrop:
      resolveSidebarPendingGroupDropVisualGroupId(state.pendingGroupDrop) === item.group.id,
    groupHasSwitcherHighlight:
      state.tabSwitcherHighlightedTabId !== null &&
      item.group.tabIds.includes(state.tabSwitcherHighlightedTabId),
    groupIsActive: isTabGroupVisiblyActive(item.group.tabIds, state),
    groupIsAgentClaimed: state.agentClaimedGroupIds.has(item.group.id),
    groupIsHovered:
      state.hoveredGroupId === item.group.id ||
      item.group.tabIds.some((tabId) => state.popoverPreviewTabId === tabId),
    isDraggingGroup,
    isDraggingTabFromGroup:
      state.draggingTabId !== null && item.group.tabIds.includes(state.draggingTabId),
    isEditing: state.editingTabGroupId === item.group.id && !item.group.managed,
    isNormalGroupDragPreview: state.normalGroupDragPreviewGroupId === item.group.id,
    isTabDragInProgress: state.isTabDragInProgress,
    isTornOutGroup: state.tornOutGroupId === item.group.id,
  }
}

function TabsSidebarGroupHeaderRowComponent({
  dragHandlers,
  item,
  refs,
  state,
  actions,
}: TabsSidebarGroupHeaderRowProps) {
  const groupOverflowCount = item.tabs.length > 4 ? item.tabs.length - 3 : 0
  const groupPreviewTabs = item.tabs.slice(0, 4).map((entry) => entry.tab)
  const groupPreviewVariant = 'grid'
  const derived = deriveGroupHeaderRowState(item, state)
  const hasProjectMetadata = typeof item.group.projectId === 'string' && item.group.projectId.length > 0
  const isWorktreeProjectGroup = hasProjectMetadata && item.group.workspaceKind === 'worktree'
  const showsEmptyProjectFolderPlaceholder =
    hasProjectMetadata && !item.group.collapsed && item.group.tabIds.length === 0
  const visibleGroupTabRowCount = item.group.collapsed
    ? 0
    : showsEmptyProjectFolderPlaceholder
      ? 1
      : item.tabs.length
  const groupBackgroundHeight =
    SIDEBAR_LAYOUT_METRICS.groupedHeight +
    visibleGroupTabRowCount *
      (SIDEBAR_LAYOUT_METRICS.groupedHeight + SIDEBAR_LAYOUT_METRICS.groupedRowGap) +
    (visibleGroupTabRowCount > 0 ? SIDEBAR_GROUP_BACKGROUND_BOTTOM_PADDING_PX : 0)
  const headerDataActive =
    !derived.groupBackgroundIsSuppressed &&
    !derived.isTornOutGroup &&
    (derived.groupIsActive || derived.isDraggingGroup)
      ? 'true'
      : 'false'
  const headerDataHovered =
    !derived.groupBackgroundIsSuppressed &&
    (!derived.isTabDragInProgress || derived.isDraggingTabFromGroup) &&
    !derived.isDraggingGroup &&
    !derived.isTornOutGroup &&
    derived.groupIsHovered
      ? 'true'
      : 'false'

  return (
    <li
      key={item.group.id}
      ref={(element) => {
        refs.setSidebarRowElementRef(sidebarRenderRowKey(item), element)
        refs.setSidebarSlotElementRef(`group-title:${item.group.id}`, element)
      }}
      className="tabs-sidebar__group-row tabs-sidebar__group-row--header"
      data-active={headerDataActive}
      data-agent-claimed={derived.groupIsAgentClaimed ? 'true' : undefined}
      data-background-suppressed={derived.groupBackgroundIsSuppressed ? 'true' : undefined}
      data-collapsed={item.group.collapsed ? 'true' : 'false'}
      data-dragging={derived.isDraggingGroup ? 'true' : 'false'}
      data-drag-state={derived.isDraggingGroup ? 'dragging' : undefined}
      data-group-id={item.group.id}
      data-hovered={headerDataHovered}
      data-normal-group-preview={derived.isNormalGroupDragPreview ? 'true' : undefined}
      data-pending-drop={derived.groupHasPendingDrop ? 'true' : 'false'}
      data-row-kind="group-header"
      data-switcher-highlighted={derived.groupHasSwitcherHighlight ? 'true' : undefined}
      data-torn-out={derived.isTornOutGroup ? 'true' : 'false'}
      onMouseEnter={() => actions.groupMouseEnter(item.group.id)}
      onMouseLeave={() => actions.groupMouseLeave(item.group.id)}
      style={{
        '--tabs-sidebar-group-background-height': `${groupBackgroundHeight}px`,
        '--tabs-sidebar-group-drag-y': `${derived.groupDragVisualOffsetY}px`,
      } as SidebarStyle}
    >
      <span className="tabs-sidebar__group-background-span" aria-hidden="true" />
      <div
        className="tabs-sidebar__group-header"
        data-collapsed={item.group.collapsed ? 'true' : 'false'}
        data-project-group={hasProjectMetadata ? 'true' : 'false'}
        data-slot-kind="group-title"
        role="button"
        tabIndex={0}
        onContextMenu={(event) => actions.showGroupContextMenu(event, item.group)}
        onClick={(event) => {
          const target = event.target as HTMLElement
          if (target.closest('input, .tabs-sidebar__group-toggle, .tabs-sidebar__group-disclosure, .tabs-sidebar__group-menu')) return
          if (actions.consumeGroupHeaderClickSuppression(item.group.id)) {
            event.preventDefault()
            event.stopPropagation()
            return
          }
          actions.toggleGroupCollapsed(item.group.id)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          const target = event.target as HTMLElement
          if (target.closest('input, .tabs-sidebar__group-toggle, .tabs-sidebar__group-disclosure, .tabs-sidebar__group-menu')) return
          event.preventDefault()
          actions.toggleGroupCollapsed(item.group.id)
        }}
        onPointerDown={(event) => dragHandlers.groupHeaderPointerDown(event, item.group)}
      >
        <button
          type="button"
          className="tabs-sidebar__group-toggle"
          onClick={(event) => {
            event.stopPropagation()
            actions.toggleGroupCollapsed(item.group.id)
          }}
          aria-label={item.group.collapsed ? 'Expand tab group' : 'Collapse tab group'}
        >
          {hasProjectMetadata ? (
            <img src={projectFolderIconDataUri(!item.group.collapsed)} width={20} height={20}
              alt="" aria-hidden="true" draggable={false} />
          ) : item.group.collapsed ? (
            <SidebarGroupFaviconPreview
              overflowCount={groupOverflowCount}
              tabs={groupPreviewTabs}
              variant={groupPreviewVariant}
            />
          ) : (
            <ChevronDown size={17} strokeWidth={2.4} />
          )}
        </button>
        {derived.isEditing ? (
          <TabGroupNameInlineEditor
            ariaLabel="Rename tab group"
            className="tabs-sidebar__group-input"
            defaultValue={item.group.name}
            onCancel={actions.cancelGroupEditing}
            onCommit={(value) => actions.groupNameCommit(item.group, value)}
          />
        ) : (
          <span
            className="tabs-sidebar__group-name"
          >
            {item.group.name}
            {item.group.nameLoading ? <span role="status" aria-label="Naming tab group"> · Naming…</span> : null}
          </span>
        )}
        {isWorktreeProjectGroup ? (
          <span
            className="tabs-sidebar__group-worktree-indicator"
            aria-hidden="true"
            title="Radius-managed worktree"
          >
            <WorkspaceIcon
              size={13}
              strokeWidth={2}
              workspace={{ workspaceKind: item.group.workspaceKind }}
            />
          </span>
        ) : null}
        {hasProjectMetadata ? (
          <button
            type="button"
            className="tabs-sidebar__group-disclosure"
            onPointerDown={(event) => {
              event.stopPropagation()
            }}
            onClick={(event) => {
              event.stopPropagation()
              actions.toggleGroupCollapsed(item.group.id)
            }}
            aria-label={item.group.collapsed ? 'Expand tab group' : 'Collapse tab group'}
          >
            <ChevronDown
              className="tabs-sidebar__group-disclosure-icon"
              data-collapsed={item.group.collapsed ? 'true' : 'false'}
              size={15}
              strokeWidth={2.3}
            />
          </button>
        ) : null}
        {hasProjectMetadata ? (
          <span className="tabs-sidebar__group-menu-tooltip">
            <Tooltip title="New tab in group" shortcutId="tabs.new-in-active-group">
              <button
                type="button"
                className="tabs-sidebar__group-menu"
                onPointerDown={(event) => {
                  event.stopPropagation()
                }}
                onClick={(event) => {
                  event.stopPropagation()
                  void actions.addTabToGroupRight(item.group.id)
                }}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                }}
                aria-label="New tab in project group"
              >
                <SquarePen size={14} strokeWidth={2.1} />
              </button>
            </Tooltip>
          </span>
        ) : (
          <button
            type="button"
            className="tabs-sidebar__group-menu"
            onPointerDown={(event) => {
              event.stopPropagation()
            }}
            onClick={(event) => {
              event.stopPropagation()
              actions.deleteGroup(item.group)
            }}
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
            aria-label="Close tab group"
          >
            <X size={16} strokeWidth={2.4} />
          </button>
        )}
      </div>
    </li>
  )
}

function areGroupHeaderRowPropsEqual(
  previous: TabsSidebarGroupHeaderRowProps,
  next: TabsSidebarGroupHeaderRowProps,
): boolean {
  return (
    previous.actions === next.actions &&
    previous.dragHandlers === next.dragHandlers &&
    previous.refs === next.refs &&
    previous.item.renderKey === next.item.renderKey &&
    previous.item.group === next.item.group &&
    previous.item.representativeTab === next.item.representativeTab &&
    previous.item.tabs.length === next.item.tabs.length &&
    previous.item.tabs.every((entry, index) => entry === next.item.tabs[index]) &&
    sidebarRowDerivedStateEqual(
      deriveGroupHeaderRowState(previous.item, previous.state),
      deriveGroupHeaderRowState(next.item, next.state),
    )
  )
}

export const TabsSidebarGroupHeaderRow = memo(
  TabsSidebarGroupHeaderRowComponent,
  areGroupHeaderRowPropsEqual,
)
