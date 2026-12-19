import type { Session } from 'electron'
import { readFile } from 'node:fs/promises'
import {
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from 'node:path'

import type { BrowserShellBrowserSurface } from '@shared/browser-surfaces/contracts'
import type {
  BrowserShellExtensionActionInvocation,
  BrowserShellExtensionActionInvocationKind,
  BrowserShellExtensionActionMetadata,
  BrowserShellExtensionActionPopupAnchorRect,
  BrowserShellExtensionActionPopupClosedReason,
  BrowserShellExtensionActionPopupSurface,
  BrowserShellExtensionActionType,
  BrowserShellExtensionSidePanelSurface,
} from '@shared/browser-extensions/action-contracts'

export type RawExtensionAction = Record<string, unknown>

export interface ExtensionSidePanelNotificationOptions {
  extensionId: string
  windowId?: number
  tabId?: number
  path?: string
}

export type SessionExtensionsApi = {
  getAllExtensions?: () => unknown
  getExtension?: (extensionId: string) => unknown
  getAllActions?: (options?: { tabId?: number }) => unknown
  executeAction?: (extensionId: string, options?: { tabId?: number }) => unknown
  setActionPinned?: (extensionId: string, pinned: boolean) => boolean
  getAllCommands?: (options?: { tabId?: number }) => unknown
  executeCommand?: (extensionId: string, commandName: string, options?: { tabId?: number }) => unknown
  notifySidePanelOpened?: (options: ExtensionSidePanelNotificationOptions) => boolean
  notifySidePanelClosed?: (options: ExtensionSidePanelNotificationOptions) => boolean
}

export type ExtensionActionSession = Session & {
  extensions?: SessionExtensionsApi
}

export type ExtensionActionEventsApi = SessionExtensionsApi & {
  on?: (eventName: string, listener: (...args: unknown[]) => void) => unknown
  removeListener?: (eventName: string, listener: (...args: unknown[]) => void) => unknown
}

type ExtensionResourceRoots = Map<string, string>

export const EXTENSION_ACTION_POPUP_CLOSE_REASONS = {
  blur: 'blur',
  dismissed: 'dismissed',
  loadFailed: 'load-failed',
  ownerWindowClosed: 'owner-window-closed',
  replaced: 'replaced',
} satisfies {
  blur: BrowserShellExtensionActionPopupClosedReason
  dismissed: BrowserShellExtensionActionPopupClosedReason
  loadFailed: BrowserShellExtensionActionPopupClosedReason
  ownerWindowClosed: BrowserShellExtensionActionPopupClosedReason
  replaced: BrowserShellExtensionActionPopupClosedReason
}

const DEFAULT_EXTENSION_ACTION_POPUP_SURFACE = {
  type: 'extension-action-popup',
  defaultWidth: 360,
  defaultHeight: 420,
  minWidth: 160,
  minHeight: 120,
  maxWidth: 800,
  maxHeight: 700,
  focusMode: 'panel',
  closeOnBlur: true,
  closeOnEscape: true,
} satisfies Omit<BrowserShellExtensionActionPopupSurface, 'url'>

export const DEFAULT_EXTENSION_SIDE_PANEL_SURFACE = {
  type: 'side-panel',
  defaultWidth: 360,
  minWidth: 280,
  maxWidth: 520,
  focusMode: 'side-panel',
  anchorHint: 'side-panel-button',
  closeOnBlur: false,
  closeOnEscape: true,
} satisfies Omit<BrowserShellExtensionSidePanelSurface, 'url'>

const EXTENSION_ICON_MIME_TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'],
])

const extensionActionIconDataUrlCache = new Map<string, string>()

function numberFromUnknown(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function integerFromUnknown(value: unknown): number | undefined {
  const number = numberFromUnknown(value)
  if (number === undefined) return undefined
  return Math.floor(number)
}

export function finiteNumberOrDefault(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function dimensionOrDefault(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const number = finiteNumberOrDefault(value, fallback)
  return Math.max(minimum, Math.min(maximum, Math.round(number)))
}

function rgbaFromUnknown(value: unknown): [number, number, number, number] {
  if (!Array.isArray(value)) return [0, 0, 0, 255]
  const channels = value.slice(0, 4).map((channel) => {
    const number = numberFromUnknown(channel)
    if (number === undefined) return 0
    return Math.max(0, Math.min(255, Math.round(number)))
  })
  while (channels.length < 4) channels.push(channels.length === 3 ? 255 : 0)
  return channels as [number, number, number, number]
}

function actionTypeFromUnknown(value: unknown): BrowserShellExtensionActionType {
  if (value === 'browserAction' || value === 'pageAction') return value
  return 'action'
}

export function tabOptions(tabId: unknown): { tabId?: number } | undefined {
  const id = integerFromUnknown(tabId)
  return id && id > 0 ? { tabId: id } : undefined
}

export function extensionResourceRootsFromApi(
  extensions: SessionExtensionsApi,
): ExtensionResourceRoots {
  const rawExtensions = typeof extensions.getAllExtensions === 'function'
    ? extensions.getAllExtensions()
    : []
  const roots: ExtensionResourceRoots = new Map()
  if (!Array.isArray(rawExtensions)) return roots
  for (const rawExtension of rawExtensions) {
    if (!rawExtension || typeof rawExtension !== 'object') continue
    const record = rawExtension as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id : ''
    const root = typeof record.path === 'string' ? record.path : ''
    if (!id || !root) continue
    roots.set(id, root)
  }
  return roots
}

function isChildPath(childPath: string, parentPath: string): boolean {
  const relativePath = relative(parentPath, childPath)
  return relativePath === '' ||
    (relativePath.length > 0 &&
      !relativePath.startsWith(`..${sep}`) &&
      relativePath !== '..' &&
      !isAbsolute(relativePath))
}

function extensionResourcePathFromUrl(
  iconUrl: string,
  roots: ExtensionResourceRoots,
): { extensionId: string; filePath: string } | null {
  let parsed: URL
  try {
    parsed = new URL(iconUrl)
  } catch {
    return null
  }
  if (parsed.protocol !== 'chrome-extension:') return null

  const extensionId = parsed.hostname
  const extensionRoot = roots.get(extensionId)
  if (!extensionId || !extensionRoot) return null

  let resourcePath = ''
  try {
    resourcePath = decodeURIComponent(parsed.pathname).replace(/^\/+/, '')
  } catch {
    return null
  }
  if (!resourcePath) return null

  const root = resolve(extensionRoot)
  const filePath = resolve(root, resourcePath)
  if (!isChildPath(filePath, root)) return null

  return { extensionId, filePath }
}

async function extensionIconDataUrlFromPath(filePath: string): Promise<string | null> {
  const extension = extname(filePath).toLowerCase()
  const mimeType = EXTENSION_ICON_MIME_TYPES.get(extension)
  if (!mimeType) return null

  const electronModule: unknown = await import('electron')
  const nativeImage =
    typeof electronModule === 'object' &&
    electronModule !== null &&
    'nativeImage' in electronModule &&
    typeof electronModule.nativeImage === 'object' &&
    electronModule.nativeImage !== null &&
    'createFromPath' in electronModule.nativeImage &&
    typeof electronModule.nativeImage.createFromPath === 'function'
      ? (electronModule.nativeImage as typeof import('electron').nativeImage)
      : null
  const image = nativeImage?.createFromPath(filePath)
  if (image && !image.isEmpty()) {
    if (extension === '.png') return image.toDataURL()
    const pngBuffer = image.toPNG()
    if (pngBuffer.length > 0) {
      return `data:image/png;base64,${pngBuffer.toString('base64')}`
    }
  }

  const bytes = await readFile(filePath)
  if (bytes.length === 0) return null
  return `data:${mimeType};base64,${bytes.toString('base64')}`
}

async function resolveExtensionActionIconUrl(
  iconUrl: string | undefined,
  roots: ExtensionResourceRoots,
): Promise<string | undefined> {
  if (!iconUrl) return undefined

  const resource = extensionResourcePathFromUrl(iconUrl, roots)
  if (!resource) return iconUrl

  const cacheKey = `${resource.extensionId}\n${resource.filePath}`
  const cached = extensionActionIconDataUrlCache.get(cacheKey)
  if (cached) return cached

  try {
    const dataUrl = await extensionIconDataUrlFromPath(resource.filePath)
    if (!dataUrl) return iconUrl
    extensionActionIconDataUrlCache.set(cacheKey, dataUrl)
    return dataUrl
  } catch {
    return iconUrl
  }
}

export function normalizeAnchorRect(value: unknown): BrowserShellExtensionActionPopupAnchorRect {
  const record = value && typeof value === 'object'
    ? value as Record<string, unknown>
    : {}
  return {
    x: finiteNumberOrDefault(record.x, 0),
    y: finiteNumberOrDefault(record.y, 0),
    width: Math.max(0, finiteNumberOrDefault(record.width, 0)),
    height: Math.max(0, finiteNumberOrDefault(record.height, 0)),
  }
}

export function isExtensionPopupUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false
  try {
    return new URL(value).protocol === 'chrome-extension:'
  } catch {
    return false
  }
}

export function extensionPathFromUrl(value: unknown): string | undefined {
  if (!isExtensionPopupUrl(value)) return undefined
  try {
    const parsed = new URL(value)
    const normalized = decodeURIComponent(parsed.pathname).replace(/^\/+/, '')
    return normalized || undefined
  } catch {
    return undefined
  }
}

export function normalizeSidePanelPath(rawPath: unknown, fallbackUrl?: string): string {
  if (typeof rawPath === 'string') {
    const trimmed = rawPath.trim().replace(/^\/+/, '')
    if (trimmed) return trimmed
  }
  return extensionPathFromUrl(fallbackUrl) ?? ''
}

function hasTraversalSegment(rawInput: string): boolean {
  try {
    const withoutQuery = rawInput.split(/[?#]/, 1)[0] ?? ''
    const decoded = decodeURIComponent(withoutQuery).replaceAll('\\', '/')
    return decoded.split('/').includes('..')
  } catch {
    return true
  }
}

export function resolveExtensionSidePanelUrl(
  extensionId: string,
  rawUrl: unknown,
  rawPath: unknown,
): string | undefined {
  if (!extensionId) return undefined
  if (isExtensionPopupUrl(rawUrl) && !hasTraversalSegment(rawUrl)) {
    try {
      const parsed = new URL(rawUrl)
      const decodedSegments = decodeURIComponent(parsed.pathname).split('/').filter(Boolean)
      if (
        parsed.hostname === extensionId &&
        decodedSegments.length > 0 &&
        !decodedSegments.includes('..')
      ) {
        return parsed.toString()
      }
    } catch {
      return undefined
    }
  }
  const normalizedPath = normalizeSidePanelPath(rawPath)
  if (!normalizedPath || hasTraversalSegment(normalizedPath)) return undefined
  try {
    const base = `chrome-extension://${extensionId}/`
    const resolved = new URL(normalizedPath, base)
    if (resolved.protocol !== 'chrome-extension:' || resolved.hostname !== extensionId) {
      return undefined
    }
    const cleanSegments = resolved.pathname.split('/').filter(Boolean)
    if (cleanSegments.length === 0 || cleanSegments.includes('..')) {
      return undefined
    }
    return resolved.toString()
  } catch {
    return undefined
  }
}

export function normalizeSidePanelSurface(
  rawSurface: unknown,
  sidePanelUrl: string,
  ownerIds?: { ownerTabId?: number; ownerWindowId?: number },
): BrowserShellExtensionSidePanelSurface | undefined {
  const record = rawSurface && typeof rawSurface === 'object'
    ? rawSurface as Record<string, unknown>
    : {}
  if (!isExtensionPopupUrl(sidePanelUrl)) return undefined

  const minWidth = dimensionOrDefault(
    record.minWidth,
    DEFAULT_EXTENSION_SIDE_PANEL_SURFACE.minWidth,
    180,
    DEFAULT_EXTENSION_SIDE_PANEL_SURFACE.maxWidth,
  )
  const maxWidth = dimensionOrDefault(
    record.maxWidth,
    DEFAULT_EXTENSION_SIDE_PANEL_SURFACE.maxWidth,
    minWidth,
    900,
  )
  const defaultWidth = dimensionOrDefault(
    record.defaultWidth,
    DEFAULT_EXTENSION_SIDE_PANEL_SURFACE.defaultWidth,
    minWidth,
    maxWidth,
  )
  const ownerTabId = integerFromUnknown(record.ownerTabId) ?? ownerIds?.ownerTabId
  const ownerWindowId = integerFromUnknown(record.ownerWindowId) ?? ownerIds?.ownerWindowId

  return {
    type: 'side-panel',
    url: sidePanelUrl,
    ...(ownerTabId !== undefined && ownerTabId > 0 ? { ownerTabId } : {}),
    ...(ownerWindowId !== undefined && ownerWindowId > 0 ? { ownerWindowId } : {}),
    defaultWidth,
    minWidth,
    maxWidth,
    focusMode: 'side-panel',
    anchorHint: 'side-panel-button',
    closeOnBlur: record.closeOnBlur === true,
    closeOnEscape: record.closeOnEscape !== false,
  }
}

export interface NormalizedExtensionSidePanelOpenRequest {
  extensionId: string
  extensionName: string
  title: string
  windowId: number
  tabId?: number
  path: string
  url: string
  surface: BrowserShellExtensionSidePanelSurface
}

export interface NormalizedExtensionSidePanelCloseRequest {
  extensionId: string
  windowId?: number
  tabId?: number
  path?: string
}

export function normalizeSidePanelOpenRequest(
  raw: unknown,
): NormalizedExtensionSidePanelOpenRequest | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const extensionId = typeof record.extensionId === 'string' ? record.extensionId.trim() : ''
  const surfaceRecord = record.surface && typeof record.surface === 'object'
    ? record.surface as Record<string, unknown>
    : null
  const windowId =
    integerFromUnknown(record.windowId) ??
    integerFromUnknown(record.ownerWindowId) ??
    integerFromUnknown(surfaceRecord?.ownerWindowId)
  if (!extensionId || windowId === undefined || windowId <= 0) return null

  const rawTabId =
    integerFromUnknown(record.tabId) ??
    integerFromUnknown(record.ownerTabId) ??
    integerFromUnknown(surfaceRecord?.ownerTabId)
  const tabId = rawTabId !== undefined && rawTabId > 0 ? rawTabId : undefined

  const url = resolveExtensionSidePanelUrl(
    extensionId,
    record.url ?? surfaceRecord?.url,
    record.path,
  )
  if (!url) return null

  const path = normalizeSidePanelPath(record.path, url)
  if (!path) return null

  const surface = normalizeSidePanelSurface(record.surface, url, {
    ownerTabId: tabId,
    ownerWindowId: windowId,
  })
  if (!surface) return null

  const extensionName = typeof record.extensionName === 'string' && record.extensionName.trim()
    ? record.extensionName.trim()
    : extensionId
  const title = typeof record.title === 'string' && record.title.trim()
    ? record.title.trim()
    : extensionName

  return {
    extensionId,
    extensionName,
    title,
    windowId,
    ...(tabId !== undefined ? { tabId } : {}),
    path,
    url,
    surface,
  }
}

export function normalizeSidePanelCloseRequest(
  raw: unknown,
): NormalizedExtensionSidePanelCloseRequest | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Record<string, unknown>
  const extensionId = typeof record.extensionId === 'string' ? record.extensionId.trim() : ''
  if (!extensionId) return null

  const surfaceRecord = record.surface && typeof record.surface === 'object'
    ? record.surface as Record<string, unknown>
    : null
  const rawWindowId =
    integerFromUnknown(record.windowId) ??
    integerFromUnknown(record.ownerWindowId) ??
    integerFromUnknown(surfaceRecord?.ownerWindowId)
  const windowId = rawWindowId !== undefined && rawWindowId > 0 ? rawWindowId : undefined

  const rawTabId =
    integerFromUnknown(record.tabId) ??
    integerFromUnknown(record.ownerTabId) ??
    integerFromUnknown(surfaceRecord?.ownerTabId)
  const tabId = rawTabId !== undefined && rawTabId > 0 ? rawTabId : undefined

  const fallbackUrl = typeof record.url === 'string' ? record.url : undefined
  const path = normalizeSidePanelPath(record.path, fallbackUrl)

  return {
    extensionId,
    ...(windowId !== undefined ? { windowId } : {}),
    ...(tabId !== undefined ? { tabId } : {}),
    ...(path ? { path } : {}),
  }
}

function normalizeBrowserSurface(rawSurface: unknown): BrowserShellBrowserSurface | undefined {
  const record = rawSurface && typeof rawSurface === 'object'
    ? rawSurface as Record<string, unknown>
    : {}
  if (record.type !== 'extension-action-popup') return undefined
  const url = typeof record.url === 'string' && record.url ? record.url : undefined

  const minWidth = dimensionOrDefault(
    record.minWidth,
    DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.minWidth,
    DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.minWidth,
    DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.maxWidth,
  )
  const minHeight = dimensionOrDefault(
    record.minHeight,
    DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.minHeight,
    DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.minHeight,
    DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.maxHeight,
  )
  const maxWidth = dimensionOrDefault(
    record.maxWidth,
    DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.maxWidth,
    minWidth,
    DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.maxWidth,
  )
  const maxHeight = dimensionOrDefault(
    record.maxHeight,
    DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.maxHeight,
    minHeight,
    DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.maxHeight,
  )

  return {
    type: record.type,
    ...(url ? { url } : {}),
    ...(integerFromUnknown(record.ownerTabId) !== undefined
      ? { ownerTabId: integerFromUnknown(record.ownerTabId) }
      : {}),
    ...(integerFromUnknown(record.ownerWindowId) !== undefined
      ? { ownerWindowId: integerFromUnknown(record.ownerWindowId) }
      : {}),
    defaultWidth: dimensionOrDefault(
      record.defaultWidth,
      DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.defaultWidth,
      minWidth,
      maxWidth,
    ),
    defaultHeight: dimensionOrDefault(
      record.defaultHeight,
      DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.defaultHeight,
      minHeight,
      maxHeight,
    ),
    minWidth,
    minHeight,
    maxWidth,
    maxHeight,
    focusMode: 'panel',
    closeOnBlur: record.closeOnBlur !== false,
    closeOnEscape: record.closeOnEscape !== false,
  }
}

export function normalizePopupSurface(
  rawSurface: unknown,
  popupUrl: string,
): BrowserShellExtensionActionPopupSurface | undefined {
  const surface = normalizeBrowserSurface(rawSurface)
  const surfaceWithDefaults: BrowserShellBrowserSurface =
    surface ?? DEFAULT_EXTENSION_ACTION_POPUP_SURFACE
  const url = surfaceWithDefaults.url ?? popupUrl
  if (!isExtensionPopupUrl(url)) return undefined
  return {
    ...surfaceWithDefaults,
    type: 'extension-action-popup',
    url,
    defaultWidth:
      surfaceWithDefaults.defaultWidth ?? DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.defaultWidth,
    defaultHeight:
      surfaceWithDefaults.defaultHeight ?? DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.defaultHeight,
    minWidth: surfaceWithDefaults.minWidth ?? DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.minWidth,
    minHeight: surfaceWithDefaults.minHeight ?? DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.minHeight,
    maxWidth: surfaceWithDefaults.maxWidth ?? DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.maxWidth,
    maxHeight: surfaceWithDefaults.maxHeight ?? DEFAULT_EXTENSION_ACTION_POPUP_SURFACE.maxHeight,
    focusMode: 'panel',
    closeOnBlur: surfaceWithDefaults.closeOnBlur !== false,
    closeOnEscape: surfaceWithDefaults.closeOnEscape !== false,
  }
}

export async function normalizeAction(
  raw: RawExtensionAction,
  roots: ExtensionResourceRoots,
): Promise<BrowserShellExtensionActionMetadata | null> {
  const extensionId = typeof raw.extensionId === 'string' ? raw.extensionId : ''
  if (!extensionId) return null

  const tabId = integerFromUnknown(raw.tabId)
  const windowId = integerFromUnknown(raw.windowId)
  const iconUrl = await resolveExtensionActionIconUrl(
    typeof raw.iconUrl === 'string' && raw.iconUrl ? raw.iconUrl : undefined,
    roots,
  )
  const popupUrl = typeof raw.popupUrl === 'string' ? raw.popupUrl : ''
  const popupSurface = normalizePopupSurface(raw.popupSurface, popupUrl)

  return {
    extensionId,
    extensionName: typeof raw.extensionName === 'string' ? raw.extensionName : extensionId,
    type: actionTypeFromUnknown(raw.type),
    title: typeof raw.title === 'string' && raw.title ? raw.title : 'Extension action',
    enabled: raw.enabled !== false,
    visible: raw.visible !== false,
    pinned: raw.pinned === true,
    toolbarOrder: integerFromUnknown(raw.toolbarOrder) ?? 0,
    badgeText: typeof raw.badgeText === 'string' ? raw.badgeText : '',
    badgeBackgroundColor: rgbaFromUnknown(raw.badgeBackgroundColor),
    badgeTextColor: rgbaFromUnknown(raw.badgeTextColor),
    hasPopup: raw.hasPopup === true,
    popupUrl,
    ...(popupSurface ? { popupSurface } : {}),
    ...(tabId !== undefined ? { tabId } : {}),
    ...(windowId !== undefined ? { windowId } : {}),
    ...(iconUrl ? { iconUrl } : {}),
  }
}

export function normalizeInvocation(
  raw: RawExtensionAction,
): BrowserShellExtensionActionInvocation | null {
  const extensionId = typeof raw.extensionId === 'string' ? raw.extensionId : ''
  const tabId = integerFromUnknown(raw.tabId)
  const windowId = integerFromUnknown(raw.windowId)
  if (!extensionId || tabId === undefined || windowId === undefined) return null
  const action: BrowserShellExtensionActionInvocationKind =
    raw.action === 'popup'
      ? 'popup'
      : raw.action === 'sidePanel'
        ? 'sidePanel'
        : 'clicked'
  const popupUrl = typeof raw.popupUrl === 'string' && raw.popupUrl ? raw.popupUrl : ''
  const popupSurface = normalizePopupSurface(raw.popupSurface, popupUrl)

  const rawSidePanelSurface = raw.sidePanelSurface ?? (action === 'sidePanel' ? raw.surface : undefined)
  const sidePanelUrl = action === 'sidePanel' || raw.sidePanelUrl !== undefined || raw.sidePanelPath !== undefined
    ? resolveExtensionSidePanelUrl(
        extensionId,
        raw.sidePanelUrl ?? (action === 'sidePanel' ? raw.url : undefined),
        raw.sidePanelPath ?? (action === 'sidePanel' ? raw.path : undefined),
      )
    : undefined
  const sidePanelPath = sidePanelUrl
    ? normalizeSidePanelPath(raw.sidePanelPath ?? (action === 'sidePanel' ? raw.path : undefined), sidePanelUrl)
    : undefined
  const sidePanelSurface = sidePanelUrl
    ? normalizeSidePanelSurface(rawSidePanelSurface, sidePanelUrl, {
        ownerTabId: tabId,
        ownerWindowId: windowId,
      })
    : undefined

  return {
    extensionId,
    extensionName: typeof raw.extensionName === 'string' ? raw.extensionName : extensionId,
    type: actionTypeFromUnknown(raw.type),
    action,
    tabId,
    windowId,
    ...(popupUrl ? { popupUrl } : {}),
    ...(popupSurface ? { popupSurface } : {}),
    ...(sidePanelPath ? { sidePanelPath } : {}),
    ...(sidePanelUrl ? { sidePanelUrl } : {}),
    ...(sidePanelSurface ? { sidePanelSurface } : {}),
  }
}

export async function resolveExtensionSidePanelIconDataUrl(
  extensionId: string,
  extensions: SessionExtensionsApi,
  tabId?: number,
): Promise<string | undefined> {
  try {
    const roots = extensionResourceRootsFromApi(extensions)
    const rawActions = extensions.getAllActions?.(tabOptions(tabId))
    if (Array.isArray(rawActions)) {
      const match = rawActions.find((candidate): candidate is RawExtensionAction => (
        Boolean(candidate && typeof candidate === 'object' && (candidate as RawExtensionAction).extensionId === extensionId)
      ))
      const rawIconUrl = typeof match?.iconUrl === 'string' && match.iconUrl ? match.iconUrl : undefined
      if (rawIconUrl) {
        return await resolveExtensionActionIconUrl(rawIconUrl, roots)
      }
    }
  } catch {
    // Icon resolution is best-effort decorative metadata for the side panel header.
  }
  return undefined
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
