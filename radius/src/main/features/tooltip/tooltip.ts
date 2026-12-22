import { onWindowClosed } from '../../browser-runtime/window-lifetime'
// Browser-shell main-process glue for the generic native tooltip.
//
// Wires show / hide IPC channels through to the macOS borderless-
// NSPanel bridge in `native-tooltip-bridge.ts`. Each tooltip is
// attached as a child window of the source BrowserWindow so it
// floats above the embedded Chromium contentview and follows the
// host window through moves / minimizes. We also force-hide any
// visible tooltip when the source window loses focus or closes,
// so a tooltip can't outlive its host.

import { app, BrowserWindow, ipcMain } from 'electron'

import {
  NATIVE_TOOLTIP_HIDE_CHANNEL,
  NATIVE_TOOLTIP_SHOW_CHANNEL,
  type NativeTooltipHideRequest,
  type NativeTooltipShowRequest,
} from '@shared/tooltip/contracts'
import {
  getNativeTooltipBridge,
  sanitizeShowRequest,
} from '@main/features/tooltip/native-tooltip-bridge'

export function registerTooltipHandlers(): void {
  const bridge = getNativeTooltipBridge()

  // Track which promptIds belong to which window so we can hide
  // all of them when the window blurs / closes. Small bookkeeping,
  // but avoids a "stuck" tooltip when the user command-tabs away.
  const promptIdsByWindowId = new Map<number, Set<string>>()

  function trackPrompt(windowId: number, promptId: string): void {
    let ids = promptIdsByWindowId.get(windowId)
    if (!ids) {
      ids = new Set()
      promptIdsByWindowId.set(windowId, ids)
    }
    ids.add(promptId)
  }

  function untrackPrompt(windowId: number, promptId: string): void {
    const ids = promptIdsByWindowId.get(windowId)
    if (!ids) return
    ids.delete(promptId)
    if (ids.size === 0) promptIdsByWindowId.delete(windowId)
  }

  function hideAllForWindow(windowId: number): void {
    const ids = promptIdsByWindowId.get(windowId)
    if (!ids) return
    for (const id of ids) {
      bridge.hideTooltip(id)
    }
    promptIdsByWindowId.delete(windowId)
  }

  ipcMain.handle(
    NATIVE_TOOLTIP_SHOW_CHANNEL,
    (event, request: NativeTooltipShowRequest): boolean => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (!sourceWindow || sourceWindow.isDestroyed()) return false
      if (!bridge.isAvailable()) return false

      const promptId = String(request?.promptId ?? '')
      if (!promptId) return false

      const windowId = sourceWindow.id
      trackPrompt(windowId, promptId)

      return bridge.showTooltip(
        promptId,
        sourceWindow.getNativeWindowHandle(),
        sanitizeShowRequest(request),
      )
    },
  )

  ipcMain.handle(
    NATIVE_TOOLTIP_HIDE_CHANNEL,
    (event, request: NativeTooltipHideRequest): boolean => {
      const promptId = String(request?.promptId ?? '')
      if (!promptId) return false

      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (sourceWindow && !sourceWindow.isDestroyed()) {
        untrackPrompt(sourceWindow.id, promptId)
      }
      return bridge.hideTooltip(promptId)
    },
  )

  // Drop any tooltip that belongs to a window that lost focus or
  // closed — the renderer may have been starved of mouseleave events
  // (e.g. command-tabbing away) so we can't rely on it to clean up.
  const attachLifecycleCleanup = (window: BrowserWindow): void => {
    const windowId = window.id
    const onBlur = () => hideAllForWindow(windowId)
    const onClose = () => hideAllForWindow(windowId)
    window.on('blur', onBlur)
    window.on('close', onClose)
    onWindowClosed(window, () => {
      window.off('blur', onBlur)
      // `close` fires before `closed`; if we never blurred in the
      // meantime, make sure we still drop anything lingering.
      hideAllForWindow(windowId)
    })
  }

  for (const existing of BrowserWindow.getAllWindows()) {
    attachLifecycleCleanup(existing)
  }
  app.on('browser-window-created', (_event, window) => {
    attachLifecycleCleanup(window)
  })
}
