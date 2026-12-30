import { BrowserWindow, ipcMain, type WebContents } from 'electron'

import {
  FIND_IN_PAGE_EVENT_CHANNEL,
  FIND_IN_PAGE_HIDE_CHANNEL,
  FIND_IN_PAGE_SHOW_CHANNEL,
  FIND_IN_PAGE_UPDATE_CHANNEL,
  type FindInPageHideRequest,
  type FindInPageNativeEvent,
  type FindInPageShowRequest,
  type FindInPageUpdateRequest,
} from '@shared/find-in-page/contracts'
import {
  enterNativeBrowserSurface,
  leaveNativeBrowserSurface,
} from '@main/features/browser-surfaces/native-surface-coordinator'
import { getNativeFindInPageBridge } from '@main/features/find-in-page/native-find-in-page-bridge'
import { getNativeAppearanceForWindow } from '@main/lib/native-appearance'
import { getNativeBrowserShellBridge } from '@main/features/native-shell/native-browser-shell-bridge'
import {
  getNativeBrowserShellIdForWebContents,
  getNativeBrowserShellViewportRect,
} from '@main/features/native-shell/native-browser-shell'

function getFindInPageSurfaceToken(sessionId: string): string {
  return `find-in-page:${sessionId}`
}

type ActiveFindInPagePresenter = {
  targetWebContentsId: number | undefined
} & (
  | { kind: 'swift'; shellId: string }
  | { kind: 'legacy' }
)

function getFindInPagePresenterKey(senderId: number, sessionId: string): string {
  return `${senderId}:${sessionId}`
}

export function registerFindInPageHandlers(): void {
  const bridge = getNativeFindInPageBridge()
  const nativeShellBridge = getNativeBrowserShellBridge()
  const activePresenters = new Map<string, ActiveFindInPagePresenter>()
  const allowLegacyPresenter =
    process.env.RADIUS_NATIVE_FIND_IN_PAGE_FALLBACK !== '0'

  ipcMain.handle(
    FIND_IN_PAGE_SHOW_CHANNEL,
    (event, request: FindInPageShowRequest): boolean => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (!sourceWindow || sourceWindow.isDestroyed()) return false

      const sender = event.sender
      const nativeShellId = getNativeBrowserShellIdForWebContents(sender)
      const useSwiftPresenter = Boolean(
        process.env.RADIUS_SWIFT_FIND_IN_PAGE !== '0'
        && nativeShellId
        && nativeShellBridge.isFindInPageAvailable(),
      )
      if (
        !useSwiftPresenter
        && (!allowLegacyPresenter || !bridge.isAvailable())
      ) return false
      const viewportRect = resolveFindInPageViewportRect(sender, request)
      if (viewportRect === null) return false
      const normalizedRequest = normalizeShowRequest(
        request,
        getNativeAppearanceForWindow(sourceWindow),
        viewportRect,
      )
      const sourceWindowId = sourceWindow.id
      const surfaceToken = getFindInPageSurfaceToken(normalizedRequest.sessionId)
      const presenterKey = getFindInPagePresenterKey(
        sender.id,
        normalizedRequest.sessionId,
      )
      const sendEvent = (payload: FindInPageNativeEvent) => {
        if (!sender.isDestroyed()) sender.send(FIND_IN_PAGE_EVENT_CHANNEL, payload)
      }
      let presenter: ActiveFindInPagePresenter = {
        kind: 'legacy',
        targetWebContentsId: normalizedRequest.targetWebContentsId,
      }
      let shown = useSwiftPresenter && nativeShellId
        ? nativeShellBridge.showFindInPage(nativeShellId, normalizedRequest, sendEvent)
        : false
      if (shown && nativeShellId) {
        presenter = {
          kind: 'swift',
          shellId: nativeShellId,
          targetWebContentsId: normalizedRequest.targetWebContentsId,
        }
      }
      if (!shown && allowLegacyPresenter && bridge.isAvailable()) {
        presenter = {
          kind: 'legacy',
          targetWebContentsId: normalizedRequest.targetWebContentsId,
        }
        shown = bridge.showFindInPage(
          sourceWindow.getNativeWindowHandle(),
          normalizedRequest,
          sendEvent,
        )
      }
      if (!shown) return false
      activePresenters.set(presenterKey, presenter)

      enterNativeBrowserSurface(sourceWindowId, {
        kind: 'find-in-page',
        token: surfaceToken,
        reposition: () => {
          const currentPresenter = activePresenters.get(presenterKey)
          if (currentPresenter !== presenter || sender.isDestroyed()) return
          const refreshedRect = getNativeBrowserShellViewportRect(
            sender,
            currentPresenter.targetWebContentsId,
          )
          if (!refreshedRect) return
          const refreshedUpdate = normalizeUpdateRequest(
            {
              sessionId: normalizedRequest.sessionId,
              targetWebContentsId: currentPresenter.targetWebContentsId,
            },
            refreshedRect,
          )
          if (currentPresenter.kind === 'swift') {
            nativeShellBridge.updateFindInPage(
              currentPresenter.shellId,
              refreshedUpdate,
            )
          } else {
            bridge.updateFindInPage(refreshedUpdate)
          }
        },
        close: () => {
          activePresenters.delete(presenterKey)
          if (presenter.kind === 'swift') {
            nativeShellBridge.hideFindInPage(
              presenter.shellId,
              normalizedRequest.sessionId,
            )
          } else {
            bridge.hideFindInPage(normalizedRequest.sessionId)
          }
          if (!sender.isDestroyed()) {
            sender.send(FIND_IN_PAGE_EVENT_CHANNEL, {
              sessionId: normalizedRequest.sessionId,
              action: 'close',
            })
          }
        },
      })
      return true
    },
  )

  ipcMain.handle(
    FIND_IN_PAGE_UPDATE_CHANNEL,
    (event, request: FindInPageUpdateRequest): boolean => {
      const viewportRect = resolveFindInPageViewportRect(event.sender, request)
      if (viewportRect === null) return false
      const normalizedRequest = normalizeUpdateRequest(request, viewportRect)
      const presenter = activePresenters.get(
        getFindInPagePresenterKey(event.sender.id, normalizedRequest.sessionId),
      )
      if (!presenter) return false
      if (normalizedRequest.targetWebContentsId !== undefined) {
        presenter.targetWebContentsId = normalizedRequest.targetWebContentsId
      }
      if (presenter.kind === 'swift') {
        return nativeShellBridge.updateFindInPage(
          presenter.shellId,
          normalizedRequest,
        )
      }
      return bridge.updateFindInPage(normalizedRequest)
    },
  )

  ipcMain.handle(
    FIND_IN_PAGE_HIDE_CHANNEL,
    (event, request: FindInPageHideRequest): boolean => {
      const sessionId = String(request?.sessionId ?? '')
      const presenterKey = getFindInPagePresenterKey(event.sender.id, sessionId)
      const presenter = activePresenters.get(presenterKey)
      const hidden = presenter?.kind === 'swift'
        ? nativeShellBridge.hideFindInPage(presenter.shellId, sessionId)
        : presenter?.kind === 'legacy'
          ? bridge.hideFindInPage(sessionId)
          : false
      activePresenters.delete(presenterKey)
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (sourceWindow) {
        leaveNativeBrowserSurface(
          sourceWindow.id,
          'find-in-page',
          getFindInPageSurfaceToken(sessionId),
          'explicit-hide',
        )
      }
      return hidden
    },
  )
}

function normalizeShowRequest(
  request: FindInPageShowRequest,
  appearance: FindInPageShowRequest['appearance'],
  viewportRect: FindInPageShowRequest['viewportRect'],
): FindInPageShowRequest {
  return {
    sessionId: String(request?.sessionId ?? ''),
    targetWebContentsId: normalizeTargetWebContentsId(request?.targetWebContentsId),
    viewportRect: {
      x: Number(viewportRect?.x) || 0,
      y: Number(viewportRect?.y) || 0,
      width: Math.max(0, Number(viewportRect?.width) || 0),
      height: Math.max(0, Number(viewportRect?.height) || 0),
    },
    value: String(request?.value ?? ''),
    matchCount: normalizeFindResultCount(request?.matchCount),
    activeMatchOrdinal: normalizeFindResultCount(request?.activeMatchOrdinal),
    appearance,
  }
}

function normalizeUpdateRequest(
  request: FindInPageUpdateRequest,
  viewportRect: FindInPageUpdateRequest['viewportRect'],
): FindInPageUpdateRequest {
  return {
    sessionId: String(request?.sessionId ?? ''),
    targetWebContentsId: normalizeTargetWebContentsId(request?.targetWebContentsId),
    viewportRect: viewportRect
      ? {
          x: Number(viewportRect.x) || 0,
          y: Number(viewportRect.y) || 0,
          width: Math.max(0, Number(viewportRect.width) || 0),
          height: Math.max(0, Number(viewportRect.height) || 0),
        }
      : undefined,
    value: typeof request?.value === 'string' ? request.value : undefined,
    matchCount:
      request?.matchCount === undefined
        ? undefined
        : normalizeFindResultCount(request.matchCount),
    activeMatchOrdinal:
      request?.activeMatchOrdinal === undefined
        ? undefined
        : normalizeFindResultCount(request.activeMatchOrdinal),
  }
}

function resolveFindInPageViewportRect(
  sender: WebContents,
  request: FindInPageShowRequest | FindInPageUpdateRequest,
): FindInPageShowRequest['viewportRect'] | null | undefined {
  const targetWebContentsId = normalizeTargetWebContentsId(request?.targetWebContentsId)
  const nativeRect = getNativeBrowserShellViewportRect(sender, targetWebContentsId)
  return nativeRect === undefined ? request.viewportRect : nativeRect
}

function normalizeTargetWebContentsId(value: unknown): number | undefined {
  const numeric = Number(value)
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : undefined
}

function normalizeFindResultCount(value: unknown): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return -1
  return Math.max(-1, Math.trunc(numeric))
}
