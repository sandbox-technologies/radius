export type SidebarSectionId =
  | 'pinned-tabs'
  | 'pinned-tab-groups'
  | 'normal-tabs'
  | `project:${string}`

export type SidebarSectionBoundaryId = 'pinned-tab-groups:normal-tabs'

export type SidebarSectionBoundaryState =
  | 'hidden'
  | 'idle'
  | 'pending-drop'
  | 'preview'

export type SidebarSectionModel = {
  collapsed: boolean
  chromeHeight: number
  contentVisible: boolean
  empty: boolean
  height: number
  id: SidebarSectionId
  mounted: boolean
  rowCount: number
  title: string | null
  titleVisible: boolean
}

export type SidebarProjectRecordLike = {
  id: string
  kind?: 'project' | 'worktree'
  label?: string
  rootPath: string
  sourceProjectPath?: string
}

export type SidebarGroupSectionModel = SidebarSectionModel & {
  groupIds: readonly string[]
  rootPath: string
  tabIds: readonly number[]
}

export type SidebarSectionBoundaryModel = {
  from: SidebarSectionId
  id: SidebarSectionBoundaryId
  motionKey: string
  pendingDropActive: boolean
  previewActive: boolean
  state: SidebarSectionBoundaryState
  top: number
  to: SidebarSectionId
  visible: boolean
}

export type SidebarSectionsModel = {
  normalTabs: SidebarSectionModel
  pinnedGroupBoundary: SidebarSectionBoundaryModel
  pinnedTabGroups: SidebarSectionModel
}

function resolvePinnedGroupBoundaryState(input: {
  groupDragPreviewActive: boolean
  pendingDropActive: boolean
  pinnedGroupRowsLength: number
}): SidebarSectionBoundaryState {
  if (input.pendingDropActive) return 'pending-drop'
  if (input.groupDragPreviewActive) return 'preview'
  if (input.pinnedGroupRowsLength > 0) return 'idle'
  return 'hidden'
}

export const SIDEBAR_PINNED_GROUP_SECTION_MARGIN_TOP_PX = 0
export const SIDEBAR_SECTION_HEADER_HEIGHT_PX = 34
export const SIDEBAR_SECTION_HEADER_CONTENT_GAP_PX = 4
export const SIDEBAR_SECTION_HEADER_COLLAPSED_PADDING_BOTTOM_PX = 8

function cleanOptionalString(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function normalizeProjectRootPath(projectPath: string): string {
  const raw = projectPath.trim().replace(/\\/g, '/')
  const withoutTrailingSlash = raw.replace(/\/+$/, '')
  return withoutTrailingSlash || raw
}

function projectIdForRootPath(projectPath: string): string {
  return `project:${encodeURIComponent(normalizeProjectRootPath(projectPath))}`
}

function projectRootPathFromProjectId(projectId: string | null | undefined): string | null {
  if (!projectId?.startsWith('project:')) return null
  try {
    return normalizeProjectRootPath(decodeURIComponent(projectId.slice('project:'.length)))
  } catch {
    return null
  }
}

function projectLabelForRootPath(projectPath: string, label?: string | null): string {
  const explicitLabel = label?.trim()
  if (explicitLabel) return explicitLabel
  const normalized = normalizeProjectRootPath(projectPath)
  return normalized.split('/').filter(Boolean).pop() || normalized
}

export function sidebarProjectSectionIdForRootPath(rootPath: string): SidebarSectionId {
  return `project:${encodeURIComponent(normalizeProjectRootPath(rootPath))}`
}

function sourceProjectSectionRootPath(
  rootPath: string,
  projectsById: Readonly<Record<string, SidebarProjectRecordLike | undefined>>,
): string {
  let current = normalizeProjectRootPath(rootPath)
  const visited = new Set<string>()
  while (!visited.has(current)) {
    visited.add(current)
    const project = projectsById[projectIdForRootPath(current)]
    const source = cleanOptionalString(project?.sourceProjectPath)
    if (project?.kind !== 'worktree' || !source) return current
    current = normalizeProjectRootPath(source)
  }
  // Corrupt ancestry must not hang rendering or merge unrelated projects.
  return normalizeProjectRootPath(rootPath)
}

export function buildSidebarGroupSectionMap(input: {
  collapsedSectionIds?: ReadonlySet<SidebarSectionId>
  groups: readonly {
    id: string
    kind?: string
    name: string
    projectId?: string
    tabIds: readonly number[]
  }[]
  projectsById: Readonly<Record<string, SidebarProjectRecordLike | undefined>>
}): ReadonlyMap<string, SidebarGroupSectionModel> {
  const sectionById = new Map<SidebarSectionId, {
    collapsed: boolean
    groupIds: string[]
    id: SidebarSectionId
    rootPath: string
    tabIds: number[]
    title: string
  }>()
  const sectionIdByGroupId = new Map<string, SidebarSectionId>()

  for (const group of input.groups) {
    if (group.kind !== 'project-chat' || !group.projectId) continue
    const project = input.projectsById[group.projectId]
    const projectRootPath = cleanOptionalString(project?.rootPath)
    const decodedProjectRootPath = projectRootPathFromProjectId(group.projectId)
    const rootPath = sourceProjectSectionRootPath(
      projectRootPath ?? decodedProjectRootPath ?? group.name,
      input.projectsById,
    )
    const sectionId = sidebarProjectSectionIdForRootPath(rootPath)
    const rootProject = input.projectsById[projectIdForRootPath(rootPath)]
    const title = projectLabelForRootPath(
      rootPath,
      rootProject?.label ?? (projectRootPath === rootPath ? project?.label : undefined),
    )
    const section = sectionById.get(sectionId) ?? {
      collapsed: input.collapsedSectionIds?.has(sectionId) ?? false,
      groupIds: [],
      id: sectionId,
      rootPath,
      tabIds: [],
      title,
    }
    if (rootProject?.label) {
      section.title = rootProject.label
    }
    section.groupIds.push(group.id)
    section.tabIds.push(...group.tabIds)
    sectionById.set(sectionId, section)
    sectionIdByGroupId.set(group.id, sectionId)
  }

  const sectionMap = new Map<string, SidebarGroupSectionModel>()
  for (const [groupId, sectionId] of sectionIdByGroupId) {
    const section = sectionById.get(sectionId)
    if (!section) continue
    sectionMap.set(groupId, {
      collapsed: section.collapsed,
      chromeHeight: SIDEBAR_SECTION_HEADER_HEIGHT_PX,
      contentVisible: !section.collapsed,
      empty: section.groupIds.length === 0,
      groupIds: [...section.groupIds],
      height: SIDEBAR_SECTION_HEADER_HEIGHT_PX,
      id: section.id,
      mounted: true,
      rootPath: section.rootPath,
      rowCount: section.groupIds.length,
      tabIds: [...section.tabIds],
      title: section.title,
      titleVisible: true,
    })
  }

  return sectionMap
}

export function resolveSidebarSectionHeaderChromeHeight(input: {
  contentVisible: boolean
  headerVisible: boolean
}): number {
  return input.headerVisible
    ? SIDEBAR_SECTION_HEADER_HEIGHT_PX +
      (input.contentVisible
        ? SIDEBAR_SECTION_HEADER_CONTENT_GAP_PX
        : SIDEBAR_SECTION_HEADER_COLLAPSED_PADDING_BOTTOM_PX)
    : 0
}

export function resolveSidebarPinnedGroupBoundaryTop(input: {
  pinnedGroupHeight: number
  pinnedGroupRowsLength: number
}): number {
  if (input.pinnedGroupRowsLength === 0) return 0
  return SIDEBAR_PINNED_GROUP_SECTION_MARGIN_TOP_PX + input.pinnedGroupHeight
}

export type SidebarSectionBoundaryCrossingInput = {
  active: boolean
  direction: 'down' | 'up'
  draggedBounds: { bottom: number; top: number }
}

/**
 * Enter the pinned-tab-groups section when the dragged group's *top* edge
 * crosses above the boundary while moving up — the moment the group starts
 * overlapping the section. The supplied boundary must exclude the dragged
 * group itself (it is stable while the preview toggles), so the enter
 * decision can never oscillate with the DOM mutations it causes.
 */
export function shouldEnterSidebarPinnedGroupSectionByDirectionalEdge(
  input: SidebarSectionBoundaryCrossingInput,
  baseBoundaryClientY: number | null,
): boolean {
  if (input.active) return false
  if (baseBoundaryClientY === null) return false
  if (input.direction !== 'up') return false
  return input.draggedBounds.top <= baseBoundaryClientY
}

/**
 * Exit the pinned-tab-groups section preview only when the dragged group's
 * bottom edge crosses back below the *current* boundary (where the divider
 * visually sits, including the preview row). Because the divider moved away
 * from the crossing edge on enter, this yields reorder-style hysteresis.
 */
export function shouldExitSidebarPinnedGroupSectionByDirectionalEdge(
  input: SidebarSectionBoundaryCrossingInput,
  currentBoundaryClientY: number | null,
): boolean {
  if (!input.active) return false
  if (currentBoundaryClientY === null) return false
  if (input.direction !== 'down') return false
  return input.draggedBounds.bottom >= currentBoundaryClientY
}

export function buildSidebarSectionsModel(input: {
  groupDragPreviewActive: boolean
  normalRowsLength: number
  pendingDropTargetsPinnedGroup: boolean
  pinnedGroupEmptyStateVisible?: boolean
  pinnedGroupHeight: number
  pinnedGroupCollapsed?: boolean
  pinnedGroupRowsLength: number
  pinnedGroupSectionMounted: boolean
  pinnedGroupTitle?: string | null
}): SidebarSectionsModel {
  const pinnedGroupEmptyStateVisible = input.pinnedGroupEmptyStateVisible ?? false
  const pinnedGroupSectionRowsLength = input.pinnedGroupRowsLength +
    (input.pinnedGroupRowsLength === 0 && pinnedGroupEmptyStateVisible ? 1 : 0)
  const boundaryState = resolvePinnedGroupBoundaryState({
    groupDragPreviewActive: input.groupDragPreviewActive,
    pendingDropActive: input.pendingDropTargetsPinnedGroup,
    pinnedGroupRowsLength: pinnedGroupSectionRowsLength,
  })
  const pinnedGroupTitle = input.pinnedGroupTitle?.trim() || null
  const pinnedGroupCollapsed = input.pinnedGroupCollapsed ?? false
  const pinnedGroupHasRows = input.pinnedGroupRowsLength > 0
  const pinnedGroupTitleVisible = false
  const pinnedGroupContentVisible =
    (pinnedGroupHasRows || pinnedGroupEmptyStateVisible) && !pinnedGroupCollapsed
  const pinnedGroupChromeHeight = resolveSidebarSectionHeaderChromeHeight({
    contentVisible: pinnedGroupContentVisible,
    headerVisible: pinnedGroupTitleVisible,
  })
  const pinnedGroupContentHeight = pinnedGroupContentVisible ? input.pinnedGroupHeight : 0
  const pinnedGroupSectionHeight = pinnedGroupContentHeight + pinnedGroupChromeHeight

  return {
    normalTabs: {
      collapsed: false,
      chromeHeight: 0,
      contentVisible: true,
      empty: input.normalRowsLength === 0,
      height: 0,
      id: 'normal-tabs',
      mounted: true,
      rowCount: input.normalRowsLength,
      title: null,
      titleVisible: false,
    },
    pinnedGroupBoundary: {
      from: 'pinned-tab-groups',
      id: 'pinned-tab-groups:normal-tabs',
      motionKey: 'section-boundary:pinned-tab-groups:normal-tabs',
      pendingDropActive: boundaryState === 'pending-drop',
      previewActive: boundaryState === 'preview',
      state: boundaryState,
      top: resolveSidebarPinnedGroupBoundaryTop({
        pinnedGroupHeight: pinnedGroupSectionHeight,
        pinnedGroupRowsLength: pinnedGroupSectionRowsLength,
      }),
      to: 'normal-tabs',
      visible: boundaryState !== 'hidden',
    },
    pinnedTabGroups: {
      collapsed: pinnedGroupCollapsed,
      chromeHeight: pinnedGroupChromeHeight,
      contentVisible: pinnedGroupContentVisible,
      empty: input.pinnedGroupRowsLength === 0,
      height: pinnedGroupSectionHeight,
      id: 'pinned-tab-groups',
      mounted: input.pinnedGroupSectionMounted,
      rowCount: input.pinnedGroupRowsLength,
      title: pinnedGroupTitle,
      titleVisible: pinnedGroupTitleVisible,
    },
  }
}
