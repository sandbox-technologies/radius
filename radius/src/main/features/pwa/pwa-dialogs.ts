import { showBrowserMessageBox } from '@main/features/dialogs/native-browser-dialog'
import { type BrowserWindow, type MessageBoxOptions } from 'electron'
import type {
  PwaConfirmOpenAppWindowRequest,
  PwaConfirmOpenAppWindowResponse,
  PwaConfirmInstallRequest,
  PwaConfirmInstallResponse,
} from '@shared/pwa/contracts'

// Presentation only. Installing/opening the app remains the caller's job.
export async function confirmOpenPwaAppWindow(
  sourceWindow: BrowserWindow | null,
  request: PwaConfirmOpenAppWindowRequest,
  signal?: AbortSignal,
): Promise<PwaConfirmOpenAppWindowResponse> {
  const appName = String(request?.name || '').trim() || 'this app'
  const options: MessageBoxOptions = {
    signal,
    type: 'question',
    message: `Open ${appName} in its app window?`,
    detail: 'You can keep this link in the current tab or open the installed app in a separate app window.',
    buttons: ['Open App Window', 'Stay in Tab'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  }
  const result = await showBrowserMessageBox(sourceWindow, options)
  return { openIn: result.response === 0 ? 'pwa' : 'tab' }
}

export async function confirmInstallPwa(
  sourceWindow: BrowserWindow | null,
  request: PwaConfirmInstallRequest,
  signal?: AbortSignal,
): Promise<PwaConfirmInstallResponse> {
  const appName = String(request?.name || '').trim() || 'this app'
  const serviceWorkerDetail = (() => {
    if (!request?.serviceWorker) return 'Service worker status is unknown.'
    if (request.serviceWorker.fetchHandler) {
      return 'This app has a service worker with a fetch handler.'
    }
    if (request.serviceWorker.registered) {
      return 'This app has a service worker, but no fetch handler was detected.'
    }
    return 'No service worker was detected for this app.'
  })()
  const options: MessageBoxOptions = {
    signal,
    type: 'question',
    message: `Install ${appName}?`,
    detail: `The app will be saved to this browser profile and can open in a separate app window.\n\n${serviceWorkerDetail}`,
    buttons: ['Install', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    checkboxLabel: 'Open in app window after installing',
    checkboxChecked: true,
    noLink: true,
  }
  const result = await showBrowserMessageBox(sourceWindow, options)
  return {
    install: result.response === 0,
    openAfterInstall: result.checkboxChecked === true,
  }
}
