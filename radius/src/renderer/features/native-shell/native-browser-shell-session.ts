import type {
  NativeBrowserShellCommandResult,
  NativeBrowserShellIntent,
  NativeBrowserShellState,
} from '@shared/native-shell/contracts'
import { getMainWindowClient, isMainOwnedWindow } from '@renderer/browser-runtime/window-session'
import type { NativeBrowserShellIntentDispatchOutcome } from './native-browser-shell-intents'
import {
  isExpectedNativeCommandRejection,
  nativeCommandFailureEvent,
  type NativeCommandFailureEvent,
} from './native-command-failure'
import {
  closeDiagnosticError,
  readNativeCloseDiagnostics,
  rendererTabCloseDiagnostics,
  summarizeCloseShell,
} from '../tabs/runtime/tab-close-diagnostics'
import {
  isNativeTabCloseIntent,
  summarizeNativeCommand,
  type NativeTabCloseCommandTrace,
  type NativeTabCloseFailure,
} from './native-tab-close-failure'

type CloseCommandContext = {
  command: NativeTabCloseCommandTrace
  before: ReturnType<typeof summarizeCloseShell>
  closeAttemptSequenceAtDispatch: number
  targetTabIds: readonly number[]
}

const MAX_REMEMBERED_COMMAND_IDS = 2_048
const COMMAND_ID_TRIM_COUNT = 1_024
let rendererShellId: string | null = null

function publishNativeCommandResultForTests(detail: Record<string, unknown>): void {
  if (typeof window === 'undefined' || !window.browserShell.isTestBridgeEnabled) return
  window.dispatchEvent(new CustomEvent('browser-shell:native-command-result', { detail }))
}

export function getRendererNativeBrowserShellId(): string {
  if (isMainOwnedWindow()) {
    const shellId = getMainWindowClient().getSnapshot().sessionId
    if (!shellId) throw Error('Main window session did not supply its stable identity')
    return shellId
  }
  if (rendererShellId) return rendererShellId
  const suffix = typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}:${Math.random().toString(36).slice(2)}`
  rendererShellId = `native-browser-shell:${suffix}`
  return rendererShellId
}

export interface NativeBrowserShellTransport {
  acknowledgeCommand: (result: NativeBrowserShellCommandResult) => Promise<boolean>
  hide: (shellId: string) => Promise<boolean>
  onIntent: (listener: (intent: NativeBrowserShellIntent) => void) => () => void
  show: (state: NativeBrowserShellState) => Promise<boolean>
  update: (state: NativeBrowserShellState) => Promise<boolean>
  reportCloseFailure?: (failure: NativeTabCloseFailure) => void
  reportCommandFailure?: (event: NativeCommandFailureEvent) => void
}

export interface NativeBrowserShellSessionOptions {
  shellId: string
  getState: () => NativeBrowserShellState
  onIntent: (
    intent: NativeBrowserShellIntent,
  ) => Promise<NativeBrowserShellIntentDispatchOutcome>
  onUnavailable: (reason: string) => void
  onWillHide?: () => void
}

export interface NativeBrowserShellSessionBinding {
  onIntent: (
    intent: NativeBrowserShellIntent,
  ) => Promise<NativeBrowserShellIntentDispatchOutcome>
  onUnavailable: (reason: string) => void
  onWillHide?: () => void
  state: NativeBrowserShellState
}

/**
 * Framework-independent native-shell transport session.
 *
 * This owns attachment, intent revision fencing, command de-duplication,
 * acknowledgements, and teardown. It deliberately reads snapshots through a
 * callback and never becomes another browser-state store. React is currently
 * one lifecycle client; the eventual AppKit application host can own the same
 * session contract without inheriting a component state machine.
 */
export class NativeBrowserShellSession {
  private active = false
  private generation = 0
  private shown = false
  private unavailable = false
  private submittedState: string | null = null
  private updateInFlight = false
  private pendingPublication: Promise<void> = Promise.resolve()
  private unsubscribeIntent: (() => void) | null = null
  private readonly recentCommands: NativeTabCloseCommandTrace[] = []
  private readonly handledIntentIds = {
    ordered: [] as string[],
    seen: new Set<string>(),
  }

  constructor(
    private readonly transport: NativeBrowserShellTransport,
    private readonly options: NativeBrowserShellSessionOptions,
  ) {}

  start(): void {
    if (this.active) return
    this.active = true
    this.shown = false
    this.unavailable = false
    this.submittedState = null
    this.updateInFlight = false
    this.handledIntentIds.ordered.length = 0
    this.handledIntentIds.seen.clear()
    const generation = ++this.generation
    this.unsubscribeIntent = this.transport.onIntent((intent) => {
      this.handleIntent(intent)
    })

    const initialState = this.currentState()
    this.submittedState = JSON.stringify(initialState)
    this.pendingPublication = this.transport.show(initialState)
      .then((shown) => {
        if (!this.isCurrent(generation)) return
        this.shown = shown
        if (!shown) {
          this.reportUnavailable('The native browser shell could not attach to this window.')
          return
        }
        this.publishState()
      })
      .catch((error: unknown) => {
        if (!this.isCurrent(generation)) return
        this.reportUnavailable(error instanceof Error ? error.message : String(error))
      })
  }

  publishState(): void {
    if (!this.active || this.unavailable || !this.shown) return
    // Send the leading update immediately. While it crosses IPC, retain no
    // queue of obsolete snapshots; completion reads the latest authority.
    // Commands/acknowledgments do not wait for this presentation channel.
    if (this.updateInFlight) return
    const state = this.currentState()
    const signature = JSON.stringify(state)
    if (signature === this.submittedState) return
    this.submittedState = signature
    this.updateInFlight = true
    const generation = this.generation
    this.pendingPublication = this.transport.update(state)
      .then((updated) => {
        if (!this.isCurrent(generation)) return
        this.updateInFlight = false
        if (!updated) {
          this.reportUnavailable('The native browser shell could not apply its latest state.')
          return
        }
        this.publishState()
      })
      .catch((error: unknown) => {
        if (!this.isCurrent(generation)) return
        this.updateInFlight = false
        this.reportUnavailable(error instanceof Error ? error.message : String(error))
      })
  }

  /** Wait until AppKit has applied the latest coalesced target state. */
  async flush(): Promise<boolean> {
    const generation = this.generation
    this.publishState()
    while (this.isCurrent(generation)) {
      const pending = this.pendingPublication
      await pending
      if (!this.isCurrent(generation)) return false
      if (pending === this.pendingPublication) return this.shown && !this.unavailable
    }
    return false
  }

  stop(): void {
    if (!this.active) return
    this.active = false
    this.generation += 1
    this.unsubscribeIntent?.()
    this.unsubscribeIntent = null
    this.options.onWillHide?.()
    this.shown = false
    void this.transport.hide(this.options.shellId)
  }

  private currentState(): NativeBrowserShellState {
    const state = this.options.getState()
    if (state.shellId !== this.options.shellId) {
      throw new Error(
        `Native browser shell session ${this.options.shellId} received state for ${state.shellId}.`,
      )
    }
    return state
  }

  private isCurrent(generation: number): boolean {
    return this.active && this.generation === generation
  }

  private reportUnavailable(reason: string): void {
    if (this.unavailable) return
    this.unavailable = true
    this.options.onUnavailable(reason)
  }

  private acknowledge(
    intent: NativeBrowserShellIntent,
    status: NativeBrowserShellCommandResult['status'],
    acceptedRevision: number | null,
    acceptedLayoutRevision: number | null,
    message: string | null,
    closeContext?: CloseCommandContext,
    error?: unknown,
  ): void {
    const result: NativeBrowserShellCommandResult = {
      protocolVersion: intent.protocolVersion,
      shellId: intent.shellId,
      commandId: intent.commandId,
      sourceRevision: intent.sourceRevision,
      sourceNativeRevision: intent.sourceNativeRevision,
      sourceNativeLayoutRevision: intent.sourceNativeLayoutRevision,
      status,
      acceptedRevision,
      acceptedLayoutRevision,
      message,
    }
    let failure: NativeTabCloseFailure | undefined
    if (closeContext && status !== 'accepted') {
      failure = {
        schemaVersion: 1,
        shellId: intent.shellId,
        command: { ...closeContext.command, status },
        result: { ...result, message: message === null ? null : closeDiagnosticError(message).message },
        durationMs: Date.now() - closeContext.command.receivedAt,
        before: closeContext.before,
        after: this.active ? summarizeCloseShell(this.currentState(), closeContext.targetTabIds) : null,
        ...(error === undefined ? {} : { error: closeDiagnosticError(error) }),
        recentCommands: this.recentCommands.map((command) => ({ ...command })),
        closeAttemptSequenceAtDispatch: closeContext.closeAttemptSequenceAtDispatch,
        closeAttempts: rendererTabCloseDiagnostics.snapshot(),
      }
    }
    void this.transport.acknowledgeCommand(result).then((acknowledged) => {
      // Unknown/obsolete acknowledgements must not create incidents. Preserve
      // the richer existing close report without sending a duplicate event.
      if (!acknowledged) return
      if (failure) this.transport.reportCloseFailure?.(failure)
      else if (status !== 'accepted' && !isExpectedNativeCommandRejection(intent, result)) {
        const state = this.active ? this.currentState() : undefined
        this.transport.reportCommandFailure?.(nativeCommandFailureEvent(intent, result, state))
      }
    }).catch((error: unknown) => {
      console.warn('[native-shell] command acknowledgement/reporting failed', error)
    })
  }

  private handleIntent(intent: NativeBrowserShellIntent): void {
    if (!this.active || intent.shellId !== this.options.shellId) return
    if (this.handledIntentIds.seen.has(intent.commandId)) return
    this.handledIntentIds.seen.add(intent.commandId)
    this.handledIntentIds.ordered.push(intent.commandId)
    if (this.handledIntentIds.ordered.length > MAX_REMEMBERED_COMMAND_IDS) {
      for (const commandId of this.handledIntentIds.ordered.splice(0, COMMAND_ID_TRIM_COUNT)) {
        this.handledIntentIds.seen.delete(commandId)
      }
    }
    const latestState = this.currentState()
    const command: NativeTabCloseCommandTrace = {
      ...summarizeNativeCommand(intent), receivedAt: Date.now(), status: 'pending',
    }
    const targetTabIds = 'tabId' in intent ? [intent.tabId] : intent.action === 'group-command'
      ? latestState.tabGroups.find((group) => group.id === intent.groupId)?.tabIds ?? [] : []
    const closeContext = isNativeTabCloseIntent(intent) ? {
      command,
      before: summarizeCloseShell(latestState, targetTabIds),
      targetTabIds,
      closeAttemptSequenceAtDispatch: rendererTabCloseDiagnostics.sequence,
    } : undefined
    if (
      intent.sourceRevision > latestState.revision ||
      intent.sourceNativeRevision > latestState.nativeRevision ||
      intent.sourceNativeLayoutRevision > latestState.nativeLayoutRevision
    ) {
      command.status = 'future-snapshot'
      this.acknowledge(
        intent,
        'rejected',
        null,
        null,
        'The native command was based on a future snapshot.',
        closeContext,
      )
      return
    }

    if (intent.action !== 'hover-tab' && intent.action !== 'leave-tab') {
      this.recentCommands.push(command)
      if (this.recentCommands.length > 30) this.recentCommands.shift()
    }

    // Keep dispatch synchronous, while routing synchronous throws through the
    // same failure acknowledgement as rejected promises.
    let dispatch: Promise<NativeBrowserShellIntentDispatchOutcome>
    try {
      dispatch = this.options.onIntent(intent)
    } catch (error) {
      dispatch = Promise.reject(error)
    }
    void dispatch
      .then((outcome) => {
        command.status = outcome.status
        publishNativeCommandResultForTests({
          action: intent.action,
          commandId: intent.commandId,
          sourceRevision: intent.sourceRevision,
          sourceNativeRevision: intent.sourceNativeRevision,
          sourceNativeLayoutRevision: intent.sourceNativeLayoutRevision,
          ...outcome,
        })
        this.acknowledge(
          intent,
          outcome.status,
          outcome.acceptedRevision,
          outcome.acceptedLayoutRevision,
          outcome.message,
          closeContext,
        )
      })
      .catch((error: unknown) => {
        command.status = 'failed'
        publishNativeCommandResultForTests({
          action: intent.action,
          commandId: intent.commandId,
          status: 'failed',
          message: error instanceof Error ? error.message : String(error),
        })
        this.acknowledge(
          intent,
          'failed',
          null,
          null,
          error instanceof Error ? error.message : String(error),
          closeContext,
          error,
        )
      })
  }
}

/**
 * Renderer-window owner for the native shell transport session. React may
 * publish changing compatibility inputs, but it no longer constructs or keeps
 * the session itself. A lifecycle-key change replaces the transport session;
 * ordinary snapshot/action changes update the current binding in place.
 */
export class NativeBrowserShellSessionController {
  private binding: NativeBrowserShellSessionBinding | null = null
  private bindingKey: string | null = null
  private session: NativeBrowserShellSession | null = null

  constructor(private readonly transport: NativeBrowserShellTransport) {}

  flush(): Promise<boolean> {
    return this.session?.flush() ?? Promise.resolve(false)
  }

  update(binding: NativeBrowserShellSessionBinding): void {
    const bindingKey = binding.state.shellId
    if (this.session && this.bindingKey === bindingKey) {
      // Presentation adapters may have independent local revision counters.
      // A same-window handoff must never regress the native transport revision
      // or force a hide/show cycle just to reset its counter.
      const revision = Math.max(binding.state.revision, this.binding?.state.revision ?? 0)
      this.binding = revision === binding.state.revision ? binding : {
        ...binding, state: { ...binding.state, revision },
      }
      this.session.publishState()
      return
    }

    this.session?.stop()
    this.binding = binding
    this.bindingKey = bindingKey
    this.session = new NativeBrowserShellSession(this.transport, {
      shellId: binding.state.shellId,
      getState: () => this.currentBinding().state,
      onIntent: (intent) => this.currentBinding().onIntent(intent),
      onUnavailable: (reason) => this.currentBinding().onUnavailable(reason),
      onWillHide: () => this.currentBinding().onWillHide?.(),
    })
    this.session.start()
  }

  stop(): void {
    this.session?.stop()
    this.session = null
    this.binding = null
    this.bindingKey = null
  }

  private currentBinding(): NativeBrowserShellSessionBinding {
    if (!this.binding) throw new Error('The native browser shell session is not bound.')
    return this.binding
  }
}

let windowNativeBrowserShellSessionController: NativeBrowserShellSessionController | null = null

export function getWindowNativeBrowserShellSessionController(): NativeBrowserShellSessionController {
  if (!windowNativeBrowserShellSessionController) {
    windowNativeBrowserShellSessionController = new NativeBrowserShellSessionController(
      createWindowNativeBrowserShellTransport(),
    )
  }
  return windowNativeBrowserShellSessionController
}

export function createWindowNativeBrowserShellTransport(): NativeBrowserShellTransport {
  return {
    reportCommandFailure: (event) => {
      void import('@renderer/lib/observability/native-command-failure')
        .then(({ reportNativeCommandFailure }) => reportNativeCommandFailure(event))
        .catch((error: unknown) => {
          console.warn('[native-shell] could not report command failure', error)
        })
    },
    reportCloseFailure: (failure) => {
      // Read native authority only after AppKit has acknowledged the failure.
      // It is deliberately separate from the possibly stale renderer snapshot.
      const report: NativeTabCloseFailure = {
        ...failure,
        native: readNativeCloseDiagnostics(
          () => {
            if (!window.webContents) throw new Error('Native WebContents namespace is unavailable')
            return window.webContents.getCurrentWindowSnapshot()
          },
          failure.command.tabId === undefined
            ? failure.before.targets.map((target) => target.tabId)
            : [failure.command.tabId],
        ),
      }
      void import('@renderer/lib/observability/tab-close-failure')
        .then(({ reportNativeTabCloseFailure }) => reportNativeTabCloseFailure(report))
        .catch((error: unknown) => {
          console.warn('[native-shell] could not report tab close failure', error)
        })
    },
    acknowledgeCommand: (result) => (
      window.browserShell.acknowledgeNativeBrowserShellCommand(result)
    ),
    hide: (shellId) => window.browserShell.hideNativeBrowserShell(shellId),
    onIntent: (listener) => window.browserShell.onNativeBrowserShellIntent(listener),
    show: (state) => window.browserShell.showNativeBrowserShell(state),
    update: (state) => window.browserShell.updateNativeBrowserShell(state),
  }
}
