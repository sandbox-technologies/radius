import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { nativeProductGroups } from './tab-creation-policy'

export interface NativeWindowTransferCommand {
  sourceWindowId: number
  tabIds: number[]
  activeTabId: number
  index?: number
  expectedSourceRevision: number
  expectedRevision: number
}
export interface WindowTransferOwner {
  id: number
  profileId(): string
  read(): BrowserWindowModel
  authorize(): () => boolean
  transfer?(command: NativeWindowTransferCommand): {
    success: boolean; error: string; revision?: number; layoutRevision?: number; sourceRevision?: number
  }
}
export interface WindowTransferPort {
  source: WindowTransferOwner
  target(id: number): WindowTransferOwner | null
  excludedTabIds(): ReadonlySet<number>
}

export function requireNativeTransferWindow(value: unknown): {
  getBrowserTabModelSnapshot(): BrowserWindowModel
  transferBrowserTabs: NonNullable<WindowTransferOwner['transfer']>
} {
  if (!value || typeof value !== 'object' || !('getBrowserTabModelSnapshot' in value)
    || typeof value.getBrowserTabModelSnapshot !== 'function' || !('transferBrowserTabs' in value)
    || typeof value.transferBrowserTabs !== 'function') throw Error('The Electron fork must provide BrowserWindow.transferBrowserTabs()')
  return value as { getBrowserTabModelSnapshot(): BrowserWindowModel; transferBrowserTabs: NonNullable<WindowTransferOwner['transfer']> }
}

/** Radius policy only. Chromium owns both windows' order, groups and layout. */
export class WindowTransferService {
  private disposed = false
  constructor(private readonly port: WindowTransferPort) {}
  dispose(): void { this.disposed = true }
  async execute(command: string, argument: unknown): Promise<unknown> {
    return this.commit(command, argument)
  }
  /** Synchronous main-only entry for Chromium extension window creation. */
  commit(command: string, argument: unknown): unknown {
    if (this.disposed) throw Error('The window transfer service is disposed')
    const receiving = command === 'receive'
    if ((!receiving && command !== 'transfer') || !argument || typeof argument !== 'object' || Array.isArray(argument)) throw Error('Invalid window transfer')
    const value = argument as Record<string, unknown>
    const ownerKey = receiving ? 'sourceWindowId' : 'targetWindowId'
    if (Object.keys(value).some(key => ![ownerKey, 'tabIds', 'activeTabId', 'index', 'expectedRevision',
      receiving ? 'expectedSourceRevision' : 'expectedTargetRevision'].includes(key))
      || !Number.isSafeInteger(value[ownerKey]) || Number(value[ownerKey]) <= 0
      || !Array.isArray(value.tabIds) || value.tabIds.length === 0 || value.tabIds.length > 1000
      || value.tabIds.some(id => !Number.isSafeInteger(id) || id <= 0)
      || new Set(value.tabIds).size !== value.tabIds.length
      || !Number.isSafeInteger(value.activeTabId) || !value.tabIds.includes(value.activeTabId)
      || value.index !== undefined && (!Number.isSafeInteger(value.index) || Number(value.index) < 0)) throw Error('Invalid window transfer')
    const other = this.port.target(Number(value[ownerKey]))
    const source = receiving ? other : this.port.source, target = receiving ? this.port.source : other
    if (!source || !target || target.id === source.id) throw Error('The transfer window is unavailable')
    const sourceAllowed = source.authorize(), targetAllowed = target.authorize()
    const profile = source.profileId()
    const current = () => !this.disposed && sourceAllowed() && targetAllowed()
      && source.profileId() === profile && target.profileId() === profile
    if (!profile || !current()) throw Error('Both transfer windows must be authorized in the same profile')
    const from = source.read(), to = target.read(), ids = value.tabIds as number[]
    const sourceRevision = receiving ? value.expectedSourceRevision : value.expectedRevision
    const targetRevision = receiving ? value.expectedRevision : value.expectedTargetRevision
    if (!Number.isSafeInteger(sourceRevision) || sourceRevision !== from.revision
      || !Number.isSafeInteger(targetRevision) || targetRevision !== to.revision) throw Error('The native window transfer is stale')
    if (value.index !== undefined && Number(value.index) > to.ids.length) throw Error('Invalid native transfer insertion index')
    const wanted = new Set(ids), excluded = this.port.excludedTabIds()
    if (ids.some(id => excluded.has(id)) || JSON.stringify(from.ids.filter(id => wanted.has(id))) !== JSON.stringify(ids)) {
      throw Error('The transferred tabs are not an eligible native source block')
    }
    // A managed collection can travel as a whole, never be silently dissolved.
    if (nativeProductGroups(from).some(group => group.managed && group.tabIds.some(id => wanted.has(id))
      && (group.tabIds.length !== ids.length || group.tabIds.some(id => !wanted.has(id))))) {
      throw Error('A managed group must transfer as its complete native collection')
    }
    if (typeof target.transfer !== 'function') throw Error('The Electron fork must provide BrowserWindow.transferBrowserTabs()')
    if (!current()) throw Error('Window transfer authorization changed')
    const result = target.transfer({ sourceWindowId: source.id, tabIds: [...ids], activeTabId: Number(value.activeTabId),
      ...(value.index === undefined ? {} : { index: Number(value.index) }),
      expectedSourceRevision: from.revision, expectedRevision: to.revision })
    if (!result.success) throw Error(result.error || 'Native window transfer was rejected')
    if (!Number.isSafeInteger(result.revision) || !Number.isSafeInteger(result.layoutRevision)
      || !Number.isSafeInteger(result.sourceRevision)) throw Error('Native transfer committed without valid revision receipts')
    return { nativeCommitted: true, tabIds: [...ids], targetWindowId: target.id,
      revision: result.revision, layoutRevision: result.layoutRevision, sourceRevision: result.sourceRevision }
  }
}
