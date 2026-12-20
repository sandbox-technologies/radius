import { randomUUID } from 'node:crypto'
import type { BrowserWindow, WebContents } from 'electron'
import { getNativeBrowserShellBridge } from '../features/native-shell/native-browser-shell-bridge'
import { getNativeBrowserShellIdForWebContents, getNativeBrowserShellViewportRect } from '../features/native-shell/native-browser-shell'
import { enterNativeBrowserSurface, leaveNativeBrowserSurface } from '../features/browser-surfaces/native-surface-coordinator'

/** Main-owned find session used by the omnibox's page-search action. */
export function createWindowFind(window: BrowserWindow, contentsFor: (id: number) => WebContents,
  authorized: (tabId: number) => boolean, observe: (changed: () => void) => () => void) {
  let close = () => {}
  return {
    dispose: () => close(),
    show(tabId: number, query: string) {
      close()
      if (!authorized(tabId)) throw Error('Find is not authorized')
      const contents = contentsFor(tabId)
      const shellId = getNativeBrowserShellIdForWebContents(window.webContents)
      const viewportRect = getNativeBrowserShellViewportRect(window.webContents, tabId)
      const bridge = getNativeBrowserShellBridge()
      if (!shellId || !viewportRect || !bridge.isFindInPageAvailable()) throw Error('Native find presenter is unavailable')
      const sessionId = randomUUID(), token = `find-in-page:${sessionId}`
      let active = true, value = query, requestId = -1
      let unsubscribe = () => {}
      const run = (forward = true, findNext = false) => {
        if (!active || !authorized(tabId) || contents.isDestroyed()) { close(); return }
        if (value) requestId = contents.findInPage(value, { forward, findNext })
        else {
          requestId = -1
          contents.stopFindInPage('clearSelection')
          bridge.updateFindInPage(shellId, { sessionId, matchCount: 0, activeMatchOrdinal: 0 })
        }
      }
      const result = (_event: unknown, result: Electron.Result) => {
        if (!active || result.requestId !== requestId) return
        if (!authorized(tabId)) { close(); return }
        bridge.updateFindInPage(shellId, { sessionId, matchCount: result.matches, activeMatchOrdinal: result.activeMatchOrdinal })
      }
      const cleanup = () => {
        if (!active) return
        active = false
        unsubscribe()
        contents.removeListener('found-in-page', result)
        contents.removeListener('destroyed', cleanup)
        if (!contents.isDestroyed()) contents.stopFindInPage('clearSelection')
        bridge.hideFindInPage(shellId, sessionId)
        leaveNativeBrowserSurface(window.id, 'find-in-page', token, 'explicit-hide')
      }
      close = cleanup
      unsubscribe = observe(() => { if (!authorized(tabId)) cleanup() })
      if (!active) { unsubscribe(); return }
      contents.on('found-in-page', result)
      contents.once('destroyed', cleanup)
      const shown = bridge.showFindInPage(shellId, { sessionId, targetWebContentsId: tabId,
        viewportRect, value, matchCount: 0, activeMatchOrdinal: 0 }, event => {
        if (!active || event.sessionId !== sessionId) return
        if (event.action === 'close') { cleanup(); return }
        if (event.action === 'query-changed') { value = event.value ?? ''; run() }
        else run(event.action === 'next', true)
      })
      if (!shown) { cleanup(); throw Error('Native find presenter rejected the session') }
      enterNativeBrowserSurface(window.id, {
        kind: 'find-in-page',
        token,
        reposition: () => {
          if (!active || window.isDestroyed() || window.webContents.isDestroyed()) return
          const refreshedRect = getNativeBrowserShellViewportRect(window.webContents, tabId)
          if (!refreshedRect) return
          bridge.updateFindInPage(shellId, {
            sessionId,
            targetWebContentsId: tabId,
            viewportRect: refreshedRect,
          })
        },
        close: cleanup,
      })
      run()
    },
  }
}
