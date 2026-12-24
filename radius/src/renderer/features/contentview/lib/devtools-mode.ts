export type BrowserShellDevToolsModePreference = 'inline' | 'popout'

export type BrowserShellDevToolsOpenOptions = {
  mode: 'right' | 'bottom' | 'detach' | 'undocked'
}

type DevToolsCapableWebContents = {
  readonly id: number
  readonly devToolsOpened?: boolean
  openDevTools?: (options?: BrowserShellDevToolsOpenOptions & { activate?: boolean; title?: string }) => void
  closeDevTools?: () => void
  setDevToolsWebContents?: (devToolsWebContentsId: number) => void
  addEventListener?: (
    type: 'devtools-closed',
    listener: EventListener,
    options?: boolean | AddEventListenerOptions,
  ) => void
}

export const DEFAULT_DEVTOOLS_MODE_PREFERENCE: BrowserShellDevToolsModePreference = 'inline'

export function parseDevToolsModePreference(value: unknown): BrowserShellDevToolsModePreference {
  return value === 'popout' ? 'popout' : DEFAULT_DEVTOOLS_MODE_PREFERENCE
}

export async function openDevToolsForPreference(
  webContents: DevToolsCapableWebContents,
  preference: BrowserShellDevToolsModePreference,
): Promise<void> {
  if (preference !== 'popout') {
    webContents.openDevTools?.({ mode: 'right' })
    return
  }

  if (!webContents.setDevToolsWebContents) {
    webContents.openDevTools?.({ mode: 'detach' })
    return
  }

  try {
    const host = await window.browserShell.openDevToolsWindow({
      inspectedWebContentsId: webContents.id,
    })
    if (!host.boundInMain) {
      webContents.setDevToolsWebContents(host.devToolsWebContentsId)
    }
    webContents.addEventListener?.(
      'devtools-closed',
      () => {
        void window.browserShell.closeDevToolsWindow({
          inspectedWebContentsId: webContents.id,
        })
      },
      { once: true },
    )
    webContents.openDevTools?.({ mode: 'right', activate: true, title: 'DevTools' })
  } catch (error) {
    console.error('[browser-shell] failed to open popout DevTools window', error)
    webContents.openDevTools?.({ mode: 'detach' })
  }
}

export function closeDevToolsForWebContents(webContents: DevToolsCapableWebContents): void {
  webContents.closeDevTools?.()
  void window.browserShell.closeDevToolsWindow({
    inspectedWebContentsId: webContents.id,
  })
}
