import { ipcMain, type IpcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import {
  PROJECT_GIT_STATUS_CHANNEL, PROJECT_GIT_BRANCH_DIFF_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_ENUMERATE_CHANNEL, PROJECT_GIT_BRANCH_DIFF_CANCEL_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_PATH_SUMMARY_CHANNEL, PROJECT_GIT_BRANCH_DIFF_FILE_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_FILES_CHANNEL, PROJECT_GIT_TURN_DIFF_ENUMERATE_CHANNEL,
  PROJECT_GIT_TURN_DIFF_FILES_CHANNEL, PROJECT_GIT_OPEN_FILE_CHANNEL,
  PROJECT_GIT_WATCH_CHANGES_CHANNEL, PROJECT_GIT_UNWATCH_CHANGES_CHANNEL,
  PROJECT_GIT_CHECKOUT_BRANCH_CHANNEL, PROJECT_GIT_CREATE_AND_CHECKOUT_BRANCH_CHANNEL,
  PROJECT_GIT_COMMIT_AND_CHECKOUT_BRANCH_CHANNEL, PROJECT_GIT_HEIGHT_TRACE_CHANNEL,
} from '@shared/project-git/contracts'

type Port = Pick<IpcMain, 'handle' | 'on'>
type Invoke = Parameters<IpcMain['handle']>[1]
type Listener = Parameters<IpcMain['on']>[1]
type Register = (port: Port) => void
const commands = [PROJECT_GIT_STATUS_CHANNEL, PROJECT_GIT_BRANCH_DIFF_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_ENUMERATE_CHANNEL, PROJECT_GIT_BRANCH_DIFF_CANCEL_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_PATH_SUMMARY_CHANNEL, PROJECT_GIT_BRANCH_DIFF_FILE_CHANNEL,
  PROJECT_GIT_BRANCH_DIFF_FILES_CHANNEL, PROJECT_GIT_TURN_DIFF_ENUMERATE_CHANNEL,
  PROJECT_GIT_TURN_DIFF_FILES_CHANNEL, PROJECT_GIT_OPEN_FILE_CHANNEL,
  PROJECT_GIT_WATCH_CHANGES_CHANNEL, PROJECT_GIT_UNWATCH_CHANGES_CHANNEL,
  PROJECT_GIT_CHECKOUT_BRANCH_CHANNEL, PROJECT_GIT_CREATE_AND_CHECKOUT_BRANCH_CHANNEL,
  PROJECT_GIT_COMMIT_AND_CHECKOUT_BRANCH_CHANNEL]

/** Boot installs routes, not Git/diff implementations. First-use loading must
 * not let a retired document start a command after reload, crash or shutdown. */
export function createLazyProjectGitIpc(port: Port, load: () => Promise<Register>,
  report: (error: unknown) => void = console.error) {
  let registered = false, stopped = false, loaded = false
  let pending: Promise<void> | undefined
  const handlers = new Map<string, Invoke>(), listeners = new Map<string, Listener>()
  const documents = new Map<WebContents, { live: boolean; pending: number; dispose(): void }>()
  const ready = (): Promise<void> => {
    if (stopped) return Promise.reject(Error('Project Git runtime is stopped'))
    if (loaded) return Promise.resolve()
    if (!pending) {
      const attempt = Promise.resolve().then(() => {
        if (stopped) throw Error('Project Git runtime is stopped')
        return load()
      }).then(register => {
        if (stopped) throw Error('Project Git runtime is stopped')
        const nextHandlers = new Map<string, Invoke>(), nextListeners = new Map<string, Listener>()
        register({
          handle(channel, handler) {
            if (!commands.includes(channel) || nextHandlers.has(channel)) throw Error('Unexpected Project Git command')
            nextHandlers.set(channel, handler)
          },
          on(channel, listener) {
            if (channel !== PROJECT_GIT_HEIGHT_TRACE_CHANNEL || nextListeners.has(channel)) throw Error('Unexpected Project Git event')
            nextListeners.set(channel, listener)
            return this as IpcMain
          },
        })
        if (nextHandlers.size !== commands.length || nextListeners.size !== 1) throw Error('Incomplete Project Git implementation')
        for (const [channel, handler] of nextHandlers) handlers.set(channel, handler)
        for (const [channel, listener] of nextListeners) listeners.set(channel, listener)
        loaded = true
      })
      pending = attempt
      void attempt.catch(() => { if (pending === attempt) pending = undefined })
    }
    return pending
  }
  const dispatch = async (event: IpcMainEvent | IpcMainInvokeEvent, run: () => unknown) => {
    const sender = event.sender
    if (stopped || sender.isDestroyed()) throw Error('Project Git requester is no longer available')
    if (event.senderFrame !== sender.mainFrame) throw Error('Project Git requests require the owning document')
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
      if (!document.live || stopped || sender.isDestroyed()) throw Error('Project Git requester is no longer available')
      return run()
    } finally { if (--document.pending === 0) document.dispose() }
  }
  return {
    register() {
      if (registered || stopped) return
      registered = true
      for (const channel of commands) port.handle(channel, (event, ...args) =>
        dispatch(event, () => {
          const handler = handlers.get(channel)
          if (!handler) throw Error('Project Git command is not registered')
          return handler(event, ...args)
        }))
      port.on(PROJECT_GIT_HEIGHT_TRACE_CHANNEL, (event, ...args) => {
        void dispatch(event, () => listeners.get(PROJECT_GIT_HEIGHT_TRACE_CHANNEL)?.(event, ...args))
          .catch(error => { try { report(error) } catch { /* Diagnostics do not break event delivery. */ } })
      })
    },
    stop() { stopped = true; handlers.clear(); listeners.clear() },
  }
}

const lazy = createLazyProjectGitIpc(ipcMain, async () => (await import('./project-git-ipc')).registerProjectGitHandlers)
export const registerProjectGitHandlers = () => lazy.register()
export const stopProjectGitIpc = () => lazy.stop()
