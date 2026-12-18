import { ipcMain, type IpcMain, type WebContents } from 'electron'
import {
  ADD_PROJECT_CHOOSE_CHANNEL,
  WORKSPACE_CLOSE_PROJECT_CHANNEL,
  type BrowserShellCloseProjectRequest,
} from '@shared/workspaces/add-project'
import type * as Implementation from './add-project-ipc'

type Runtime = Pick<typeof Implementation, 'chooseProject' | 'closeProject' | 'pickProjectDirectory'>

/** Register descriptions at boot; load directory/remote-host/dialog machinery
 * on demand. A document retired during import must not open a stale sheet. */
export function createLazyAddProjectIpc(port: Pick<IpcMain, 'handle'>, load: () => Promise<Runtime>) {
  let pending: Promise<Runtime> | undefined
  let registered = false, stopped = false
  const ready = () => {
    if (!pending) {
      const attempt = Promise.resolve().then(() => {
        if (stopped) throw Error('Project requester is no longer available')
        return load()
      })
      pending = attempt
      void attempt.catch(() => { if (pending === attempt) pending = undefined })
    }
    return pending
  }
  const invoke = async <T extends keyof Runtime>(
    sender: WebContents,
    command: T,
    ...args: Parameters<Runtime[T]> extends [WebContents, ...infer Rest] ? Rest : never
  ): Promise<Awaited<ReturnType<Runtime[T]>>> => {
    if (stopped || sender.isDestroyed()) throw Error('Project requester is no longer available')
    let live = true
    const invalidate = () => { live = false }
    sender.once('did-navigate', invalidate)
    sender.once('render-process-gone', invalidate)
    sender.once('destroyed', invalidate)
    try {
      const runtime = await ready()
      if (!live || stopped || sender.isDestroyed()) throw Error('Project requester is no longer available')
      return await (runtime[command] as (target: WebContents, ...rest: unknown[]) => Promise<Awaited<ReturnType<Runtime[T]>>>)(sender, ...args)
    } finally {
      sender.removeListener('did-navigate', invalidate)
      sender.removeListener('render-process-gone', invalidate)
      sender.removeListener('destroyed', invalidate)
    }
  }
  return {
    register() {
      if (registered || stopped) return
      registered = true
      port.handle(ADD_PROJECT_CHOOSE_CHANNEL, event => {
        if (event.senderFrame !== event.sender.mainFrame) throw Error('Project requests require the owning document')
        return invoke(event.sender, 'chooseProject')
      })
      port.handle(WORKSPACE_CLOSE_PROJECT_CHANNEL, (event, request: BrowserShellCloseProjectRequest) => {
        if (event.senderFrame !== event.sender.mainFrame) throw Error('Project requests require the owning document')
        return invoke(event.sender, 'closeProject', request)
      })
    },
    pickProjectDirectory: (sender: WebContents) => invoke(sender, 'pickProjectDirectory'),
    stop() { stopped = true },
  }
}

const lazy = createLazyAddProjectIpc(ipcMain, () => import('./add-project-ipc'))
export const registerAddProjectHandlers = () => lazy.register()
export const pickProjectDirectory = (sender: WebContents) => lazy.pickProjectDirectory(sender)
export const stopAddProjectIpc = () => lazy.stop()
