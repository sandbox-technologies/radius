import { showBrowserMessageBox } from '@main/features/dialogs/native-browser-dialog'
import {
  app,
  BrowserWindow,
  ipcMain,
} from 'electron'

import {
  EXTERNAL_PROTOCOL_DIALOG_SHOW_CHANNEL,
  type ExternalProtocolDialogRequest,
  type ExternalProtocolDialogResponse,
} from '@shared/navigation/contracts'

function displayOrigin(request: ExternalProtocolDialogRequest): string {
  try {
    const parsed = new URL(request.initiatingOrigin || request.origin)
    return parsed.host || request.origin
  } catch {
    return request.origin || 'this site'
  }
}

// The OS knows which app handles the link ("Mail" for mailto:); it returns ''
// when none is registered.
function registeredAppName(url: string): string {
  try {
    return app.getApplicationNameForProtocol(url).trim().replace(/\.app$/iu, '').trim()
  } catch {
    return ''
  }
}

function externalProtocolAppName(request: ExternalProtocolDialogRequest): string {
  const registered = registeredAppName(request.url)
  if (registered) return registered
  const scheme = request.scheme.trim().toLowerCase()
  if (!scheme) return 'application'
  const knownNames: Record<string, string> = {
    slack: 'Slack',
    zoommtg: 'Zoom',
    zoomus: 'Zoom',
  }
  if (knownNames[scheme]) return knownNames[scheme]
  return scheme
    .split(/[-_+.\s]+/u)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join(' ') || `${scheme} application`
}

export async function showExternalProtocolDialog(
  parent: BrowserWindow,
  request: ExternalProtocolDialogRequest,
  signal?: AbortSignal,
): Promise<ExternalProtocolDialogResponse> {
  try {
    const appName = externalProtocolAppName(request)
    const origin = displayOrigin(request)
    const { response, checkboxChecked } = await showBrowserMessageBox(parent, {
      signal,
      type: 'question',
      title: `Open ${appName}?`,
      message: `Open ${appName}?`,
      detail: `${origin} wants to open this application.\n\n${request.url}`,
      buttons: ['Cancel', `Open ${appName}`],
      defaultId: 0,
      cancelId: 0,
      checkboxLabel: `Always allow ${origin} to open ${request.scheme} links in the associated app`,
      checkboxChecked: false,
      noLink: true,
    })
    return response === 1
      ? { action: 'open', rememberChoice: checkboxChecked === true }
      : { action: 'cancel' }
  } catch (error) {
    console.warn('[browser-shell:navigation] external protocol dialog failed', error)
    return { action: 'cancel' }
  }
}

export function registerExternalProtocolDialogHandlers(): void {
  ipcMain.handle(
    EXTERNAL_PROTOCOL_DIALOG_SHOW_CHANNEL,
    async (
      event,
      request: ExternalProtocolDialogRequest,
    ): Promise<ExternalProtocolDialogResponse> => {
      const sourceWindow = BrowserWindow.fromWebContents(event.sender)
      if (!sourceWindow || sourceWindow.isDestroyed()) return { action: 'cancel' }
      return showExternalProtocolDialog(sourceWindow, request)
    },
  )
}
