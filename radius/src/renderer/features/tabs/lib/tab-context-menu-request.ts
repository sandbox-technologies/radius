import type { TabContextMenuShowRequest } from '@shared/tabs/tab-context-menu'
import { isBookmarkableUrl } from '@renderer/features/bookmarks/lib/url'

import {
  resolveFinderTargetForGroup,
  resolveFinderTargetForTab,
  type TabFinderTargetState,
} from './tab-finder-target'
import { logSidebarDragDebug } from './sidebar-drag-debug-log'
import { isProjectFolderTabGroup } from '@shared/tabs/tab-group-observation'
import type { TabGroup } from '../groups/tab-groups'
import type { TabSlotView } from './tab-slots'

type FinderTargetTabLike = {
  tabId: number
  url: string
  pinned?: boolean
  muted?: boolean
  mediaCapture?: {
    capturingAudio?: boolean
    capturingVideo?: boolean
    capturingTab?: boolean
    capturingWindow?: boolean
    capturingDisplay?: boolean
    beingCaptured?: boolean
    beingMirrored?: boolean
  }
}

type ScreenPoint = {
  screenX: number
  screenY: number
}

function hasMediaCapture(tab: FinderTargetTabLike | null): boolean {
  const media = tab?.mediaCapture
  return Boolean(
    media?.capturingAudio ||
      media?.capturingVideo ||
      media?.capturingTab ||
      media?.capturingWindow ||
      media?.capturingDisplay ||
      media?.beingCaptured ||
      media?.beingMirrored,
  )
}

function canCreateWorktreeFromGroup(group: TabGroup | null): boolean {
  return group?.kind === 'project-chat' && typeof group.projectId === 'string' && group.projectId.length > 0
}

/**
 * Whether the group projects a Radius-managed worktree workspace, in which case the
 * menu offers an explicit "Delete Worktree" action (with renderer-side confirm).
 */
function canDeleteWorktreeFromGroup(group: TabGroup | null): boolean {
  return canCreateWorktreeFromGroup(group) && group?.workspaceKind === 'worktree'
}

function tabSplitLeafIds(tabSlots: readonly TabSlotView[], tabId: number): number[] {
  return tabSlots.find((slot) => slot.leaves.some((leaf) => leaf.tabId === tabId))
    ?.leaves.map((leaf) => leaf.tabId) ?? []
}

/**
 * Build the show-request payload for a single-tab context menu invocation.
 *
 * Centralises the `can*` flag derivation so the renderer call sites (the
 * horizontal tabs bar and the sidebar row actions) share one source of truth
 * for which menu items the main process is allowed to render.
 */
export function buildTabContextMenuShowRequest({
  tabId,
  tab,
  tabs = [],
  tabSlots = [],
  groups = [],
  bookmarkFolders = [],
  group,
  finderTargetState,
  screenX,
  screenY,
}: {
  tabId: number
  tab: FinderTargetTabLike | null
  tabs?: readonly FinderTargetTabLike[]
  tabSlots?: readonly TabSlotView[]
  groups?: readonly TabGroup[]
  bookmarkFolders?: readonly { id: string; name?: string }[]
  group: TabGroup | null
  finderTargetState: TabFinderTargetState
} & ScreenPoint): TabContextMenuShowRequest {
  const finderTargetPath = resolveFinderTargetForTab(tab, finderTargetState)
  const groupIsEditable = Boolean(group && !group.managed)
  const tabIsPinnedByGroup = group?.pinned === true
  const tabPinned = tab?.pinned === true || tabIsPinnedByGroup
  const splitLeafIds = tabSplitLeafIds(tabSlots, tabId)
  const splitLeafIndex = splitLeafIds.indexOf(tabId)
  const tabOrder = tabs.map((candidate) => candidate.tabId)
  const tabIndex = tabOrder.indexOf(tabId)
  const tabIsInSplit = splitLeafIds.length > 1 && splitLeafIndex >= 0
  const request: TabContextMenuShowRequest = {
    tabId,
    tabPinned,
    tabMuted: tab?.muted === true,
    tabMediaCapture: hasMediaCapture(tab),
    tabBookmarkable: isBookmarkableUrl(tab?.url ?? ''),
    canRenameTab: Boolean(tab),
    canPinTab: !tabIsPinnedByGroup || groupIsEditable,
    canMoveTabLeft: tabIsInSplit ? splitLeafIndex > 0 : tabIndex > 0,
    canMoveTabRight: tabIsInSplit
      ? splitLeafIndex >= 0 && splitLeafIndex < splitLeafIds.length - 1
      : tabIndex >= 0 && tabIndex < tabOrder.length - 1,
    canSeparateTabFromSplit: tabIsInSplit,
    groupId: group?.id,
    groupCollapsed: group?.collapsed,
    groupPinned: group?.pinned,
    groupTabIds: group?.tabIds,
    groupMuted: false,
    groupMediaCapture: group ? hasMediaCapture(tab) : false,
    canDeleteGroup: groupIsEditable,
    canOpenInFinder: Boolean(finderTargetPath),
    canPinGroup: groupIsEditable,
    canRenameGroup: groupIsEditable || Boolean(group && isProjectFolderTabGroup(group)),
    canCreateWorktree: canCreateWorktreeFromGroup(group),
    canDeleteWorktree: canDeleteWorktreeFromGroup(group),
    canUngroupTab: groupIsEditable,
    groups: groups.map((candidate) => ({
      id: candidate.id,
      name: candidate.name,
      ...(candidate.color ? { color: candidate.color } : {}),
    })),
    bookmarkFolders,
    finderTargetPath,
    screenX,
    screenY,
  }
  logSidebarDragDebug('context-menu:build-tab-request', {
    canPinTab: request.canPinTab ?? null,
    groupId: group?.id ?? null,
    groupManaged: group?.managed ?? false,
    groupPinned: group?.pinned ?? false,
    tabId,
    tabOwnPinned: tab?.pinned === true,
    tabPinned: request.tabPinned ?? false,
  })
  return request
}

/**
 * Build the show-request payload for a group-header context menu invocation.
 *
 * Group menus never offer "Ungroup Tab", and `groupIsEditable` is determined
 * by the group's `managed` flag alone (no parent tab to inspect).
 */
export function buildGroupContextMenuShowRequest({
  group,
  finderTargetState,
  screenX,
  screenY,
}: {
  group: TabGroup
  finderTargetState: TabFinderTargetState
} & ScreenPoint): TabContextMenuShowRequest {
  const finderTargetPath = resolveFinderTargetForGroup(group, finderTargetState)
  const groupIsEditable = !group.managed
  return {
    groupId: group.id,
    groupCollapsed: group.collapsed,
    groupPinned: group.pinned,
    groupTabIds: group.tabIds,
    groupMuted: false,
    groupMediaCapture: false,
    canDeleteGroup: groupIsEditable,
    canOpenInFinder: Boolean(finderTargetPath),
    canPinGroup: groupIsEditable,
    canRenameGroup: groupIsEditable || isProjectFolderTabGroup(group),
    canCreateWorktree: canCreateWorktreeFromGroup(group),
    canDeleteWorktree: canDeleteWorktreeFromGroup(group),
    canUngroupTab: false,
    finderTargetPath,
    screenX,
    screenY,
  }
}
