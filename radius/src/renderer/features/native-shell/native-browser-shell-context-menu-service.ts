import { runWithBookmarkPopoverAnchor } from '@renderer/features/bookmarks/lib/bookmark-popover-anchor'
import { getBrowserTabChromeTitle } from '@renderer/features/tabs/lib/browser-tab-title'
import { normalizeProjectRootPath } from '@renderer/features/chat/lib/chat-project-domain'
import { confirmProjectClose } from '@renderer/features/tabs/state/recent-projects-store'
import { buildSidebarGroupSectionMap } from '@renderer/features/tabs/lib/sidebar-sections'
import { isProjectFolderTabGroup } from '@shared/tabs/tab-group-observation'
import {
  buildRadiusCoreProjectSettingsPageUrl,
  parseProjectSettingsPageUrl,
} from '@shared/internal-pages/urls'
import {
  addBookmarkToFolder,
  listBookmarkFoldersForTab,
  openBookmarkEditorForTab,
  type HoverCardBookmarksHost,
} from '@renderer/features/tabs/lib/tab-hover-card-actions'
import {
  buildGroupContextMenuShowRequest,
  buildTabContextMenuShowRequest,
} from '@renderer/features/tabs/lib/tab-context-menu-request'
import type { RendererTabTearOutService } from '@renderer/features/tabs/runtime/renderer-tab-tear-out-service'
import type { TabFinderTargetState } from '@renderer/features/tabs/lib/tab-finder-target'
import type { RendererProjectCommandPort } from '@renderer/features/tabs/runtime/renderer-project-command-service'
import type { NativeBrowserShellIntent, NativeBrowserShellState } from '@shared/native-shell/contracts'
import type {
  TabContextMenuShowRequest,
  TabContextMenuShowResponse,
} from '@shared/tabs/tab-context-menu'
import type { NativeBrowserShellTabsSourceSnapshot } from './native-browser-shell-tabs-source'
import type { NativeBrowserShellHoverCardService } from './native-browser-shell-hover-card-service'
import type { NativeBrowserShellProjectService } from './native-browser-shell-project-service'

type OpenTabContextMenuIntent = Extract<
  NativeBrowserShellIntent,
  { action: 'open-tab-context-menu' }
>
type OpenGroupContextMenuIntent = Extract<
  NativeBrowserShellIntent,
  { action: 'open-group-context-menu' }
>

type ContextMenuTabActionKey =
  | 'addTab'
  | 'addTabToGroup'
  | 'addTabToGroupRight'
  | 'addTabToRight'
  | 'beginTabTearOutPreview'
  | 'closeOtherTabs'
  | 'closeTabsOutsideGroup'
  | 'closeTabsToRight'
  | 'closeTabsToRightOfGroup'
  | 'commitTabTearOut'
  | 'createGroupWithTab'
  | 'deleteTabGroup'
  | 'duplicateTab'
  | 'getWebContentsById'
  | 'moveSplitTab'
  | 'reload'
  | 'removeTab'
  | 'reorderTabEntryBlock'
  | 'restoreLastRecentlyClosedEntry'
  | 'separateTabFromSplit'
  | 'setActiveTab'
  | 'setTabGroupPinned'
  | 'setTabMuted'
  | 'setTabPinned'
  | 'setTabTitleOverride'
  | 'splitTabWithNewTab'
  | 'stopTabMediaCapture'
  | 'toggleTabGroupCollapsed'
  | 'ungroupTab'
  | 'ungroupTabGroup'

export type NativeBrowserShellContextMenuActions = Pick<
  NativeBrowserShellTabsSourceSnapshot,
  ContextMenuTabActionKey | 'tabGroups' | 'tabSlots' | 'tabs'
> & Pick<RendererProjectCommandPort, 'renameTabGroup'> & {
  getFinderTargetState: () => TabFinderTargetState
}

export interface NativeBrowserShellContextMenuHost {
  moveToSpace: RendererTabTearOutService['moveToSpace']
  addBookmarkToFolder: typeof addBookmarkToFolder
  getWindowScreenOrigin: () => { x: number; y: number }
  listBookmarkFolders: typeof listBookmarkFoldersForTab
  openBookmarkEditor: typeof openBookmarkEditorForTab
  promptForName: (title: string, currentValue: string) => string | null
  runWithBookmarkAnchor: typeof runWithBookmarkPopoverAnchor
  show: (request: TabContextMenuShowRequest) => Promise<TabContextMenuShowResponse>
  writeClipboard: (value: string) => Promise<void>
}

export function createWindowNativeBrowserShellContextMenuHost(
  moveToSpace: RendererTabTearOutService['moveToSpace'],
): NativeBrowserShellContextMenuHost {
  return {
    moveToSpace,
    addBookmarkToFolder,
    getWindowScreenOrigin: () => ({ x: window.screenX, y: window.screenY }),
    listBookmarkFolders: listBookmarkFoldersForTab,
    openBookmarkEditor: openBookmarkEditorForTab,
    promptForName: (title, currentValue) => {
      const value = window.prompt(title, currentValue)?.trim()
      return value ? value : null
    },
    runWithBookmarkAnchor: runWithBookmarkPopoverAnchor,
    show: (request) => window.browserShell.showTabContextMenu(request),
    writeClipboard: async (value) => {
      if (!await window.browserShell.writeClipboardText(value)) {
        throw new Error('Could not copy the tab link to the clipboard.')
      }
    },
  }
}

export class NativeBrowserShellContextMenuService {
  constructor(
    private readonly getActions: () => NativeBrowserShellContextMenuActions,
    private readonly host: NativeBrowserShellContextMenuHost,
    private readonly hoverCard: Pick<NativeBrowserShellHoverCardService, 'hide' | 'runAction'>,
    private readonly projects: Pick<
      NativeBrowserShellProjectService,
      'createWorktreeFromGroup' | 'deleteWorktreeFromGroup'
    >,
  ) {}

  async openTab(intent: OpenTabContextMenuIntent): Promise<void> {
    const initialActions = this.getActions()
    const initialTab = initialActions.tabs.find(
      (candidate) => candidate.tabId === intent.tabId,
    ) ?? null
    if (!initialTab) return
    const initialGroup = intent.groupId
      ? initialActions.tabGroups.find((candidate) => candidate.id === intent.groupId) ?? null
      : null
    this.hoverCard.hide()
    const initialBookmarkHost = initialActions.getWebContentsById(
      intent.tabId,
    ) as HoverCardBookmarksHost | null
    const bookmarkFolders = await this.host.listBookmarkFolders(initialBookmarkHost)
    const result = await this.host.show({
      ...buildTabContextMenuShowRequest({
        tabId: intent.tabId,
        tab: initialTab,
        tabs: initialActions.tabs,
        tabSlots: initialActions.tabSlots,
        groups: initialActions.tabGroups,
        bookmarkFolders,
        group: initialGroup,
        finderTargetState: initialActions.getFinderTargetState(),
        screenX: 0,
        screenY: 0,
      }),
      presentationTarget: 'native-shell-tab',
      nativeAnchorPoint: intent.point,
    })
    if (result.handledInNative) return
    const actions = this.getActions()
    const tab = actions.tabs.find((candidate) => candidate.tabId === intent.tabId) ?? null
    if (!tab) return
    const group = intent.groupId
      ? actions.tabGroups.find((candidate) => candidate.id === intent.groupId) ?? null
      : null
    const bookmarkHost = actions.getWebContentsById(intent.tabId) as HoverCardBookmarksHost | null
    const tabSlot = actions.tabSlots.find((slot) =>
      slot.leaves.some((leaf) => leaf.tabId === intent.tabId),
    ) ?? null
    const focusedLeaf = tabSlot?.leaves.find((leaf) => leaf.tabId === intent.tabId) ?? null
    const focusTargetTab = async () => {
      await actions.setActiveTab(
        intent.tabId,
        focusedLeaf ? { focusedCellId: focusedLeaf.id } : undefined,
      )
    }
    const moveTab = async (direction: 'left' | 'right') => {
      if (tabSlot && tabSlot.leaves.length > 1) {
        await focusTargetTab()
        await actions.moveSplitTab(intent.tabId, direction)
        return
      }
      const index = actions.tabs.findIndex((candidate) => candidate.tabId === intent.tabId)
      if (index >= 0) {
        actions.reorderTabEntryBlock(
          intent.tabId,
          Math.max(0, index + (direction === 'left' ? -1 : 1)),
        )
      }
    }
    const addSplit = async (direction: 'left' | 'right') => {
      await focusTargetTab()
      await actions.splitTabWithNewTab(direction)
    }

    if (result.action === 'new-tab') {
      void actions.addTab()
    } else if (result.action === 'new-tab-to-right') {
      void actions.addTabToRight(intent.tabId)
    } else if (result.action === 'move-tab-left') {
      void moveTab('left')
    } else if (result.action === 'move-tab-right') {
      void moveTab('right')
    } else if (result.action === 'add-left-split') {
      void addSplit('left')
    } else if (result.action === 'add-right-split') {
      void addSplit('right')
    } else if (result.action === 'separate-tab-from-split') {
      void actions.separateTabFromSplit(intent.tabId)
    } else if (result.action === 'unsplit-tabs') {
      void actions.separateTabFromSplit(intent.tabId, { wholeSplit: true })
    } else if (result.action === 'reload-tab') {
      actions.reload({ tabId: intent.tabId })
    } else if (result.action === 'duplicate-tab') {
      void actions.duplicateTab(intent.tabId)
        } else if (result.action === 'open-as-split') {
      this.hoverCard.runAction(intent.tabId, 'split', intent.anchorRect)
    } else if (result.action === 'rename-tab' && !result.handledInNative) {
      const value = this.host.promptForName('Rename Tab', getBrowserTabChromeTitle(tab))
      if (value) actions.setTabTitleOverride(intent.tabId, value)
    } else if (result.action === 'bookmark-tab') {
      void this.host.runWithBookmarkAnchor(
        intent.anchorRect,
        (anchor) => this.host.openBookmarkEditor(bookmarkHost, tab, anchor),
      )
    } else if (result.action === 'bookmark-tab-in-folder' && result.targetBookmarkFolderId) {
      void this.host.addBookmarkToFolder(bookmarkHost, tab, result.targetBookmarkFolderId)
    } else if (result.action === 'copy-tab-url') {
      const url = tab.url?.trim()
      if (url) void this.host.writeClipboard(url)
    } else if (result.action === 'pin-tab') {
      actions.setTabPinned(intent.tabId, true)
    } else if (result.action === 'unpin-tab') {
      if (group?.pinned && !group.managed) {
        actions.ungroupTab(intent.tabId)
        if (tab.pinned) actions.setTabPinned(intent.tabId, false)
      } else {
        actions.setTabPinned(intent.tabId, false)
      }
    } else if (result.action === 'mute-tab') {
      if (!result.handledInMain) actions.setTabMuted(intent.tabId, true)
    } else if (result.action === 'unmute-tab') {
      if (!result.handledInMain) actions.setTabMuted(intent.tabId, false)
    } else if (result.action === 'stop-media-capture') {
      actions.stopTabMediaCapture({ tabId: intent.tabId })
    } else if (result.action === 'close-tab') {
      void actions.removeTab(intent.tabId)
    } else if (result.action === 'close-other-tabs') {
      void actions.closeOtherTabs(intent.tabId)
    } else if (result.action === 'close-tabs-to-right') {
      void actions.closeTabsToRight(intent.tabId)
    } else if (result.action === 'reopen-closed-tab') {
      void actions.restoreLastRecentlyClosedEntry()
    } else if (result.action === 'new-group-with-tab') {
      actions.createGroupWithTab(intent.tabId)
    } else if (result.action === 'add-tab-to-group' && result.targetGroupId) {
      if (await actions.addTabToGroup(intent.tabId, result.targetGroupId) === false) {
        throw Error('Group membership was rejected')
      }
    } else if (result.action === 'move-tab-to-space' && result.targetSpaceId) {
      await this.moveToSpace({ tabId: intent.tabId }, result.targetSpaceId, intent)
    } else if (result.action === 'move-tab-to-new-window') {
      const origin = this.host.getWindowScreenOrigin()
      const point = {
        x: Math.round(origin.x + intent.point.x),
        y: Math.round(origin.y + intent.point.y),
      }
      const sourceRect = {
        x: Math.round(origin.x + intent.anchorRect.x),
        y: Math.round(origin.y + intent.anchorRect.y),
        width: Math.round(intent.anchorRect.width),
        height: Math.round(intent.anchorRect.height),
      }
      void actions.beginTabTearOutPreview(intent.tabId, point, sourceRect, {
        alphaOverride: 0,
        initialPhase: 'lifting',
        orientation: 'vertical',
      }).then((preview) => {
        if (preview) void actions.commitTabTearOut(preview.previewSessionId, intent.tabId)
      })
    }
  }

  private async moveToSpace(
    target: { tabId: number } | { groupId: string },
    spaceId: string,
    intent: OpenTabContextMenuIntent | OpenGroupContextMenuIntent,
  ): Promise<void> {
    const origin = this.host.getWindowScreenOrigin()
    await this.host.moveToSpace(target, spaceId, {
      x: origin.x + intent.point.x,
      y: origin.y + intent.point.y,
    }, {
      ...intent.anchorRect,
      x: origin.x + intent.anchorRect.x,
      y: origin.y + intent.anchorRect.y,
    })
  }

  async openGroup(intent: OpenGroupContextMenuIntent): Promise<void> {
    const initialActions = this.getActions()
    const initialGroup = initialActions.tabGroups.find(
      (candidate) => candidate.id === intent.groupId,
    )
    if (!initialGroup) return
    this.hoverCard.hide()
    const result = await this.host.show({
      ...buildGroupContextMenuShowRequest({
        group: initialGroup,
        finderTargetState: initialActions.getFinderTargetState(),
        screenX: 0,
        screenY: 0,
      }),
      presentationTarget: 'native-shell-group',
      nativeAnchorPoint: intent.point,
    })
    if (result.handledInNative) return
    const actions = this.getActions()
    const group = actions.tabGroups.find((candidate) => candidate.id === intent.groupId)
    if (!group) return

    if (result.action === 'new-tab-in-group') {
      void actions.addTabToGroupRight(group.id).then((tabId) => {
        if (tabId !== null) void actions.setActiveTab(tabId)
      })
    } else if (result.action === 'move-group-to-space' && result.targetSpaceId) {
      await this.moveToSpace({ groupId: group.id }, result.targetSpaceId, intent)
    } else if (result.action === 'copy-group-links') {
      const memberIds = new Set(group.tabIds)
      const links = actions.tabs.filter((tab) => memberIds.has(tab.tabId))
        .map((tab) => tab.url?.trim()).filter(Boolean)
      if (links.length) await this.host.writeClipboard(links.join('\n'))
    } else if (result.action === 'create-worktree') {
      await this.projects.createWorktreeFromGroup(group.id)
    } else if (result.action === 'delete-worktree') {
      await this.projects.deleteWorktreeFromGroup(group.id)
    } else if (
      result.action === 'rename-group'
      && !result.handledInNative
      && (!group.managed || isProjectFolderTabGroup(group))
    ) {
      const value = this.host.promptForName('Rename Tab Group', group.name)
      if (value) await actions.renameTabGroup(group.id, value)
    } else if (result.action === 'toggle-group-collapsed') {
      actions.toggleTabGroupCollapsed(group.id)
    } else if (result.action === 'pin-group' && !group.managed) {
      actions.setTabGroupPinned(group.id, true)
    } else if (result.action === 'unpin-group' && !group.managed) {
      actions.setTabGroupPinned(group.id, false)
    } else if (result.action === 'mute-group') {
      group.tabIds.forEach((tabId) => actions.setTabMuted(tabId, true))
    } else if (result.action === 'unmute-group') {
      group.tabIds.forEach((tabId) => actions.setTabMuted(tabId, false))
    } else if (result.action === 'stop-media-capture') {
      group.tabIds.forEach((tabId) => actions.stopTabMediaCapture({ tabId }))
    } else if (result.action === 'close-other-tabs') {
      void actions.closeTabsOutsideGroup(group.id)
    } else if (result.action === 'close-tabs-to-right') {
      void actions.closeTabsToRightOfGroup(group.id)
    } else if (result.action === 'ungroup-group' && !group.managed) {
      actions.ungroupTabGroup(group.id)
    } else if ((result.action === 'delete-group' || result.action === 'close-group') && (!group.managed || isProjectFolderTabGroup(group))) {
      if (isProjectFolderTabGroup(group)) {
        const project = group.projectId ? actions.getFinderTargetState().projectsById[group.projectId] : null
        if (!await confirmProjectClose(project?.rootPath, project?.label ?? group.name)) return
      }
      actions.deleteTabGroup(group.id)
    }
  }

  async openSection(
    intent: Extract<NativeBrowserShellIntent, { action: 'open-section-context-menu' }>,
    section: NativeBrowserShellState['tabSections'][number],
  ): Promise<void> {
    if (section.id !== intent.sectionId) return
    this.hoverCard.hide()
    const initialActions = this.getActions()
    const initialProjectsById = initialActions.getFinderTargetState().projectsById
    const initialSectionRootPath = normalizeProjectRootPath(section.rootPath)
    const initialRootGroupId = section.groupIds.find((groupId) => {
      const group = initialActions.tabGroups.find((candidate) => candidate.id === groupId)
      const project = group?.projectId ? initialProjectsById[group.projectId] : null
      return project?.kind !== 'worktree'
        && normalizeProjectRootPath(project?.rootPath ?? '') === initialSectionRootPath
    }) ?? section.groupIds[0]
    const result = await this.host.show({
      sectionId: section.id,
      sectionTitle: section.title,
      sectionCollapsed: intent.collapsed,
      ...(initialRootGroupId ? { groupId: initialRootGroupId, canRenameGroup: true } : {}),
      canCreateWorktree: true,
      canCloseProjectSection: section.groupIds.length > 0,
      presentationTarget: 'native-shell-section',
      nativeAnchorPoint: intent.point,
      screenX: 0,
      screenY: 0,
    })
    if (!result.action || result.handledInNative) return

    // The menu can outlive a project. Re-resolve membership from the current
    // native-backed groups, never from whichever tab is active after dismissal.
    const actions = this.getActions()
    const projectsById = actions.getFinderTargetState().projectsById
    const currentSection = [...buildSidebarGroupSectionMap({
      groups: actions.tabGroups,
      projectsById,
    }).values()].find((candidate) => candidate.id === section.id)
    if (!currentSection) return

    if (result.action === 'rename-group') {
      const rootPath = normalizeProjectRootPath(currentSection.rootPath)
      const rootGroup = currentSection.groupIds
        .map((groupId) => actions.tabGroups.find((candidate) => candidate.id === groupId))
        .find((group) => {
          const project = group?.projectId ? projectsById[group.projectId] : null
          return group && project?.kind !== 'worktree'
            && normalizeProjectRootPath(project?.rootPath ?? '') === rootPath
        }) ?? actions.tabGroups.find((candidate) => candidate.id === currentSection.groupIds[0])
      if (!rootGroup) return
      const value = this.host.promptForName('Rename Project', rootGroup.name)
      if (value) await actions.renameTabGroup(rootGroup.id, value)
    } else if (result.action === 'open-project-settings') {
      const rootPath = normalizeProjectRootPath(currentSection.rootPath)
      const existing = actions.tabs.find((tab) => {
        const page = parseProjectSettingsPageUrl(tab.url)
        return page && normalizeProjectRootPath(page.projectPath) === rootPath
      })
      if (existing) {
        await actions.setActiveTab(existing.tabId)
        return
      }
      const rootGroupId = currentSection.groupIds.find((groupId) => {
        const group = actions.tabGroups.find((candidate) => candidate.id === groupId)
        const project = group?.projectId ? projectsById[group.projectId] : null
        return project?.kind !== 'worktree'
          && normalizeProjectRootPath(project?.rootPath ?? '') === rootPath
      }) ?? currentSection.groupIds[0]
      if (!rootGroupId) return
      const tabId = await actions.addTabToGroupRight(rootGroupId, buildRadiusCoreProjectSettingsPageUrl({
        projectPath: currentSection.rootPath,
        projectLabel: currentSection.title,
      }))
      if (tabId !== null) await actions.setActiveTab(tabId)
    } else if (result.action === 'close-project-section') {
      if (!await confirmProjectClose(currentSection.rootPath, currentSection.title)) return
      for (const groupId of currentSection.groupIds) actions.deleteTabGroup(groupId)
    }
  }
}
