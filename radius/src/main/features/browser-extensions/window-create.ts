import type { BrowserShellTabSessionSnapshot } from '@shared/tabs/tab-session'

export type ExtensionWindowCreateRequest = {
  urls?: string[]
  url?: string
  tabId?: number
  left?: number
  top?: number
  width?: number
  height?: number
  focused?: boolean
  incognito?: boolean
  state?: string
}

export type ExtensionWindowCreateResult = {
  windowId?: number
  error?: string
}

export type ExtensionWindowCreateApi = {
  setWindowCreateHandler?: (
    handler: ((request: ExtensionWindowCreateRequest) => ExtensionWindowCreateResult) | null,
  ) => void
}

export type ExtensionWindowCreateBounds = {
  x: number
  y: number
  width: number
  height: number
}

export type ExtensionWindowCreateOptions = {
  bounds?: ExtensionWindowCreateBounds
  browserTabSessionWindow?: BrowserShellTabSessionSnapshot
  profileId?: string
  show?: boolean
}

export type ExtensionWindowLike = {
  id: number
  getBrowserTabs?: () => ExtensionBrowserTabSnapshot[]
  maximize?: () => void
  minimize?: () => void
  setFullScreen?: (fullscreen: boolean) => void
  showInactive?: () => void
  destroy?: () => void
}

export type ExtensionBrowserTabSnapshot = {
  id: number
  webContentsHandleId?: number
  webContents?: {
    id?: number
  } | null
}

export type ExtensionWindowTabAdoption = {
  browserTabId: number
  sourceWindowId: number
  webContentsId: number
}

export type ExtensionWindowCreateDependencies = {
  createWindow: (options?: ExtensionWindowCreateOptions) => ExtensionWindowLike
  defaultUrl: string
  getWindowsForProfile: (profileId: string) => ExtensionWindowLike[]
  transferTab: (window: ExtensionWindowLike, source: ExtensionWindowTabAdoption) => void
}

export function extensionWindowCreateUrls(
  request: ExtensionWindowCreateRequest,
  defaultUrl: string,
): string[] {
  const urls = Array.isArray(request.urls)
    ? request.urls.filter((url): url is string => typeof url === 'string' && url.trim().length > 0)
    : []
  if (urls.length > 0) return urls
  if (typeof request.url === 'string' && request.url.trim().length > 0) {
    return [request.url]
  }
  return [defaultUrl]
}

export function extensionWindowCreateBounds(
  request: ExtensionWindowCreateRequest,
): ExtensionWindowCreateBounds | undefined {
  const hasPosition = Number.isFinite(request.left) || Number.isFinite(request.top)
  const hasSize = Number.isFinite(request.width) || Number.isFinite(request.height)
  if (!hasPosition && !hasSize) return undefined
  return {
    x: Number.isFinite(request.left) ? Number(request.left) : 100,
    y: Number.isFinite(request.top) ? Number(request.top) : 100,
    width: Number.isFinite(request.width) ? Math.max(320, Number(request.width)) : 1280,
    height: Number.isFinite(request.height) ? Math.max(240, Number(request.height)) : 840,
  }
}

export function resolveExtensionWindowTabAdoption(
  tabId: number,
  windows: ExtensionWindowLike[],
): ExtensionWindowTabAdoption | null {
  if (!Number.isInteger(tabId) || tabId <= 0) return null
  for (const window of windows) {
    const tabs = readBrowserTabs(window)
    const tab = tabs.find((candidate) => candidate.id === tabId)
    const candidateWebContentsId = Number.isInteger(tab?.webContentsHandleId)
      ? tab?.webContentsHandleId
      : tab?.webContents?.id
    if (
      tab &&
      typeof candidateWebContentsId === 'number' &&
      Number.isInteger(candidateWebContentsId) &&
      candidateWebContentsId > 0
    ) {
      return {
        browserTabId: tab.id,
        sourceWindowId: window.id,
        webContentsId: candidateWebContentsId,
      }
    }
  }
  return null
}

export function createWindowForExtensionRequest(
  profileId: string,
  request: ExtensionWindowCreateRequest,
  dependencies: ExtensionWindowCreateDependencies,
): ExtensionWindowCreateResult {
  if (request.incognito) {
    return { error: 'Incognito extension windows are not supported by Radius profiles yet.' }
  }

  const tabAdoption = typeof request.tabId === 'number'
    ? resolveExtensionWindowTabAdoption(request.tabId, dependencies.getWindowsForProfile(profileId))
    : null
  if (typeof request.tabId === 'number' && !tabAdoption) {
    return { error: `No Radius tab exists with tabId ${request.tabId}.` }
  }

  const urls = tabAdoption
    ? []
    : extensionWindowCreateUrls(request, dependencies.defaultUrl)
  const browserTabSessionWindow: BrowserShellTabSessionSnapshot = {
    version: 3,
    tabs: urls.map((url, index) => ({ id: `tab-${index}`, url })),
    groups: [],
    activeTabId: urls.length ? 'tab-0' : null,
  }
  const window = dependencies.createWindow({
    profileId,
    bounds: extensionWindowCreateBounds(request),
    browserTabSessionWindow,
    show: request.focused !== false,
  })
  if (tabAdoption) {
    try { dependencies.transferTab(window, tabAdoption) } catch (error) {
      // Never destroy a destination after a committed transfer, including when
      // an observer/presentation callback throws after native ownership moved.
      if (typeof window.getBrowserTabs === 'function' && window.getBrowserTabs().length === 0) window.destroy?.()
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  applyExtensionWindowState(window, request)
  return { windowId: window.id }
}

function readBrowserTabs(window: ExtensionWindowLike): ExtensionBrowserTabSnapshot[] {
  if (typeof window.getBrowserTabs !== 'function') return []
  try {
    return window.getBrowserTabs()
  } catch (error) {
    console.warn('[browser-shell] failed to inspect extension window source tabs', error)
    return []
  }
}

function applyExtensionWindowState(
  window: ExtensionWindowLike,
  request: ExtensionWindowCreateRequest,
): void {
  if (request.state === 'maximized') {
    window.maximize?.()
  } else if (request.state === 'fullscreen') {
    window.setFullScreen?.(true)
  } else if (request.state === 'minimized') {
    window.minimize?.()
  } else if (request.focused === false) {
    window.showInactive?.()
  }
}
