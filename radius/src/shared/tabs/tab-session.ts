export const TAB_SESSION_LOAD_CHANNEL = 'browser-shell:tabs:session:load'
export const TAB_SESSION_SAVE_CHANNEL = 'browser-shell:tabs:session:save'
export const TAB_SESSION_FLUSH_REQUEST_EVENT = 'browser-shell:tabs:session:flush-request'
export const TAB_SESSION_FLUSH_COMPLETE_CHANNEL = 'browser-shell:tabs:session:flush-complete'
export const TAB_SESSION_INITIAL_ARGUMENT = '--browser-shell-initial-tab-session='
export const TAB_SESSION_INITIAL_ARGUMENT_MAX_BYTES = 128_000

const DEFAULT_MAX_TABS = Number.POSITIVE_INFINITY
const DEFAULT_MAX_GROUPS = Number.POSITIVE_INFINITY
const DEFAULT_MAX_WINDOWS = 50
const DEFAULT_MAX_NAVIGATION_ENTRIES = 100
export const MAX_SESSION_FAVICONS = 1000

type NormalizeLimits = {
  maxTabs?: number
  maxGroups?: number
  maxWindows?: number
  maxNavigationEntries?: number
}

export type BrowserShellPersistedWindowBounds = {
  x: number
  y: number
  width: number
  height: number
}

export type BrowserShellPersistedWindowState = {
  bounds: BrowserShellPersistedWindowBounds
  maximized?: boolean
  fullscreen?: boolean
}

export type BrowserShellPersistedNavigationEntry = {
  url: string
  title?: string
  /** Opaque Chromium state; durable main-process storage only, never UI IPC. */
  pageState?: string
  hasPostData?: boolean
  postId?: string
}

/** Validate the bounded wire envelope; native verifies the decoded PageState
 * and its URL before any restore mutation. Never silently discard supplied state. */
export function persistedNavigationState(value: Record<string, unknown>): Pick<BrowserShellPersistedNavigationEntry, 'pageState' | 'hasPostData' | 'postId'> {
  if (value.pageState === undefined && value.hasPostData === undefined && value.postId === undefined) return {}
  if (typeof value.pageState !== 'string' || !value.pageState.length || value.pageState.length > 4 * 1024 * 1024
    || value.pageState.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.pageState)
    || typeof value.hasPostData !== 'boolean' || typeof value.postId !== 'string'
    || !/^(0|-?[1-9]\d{0,18})$/.test(value.postId)
    || BigInt(value.postId) < -9223372036854775808n || BigInt(value.postId) > 9223372036854775807n) {
    throw Error('Invalid persisted native navigation state')
  }
  return { pageState: value.pageState, hasPostData: value.hasPostData, postId: value.postId }
}

/** Presentation clients need history labels, not form bodies or serialized frames. */
export function navigationHistoryPresentation(history: BrowserShellPersistedNavigationHistory): BrowserShellPersistedNavigationHistory {
  return { ...history, entries: history.entries.map(({ url, title }) => ({ url, ...(title === undefined ? {} : { title }) })) }
}

export function tabSessionPresentation(snapshot: BrowserShellTabSessionSnapshot | null): BrowserShellTabSessionSnapshot | null {
  if (!snapshot) return null
  return { ...snapshot, tabs: snapshot.tabs.map(({ sessionKey: _sessionKey, openerSessionKey: _openerSessionKey, ...tab }) => ({ ...tab,
    ...(tab.navigationHistory ? { navigationHistory: navigationHistoryPresentation(tab.navigationHistory) } : {}),
  })) }
}

export type BrowserShellPersistedNavigationHistory = {
  activeIndex: number
  entries: BrowserShellPersistedNavigationEntry[]
}

export type BrowserShellTabRestoreDisposition = 'immediate' | 'eager' | 'on-demand'

/** Selection within a saved Space is not demand to present that Space. */
export type BrowserShellTabSessionRestorePolicy = 'foreground' | 'inactive-space'

export type BrowserShellPersistedTabEntry = {
  /** Stable layout key within this snapshot (`tab-<index>`), not the tab's id. */
  id: string
  /**
   * The tab's browser tab id (Chromium SessionID) when it was persisted. The
   * fork asks for this id back on restore so state keyed by tab id survives
   * a relaunch; the fork's id generator is persisted, so it never collides.
   */
  browserTabId?: number
  url: string
  title?: string
  favicons?: string[]
  navigationHistory?: BrowserShellPersistedNavigationHistory
  groupId?: string
  pinned?: boolean
  muted?: boolean
  frozen?: boolean
  discarded?: boolean
  autoDiscardable?: boolean
  restoreDisposition?: BrowserShellTabRestoreDisposition
  openerTabId?: string
  sessionKey?: string
  openerSessionKey?: string
  restoreToken?: string
  metadata?: unknown
}

export type BrowserShellPersistedTabGroup = {
  id: string
  savedGroupId?: string
  nativeGroupId?: number
  name: string
  collapsed: boolean
  color?: string
  createdAt: number
  tabIds: string[]
  preserveWhenEmpty?: boolean
  orderIndex?: number
  emptyGroupOrderIndex?: number
  metadata?: unknown
}

export type BrowserShellPersistedTabLayoutAxis = 'horizontal' | 'vertical'

export type BrowserShellPersistedTabLayoutLeaf = {
  kind: 'leaf'
  id: string
  tabId: string
  metadata?: unknown
}

export type BrowserShellPersistedTabLayoutSplit = {
  kind: 'split'
  id: string
  axis: BrowserShellPersistedTabLayoutAxis
  children: BrowserShellPersistedTabLayoutNode[]
  sizes?: number[]
  metadata?: unknown
}

export type BrowserShellPersistedTabLayoutNode =
  | BrowserShellPersistedTabLayoutLeaf
  | BrowserShellPersistedTabLayoutSplit

export type BrowserShellPersistedTabLayoutSlot = {
  id: string
  root: BrowserShellPersistedTabLayoutNode
  metadata?: unknown
}

export type BrowserShellPersistedTabLayoutState = {
  slots: BrowserShellPersistedTabLayoutSlot[]
  activeSlotId: string | null
  focusedCellId: string | null
}

export type BrowserShellTabSessionSnapshot = {
  version: 3
  tabs: BrowserShellPersistedTabEntry[]
  groups: BrowserShellPersistedTabGroup[]
  activeTabId: string | null
  layout?: BrowserShellPersistedTabLayoutState
  window?: BrowserShellPersistedWindowState
}

export type BrowserShellProfileWindowSession = Omit<BrowserShellTabSessionSnapshot, 'version'> & {
  id: string
  updatedAt: number
}

export type BrowserShellProfileTabSessionSnapshot = {
  version: 3
  windows: BrowserShellProfileWindowSession[]
  lastActiveWindowId: string | null
}

export type BrowserShellNativeProfileTabSessionSnapshot = Omit<
  BrowserShellProfileTabSessionSnapshot,
  'version'
> & {
  version: 3
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function nonNegativeIntegerValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function positiveNumberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function cloneJsonValue(value: unknown): unknown | undefined {
  if (value === undefined) return undefined
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return undefined
  }
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function groupMetadataFromSessionMetadata(metadata: unknown): Record<string, unknown> | null {
  const radius = recordValue(recordValue(metadata)?.radius)
  return recordValue(radius?.group)
}

function persistedProjectFolderIdFromGroupMetadata(metadata: unknown): string | null {
  const group = groupMetadataFromSessionMetadata(metadata)
  const projectId = stringValue(group?.['projectId'])
  return (
    group?.['kind'] === 'project-chat' &&
    projectId
  )
    ? projectId
    : null
}

function persistedSavedGroupId(
  record: Record<string, unknown>,
  metadata: unknown,
): string | undefined {
  return stringValue(record['savedGroupId'])
    ?? stringValue(groupMetadataFromSessionMetadata(metadata)?.['savedGroupId'])
}

function groupPreserveWhenEmpty(record: Record<string, unknown>, metadata: unknown): boolean {
  if (record['preserveWhenEmpty'] === true) return true
  if (recordValue(metadata)?.preserveWhenEmpty === true) return true
  const group = groupMetadataFromSessionMetadata(metadata)
  return group?.preserveWhenEmpty === true ||
    Boolean(persistedProjectFolderIdFromGroupMetadata(metadata)) ||
    (
      Boolean(persistedSavedGroupId(record, metadata)) &&
      Boolean(persistedProjectFolderIdFromGroupMetadata(metadata))
    )
}

export function normalizeBrowserShellNavigationHistory(
  value: unknown,
  maxEntries = DEFAULT_MAX_NAVIGATION_ENTRIES,
): BrowserShellPersistedNavigationHistory | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const entries = (Array.isArray(record['entries']) ? record['entries'] : [])
    .map((entry): BrowserShellPersistedNavigationEntry | null => {
      if (!entry || typeof entry !== 'object') return null
      const entryRecord = entry as Record<string, unknown>
      const url = stringValue(entryRecord['url'])
      if (!url) return null
      const title = stringValue(entryRecord['title'])
      return {
        url,
        ...(title ? { title } : {}),
        ...persistedNavigationState(entryRecord),
      }
    })
    .filter((entry): entry is BrowserShellPersistedNavigationEntry => Boolean(entry))
    .slice(0, maxEntries)
  const activeIndex = nonNegativeIntegerValue(record['activeIndex'])
  if (
    entries.length === 0 ||
    typeof activeIndex !== 'number' ||
    activeIndex >= entries.length
  ) {
    return undefined
  }
  return {
    activeIndex,
    entries,
  }
}

function normalizeTab(
  value: unknown,
  seenTabIds: Set<string>,
  maxNavigationEntries = DEFAULT_MAX_NAVIGATION_ENTRIES,
): BrowserShellPersistedTabEntry | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = stringValue(record['id'])
  const url = stringValue(record['url'])
  if (!id || seenTabIds.has(id) || !url) return null
  seenTabIds.add(id)
  const title = stringValue(record['title'])
  const favicons = (Array.isArray(record['favicons']) ? record['favicons'] : [])
    .filter((favicon): favicon is string => typeof favicon === 'string' && favicon.length > 0)
  if (favicons.length > MAX_SESSION_FAVICONS) throw new Error('Browser session favicon limit exceeded')
  const navigationHistory = normalizeBrowserShellNavigationHistory(
    record['navigationHistory'],
    maxNavigationEntries,
  )
  const groupId = stringValue(record['groupId'])
  const openerTabId = stringValue(record['openerTabId'])
  const sessionKey = stringValue(record['sessionKey'])
  const openerSessionKey = stringValue(record['openerSessionKey'])
  const restoreToken = stringValue(record['restoreToken'])
  const restoreDisposition =
    record['restoreDisposition'] === 'immediate' ||
    record['restoreDisposition'] === 'eager' ||
    record['restoreDisposition'] === 'on-demand'
      ? record['restoreDisposition']
      : undefined
  const metadata = cloneJsonValue(record['metadata'])
  const browserTabId = record['browserTabId']
  return {
    id,
    ...(typeof browserTabId === 'number' && Number.isSafeInteger(browserTabId) && browserTabId > 0
      ? { browserTabId }
      : {}),
    url,
    ...(title ? { title } : {}),
    ...(favicons.length > 0 ? { favicons } : {}),
    ...(navigationHistory ? { navigationHistory } : {}),
    ...(groupId ? { groupId } : {}),
    ...(record['pinned'] === true ? { pinned: true } : {}),
    ...(record['muted'] === true ? { muted: true } : {}),
    ...(record['frozen'] === true ? { frozen: true } : {}),
    ...(record['discarded'] === true ? { discarded: true } : {}),
    ...(record['autoDiscardable'] === false ? { autoDiscardable: false } : {}),
    ...(restoreDisposition ? { restoreDisposition } : {}),
    ...(openerTabId ? { openerTabId } : {}),
    ...(sessionKey ? { sessionKey } : {}),
    ...(openerSessionKey ? { openerSessionKey } : {}),
    ...(restoreToken ? { restoreToken } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  }
}

function normalizeGroup(
  value: unknown,
  liveTabIds: ReadonlySet<string>,
  maxTabs: number,
): BrowserShellPersistedTabGroup | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = stringValue(record['id'])
  const name = stringValue(record['name'])
  if (!id || !name) return null
  const metadata = cloneJsonValue(record['metadata'])
  const tabIds = (Array.isArray(record['tabIds']) ? record['tabIds'] : [])
    .filter((tabId): tabId is string => typeof tabId === 'string' && liveTabIds.has(tabId))
    .slice(0, maxTabs)
  const preserveWhenEmpty = groupPreserveWhenEmpty(record, metadata)
  if (tabIds.length === 0 && !preserveWhenEmpty) return null
  const emptyProjectFolderId = tabIds.length === 0
    ? persistedProjectFolderIdFromGroupMetadata(metadata)
    : null
  const nativeGroupId = numberValue(record['nativeGroupId'])
  const savedGroupId = persistedSavedGroupId(record, metadata)
  const color = stringValue(record['color'])
  const orderIndex = nonNegativeIntegerValue(record['orderIndex'])
  const emptyGroupOrderIndex = nonNegativeIntegerValue(record['emptyGroupOrderIndex'])
  return {
    id: emptyProjectFolderId ? `project-chat:${emptyProjectFolderId}` : id,
    ...(savedGroupId ? { savedGroupId } : {}),
    ...(nativeGroupId && nativeGroupId > 0 ? { nativeGroupId } : {}),
    name,
    collapsed: Boolean(record['collapsed']),
    ...(color ? { color } : {}),
    createdAt: numberValue(record['createdAt']) ?? Date.now(),
    tabIds,
    ...(record['preserveWhenEmpty'] === true || (tabIds.length === 0 && preserveWhenEmpty) ? { preserveWhenEmpty: true } : {}),
    ...(typeof orderIndex === 'number' ? { orderIndex } : {}),
    ...(typeof emptyGroupOrderIndex === 'number' ? { emptyGroupOrderIndex } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  }
}

function normalizeLayoutNode(
  value: unknown,
  liveTabIds: ReadonlySet<string>,
  emittedTabIds: Set<string>,
): BrowserShellPersistedTabLayoutNode | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (record['kind'] === 'leaf') {
    const tabId = stringValue(record['tabId'])
    if (!tabId || !liveTabIds.has(tabId) || emittedTabIds.has(tabId)) return null
    emittedTabIds.add(tabId)
    return {
      kind: 'leaf',
      id: stringValue(record['id']) ?? `cell-${tabId}`,
      tabId,
      ...(cloneJsonValue(record['metadata']) !== undefined
        ? { metadata: cloneJsonValue(record['metadata']) }
        : {}),
    }
  }
  if (record['kind'] !== 'split') return null
  const children = (Array.isArray(record['children']) ? record['children'] : [])
    .map((child) => normalizeLayoutNode(child, liveTabIds, emittedTabIds))
    .filter((child): child is BrowserShellPersistedTabLayoutNode => Boolean(child))
  if (children.length === 0) return null
  if (children.length === 1) return children[0]
  const sizes = Array.isArray(record['sizes']) && record['sizes'].length === children.length
    ? record['sizes'].filter((size): size is number =>
        typeof size === 'number' && Number.isFinite(size) && size > 0)
    : []
  return {
    kind: 'split',
    id: stringValue(record['id']) ?? `split-${children.map(firstTabIdInLayoutNode).join('-')}`,
    axis: record['axis'] === 'vertical' ? 'vertical' : 'horizontal',
    children,
    ...(sizes.length === children.length ? { sizes } : {}),
    ...(cloneJsonValue(record['metadata']) !== undefined
      ? { metadata: cloneJsonValue(record['metadata']) }
      : {}),
  }
}

function flattenLayoutLeaves(
  node: BrowserShellPersistedTabLayoutNode,
): BrowserShellPersistedTabLayoutLeaf[] {
  return node.kind === 'leaf' ? [node] : node.children.flatMap(flattenLayoutLeaves)
}

function firstTabIdInLayoutNode(node: BrowserShellPersistedTabLayoutNode): string {
  return flattenLayoutLeaves(node)[0]?.tabId ?? 'empty'
}

function normalizeLayoutState(
  value: unknown,
  orderedTabIds: readonly string[],
): BrowserShellPersistedTabLayoutState | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const liveTabIds = new Set(orderedTabIds)
  const emittedTabIds = new Set<string>()
  const slots = (Array.isArray(record['slots']) ? record['slots'] : [])
    .map((slot): BrowserShellPersistedTabLayoutSlot | null => {
      if (!slot || typeof slot !== 'object') return null
      const slotRecord = slot as Record<string, unknown>
      const root = normalizeLayoutNode(slotRecord['root'], liveTabIds, emittedTabIds)
      if (!root) return null
      return {
        id: stringValue(slotRecord['id']) ?? `slot-${firstTabIdInLayoutNode(root)}`,
        root,
        ...(cloneJsonValue(slotRecord['metadata']) !== undefined
          ? { metadata: cloneJsonValue(slotRecord['metadata']) }
          : {}),
      }
    })
    .filter((slot): slot is BrowserShellPersistedTabLayoutSlot => Boolean(slot))

  for (const tabId of orderedTabIds) {
    if (!emittedTabIds.has(tabId)) {
      slots.push({
        id: `slot-${tabId}`,
        root: { kind: 'leaf', id: `cell-${tabId}`, tabId },
      })
    }
  }
  if (slots.length === 0) return undefined

  const order = new Map(orderedTabIds.map((tabId, index) => [tabId, index]))
  slots.sort((left, right) => {
    const leftIndex = order.get(firstTabIdInLayoutNode(left.root)) ?? Number.MAX_SAFE_INTEGER
    const rightIndex = order.get(firstTabIdInLayoutNode(right.root)) ?? Number.MAX_SAFE_INTEGER
    return leftIndex - rightIndex
  })

  const slotIds = new Set(slots.map((slot) => slot.id))
  const leafIds = new Set(slots.flatMap((slot) => flattenLayoutLeaves(slot.root).map((leaf) => leaf.id)))
  const focusedCellId = typeof record['focusedCellId'] === 'string' && leafIds.has(record['focusedCellId'])
    ? record['focusedCellId']
    : flattenLayoutLeaves(slots[0].root)[0]?.id ?? null
  const activeSlotId = typeof record['activeSlotId'] === 'string' && slotIds.has(record['activeSlotId'])
    ? record['activeSlotId']
    : slots[0]?.id ?? null
  return { slots, activeSlotId, focusedCellId }
}

function normalizeWindowBounds(value: unknown): BrowserShellPersistedWindowBounds | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const x = numberValue(record['x'])
  const y = numberValue(record['y'])
  const width = positiveNumberValue(record['width'])
  const height = positiveNumberValue(record['height'])
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number'
  ) {
    return null
  }
  return { x, y, width, height }
}

function normalizeWindowState(value: unknown): BrowserShellPersistedWindowState | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const bounds = normalizeWindowBounds(record['bounds'])
  if (!bounds) return undefined
  return {
    bounds,
    ...(record['maximized'] === true ? { maximized: true } : {}),
    ...(record['fullscreen'] === true ? { fullscreen: true } : {}),
  }
}

export function normalizeBrowserShellTabSessionSnapshot(
  value: unknown,
  limits: NormalizeLimits = {},
): BrowserShellTabSessionSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (record['version'] !== 3) return null
  const maxTabs = limits.maxTabs ?? DEFAULT_MAX_TABS
  const maxGroups = limits.maxGroups ?? DEFAULT_MAX_GROUPS
  const maxNavigationEntries = limits.maxNavigationEntries ?? DEFAULT_MAX_NAVIGATION_ENTRIES
  const seenTabIds = new Set<string>()
  const tabs = (Array.isArray(record['tabs']) ? record['tabs'] : [])
    .map((tab) => normalizeTab(tab, seenTabIds, maxNavigationEntries))
    .filter((tab): tab is BrowserShellPersistedTabEntry => Boolean(tab))
    .slice(0, maxTabs)
  const liveTabIds = new Set(tabs.map((tab) => tab.id))
  const groups = (Array.isArray(record['groups']) ? record['groups'] : [])
    .map((group) => normalizeGroup(group, liveTabIds, maxTabs))
    .filter((group): group is BrowserShellPersistedTabGroup => Boolean(group))
    .slice(0, maxGroups)
  if (tabs.length === 0 && groups.length === 0) return null
  const requestedActiveTabId = stringValue(record['activeTabId'])
  const activeTabId = tabs.length === 0
    ? null
    : requestedActiveTabId && liveTabIds.has(requestedActiveTabId)
      ? requestedActiveTabId
      : tabs[0].id
  const layout = normalizeLayoutState(record['layout'], tabs.map((tab) => tab.id))
  const window = normalizeWindowState(record['window'])
  return {
    version: 3,
    tabs,
    groups,
    activeTabId,
    ...(layout ? { layout } : {}),
    ...(window ? { window } : {}),
  }
}

function metadataWithoutPreservedEmptyGroupPolicy(metadata: unknown): unknown | undefined {
  const cloned = cloneJsonValue(metadata)
  const root = recordValue(cloned)
  const radius = recordValue(root?.radius)
  const group = recordValue(radius?.group)
  if (!root || !radius || !group) return cloned
  delete group.preserveWhenEmpty
  delete group.emptyGroupOrderIndex
  return root
}

export function browserShellTabSessionSnapshotForNativeRestore<T extends BrowserShellTabSessionSnapshot | BrowserShellProfileWindowSession>(
  snapshot: T,
  restoreContentPolicy: BrowserShellTabSessionRestorePolicy = 'foreground',
): T {
  return {
    ...snapshot,
    tabs: snapshot.tabs.map((tab) => ({
      ...tab,
      // Only a foreground Space's selected page loads synchronously. Native
      // deferUntilWindowActivation must also gate inactive-Space TabStripModel
      // selection/binding; an on-demand disposition alone cannot do that. A
      // discard-protection lease marks a streaming or completed-but-unread
      // chat, so keep that page in Chromium's bounded background loader. All
      // other restored pages retain their tab/history metadata but do not
      // create a renderer until the user selects them.
      restoreDisposition:
        restoreContentPolicy === 'foreground' && tab.id === snapshot.activeTabId
          ? 'immediate'
          : tab.autoDiscardable === false || tab.restoreDisposition === 'eager'
            ? 'eager'
            : 'on-demand',
    })),
    groups: snapshot.groups
      .map((group) => {
        if (group.tabIds.length === 0) {
          return {
            ...group,
            preserveWhenEmpty: true,
          }
        }
        const liveGroup = { ...group }
        delete liveGroup.preserveWhenEmpty
        delete liveGroup.emptyGroupOrderIndex
        const metadata = metadataWithoutPreservedEmptyGroupPolicy(group.metadata)
        return {
          ...liveGroup,
          ...(metadata !== undefined ? { metadata } : {}),
        }
      }),
  }
}

export function browserShellProfileTabSessionSnapshotForNativeRestore(
  snapshot: BrowserShellProfileTabSessionSnapshot,
): BrowserShellNativeProfileTabSessionSnapshot {
  return {
    ...snapshot,
    version: 3,
    windows: snapshot.windows.map((window) => ({
      ...window,
      ...browserShellTabSessionSnapshotForNativeRestore(window),
    })),
  }
}

function normalizeProfileWindowSession(
  value: unknown,
  limits: NormalizeLimits,
): BrowserShellProfileWindowSession | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const id = stringValue(record['id'])
  if (!id) return null
  const snapshot = normalizeBrowserShellTabSessionSnapshot({
    version: 3,
    tabs: record['tabs'],
    groups: record['groups'],
    activeTabId: record['activeTabId'],
    layout: record['layout'],
    window: record['window'],
  }, limits)
  if (!snapshot) return null
  return {
    id,
    updatedAt: numberValue(record['updatedAt']) ?? Date.now(),
    tabs: snapshot.tabs,
    groups: snapshot.groups,
    activeTabId: snapshot.activeTabId,
    ...(snapshot.layout ? { layout: snapshot.layout } : {}),
    ...(snapshot.window ? { window: snapshot.window } : {}),
  }
}

export function normalizeBrowserShellProfileTabSessionSnapshot(
  value: unknown,
  limits: NormalizeLimits = {},
): BrowserShellProfileTabSessionSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (record['version'] !== 3 || !Array.isArray(record['windows'])) return null
  const maxWindows = limits.maxWindows ?? Number.POSITIVE_INFINITY
  const seenWindowIds = new Set<string>()
  const windows = record['windows']
    .map((window) => normalizeProfileWindowSession(window, limits))
    .filter((window): window is BrowserShellProfileWindowSession => {
      if (!window || seenWindowIds.has(window.id)) return false
      seenWindowIds.add(window.id)
      return true
    })
    .slice(0, maxWindows)
  if (windows.length === 0) return null
  const requestedLastActiveWindowId = stringValue(record['lastActiveWindowId'])
  const lastActiveWindowId =
    requestedLastActiveWindowId && windows.some((window) => window.id === requestedLastActiveWindowId)
      ? requestedLastActiveWindowId
      : windows[0].id
  return {
    version: 3,
    windows,
    lastActiveWindowId,
  }
}

export function tabSessionSnapshotForProfileWindow(
  snapshot: BrowserShellProfileTabSessionSnapshot | null,
  windowId?: string | null,
): BrowserShellTabSessionSnapshot | null {
  if (!snapshot?.windows.length) return null
  // An explicit identity is an ownership boundary, not a restore preference.
  // In particular, a new Space must not adopt another Space's most recent tabs
  // merely because both Spaces share the same Profile/cookie partition.
  const selected = windowId
    ? snapshot.windows.find((window) => window.id === windowId)
    : (snapshot.lastActiveWindowId
      ? snapshot.windows.find((window) => window.id === snapshot.lastActiveWindowId)
      : null) ??
    [...snapshot.windows].sort((left, right) => right.updatedAt - left.updatedAt)[0] ??
    null
  if (!selected) return null
  return {
    version: 3,
    tabs: selected.tabs,
    groups: selected.groups,
    activeTabId: selected.activeTabId,
    ...(selected.layout ? { layout: selected.layout } : {}),
    ...(selected.window ? { window: selected.window } : {}),
  }
}

export function orderBrowserShellProfileWindowsForStartup(
  windows: BrowserShellProfileWindowSession[],
  lastActiveWindowId: string | null,
): BrowserShellProfileWindowSession[] {
  return [...windows].sort((left, right) => {
    if (lastActiveWindowId) {
      if (left.id === lastActiveWindowId && right.id !== lastActiveWindowId) return 1
      if (right.id === lastActiveWindowId && left.id !== lastActiveWindowId) return -1
    }
    return left.updatedAt - right.updatedAt
  })
}

export function upsertProfileWindowSession(
  profileSnapshot: BrowserShellProfileTabSessionSnapshot | null,
  windowId: string,
  windowSnapshot: BrowserShellTabSessionSnapshot,
  options: {
    active?: boolean
    maxWindows?: number
    updatedAt?: number
  } = {},
): BrowserShellProfileTabSessionSnapshot {
  const updatedAt = options.updatedAt ?? Date.now()
  const nextWindow: BrowserShellProfileWindowSession = {
    id: windowId,
    updatedAt,
    tabs: windowSnapshot.tabs,
    groups: windowSnapshot.groups,
    activeTabId: windowSnapshot.activeTabId,
    ...(windowSnapshot.layout ? { layout: windowSnapshot.layout } : {}),
    ...(windowSnapshot.window ? { window: windowSnapshot.window } : {}),
  }
  const previousWindows = profileSnapshot?.windows ?? []
  const windows = [
    nextWindow,
    ...previousWindows.filter((window) => window.id !== windowId),
  ]
    .sort((left, right) => right.updatedAt - left.updatedAt)
    .slice(0, options.maxWindows ?? DEFAULT_MAX_WINDOWS)
  const previousLastActiveWindowId = profileSnapshot?.lastActiveWindowId ?? null
  const lastActiveWindowId =
    options.active === false && previousLastActiveWindowId &&
      windows.some((window) => window.id === previousLastActiveWindowId)
      ? previousLastActiveWindowId
      : windowId
  return {
    version: 3,
    windows,
    lastActiveWindowId,
  }
}
