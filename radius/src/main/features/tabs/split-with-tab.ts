// Browser-shell main-process glue for the native "Split with tab" menu.

import { BrowserWindow, ipcMain } from 'electron'

import { getNativeAppearanceForWindow } from '@main/lib/native-appearance'
import {
  SPLIT_WITH_TAB_HIDE_MENU_CHANNEL,
  SPLIT_WITH_TAB_SHOW_MENU_CHANNEL,
  type SplitWithTabMenuHideRequest,
  type SplitWithTabMenuShowRequest,
  type SplitWithTabMenuShowResponse,
} from '@shared/split-with-tab/contracts'
import {
  TAB_SEARCH_HOVER_PREVIEW_EVENT,
  type TabSearchHoverPreviewEvent,
} from '@shared/tab-search/contracts'
import { getNativeTabSearchPopoverBridge } from '@main/features/tabs/native-tab-search-popover-bridge'
import {
  SplitWithTabPromptRegistry,
  type SplitWithTabPromptRecord,
} from '@main/features/tabs/split-with-tab-prompt-registry'

const DISMISSED_RESPONSE: SplitWithTabMenuShowResponse = {
  action: 'dismiss',
  tabId: null,
}

function isSupportedResponse(
  intent: SplitWithTabMenuShowResponse,
): intent is SplitWithTabMenuShowResponse {
  return intent.action === 'select' ||
    intent.action === 'new-tab' ||
    intent.action === 'move-tab-left' ||
    intent.action === 'move-tab-right' ||
    intent.action === 'add-left-split' ||
    intent.action === 'add-right-split' ||
    intent.action === 'add-down-split' ||
    intent.action === 'add-up-split' ||
    intent.action === 'separate-tab-from-split' ||
    intent.action === 'cancel' ||
    intent.action === 'dismiss'
}

/** Direct AppKit presenter for a window-owned service, without renderer IPC. */
export function mainSplitWithTabPresenter(sourceWindow: BrowserWindow) {
  const bridge = getNativeTabSearchPopoverBridge()
  return {
    async show(request: SplitWithTabMenuShowRequest): Promise<SplitWithTabMenuShowResponse> {
      if (sourceWindow.isDestroyed() || !bridge.isAvailable()) throw Error('The native split picker is unavailable')
      const response = await bridge.showTabSearchPopover(request.promptId, sourceWindow.getNativeWindowHandle(), {
        ...request, menuKind: 'split-with-tab', sectionTitle: 'SPLIT WITH TAB',
        includeNewTabItem: false, appearance: getNativeAppearanceForWindow(sourceWindow),
      })
      return isSupportedResponse(response as SplitWithTabMenuShowResponse) ? response as SplitWithTabMenuShowResponse : DISMISSED_RESPONSE
    },
    hide: (promptId: string) => { bridge.hideTabSearchPopover(promptId) },
  }
}

export function registerSplitWithTabHandlers(): void {
  const legacyBridge = getNativeTabSearchPopoverBridge()
  const prompts = new SplitWithTabPromptRegistry()

  ipcMain.handle(
    SPLIT_WITH_TAB_SHOW_MENU_CHANNEL,
    async (
      event,
      request: SplitWithTabMenuShowRequest,
    ): Promise<SplitWithTabMenuShowResponse> => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (!sourceWindow || sourceWindow.isDestroyed()) {
        return DISMISSED_RESPONSE
      }

      try {
        const promptId = String(request?.promptId ?? '').slice(0, 256)
        if (!promptId) return DISMISSED_RESPONSE
        const sender = event.sender
        const onPreview = (tabId: number | null) => {
          if (sender.isDestroyed()) return
          const payload: TabSearchHoverPreviewEvent = { promptId, tabId }
          sender.send(TAB_SEARCH_HOVER_PREVIEW_EVENT, payload)
        }
        const payload = {
          promptId,
          anchorRect: {
            x: Number(request?.anchorRect?.x) || 0,
            y: Number(request?.anchorRect?.y) || 0,
            width: Math.max(0, Number(request?.anchorRect?.width) || 0),
            height: Math.max(0, Number(request?.anchorRect?.height) || 0),
          },
          coordinateSpace: request?.coordinateSpace === 'screen' ? 'screen' as const : 'view' as const,
          tabs: Array.isArray(request?.tabs)
            ? request.tabs.map((tab) => ({
                tabId: Number(tab?.tabId) || 0,
                title: String(tab?.title ?? '').slice(0, 1_000),
                url: String(tab?.url ?? '').slice(0, 4_000),
                faviconDataUri:
                  typeof tab?.faviconDataUri === 'string'
                    ? tab.faviconDataUri.slice(0, 1_500_000)
                    : null,
                active: Boolean(tab?.active),
              }))
            : [],
          placement: request?.placement === 'left' ? 'left' as const : 'below' as const,
          menuKind: 'split-with-tab' as const,
          sectionTitle: 'SPLIT WITH TAB',
          includeNewTabItem: !Array.isArray(request?.commands) || request.commands.length === 0,
          commands: Array.isArray(request?.commands)
            ? request.commands.map((command) => ({
                action: command.action,
                label: String(command?.label ?? '').slice(0, 160),
                enabled: command?.enabled !== false,
                separatorBefore: Boolean(command?.separatorBefore),
              }))
            : [],
          appearance: getNativeAppearanceForWindow(sourceWindow),
        }

        if (!legacyBridge.isAvailable()) return DISMISSED_RESPONSE
        const record: SplitWithTabPromptRecord = {
          promptId,
          senderId: sender.id,
          hide: () => legacyBridge.hideTabSearchPopover(promptId),
        }
        prompts.replace(record)
        try {
          const intent = await legacyBridge.showTabSearchPopover(
            promptId,
            sourceWindow.getNativeWindowHandle(),
            payload,
            onPreview,
          )
          return intent && isSupportedResponse(intent) ? intent : DISMISSED_RESPONSE
        } finally {
          prompts.release(record)
        }
      } catch (error) {
        console.error('[browser-shell] split-with-tab menu bridge error', error)
        return DISMISSED_RESPONSE
      }
    },
  )

  ipcMain.handle(
    SPLIT_WITH_TAB_HIDE_MENU_CHANNEL,
    (event, request: SplitWithTabMenuHideRequest): boolean => {
      const promptId = String(request?.promptId ?? '').slice(0, 256)
      if (!promptId) return false
      return prompts.dismiss(event.sender.id, promptId)
    },
  )
}
