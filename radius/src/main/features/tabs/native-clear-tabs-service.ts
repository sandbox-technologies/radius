import type { WindowCapability, BrowserWindowCommand, BrowserWindowModel } from '@inspector/browser-runtime'
import type { NativeClosePlan } from '@inspector/browser-runtime/electron'

export interface NativeClearTabsWindow {
  getBrowserTabModelSnapshot(): BrowserWindowModel
  getBrowserTabCloseAllPlan(excludedGroupIds: number[]): NativeClosePlan | null
}

export function requireNativeClearTabsWindow(value: unknown): NativeClearTabsWindow {
  if (!value || typeof value !== 'object') throw Error('Native clear-tabs window is unavailable')
  for (const method of ['getBrowserTabModelSnapshot', 'getBrowserTabCloseAllPlan']) {
    if (typeof (value as Record<string, unknown>)[method] !== 'function') throw Error(`Electron fork is missing ${method}`)
  }
  return value as NativeClearTabsWindow
}

/** Radius protects product-pinned groups; Chromium chooses tab order and pins. */
export class NativeClearTabsService implements WindowCapability {
  private disposed = false
  constructor(private readonly window: NativeClearTabsWindow,
    private readonly executeClose: (command: BrowserWindowCommand) => Promise<unknown>) {}

  async execute(command: string, argument: unknown): Promise<unknown> {
    if (this.disposed) throw Error('Clear-tabs capability is disposed')
    const recentOnly = command === 'clear-recent'
    if (!recentOnly && command !== 'clear') throw Error('Unsupported tab policy command')
    let expectedRevision: number | undefined
    if (argument !== undefined) {
      if (!argument || typeof argument !== 'object' || Array.isArray(argument)
        || Object.keys(argument).some(key => key !== 'expectedRevision')) throw Error('Invalid clear-tabs request')
      const value = (argument as { expectedRevision?: unknown }).expectedRevision
      if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)) throw Error('Invalid clear-tabs revision')
      expectedRevision = value as number | undefined
    }
    const model = this.window.getBrowserTabModelSnapshot()
    if (expectedRevision !== undefined && expectedRevision !== model.revision) throw Error('Clear-tabs revision is stale')
    const excluded = new Set(model.groups.filter(group => {
      if (recentOnly) return true
      const metadata = JSON.parse(group.metadataJson || '{}')
      if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) throw Error('Invalid native group metadata')
      return metadata.radius?.group?.pinned === true
    }).map(group => group.id))
    const plan = this.window.getBrowserTabCloseAllPlan([...excluded])
    if (!plan || !Array.isArray(plan.tabIds) || plan.tabIds.length > 1000
      || plan.tabIds.some(id => !Number.isSafeInteger(id) || id <= 0 || id > 0x7fff_ffff)
      || new Set(plan.tabIds).size !== plan.tabIds.length
      || typeof plan.expectedModelRevision !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(plan.expectedModelRevision)
      || BigInt(plan.expectedModelRevision) > 0xffff_ffff_ffff_ffffn
      || !plan.expectedGroupMetadata || typeof plan.expectedGroupMetadata !== 'object' || Array.isArray(plan.expectedGroupMetadata)) throw Error('Invalid native clear-tabs plan')
    let metadataBytes = 0
    const encoder = new TextEncoder()
    for (const [id, metadata] of Object.entries(plan.expectedGroupMetadata)) {
      if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 0x7fff_ffff || typeof metadata !== 'string'
        || (metadataBytes += encoder.encode(metadata).length) > 1024 * 1024) throw Error('Invalid native group metadata fence')
    }
    // There is no await between the native read and plan. Reject inconsistent
    // native replies rather than silently dropping a protected/foreign target.
    const states = new Map(model.states.map(state => [state.id, state]))
    for (const id of plan.tabIds) {
      const state = states.get(id)
      if (!state || state.pinned || (recentOnly && state.groupId != null) || excluded.has(state.groupId ?? -1)) throw Error('Invalid protected clear-tabs target')
    }
    return this.executeClose({ type: 'close-tabs', tabIds: [...plan.tabIds],
      expectedModelRevision: plan.expectedModelRevision,
      expectedGroupMetadata: { ...plan.expectedGroupMetadata },
      ...(expectedRevision === undefined ? {} : { expectedRevision }) })
  }

  dispose(): void { this.disposed = true }
}
