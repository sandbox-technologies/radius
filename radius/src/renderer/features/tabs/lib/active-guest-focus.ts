import { isChatComposerSurfaceUrl } from '@shared/tabs/chat-composer-surface'
export { isChatComposerSurfaceUrl } from '@shared/tabs/chat-composer-surface'
import type { BrowserFocusIntent } from '@shared/tabs/browser-focus-intent'
import {
  parseTerminalPopoutPageUrl,
} from '@shared/internal-pages/urls'

export type ActiveGuestFocusMode = 'chat-composer' | 'page' | 'preserve'

export type ActiveGuestFocusReason =
  | 'active-tab-create'
  | 'active-tab-close'
  | 'active-tab-navigation'
  | 'adjacent-slot-switch'
  | 'indexed-slot-switch'
  | 'explicit-active-tab-focus'
  | 'page-focus-restore'
  | 'observed-active-tab-navigation'
  | 'tab-switch'
  | 'window-restore'

export interface ActiveGuestFocusPolicyOptions {
  activeTabId?: number | null
  focusMode?: ActiveGuestFocusMode
  targetTabId?: number | null
  targetUrl?: string | null
}

/** A close may transfer the removed page's input ownership, never another owner's. */
export function shouldFocusCloseSuccessor({
  closedTabIds,
  previousActiveTabId,
  nextActiveTabId,
  focusIntent,
}: {
  closedTabIds: readonly number[]
  previousActiveTabId: number | null
  nextActiveTabId: number | null
  focusIntent: BrowserFocusIntent | null
}): boolean {
  if (nextActiveTabId === null || closedTabIds.includes(nextActiveTabId)) return false
  if (!focusIntent) return previousActiveTabId !== null && closedTabIds.includes(previousActiveTabId)
  return focusIntent.targetTabId !== null && closedTabIds.includes(focusIntent.targetTabId) &&
    ['page', 'chat-composer', 'browser-chrome'].includes(focusIntent.target)
}

export function isTerminalPageUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl) return false
  if (parseTerminalPopoutPageUrl(rawUrl)) return true

  try {
    const url = new URL(rawUrl)
    return (
      url.protocol === 'radius:' &&
      url.hostname === 'terminal'
    )
  } catch {
    return false
  }
}


/**
 * Tab activation defaults to the page's primary input surface. Chat/newtab
 * guests require a composite native-guest + DOM-composer focus request;
 * ordinary pages only require native guest focus.
 */
export function resolveActiveGuestFocusMode(
  focusMode: ActiveGuestFocusMode | undefined,
  targetUrl: string | undefined | null,
): ActiveGuestFocusMode {
  if (focusMode) return focusMode
  return isChatComposerSurfaceUrl(targetUrl) ? 'chat-composer' : 'page'
}

export function shouldFocusActiveGuest({
  activeTabId,
  focusMode,
  targetTabId,
  targetUrl,
}: ActiveGuestFocusPolicyOptions): boolean {
  if (focusMode === 'preserve') return false
  if (
    typeof activeTabId === 'number' &&
    typeof targetTabId === 'number' &&
    activeTabId !== targetTabId
  ) {
    return false
  }
  if (focusMode === 'chat-composer') return isChatComposerSurfaceUrl(targetUrl)
  if (isTerminalPageUrl(targetUrl)) return true
  if (isChatComposerSurfaceUrl(targetUrl)) return false
  return true
}

export function focusContentViewGuest(
  element: Pick<ContentViewElement, 'focusGuest'> | null | undefined,
): boolean {
  if (!element || typeof element.focusGuest !== 'function') return false
  return element.focusGuest()
}

type BoundContentViewFocusElement = Pick<ContentViewElement, 'focusGuest'> & {
  getBoundWebContentsId?: () => number | undefined
}

type HolderBackedGuestFocusTarget = {
  id: number
  isDestroyed?: boolean
  focusContentViewGuest?: () => boolean
}

/** Focus a guest only when the active and bound native tab both match it. */
export function focusContentViewGuestForTab(
  element: BoundContentViewFocusElement | null | undefined,
  activeTabId: number | null | undefined,
  targetTabId: number,
  webContents?: HolderBackedGuestFocusTarget | null,
): boolean {
  if (activeTabId !== targetTabId) return false
  if (
    webContents &&
    webContents.id === targetTabId &&
    webContents.isDestroyed !== true &&
    typeof webContents.focusContentViewGuest === 'function'
  ) {
    try {
      if (webContents.focusContentViewGuest()) return true
    } catch {
      // Keep the temporary DOM compatibility focus path available.
    }
  }
  if (!element) return false
  const boundTabId = element.getBoundWebContentsId?.()
  if (boundTabId !== undefined && boundTabId !== targetTabId) return false
  return focusContentViewGuest(element)
}
