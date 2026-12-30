import { app, ipcMain } from 'electron'

import {
  DEFAULT_BROWSER_GET_STATUS_CHANNEL,
  DEFAULT_BROWSER_SET_CHANNEL,
  type DefaultBrowserStatus,
  type SetDefaultBrowserResponse,
} from '@shared/default-browser/contracts'
import {
  DEFAULT_BROWSER_SCHEMES,
  createDefaultBrowserStatus,
  createSetDefaultBrowserResponse,
  selectDefaultBrowserRegistrationSchemes,
  type DefaultBrowserProtocolStatus,
  type DefaultBrowserScheme,
} from './default-browser-selection'

export {
  DEFAULT_BROWSER_SCHEMES,
  createDefaultBrowserStatus,
  createSetDefaultBrowserResponse,
  selectDefaultBrowserRegistrationSchemes,
  type DefaultBrowserProtocolStatus,
  type DefaultBrowserScheme,
}

type DefaultBrowserUrlHandlers = {
  openUrlInProfile: (profileId: string, url: string) => void
  resolveProfileId: () => string
}

const MAX_PENDING_DEFAULT_BROWSER_URLS = 32

let defaultBrowserUrlRoutingReady = false
const pendingDefaultBrowserUrls: string[] = []

function readDefaultBrowserProtocolStatus(): DefaultBrowserProtocolStatus {
  return Object.fromEntries(
    DEFAULT_BROWSER_SCHEMES.map((scheme) => [scheme, app.isDefaultProtocolClient(scheme)]),
  ) as DefaultBrowserProtocolStatus
}

export function getDefaultBrowserStatus(): DefaultBrowserStatus {
  const protocols = readDefaultBrowserProtocolStatus()
  return createDefaultBrowserStatus(protocols)
}

function isDefaultBrowserNavigationUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return DEFAULT_BROWSER_SCHEMES.includes(url.protocol.replace(':', '') as DefaultBrowserScheme)
  } catch {
    return false
  }
}

export function openDefaultBrowserUrl(
  url: string,
  handlers: DefaultBrowserUrlHandlers,
): void {
  if (!isDefaultBrowserNavigationUrl(url)) {
    return
  }

  if (!app.isReady() || !defaultBrowserUrlRoutingReady) {
    // Bound the queue and drop duplicates so a slow or failed startup can't grow it
    // without limit; if the cap is exceeded, keep the most recent URLs.
    if (!pendingDefaultBrowserUrls.includes(url)) {
      pendingDefaultBrowserUrls.push(url)
      if (pendingDefaultBrowserUrls.length > MAX_PENDING_DEFAULT_BROWSER_URLS) {
        pendingDefaultBrowserUrls.shift()
      }
    }
    return
  }

  const profileId = handlers.resolveProfileId()
  handlers.openUrlInProfile(profileId, url)
}

export function handleDefaultBrowserOpenUrl(
  url: string,
  handlers: DefaultBrowserUrlHandlers,
): void {
  openDefaultBrowserUrl(url, handlers)
}

function flushPendingDefaultBrowserUrls(handlers: DefaultBrowserUrlHandlers): void {
  if (pendingDefaultBrowserUrls.length === 0) return
  const urls = pendingDefaultBrowserUrls.splice(0)
  for (const url of urls) {
    openDefaultBrowserUrl(url, handlers)
  }
}

export function markDefaultBrowserUrlRoutingReady(
  handlers: DefaultBrowserUrlHandlers,
): void {
  defaultBrowserUrlRoutingReady = true
  flushPendingDefaultBrowserUrls(handlers)
}

export function extractDefaultBrowserUrlsFromArgv(argv: readonly string[]): string[] {
  return argv.filter(isDefaultBrowserNavigationUrl)
}

export function registerDefaultBrowserHandlers(): void {
  ipcMain.handle(DEFAULT_BROWSER_GET_STATUS_CHANNEL, () => getDefaultBrowserStatus())
  ipcMain.handle(DEFAULT_BROWSER_SET_CHANNEL, (): SetDefaultBrowserResponse => setDefaultBrowser())
}

export function setDefaultBrowser(): SetDefaultBrowserResponse {
  const protocols = readDefaultBrowserProtocolStatus()
  const requestedSchemes = selectDefaultBrowserRegistrationSchemes(protocols)

  for (const scheme of requestedSchemes) {
    try {
      app.setAsDefaultProtocolClient(scheme)
    } catch {
      // Ignore registration errors and return the observed protocol status below.
    }
  }

  const status = getDefaultBrowserStatus()
  return createSetDefaultBrowserResponse(status)
}
