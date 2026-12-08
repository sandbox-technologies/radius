import { ipcMain, type IpcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { DEFAULT_MAX_BATCH_CHARS } from './terminal-output-batcher'
import {
  TERMINAL_EVENT_SUBSCRIBE_CHANNEL, TERMINAL_EVENT_UNSUBSCRIBE_CHANNEL,
  TERMINAL_LIST_CHANNEL, TERMINAL_OUTPUT_PAUSED_CHANNEL, TERMINAL_RESIZE_CHANNEL,
  TERMINAL_RUN_PROJECT_SCRIPT_CHANNEL, TERMINAL_START_CHANNEL, TERMINAL_STOP_CHANNEL,
  TERMINAL_STOP_SESSION_CHANNEL, TERMINAL_WRITE_CHANNEL,
  terminalDataChannel, terminalStateChannel,
} from '@shared/terminal/contracts'

type Port = Pick<IpcMain, 'handle' | 'on'>
type Invoke = Parameters<IpcMain['handle']>[1]
type Listener = Parameters<IpcMain['on']>[1]
export interface TerminalIpcRuntime {
  register(port: Port): void
  stopAll(): void
  hasActiveProject(path: string): boolean
  stopProject(path: string): Promise<{ stoppedCount: number; remainingCount: number }>
  observe?(channel: string, emit: (payload: unknown) => void, replayCursor?: number): () => void
}

const commands = [TERMINAL_START_CHANNEL, TERMINAL_WRITE_CHANNEL, TERMINAL_RESIZE_CHANNEL,
  TERMINAL_OUTPUT_PAUSED_CHANNEL, TERMINAL_RUN_PROJECT_SCRIPT_CHANNEL, TERMINAL_STOP_CHANNEL,
  TERMINAL_STOP_SESSION_CHANNEL, TERMINAL_LIST_CHANNEL]
const events = [TERMINAL_EVENT_SUBSCRIBE_CHANNEL, TERMINAL_EVENT_UNSUBSCRIBE_CHANNEL]

/** Boot installs descriptions/routes only. A terminal request owns first load. */
export function createLazyTerminalIpc(
  port: Port,
  load: () => Promise<TerminalIpcRuntime>,
  report: (error: unknown) => void = console.error,
) {
  const handlers = new Map<string, Invoke>()
  const listeners = new Map<string, Listener>()
  let runtime: TerminalIpcRuntime | undefined
  let pending: Promise<void> | undefined
  let registered = false
  let stopped = false
  let stopping: Promise<void> | undefined
  let lateStopError: unknown
  const documents = new Map<WebContents, { live: boolean; pending: number; dispose(): void }>()

  const ready = (): Promise<void> => {
    if (stopped) return Promise.reject(Error('Terminal runtime is stopped'))
    if (runtime) return Promise.resolve()
    if (!pending) {
      const attempt = Promise.resolve().then(() => {
        if (stopped) throw Error('Terminal runtime is stopped')
        return load()
      }).then(loaded => {
        if (stopped) {
          try { loaded.stopAll() } catch (error) { lateStopError = error; throw error }
          throw Error('Terminal runtime is stopped')
        }
        const nextHandlers = new Map<string, Invoke>()
        const nextListeners = new Map<string, Listener>()
        try {
          loaded.register({
            handle(channel, handler) {
              if (!commands.includes(channel) || nextHandlers.has(channel)) throw Error('Unexpected terminal command')
              nextHandlers.set(channel, handler)
            },
            on(channel, listener) {
              if (!events.includes(channel) || nextListeners.has(channel)) throw Error('Unexpected terminal event')
              nextListeners.set(channel, listener)
              return this as IpcMain
            },
          })
          if (nextHandlers.size !== commands.length || nextListeners.size !== events.length) {
            throw Error('Incomplete terminal IPC runtime')
          }
        } catch (error) { loaded.stopAll(); throw error }
        for (const [channel, handler] of nextHandlers) handlers.set(channel, handler)
        for (const [channel, listener] of nextListeners) listeners.set(channel, listener)
        runtime = loaded
      })
      pending = attempt
      void attempt.catch(() => { if (pending === attempt) pending = undefined })
    }
    return pending
  }

  const dispatch = async (event: IpcMainEvent | IpcMainInvokeEvent, run: () => unknown) => {
    const sender = event.sender
    if (stopped || sender.isDestroyed()) throw Error('Terminal requester is no longer available')
    if (event.senderFrame !== sender.mainFrame) throw Error('Terminal requests require the owning document')
    // Loading is a new async boundary: an old document cannot acquire a PTY
    // after reload/crash. Same-document changes and cancelled navigations keep
    // the request alive, matching the existing terminal view-lease contract.
    let document = documents.get(sender)
    if (!document) {
      const next = { live: true, pending: 0, dispose: () => {
        sender.removeListener('did-navigate', invalidate)
        sender.removeListener('render-process-gone', invalidate)
        sender.removeListener('destroyed', invalidate)
        if (documents.get(sender) === next) documents.delete(sender)
      } }
      const invalidate = () => { next.live = false; next.dispose() }
      document = next
      documents.set(sender, next)
      sender.once('did-navigate', invalidate)
      sender.once('render-process-gone', invalidate)
      sender.once('destroyed', invalidate)
    }
    document.pending++
    try {
      await ready()
      if (!document.live || stopped || sender.isDestroyed()) throw Error('Terminal requester is no longer available')
      return run()
    } finally {
      if (--document.pending === 0) document.dispose()
    }
  }

  return {
    invoke(sender: WebContents, channel: string, request: unknown, current: () => boolean): Promise<unknown> {
      if (!commands.includes(channel) || !current()) return Promise.reject(Error('Terminal capability is not authorized'))
      const event = { sender, senderFrame: sender.mainFrame } as IpcMainInvokeEvent
      return dispatch(event, () => {
        if (!current()) throw Error('Terminal capability is no longer authorized')
        const handler = handlers.get(channel)
        if (!handler) throw Error('Terminal command is not registered')
        return handler(event, request)
      })
    },
    async observe(sender: WebContents, channel: string, emit: (payload: unknown) => void, current: () => boolean, replayCursor?: number): Promise<() => void> {
      if (!/^browser-shell:terminal:(data|state):.+$/u.test(channel) || !current()) {
        throw Error('Terminal observation is not authorized')
      }
      const event = { sender, senderFrame: sender.mainFrame } as IpcMainInvokeEvent
      return dispatch(event, () => {
        if (!current() || !runtime?.observe) throw Error('Terminal observation is no longer available')
        return runtime.observe(channel, emit, replayCursor)
      }) as Promise<() => void>
    },
    workspace: {
      hasActiveProject: path => runtime?.hasActiveProject(path) ?? false,
      async stopProject(path) {
        // Existing first-use requests finish (or are rejected by the workspace
        // deletion guard) before its teardown checks the live terminal owner.
        await pending?.catch(() => {})
        return runtime?.stopProject(path) ?? { stoppedCount: 0, remainingCount: 0 }
      },
    },
    register() {
      if (registered || stopped) return
      registered = true
      for (const channel of commands) port.handle(channel, (event, ...args) => dispatch(event, () => {
        const handler = handlers.get(channel)
        if (!handler) throw Error('Terminal command is not registered')
        return handler(event, ...args)
      }))
      for (const channel of events) port.on(channel, (event, ...args) => {
        void dispatch(event, () => {
          const listener = listeners.get(channel)
          if (!listener) throw Error('Terminal event is not registered')
          return listener(event, ...args)
        }).catch(error => {
          try { report(error) } catch { /* Diagnostics cannot break event delivery. */ }
        })
      })
    },
    stop() {
      if (stopping) return stopping
      stopped = true
      stopping = (async () => {
        try {
          if (runtime) runtime.stopAll()
          // A late import is stopped by ready(), without dispatching a request.
          else await pending?.catch(() => {})
          if (lateStopError !== undefined) throw lateStopError
        } finally {
          handlers.clear()
          listeners.clear()
        }
      })()
      return stopping
    },
  }
}

const terminalIpc = createLazyTerminalIpc(ipcMain, async () => {
  const [{ registerTerminalHandlers }, { browserShellTerminalService }, { observeTerminalEvent }] = await Promise.all([
    import('./terminal-ipc'), import('./terminal-service'), import('./terminal-session.ts'),
  ])
  return {
    register: registerTerminalHandlers,
    stopAll: () => browserShellTerminalService.stopAll(),
    hasActiveProject: path => browserShellTerminalService.hasActiveProject(path),
    stopProject: path => browserShellTerminalService.stopProject(path),
    observe(channel, emit, replayCursor) {
      const release = observeTerminalEvent(channel, emit)
      if (channel.startsWith(terminalStateChannel(''))) {
        const snapshot = browserShellTerminalService.getSnapshot(channel.slice(terminalStateChannel('').length))
        if (snapshot) emit(snapshot)
      } else if (Number.isSafeInteger(replayCursor) && replayCursor !== undefined && replayCursor >= 0) {
        const terminalId = channel.slice(terminalDataChannel('').length)
        const data = browserShellTerminalService.getReplayDataSince(terminalId, replayCursor)
        // Match the existing IPC replay chunk size and bounded service buffer.
        for (let offset = 0; offset < data.length; offset += DEFAULT_MAX_BATCH_CHARS) emit({ terminalId, data: data.slice(offset, offset + DEFAULT_MAX_BATCH_CHARS) })
      }
      return release
    },
  }
})

export const registerTerminalHandlers = (): void => terminalIpc.register()
export const stopLoadedTerminalRuntime = (): Promise<void> => terminalIpc.stop()
export const terminalWorkspaceActivityOwner = terminalIpc.workspace
export const nativeTerminalRuntime = { invoke: terminalIpc.invoke, observe: terminalIpc.observe }
