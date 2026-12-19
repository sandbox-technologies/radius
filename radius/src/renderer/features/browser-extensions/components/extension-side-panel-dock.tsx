import * as React from 'react'

import ContentView from '@renderer/features/contentview/components/content-view'
import { useTabs } from '@renderer/features/tabs/context/tabs-context'
import type {
  BrowserShellExtensionSidePanelChangedEvent,
  BrowserShellExtensionSidePanelEntry,
} from '@shared/browser-extensions/action-contracts'

const DEFAULT_SIDE_PANEL_WIDTH_PX = 360

export function ExtensionSidePanelCompatibilityDock({
  children,
  fullscreen,
}: {
  children: React.ReactNode
  fullscreen: boolean
}) {
  const { activeTab } = useTabs()
  const browserTabId =
    typeof activeTab?.browserTabId === 'number' && activeTab.browserTabId > 0
      ? activeTab.browserTabId
      : null

  const [panel, setPanel] = React.useState<BrowserShellExtensionSidePanelEntry | null>(null)
  const [widthPx, setWidthPx] = React.useState<number>(DEFAULT_SIDE_PANEL_WIDTH_PX)
  const [contentViewElement, setContentViewElement] = React.useState<ContentViewElement | null>(null)

  const refresh = React.useCallback(async () => {
    const getSidePanel = window.browserShell?.extensionActions?.getSidePanel
    if (typeof getSidePanel !== 'function') return
    try {
      const state = await getSidePanel({ tabId: browserTabId })
      setPanel(state?.panel ?? null)
      if (typeof state?.widthPx === 'number' && state.widthPx > 0) {
        setWidthPx(state.widthPx)
      }
    } catch {
      setPanel(null)
    }
  }, [browserTabId])

  React.useEffect(() => {
    void refresh()
  }, [refresh])

  React.useEffect(() => {
    const onSidePanelChanged = window.browserShell?.extensionActions?.onSidePanelChanged
    if (typeof onSidePanelChanged !== 'function') return undefined
    return onSidePanelChanged((_event: BrowserShellExtensionSidePanelChangedEvent) => {
      void refresh()
    })
  }, [refresh])

  const boundHandle = React.useMemo(() => {
    const handleId = panel?.webContentsHandleId
    if (typeof handleId !== 'number' || handleId <= 0) return null
    try {
      return window.webContents?.fromId?.(handleId) ?? null
    } catch {
      return null
    }
  }, [panel?.webContentsHandleId])

  const showDock = Boolean(panel && !fullscreen)
  const dockWidth = showDock ? `${widthPx}px` : '0px'

  React.useEffect(() => {
    if (!showDock || !contentViewElement || !boundHandle) {
      return undefined
    }
    const element = contentViewElement as ContentViewElement & {
      bindWebContents?: (target: unknown) => unknown
      unbindWebContents?: () => unknown
    }
    if (typeof element.bindWebContents !== 'function') {
      return undefined
    }
    try {
      void element.bindWebContents(boundHandle)
    } catch {
      // Ignore transient binding races during teardown.
    }
    return () => {
      try {
        element.unbindWebContents?.()
      } catch {
        // Ignore unmount races after panel retirement.
      }
    }
  }, [boundHandle, contentViewElement, showDock])

  const handleClose = React.useCallback(() => {
    void window.browserShell?.extensionActions?.closeSidePanel?.({
      extensionId: panel?.extensionId ?? null,
      tabId: browserTabId,
    })
  }, [browserTabId, panel?.extensionId])

  return (
    <div
      data-extension-side-panel-dock-layout=""
      data-extension-side-panel-open={showDock ? 'true' : 'false'}
      className="relative flex h-full min-h-0 w-full flex-1 overflow-hidden"
      style={{ borderRadius: 'inherit' }}
    >
      <div
        data-extension-side-panel-dock-content=""
        className="absolute inset-y-0 left-0 flex min-w-0 flex-col overflow-hidden"
        style={{
          borderRadius: 'inherit',
          right: dockWidth,
        }}
      >
        {children}
      </div>

      {showDock && panel ? (
        <aside
          aria-label={`${panel.title || panel.extensionName} side panel`}
          data-testid="extension-side-panel-dock"
          className="absolute inset-y-0 right-0 z-30 flex flex-col overflow-hidden border-l border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950"
          style={{ width: dockWidth }}
        >
          <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-neutral-200 bg-neutral-50 px-3 text-xs font-semibold text-neutral-900 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              {panel.iconUrl ? (
                <img
                  src={panel.iconUrl}
                  alt=""
                  width={16}
                  height={16}
                  className="size-4 shrink-0 rounded-sm object-contain"
                />
              ) : null}
              <span className="truncate" title={panel.title || panel.extensionName}>
                {panel.title || panel.extensionName}
              </span>
            </div>
            <button
              type="button"
              aria-label="Close side panel"
              title="Close"
              onClick={handleClose}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded text-neutral-500 hover:bg-neutral-200/70 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
            >
              ×
            </button>
          </header>
          <div className="relative min-h-0 flex-1">
            {boundHandle ? (
              <ContentView
                key={`bound:${panel.webContentsHandleId}`}
                ref={setContentViewElement}
                webcontents-only=""
                style={{ width: '100%', height: '100%', display: 'block' }}
              />
            ) : (
              <ContentView
                key={`url:${panel.partition ?? 'default'}:${panel.url}`}
                partition={panel.partition}
                src={panel.url}
                style={{ width: '100%', height: '100%', display: 'block' }}
              />
            )}
          </div>
        </aside>
      ) : null}
    </div>
  )
}
