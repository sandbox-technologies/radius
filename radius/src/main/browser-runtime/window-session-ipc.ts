import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  WINDOW_SESSION_COMMAND, WINDOW_SESSION_CONNECT, WINDOW_SESSION_DISCONNECT, WINDOW_SESSION_EVENT,
  type BrowserWindowCommand,
  validateBrowserTabPlacement,
  validateBrowserTabNavigation,
  validateBrowserTabSelection,
} from '@shared/browser-runtime/window-session'
import type { BrowserWindowSession } from './window-session'

export function registerWindowSessionIpc(resolve: (window: BrowserWindow, documentUrl: string) => BrowserWindowSession | null): void {
  const subscriptions = new Map<number, { token: string; dispose: () => void }>()
  const owner = (event: IpcMainInvokeEvent) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || window.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) {
      throw Error('Only the owning window document may attach to this session')
    }
    const session = resolve(window, event.senderFrame.url)
    return session
  }
  ipcMain.handle(WINDOW_SESSION_CONNECT, (event, token: unknown) => {
    const session = owner(event)
    if (typeof token !== 'string' || token.length < 1 || token.length > 128) throw Error('Invalid subscription token')
    // Standalone/PWA documents have no managed browser session. This is an
    // explicit window kind, not a fallback for missing fork APIs.
    if (!session) return null
    subscriptions.get(event.sender.id)?.dispose()
    const sender = event.sender
    const off = session.subscribe(value => {
      if (!sender.isDestroyed()) sender.send(WINDOW_SESSION_EVENT, { token, ...value })
    })
    const dispose = () => {
      off()
      sender.removeListener('destroyed', dispose)
      sender.removeListener('render-process-gone', dispose)
      sender.removeListener('did-start-navigation', navigation)
      if (subscriptions.get(sender.id)?.token === token) subscriptions.delete(sender.id)
    }
    const navigation = (_event: unknown, _url: string, inPlace: boolean, main: boolean) => {
      if (main && !inPlace) dispose()
    }
    subscriptions.set(sender.id, { token, dispose })
    sender.once('destroyed', dispose)
    sender.once('render-process-gone', dispose)
    sender.on('did-start-navigation', navigation)
    // Initial event can precede this reply. The client listens first and
    // fences buffered events against this exact snapshot's delivery revision.
    return session.getSnapshot()
  })
  ipcMain.handle(WINDOW_SESSION_DISCONNECT, (event, token: unknown) => {
    const subscription = subscriptions.get(event.sender.id)
    if (subscription && subscription.token === token) subscription.dispose()
  })
  ipcMain.handle(WINDOW_SESSION_COMMAND, (event, token: unknown, raw: unknown) => {
    const session = owner(event)
    if (!session) throw Error('No authorized browser window session')
    if (subscriptions.get(event.sender.id)?.token !== token) throw Error('Detached window client')
    if (!raw || typeof raw !== 'object') throw Error('Invalid window command')
    const command = raw as BrowserWindowCommand
    if (command.type === 'capability') {
      if (typeof command.capability !== 'string' || command.capability.length > 128
        || typeof command.command !== 'string' || command.command.length > 128) throw Error('Invalid capability command')
    } else if (command.type === 'select') {
      validateBrowserTabSelection(command.target, command.focus, command.expectedRevision)
      if (Object.keys(command).some(key => !['type', 'target', 'focus', 'expectedRevision'].includes(key))) throw Error('Invalid selection command')
    } else if (command.type === 'close-active') {
      if (Object.keys(command).some(key => key !== 'type')) throw Error('Active close cannot carry a renderer-selected target')
    } else if (command.type === 'close-other' || command.type === 'close-right') {
      if (!Number.isSafeInteger(command.tabId) || command.tabId <= 0 || command.tabId > 0x7fff_ffff
        || Object.keys(command).some(key => !['type', 'tabId'].includes(key))) throw Error('Invalid semantic close command')
    } else if (command.type === 'close-outside-group' || command.type === 'close-right-of-group' || command.type === 'close-group') {
      if (!Number.isSafeInteger(command.groupId) || command.groupId <= 0 || command.groupId > 0x7fff_ffff
        || Object.keys(command).some(key => !['type', 'groupId'].includes(key))) throw Error('Invalid semantic group close command')
    } else if (command.type === 'close-cell') {
      if (!Number.isSafeInteger(command.tabId) || command.tabId <= 0 || command.tabId > 0x7fff_ffff
        || typeof command.cellId !== 'string' || !command.cellId || command.cellId.length > 256
        || Object.keys(command).some(key => !['type', 'tabId', 'cellId'].includes(key))) throw Error('Invalid native cell close command')
    } else if (command.type === 'close-tabs') {
      if (!Array.isArray(command.tabIds) || command.tabIds.length > 1000
        || command.tabIds.some(id => !Number.isSafeInteger(id) || id <= 0)
        || new Set(command.tabIds).size !== command.tabIds.length
        || command.expectedRevision !== undefined && (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0)
        || command.expectedModelRevision !== undefined && (typeof command.expectedModelRevision !== 'string'
          || !/^(0|[1-9]\d{0,19})$/.test(command.expectedModelRevision) || BigInt(command.expectedModelRevision) > 0xffff_ffff_ffff_ffffn)
        || command.expectedLayoutRevision !== undefined && (command.tabIds.length !== 1 || typeof command.expectedLayoutRevision !== 'string'
          || !/^(0|[1-9]\d{0,19})$/.test(command.expectedLayoutRevision) || BigInt(command.expectedLayoutRevision) > 0xffff_ffff_ffff_ffffn)
        || Object.keys(command).some(key => !['type', 'tabIds', 'expectedRevision', 'expectedModelRevision', 'expectedLayoutRevision'].includes(key))) throw Error('Invalid close batch')
    } else if (command.type === 'open') {
      if (command.url !== undefined && (typeof command.url !== 'string' || command.url.length > 16384)) throw Error('Invalid URL')
      if (command.active !== undefined && typeof command.active !== 'boolean') throw Error('Invalid activation policy')
      validateBrowserTabPlacement(command.placement, command.expectedRevision)
      if (Object.keys(command).some(key => !['type', 'url', 'active', 'placement', 'expectedRevision'].includes(key))) throw Error('Invalid tab creation options')
    } else if (command.type === 'navigate') {
      validateBrowserTabNavigation(command)
    } else if (command.type === 'navigate-active') {
      if (!['back', 'forward', 'reload-or-stop'].includes(command.action)
        || command.ignoreCache !== undefined && (command.action !== 'reload-or-stop' || typeof command.ignoreCache !== 'boolean')
        || Object.keys(command).some(key => !['type', 'action', 'ignoreCache'].includes(key))) throw Error('Invalid active navigation command')
    } else if (command.type === 'reload' || command.type === 'reload-or-stop') {
      if (!Number.isSafeInteger(command.tabId) || command.tabId <= 0 || command.tabId > 0x7fff_ffff
        || command.ignoreCache !== undefined && typeof command.ignoreCache !== 'boolean'
        || Object.keys(command).some(key => !['type', 'tabId', 'ignoreCache'].includes(key))) throw Error('Invalid reload command')
    } else if (command.type === 'duplicate') {
      if (!Number.isSafeInteger(command.tabId) || command.tabId <= 0
        || command.active !== undefined && typeof command.active !== 'boolean') throw Error('Invalid duplication')
    } else if (command.type === 'set-pinned' || command.type === 'set-muted') {
      if (!Number.isSafeInteger(command.tabId) || command.tabId <= 0 || typeof command.value !== 'boolean') throw Error('Invalid tab update')
    } else if (command.type === 'toggle-group-collapsed') {
      if (!Number.isSafeInteger(command.groupId) || command.groupId <= 0) throw Error('Invalid native group identity')
    } else if (command.type === 'split-command') {
      throw Error('UI split requests must use the window split capability')
    } else if (command.type === 'transaction') {
      // UI raw plans remain whole-model fenced; the layout-only variant is
      // reserved for trusted native/main adapters, not renderer supplied plans.
      if (typeof command.plan?.expectedRevision !== 'number' || !Number.isSafeInteger(command.plan.expectedRevision) || command.plan.expectedRevision < 0
        || !Array.isArray(command.plan.operations) || command.plan.operations.length > 1000) throw Error('Invalid transaction')
    } else if (!['activate', 'materialize', 'close', 'back', 'forward', 'stop'].includes(command.type)
      || !Number.isSafeInteger(command.tabId) || command.tabId <= 0) throw Error('Invalid tab command')
    return session.execute(command)
  })
}
