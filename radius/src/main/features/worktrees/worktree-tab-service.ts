import { app, BrowserWindow, ipcMain, type BrowserTab } from 'electron'
import { randomUUID } from 'node:crypto'

import {
  WORKTREE_CLOSE_TABS_EVENT,
  WORKTREE_CLOSE_TABS_RESULT_CHANNEL,
  type WorktreeCloseTabsRequest,
  type WorktreeCloseTabsResult,
  type WorktreeTabScope,
} from '@shared/worktrees/contracts'
import { worktreeScopeFromGroupMetadata, worktreeScopeFromTabMetadata } from '@shared/worktrees/tab-ownership'
import { canOpenWorktreeTab } from './worktree-service'
import { WorktreeTabCloser, type WorktreeNativeTab, type WorktreeTabWindow } from './worktree-tab-closer'

type NativeTab = {
  id: number
  webContentsHandleId: number
  groupId: number
  metadata?: unknown
}

function nativeTabHandleId(tab: BrowserTab): number | null {
  const id = 'webContentsHandleId' in tab ? tab.webContentsHandleId : undefined
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null
}

function nativeMetadata(value: object): unknown {
  return 'metadata' in value ? value.metadata : undefined
}

function nativeGroups(window: BrowserWindow) {
  return window.isDestroyed() ? [] : window.getBrowserTabGroups()
    .map((group) => ({ id: group.id, metadata: nativeMetadata(group) }))
}

function requestWindowClose(window: BrowserWindow, request: WorktreeCloseTabsRequest): Promise<void> {
  const native = closeManagedWindow?.(window, request)
  if (native) return native
  const sender = window.webContents
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer)
      ipcMain.removeListener(WORKTREE_CLOSE_TABS_RESULT_CHANNEL, onResult)
      sender.removeListener('destroyed', onUnavailable)
      sender.removeListener('render-process-gone', onUnavailable)
      if (error) reject(error)
      else resolve()
    }
    const onResult = (event: Electron.IpcMainEvent, result: WorktreeCloseTabsResult) => {
      if (event.sender !== sender || result?.operationId !== request.operationId) return
      finish(result.error ? new Error(result.error) : undefined)
    }
    const onUnavailable = () => finish(new Error('The tab renderer stopped before acknowledging deletion.'))
    const timer = setTimeout(() => finish(new Error('The tab renderer did not acknowledge deletion.')), 1_500)
    ipcMain.on(WORKTREE_CLOSE_TABS_RESULT_CHANNEL, onResult)
    sender.once('destroyed', onUnavailable)
    sender.once('render-process-gone', onUnavailable)
    try {
      sender.send(WORKTREE_CLOSE_TABS_EVENT, request)
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

function nativeTabs(window: BrowserWindow): NativeTab[] {
  if (window.isDestroyed()) return []
  return [...window.getBrowserTabs(), ...window.getBrowserSurfaceTabs()].map((tab) => {
    const webContentsHandleId = nativeTabHandleId(tab)
    if (webContentsHandleId === null) throw new Error('Native worktree cleanup requires tab holder identities.')
    return { id: tab.id, webContentsHandleId, groupId: tab.groupId, metadata: nativeMetadata(tab) }
  })
}

function tabWindow(window: BrowserWindow): WorktreeTabWindow {
  return {
    id: window.id,
    tabs: () => nativeTabs(window).map((tab) => ({
      id: tab.webContentsHandleId,
      groupId: tab.groupId,
      metadata: tab.metadata,
      contents: () => window.isDestroyed() ? null : window.getBrowserTab(tab.id)?.webContents ?? null,
    })),
    groups: () => nativeGroups(window),
    closeTabs: (request) => requestWindowClose(window, request),
    forceClose: (target) => {
      const native = nativeTabs(window).find((tab) => tab.webContentsHandleId === target.id)
      if (native) window.closeBrowserTab(native.id)
    },
    deleteGroup: (groupId) => {
      if (window.isDestroyed()) return
      window.deleteBrowserTabGroup(groupId)
      if (nativeGroups(window).some((group) => group.id === groupId)) {
        throw new Error('The native worktree group could not be removed.')
      }
    },
    closeEmptyWindow: () => {
      if (!window.isDestroyed() && nativeTabs(window).length === 0) window.close()
    },
  }
}

export const browserShellWorktreeTabService = new WorktreeTabCloser(() =>
  BrowserWindow.getAllWindows()
    .filter((window) => !window.isDestroyed() && !window.webContents.isDestroyed())
    .filter((window) => nativeTabs(window).length > 0)
    .map(tabWindow))

let closeManagedWindow: ((window: BrowserWindow, request: WorktreeCloseTabsRequest) => Promise<void> | null) | undefined

export function registerWorktreeTabGuards(options?: {
  closeManagedWindow: (window: BrowserWindow, request: WorktreeCloseTabsRequest) => Promise<void> | null
}): void {
  closeManagedWindow = options?.closeManagedWindow
  const register = (window: BrowserWindow) => {
    const pending = new Set<number>()
    const reconciliationScopes = new Map<string, WorktreeTabScope>()
    let reconciling = false
    const reconcile = (scope: WorktreeTabScope) => {
      reconciliationScopes.set(scope.rootPath, scope)
      if (reconciling) return
      reconciling = true
      queueMicrotask(() => {
        void (async () => {
          try {
            while (!window.isDestroyed() && reconciliationScopes.size > 0) {
              const scopes = [...reconciliationScopes.values()]
              reconciliationScopes.clear()
              await Promise.allSettled(scopes.map((pendingScope) => requestWindowClose(window, {
                ...pendingScope, operationId: randomUUID(), tabIds: [],
              })))
            }
          } finally {
            reconciliationScopes.clear()
            reconciling = false
          }
        })()
      })
    }
    const inspect = (_event: unknown, changed: BrowserTab) => {
      const changedId = nativeTabHandleId(changed)
      if (changedId === null || pending.has(changedId) || browserShellWorktreeTabService.isClosing(changedId)) return
      const hintedScope = worktreeScopeFromTabMetadata(nativeMetadata(changed))
      if (!hintedScope && changed.groupId < 0) return
      if (hintedScope && changed.groupId < 0 && canOpenWorktreeTab(hintedScope)) return
      pending.add(changedId)
      queueMicrotask(() => {
        pending.delete(changedId)
        if (window.isDestroyed() || browserShellWorktreeTabService.isClosing(changedId)) return
        const current = window.getBrowserTab(changed.id)
        if (!current) return
        const tabScope = worktreeScopeFromTabMetadata(nativeMetadata(current))
        const groupScope = current.groupId < 0 ? null : worktreeScopeFromGroupMetadata(
          nativeGroups(window).find((group) => group.id === current.groupId)?.metadata,
        )
        const scope = [tabScope, groupScope].find((candidate) => candidate && !canOpenWorktreeTab(candidate))
        if (!scope) return
        const adapter = tabWindow(window)
        const target: WorktreeNativeTab | undefined = adapter.tabs().find((tab) => tab.id === changedId)
        if (!target) return
        try {
          browserShellWorktreeTabService.retire(scope, adapter, target)
          browserShellWorktreeTabService.cleanupWindow(scope, adapter)
          reconcile(scope)
        } catch (error) {
          console.warn('[worktrees] failed to retire a late workspace tab', error)
        }
      })
    }
    window.on('browser-tab-created', inspect)
    window.on('browser-tab-updated', inspect)
    window.on('browser-tab-group-changed', inspect)
  }
  for (const window of BrowserWindow.getAllWindows()) register(window)
  app.on('browser-window-created', (_event, window) => register(window))
}
