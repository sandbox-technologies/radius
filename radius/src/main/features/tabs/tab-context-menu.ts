import { existsSync, statSync } from 'node:fs'
import path from 'node:path'

import {
  BrowserWindow,
  Menu,
  ipcMain,
  nativeImage,
  shell,
  type MenuItemConstructorOptions,
} from 'electron'

import {
  getNativeBrowserShellBridge,
  type NativeBrowserShellContextMenuRequest,
} from '@main/features/native-shell/native-browser-shell-bridge'
import { getNativeBrowserShellIdForWebContents } from '@main/features/native-shell/native-browser-shell'
import { getNativeAppearanceForWindow } from '@main/lib/native-appearance'
import { getEffectiveShortcutEntries } from '@main/lib/keybindings/keybindings-store'
import {
  buildTabContextMenuModel,
  tabContextMenuResponseForItem,
} from '@main/features/tabs/tab-context-menu-model'
import {
  TAB_CONTEXT_MENU_SHOW_CHANNEL,
  type TabContextMenuItem,
  type TabContextMenuShowRequest,
  type TabContextMenuShowResponse,
} from '@shared/tabs/tab-context-menu'

type BrowserWindowWithTabMute = BrowserWindow & {
  setBrowserTabMuted?: (tabId: number, muted: boolean) => unknown
}

function validateFinderTargetPath(rawPath: string | null | undefined): string | null {
  const targetPath = rawPath?.trim()
  if (!targetPath || !path.isAbsolute(targetPath)) return null
  try {
    if (!existsSync(targetPath)) return null
    if (!statSync(targetPath).isDirectory()) return null
    return targetPath
  } catch {
    return null
  }
}

function openFinderPath(targetPath: string): void {
  void shell.openPath(targetPath).then((errorMessage) => {
    if (errorMessage) {
      console.warn('[tab-context-menu] failed to open Finder target:', errorMessage)
    }
  })
}

const GROUP_COLOR_HEX: Record<string, string> = {
  blue: '#3478f6',
  cyan: '#32ade6',
  gray: '#8e8e93',
  green: '#30d158',
  orange: '#ff9f0a',
  pink: '#ff375f',
  purple: '#bf5af2',
  red: '#ff453a',
  yellow: '#ffd60a',
}

function groupMenuIcon(color: string | undefined) {
  const normalized = color?.trim().toLowerCase() ?? ''
  const fill = GROUP_COLOR_HEX[normalized] ?? (/^#[0-9a-f]{6}$/i.test(normalized) ? normalized : '#1c1c1e')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 14 14"><circle cx="7" cy="7" r="6" fill="${fill}"/></svg>`
  return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)
}

function tabMenuIcon(symbolName: string | undefined) {
  if (process.platform !== 'darwin' || !symbolName) return undefined
  const symbol = nativeImage.createFromNamedImage(symbolName, { pointSize: 13, weight: 'regular' })
  if (symbol.isEmpty()) return undefined
  const icon = symbol.resize({ width: 14, height: 14 })
  icon.setTemplateImage(true)
  return icon
}

function electronMenuItems(
  items: TabContextMenuItem[],
  resolve: (response: TabContextMenuShowResponse) => void,
): MenuItemConstructorOptions[] {
  const hasSymbols = process.platform === 'darwin'
    && items.some((item) => item.kind !== 'separator' && item.symbolName)
  return items.map((item): MenuItemConstructorOptions => {
    if (item.kind === 'separator') return { type: 'separator' }
    // Reserve the same icon gutter for related actions that have no symbol.
    const icon = tabMenuIcon(item.symbolName) ?? (hasSymbols
      ? nativeImage.createFromBitmap(Buffer.alloc(14 * 14 * 4), { width: 14, height: 14 })
      : undefined)
    if (item.kind === 'submenu') {
      return {
        label: item.label,
        enabled: item.enabled,
        ...(icon ? { icon } : {}),
        submenu: electronMenuItems(item.items, resolve),
      }
    }
    return {
      label: item.label,
      enabled: item.enabled,
      ...(item.accelerator
        ? { accelerator: item.accelerator, registerAccelerator: false }
        : {}),
      ...(item.color ? { icon: groupMenuIcon(item.color) } : icon ? { icon } : {}),
      click: () => resolve(tabContextMenuResponseForItem(item)),
    }
  })
}

function applyMainOwnedAction(
  sourceWindow: BrowserWindow,
  request: TabContextMenuShowRequest,
  finderTargetPath: string | null,
  response: TabContextMenuShowResponse,
): TabContextMenuShowResponse {
  if (response.handledInNative) return response
  if (response.action === 'open-in-finder') {
    if (!finderTargetPath) return { action: null }
    openFinderPath(finderTargetPath)
    return { ...response, handledInMain: true }
  }
  if (response.action === 'mute-tab' || response.action === 'unmute-tab') {
    const mutableWindow = sourceWindow as BrowserWindowWithTabMute
    const muted = response.action === 'mute-tab'
    if (
      request.tabId !== undefined
      && typeof mutableWindow.setBrowserTabMuted === 'function'
      && mutableWindow.setBrowserTabMuted(request.tabId, muted)
    ) {
      return { ...response, handledInMain: true }
    }
  }
  return response
}

export function registerTabContextMenuHandlers(
  spaceOptions: (source: BrowserWindow) => Pick<TabContextMenuShowRequest, 'spaces' | 'currentSpaceId'> = () => ({}),
): void {
  const nativeShellBridge = getNativeBrowserShellBridge()
  ipcMain.handle(
    TAB_CONTEXT_MENU_SHOW_CHANNEL,
    async (event, request: TabContextMenuShowRequest): Promise<TabContextMenuShowResponse> => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (!sourceWindow || sourceWindow.isDestroyed()) {
        return { action: null }
      }

      const finderTargetPath = request.canOpenInFinder
        ? validateFinderTargetPath(request.finderTargetPath)
        : null
      const nativeAnchorPoint = request.nativeAnchorPoint
        && Number.isFinite(request.nativeAnchorPoint.x)
        && Number.isFinite(request.nativeAnchorPoint.y)
        ? {
            x: Math.round(request.nativeAnchorPoint.x),
            y: Math.round(request.nativeAnchorPoint.y),
          }
        : undefined
      const sourceWindowBounds = sourceWindow.getBounds()
      const usesNativeShellAnchor =
        request.presentationTarget === 'native-shell-tab'
        || request.presentationTarget === 'native-shell-group'
        || request.presentationTarget === 'native-shell-section'
      const sanitizedRequest: TabContextMenuShowRequest = {
        ...request,
        ...spaceOptions(sourceWindow),
        canOpenInFinder: finderTargetPath !== null,
        finderTargetPath,
        nativeAnchorPoint,
        screenX: usesNativeShellAnchor && nativeAnchorPoint
          ? sourceWindowBounds.x + nativeAnchorPoint.x
          : Number(request.screenX) || 0,
        screenY: usesNativeShellAnchor && nativeAnchorPoint
          ? sourceWindowBounds.y + nativeAnchorPoint.y
          : Number(request.screenY) || 0,
      }
      // Show the keys the user actually has bound, as the application menu does.
      const effectiveAccelerators = new Map(
        getEffectiveShortcutEntries().map(entry => [entry.id, entry.accelerator]),
      )
      const model = buildTabContextMenuModel(sanitizedRequest, id => effectiveAccelerators.get(id) ?? null)
      const shellId = getNativeBrowserShellIdForWebContents(event.sender)
      const useSwift =
        (process.env.RADIUS_SWIFT_TAB_CONTEXT_MENU !== '0'
          || sanitizedRequest.presentationTarget === 'native-shell-section')
        && (
          sanitizedRequest.presentationTarget === 'native-shell-tab'
          || sanitizedRequest.presentationTarget === 'native-shell-group'
          || sanitizedRequest.presentationTarget === 'native-shell-section'
        )
        && shellId !== null
        && nativeShellBridge.isContextMenuAvailable()
      if (useSwift && shellId) {
        const nativeRequest: NativeBrowserShellContextMenuRequest = {
          appearance: getNativeAppearanceForWindow(sourceWindow),
          groupId: sanitizedRequest.groupId,
          sectionId: sanitizedRequest.sectionId,
          items: model.items,
          nativeAnchorPoint: sanitizedRequest.nativeAnchorPoint,
          presentationTarget: sanitizedRequest.presentationTarget,
          tabId: sanitizedRequest.tabId,
        }
        const response = nativeShellBridge.showContextMenu(shellId, nativeRequest)
        if (response !== null) {
          return applyMainOwnedAction(
            sourceWindow,
            sanitizedRequest,
            finderTargetPath,
            response,
          )
        }
      }
      // Section collapse is native presentation state. Do not fall back to a
      // menu whose actions bypass the native section's lifetime/revision fence.
      if (sanitizedRequest.presentationTarget === 'native-shell-section') {
        throw new Error('The native project settings menu could not be opened.')
      }
      const response = await new Promise<TabContextMenuShowResponse>((resolve) => {
        const menu = Menu.buildFromTemplate(electronMenuItems(model.items, resolve))

        menu.popup({
          window: sourceWindow,
          x: Math.round(sanitizedRequest.screenX - sourceWindow.getBounds().x),
          y: Math.round(sanitizedRequest.screenY - sourceWindow.getBounds().y),
          callback: () => resolve({ action: null }),
        })
      })

      return applyMainOwnedAction(
        sourceWindow,
        sanitizedRequest,
        finderTargetPath,
        response,
      )
    },
  )
}
