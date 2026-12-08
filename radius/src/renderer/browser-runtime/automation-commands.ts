import { getMainWindowClient } from './window-session'
import type { MainAutomationCommands } from '../features/tabs/automation/tab-automation-adapter'

const fence = (expectedRevision?: number) => expectedRevision === undefined ? {} : { expectedRevision }
const group = async (command: string, argument: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const result = await getMainWindowClient().execute({ type: 'capability', capability: 'tab-groups', command, argument })
  if (!result || typeof result !== 'object' || Array.isArray(result)) throw Error('Invalid main group receipt')
  return result as Record<string, unknown>
}

/** Loaded with automation, not with the cold window-session entry point. */
export const mainAutomationCommands: MainAutomationCommands = {
  async split(input) {
    const result = await getMainWindowClient().execute({ type: 'capability', capability: 'splits', command: 'split', argument: input }) as { success?: unknown } | null
    if (result?.success !== true) throw Error('Invalid main split receipt')
  },
  async openSplit(input) {
    const result = await getMainWindowClient().execute({ type: 'capability', capability: 'splits', command: 'open-url', argument: input }) as { tabId?: unknown } | null
    const tabId = result?.tabId
    if (typeof tabId !== 'number' || !Number.isSafeInteger(tabId) || tabId <= 0) throw Error('Invalid main split creation receipt')
    return tabId
  },
  async createGroup(tabId, name, expectedRevision) {
    const result = await group('create', { tabId, name, ...fence(expectedRevision) })
    if (typeof result.groupId !== 'string' || !result.groupId || !Number.isSafeInteger(result.nativeGroupId)
      || Number(result.nativeGroupId) <= 0) throw Error('Invalid main group creation receipt')
    return result.groupId
  },
  async renameGroup(groupId, name, expectedRevision) {
    const result = await group('rename', { groupId, name, ...fence(expectedRevision) })
    if (typeof result.groupId !== 'string' || !result.groupId
      || result.warning !== undefined && (typeof result.warning !== 'string' || !result.warning)
      || result.nativeCommitted === false && !result.warning) throw Error('Invalid main group rename receipt')
    return typeof result.warning === 'string' ? { warning: result.warning } : {}
  },
  async joinGroup(tabId, groupId, index, expectedRevision) {
    const result = await group('join', { tabId, groupId, ...(index === undefined ? {} : { tabIndex: index }), ...fence(expectedRevision) })
    if (result.tabId !== tabId || result.accepted !== true || typeof result.groupId !== 'string') throw Error('Invalid main membership receipt')
  },
  async ungroup(tabId, expectedRevision) {
    const result = await group('ungroup-tab', { tabId, ...fence(expectedRevision) })
    if (result.clearedEditingGroupId !== null && typeof result.clearedEditingGroupId !== 'string') throw Error('Invalid main ungroup receipt')
  },
  async focus(tabId, expectedRevision) {
    const result = await getMainWindowClient().execute({ type: 'select', target: { kind: 'tab', tabId }, ...fence(expectedRevision) }) as { success?: unknown; activeTabId?: unknown } | null
    if (result?.success !== true || result.activeTabId !== tabId) throw Error('Invalid main selection receipt')
  },
  async navigate(tabId, url, expectedRevision) {
    const result = await getMainWindowClient().execute({ type: 'navigate', tabId, url, ...fence(expectedRevision) }) as { accepted?: unknown; tabId?: unknown } | null
    if (result?.accepted !== true || result.tabId !== tabId) throw Error('Invalid main navigation receipt')
  },
  async close(tabIds, expectedRevision) {
    const result = await getMainWindowClient().execute({ type: 'close-tabs', tabIds, ...fence(expectedRevision) }) as { closedTabIds?: unknown } | null
    if (!Array.isArray(result?.closedTabIds) || result.closedTabIds.some(id => !tabIds.includes(id))
      || new Set(result.closedTabIds).size !== result.closedTabIds.length) throw Error('Invalid main close receipt')
    return { closedTabIds: result.closedTabIds as number[] }
  },
  async separate(tabId, expectedRevision, expectedLayoutRevision) {
    const result = await getMainWindowClient().execute({ type: 'capability', capability: 'splits', command: 'separate',
      argument: { tabId, expectedRevision, expectedLayoutRevision } }) as { success?: unknown } | null
    if (result?.success !== true) throw Error('Invalid main split separation receipt')
  },
}
