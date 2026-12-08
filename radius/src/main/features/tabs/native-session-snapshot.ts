import { MAX_SESSION_FAVICONS, persistedNavigationState } from '@shared/tabs/tab-session'
import type {
  BrowserShellPersistedTabEntry,
  BrowserShellPersistedTabGroup,
  BrowserShellPersistedTabLayoutNode,
  BrowserShellTabSessionSnapshot,
} from '@shared/tabs/tab-session'

export interface NativeSessionCapture {
  modelRevision: string
  layoutRevision: string
  presentationRevision: string
  windowId: number
  flags: number
  warnings: number
  sessionJSON: string
}

type RecordValue = Record<string, unknown>
function record(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid native session object')
  return value as RecordValue
}
function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('Invalid native session array')
  return value
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.length) throw new Error('Invalid native session string')
  return value
}
function integer(value: unknown, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) throw new Error('Invalid native session integer')
  return value
}
function metadata(value: RecordValue): unknown {
  if (value.metadataJSON === undefined) return undefined
  if (typeof value.metadataJSON !== 'string') throw new Error('Invalid native session metadata')
  return JSON.parse(value.metadataJSON)
}
function optionalRecord(value: unknown): RecordValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined
}
function groupAnnotation(value: unknown): RecordValue | undefined {
  return optionalRecord(optionalRecord(optionalRecord(value)?.radius)?.group)
}
function unique(value: string, seen: Set<string>): string {
  if (seen.has(value)) throw new Error('Duplicate native session identity')
  seen.add(value)
  return value
}

/** Decode the versioned native capture, not a renderer's reconstruction.
 * Product exclusions are explicit policy supplied by the caller. This module
 * never repairs malformed history, order, group membership, or split state.
 */
export function nativeSessionSnapshot(capture: NativeSessionCapture,
  excludedBrowserTabIds: ReadonlySet<number> = new Set()): BrowserShellTabSessionSnapshot {
  for (const revision of [capture.modelRevision, capture.layoutRevision, capture.presentationRevision]) {
    if (typeof revision !== 'string' || !/^\d+$/.test(revision) || BigInt(revision) > 0xffffffffffffffffn) throw new Error('Invalid native session revision')
  }
  integer(capture.windowId, 1)
  // Never let a persistent UI profile turn a private content profile durable.
  if (capture.flags !== 0) throw new Error('Native session is private or has unsupported flags')
  // Retain compatibility with older capture diagnostics: omitted POST state,
  // favicon truncation, and an opener outside this window. New captures retain
  // PageState/POST state and no longer report the first limitation.
  if (integer(capture.warnings) > 7) throw new Error('Unsupported native session warning')
  const envelope = record(JSON.parse(capture.sessionJSON))
  if (envelope.schemaVersion !== 1) throw new Error('Unsupported native session schema')
  const window = record(envelope.window)
  const tabIds = new Set<string>()
  const browserIds = new Set<number>()
  const tabs = array(window.tabs).map((value): BrowserShellPersistedTabEntry => {
    const tab = record(value)
    const id = unique(text(tab.id), tabIds)
    const browserTabId = integer(tab.browserTabId, 1)
    if (browserIds.has(browserTabId)) throw new Error('Duplicate native browser tab identity')
    browserIds.add(browserTabId)
    const result: BrowserShellPersistedTabEntry = { id, browserTabId, url: text(tab.url) }
    if (tab.title !== undefined && tab.title !== '') result.title = text(tab.title)
    if (tab.favicons !== undefined) {
      const icons = array(tab.favicons).map(text)
      if (icons.length > MAX_SESSION_FAVICONS) throw new Error('Native session favicon limit exceeded')
      if (icons.length) result.favicons = icons
    }
    if (tab.navigationHistory !== undefined) {
      const history = record(tab.navigationHistory)
      const entries = array(history.entries).map(value => {
        const entry = record(value)
        return { url: text(entry.url), ...(entry.title ? { title: text(entry.title) } : {}), ...persistedNavigationState(entry) }
      })
      const activeIndex = integer(history.activeIndex)
      if (entries.length > 100 || activeIndex >= entries.length) throw new Error('Invalid native navigation history')
      result.navigationHistory = { entries, activeIndex }
    }
    for (const key of ['pinned', 'muted', 'frozen', 'discarded', 'autoDiscardable'] as const) {
      if (tab[key] !== undefined && typeof tab[key] !== 'boolean') throw new Error('Invalid native tab flag')
      if (tab[key] === true && key !== 'autoDiscardable') result[key] = true
      if (key === 'autoDiscardable' && tab[key] === false) result[key] = false
    }
    if (tab.groupId !== undefined) result.groupId = text(tab.groupId)
    if (tab.openerTabId !== undefined) result.openerTabId = text(tab.openerTabId)
    for (const key of ['sessionKey', 'openerSessionKey'] as const) {
      if (tab[key] !== undefined) {
        const value = text(tab[key])
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)) throw new Error('Invalid native session key')
        result[key] = value
      }
    }
    if (!['immediate', 'eager', 'on-demand'].includes(String(tab.restoreDisposition))) throw new Error('Invalid native restore disposition')
    result.restoreDisposition = tab.restoreDisposition as BrowserShellPersistedTabEntry['restoreDisposition']
    const decoded = metadata(tab)
    if (decoded !== undefined) result.metadata = decoded
    return result
  })
  const sessionKeys = new Set<string>()
  for (const tab of tabs) {
    if (tab.openerTabId && (!tabIds.has(tab.openerTabId) || tab.openerTabId === tab.id)) throw new Error('Invalid native opener')
    if (tab.sessionKey && (sessionKeys.has(tab.sessionKey) || tab.sessionKey === tab.openerSessionKey)) throw new Error('Invalid native session key')
    if (tab.sessionKey) sessionKeys.add(tab.sessionKey)
  }
  const groupIds = new Set<string>()
  const members = new Set<string>()
  const groups = array(window.groups).map((value): BrowserShellPersistedTabGroup => {
    const group = record(value)
    if (typeof group.title !== 'string') throw new Error('Invalid native group title')
    const decoded = metadata(group)
    const annotation = groupAnnotation(decoded)
    const id = unique(text(group.id), groupIds)
    const ids = array(group.tabIds).map(value => {
      const id = unique(text(value), members)
      if (!tabIds.has(id)) throw new Error('Missing native group member')
      return id
    })
    if (typeof group.collapsed !== 'boolean' || typeof group.preserveWhenEmpty !== 'boolean') throw new Error('Invalid native group policy')
    if (!ids.length && !group.preserveWhenEmpty) throw new Error('Unpreserved empty native group')
    return {
      id, nativeGroupId: integer(group.nativeGroupId, 1),
      // The product store requires a label even for an unnamed native group.
      name: group.title || 'Untitled group',
      collapsed: group.collapsed, tabIds: ids,
      createdAt: annotation?.createdAt === undefined ? 0 : integer(annotation.createdAt),
      ...(annotation?.savedGroupId ? { savedGroupId: text(annotation.savedGroupId) } : {}),
      ...(annotation?.emptyGroupOrderIndex !== undefined ? { emptyGroupOrderIndex: integer(annotation.emptyGroupOrderIndex) } : {}),
      ...(group.color ? { color: text(group.color) } : {}),
      ...(group.orderIndex !== undefined ? { orderIndex: integer(group.orderIndex) } : {}),
      ...(group.preserveWhenEmpty ? { preserveWhenEmpty: true } : {}),
      ...(decoded !== undefined ? { metadata: decoded } : {}),
    }
  })
  const groupByTab = new Map(groups.flatMap(group => group.tabIds.map(id => [id, group.id] as const)))
  for (const tab of tabs) {
    const group = groupByTab.get(tab.id)
    if (group !== tab.groupId || (group && tab.pinned)) throw new Error('Inconsistent native group membership')
  }
  const activeTabId = window.activeTabId == null ? null : text(window.activeTabId)
  if ((activeTabId !== null && !tabIds.has(activeTabId)) || (tabs.length && activeTabId === null)) throw new Error('Invalid native active tab')
  const layout = record(window.layout)
  const nodeIds = new Set<string>()
  const leafIds = new Set<string>()
  const leafTabs = new Set<string>()
  const decodeNode = (value: unknown, depth = 0): BrowserShellPersistedTabLayoutNode => {
    if (depth > 64) throw new Error('Native layout depth exceeded')
    const node = record(value)
    const id = unique(text(node.id), nodeIds)
    const decoded = metadata(node)
    const extras = decoded === undefined ? {} : { metadata: decoded }
    if (node.kind === 'leaf') {
      leafIds.add(id)
      const tabId = unique(text(node.tabId), leafTabs)
      if (!tabIds.has(tabId)) throw new Error('Missing native layout tab')
      return { kind: 'leaf', id, tabId, ...extras }
    }
    if (node.kind !== 'split' || !['horizontal', 'vertical'].includes(String(node.axis))) throw new Error('Invalid native split')
    const children = array(node.children).map(child => decodeNode(child, depth + 1))
    if (children.length < 2) throw new Error('Invalid native split children')
    const sizes = node.sizes === undefined ? undefined : array(node.sizes).map(size => {
      if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) throw new Error('Invalid native split size')
      return size
    })
    if (sizes && sizes.length !== children.length) throw new Error('Invalid native split sizes')
    return { kind: 'split', id, axis: node.axis as 'horizontal' | 'vertical', children, ...(sizes ? { sizes } : {}), ...extras }
  }
  const slotIds = new Set<string>()
  const slots = array(layout.slots).map(value => {
    const slot = record(value)
    const decoded = metadata(slot)
    return { id: unique(text(slot.id), slotIds), root: decodeNode(slot.root), ...(decoded !== undefined ? { metadata: decoded } : {}) }
  })
  if (leafTabs.size !== tabs.length) throw new Error('Incomplete native layout')
  const activeSlotId = layout.activeSlotId == null ? null : text(layout.activeSlotId)
  const focusedCellId = layout.focusedCellId == null ? null : text(layout.focusedCellId)
  if (activeSlotId !== null && !slotIds.has(activeSlotId)) throw new Error('Invalid active native slot')
  if (focusedCellId !== null && !leafIds.has(focusedCellId)) throw new Error('Invalid focused native cell')
  const leaves = (node: BrowserShellPersistedTabLayoutNode): Array<{ id: string; tabId: string }> => node.kind === 'leaf' ? [node] : node.children.flatMap(leaves)
  const nativeActiveSlot = slots.find(slot => slot.id === activeSlotId)
  if (tabs.length && (!nativeActiveSlot || !leaves(nativeActiveSlot.root).some(leaf => leaf.id === focusedCellId && leaf.tabId === activeTabId))) {
    throw new Error('Inconsistent native layout focus')
  }

  // Keep application policy outside the generic Electron capture: owned agent
  // tabs and transient agent groups are not part of the user's restored window.
  const keptTabs = tabs.filter(tab => !excludedBrowserTabIds.has(integer(tab.browserTabId, 1)))
  const keptIds = new Set(keptTabs.map(tab => tab.id))
  const keptGroups = groups.filter(group => groupAnnotation(group.metadata)?.kind !== 'agent')
    .map(group => ({ ...group, tabIds: group.tabIds.filter(id => keptIds.has(id)) }))
    .filter(group => group.tabIds.length || group.preserveWhenEmpty)
  const keptGroupIds = new Set(keptGroups.map(group => group.id))
  for (const tab of keptTabs) {
    if (tab.groupId && !keptGroupIds.has(tab.groupId)) delete tab.groupId
    if (tab.openerTabId && !keptIds.has(tab.openerTabId)) delete tab.openerTabId
  }
  // Pruning exclusions is a persistence projection only, never a live mutation.
  const prune = (node: BrowserShellPersistedTabLayoutNode): BrowserShellPersistedTabLayoutNode | null => {
    if (node.kind === 'leaf') return keptIds.has(node.tabId) ? node : null
    const retained = node.children.flatMap((child, index) => {
      const retained = prune(child)
      return retained ? [{ node: retained, size: node.sizes?.[index] }] : []
    })
    if (!retained.length) return null
    if (retained.length === 1) return retained[0].node
    return { ...node, children: retained.map(child => child.node),
      ...(node.sizes ? { sizes: retained.map(child => {
        if (child.size === undefined) throw new Error('Missing native split size')
        return child.size
      }) } : {}) }
  }
  const keptSlots = slots.flatMap(slot => { const root = prune(slot.root); return root ? [{ ...slot, root }] : [] })
  const keptActive = activeTabId !== null && keptIds.has(activeTabId) ? activeTabId : keptTabs[0]?.id ?? null
  const activeSlot = keptSlots.find(slot => leaves(slot.root).some(leaf => leaf.tabId === keptActive))
  const focused = activeSlot && leaves(activeSlot.root).find(leaf => leaf.tabId === keptActive)
  return {
    version: 3, tabs: keptTabs, groups: keptGroups, activeTabId: keptActive,
    ...(keptSlots.length ? { layout: { slots: keptSlots,
      activeSlotId: keptTabs.length === tabs.length ? activeSlotId : activeSlot?.id ?? null,
      focusedCellId: keptTabs.length === tabs.length ? focusedCellId : focused?.id ?? null } } : {}),
  }
}
