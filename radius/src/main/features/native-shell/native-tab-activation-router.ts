import type {
  NativeBrowserShellCommandResult,
  NativeBrowserShellIntent,
  NativeBrowserShellState,
} from '@shared/native-shell/contracts'

/** Accept a native sidebar click without executing code in the host renderer. */
export class NativeTabActivationRouter {
  private readonly seen = new Set<string>()

  constructor(private readonly host: {
    current: () => NativeBrowserShellState | null
    activate: (handleId: number) => boolean
    acknowledge: (result: NativeBrowserShellCommandResult) => void
  }) {}

  dispatch(intent: Extract<NativeBrowserShellIntent, { action: 'activate-tab' | 'close-tab' }>): void {
    if (intent.action !== 'activate-tab') return
    const state = this.host.current()
    if (!state || state.shellId !== intent.shellId || this.seen.has(intent.commandId)) return
    this.seen.add(intent.commandId)
    if (this.seen.size > 2048) {
      for (const id of [...this.seen].slice(0, 1024)) this.seen.delete(id)
    }
    let status: NativeBrowserShellCommandResult['status'] = 'rejected'
    let message: string | null = 'This tab is no longer available in the browser window.'
    if (intent.protocolVersion === state.protocolVersion
      && intent.sourceRevision <= state.revision
      && intent.sourceNativeRevision <= state.nativeRevision
      && intent.sourceNativeLayoutRevision <= state.nativeLayoutRevision
      && state.tabs.some((tab) => tab.tabId === intent.tabId)) {
      try {
        if (this.host.activate(intent.tabId)) { status = 'accepted'; message = null }
      } catch (error) {
        status = 'failed'
        message = error instanceof Error ? error.message : String(error)
      }
    }
    if (!this.host.current()) return
    this.host.acknowledge({
      protocolVersion: intent.protocolVersion, shellId: intent.shellId, commandId: intent.commandId,
      sourceRevision: intent.sourceRevision, sourceNativeRevision: intent.sourceNativeRevision,
      sourceNativeLayoutRevision: intent.sourceNativeLayoutRevision,
      status, message, acceptedRevision: null, acceptedLayoutRevision: null,
    })
  }
}
