import type { BrowserShellProfileRecord } from '@shared/profiles/contracts'

export type BrowserImportLaunchResult = {
  importedProfileId: string
}

export type BrowserImportOpenedWindow = {
  windowId: number
}

export type BrowserImportLaunchDeps = {
  runBrowserImportWizard: () => Promise<BrowserShellProfileRecord[]>
  openProfileWindow: (profileId: string) => BrowserImportOpenedWindow | void
  closeSourceWindow?: (options: { importedProfileId: string; importedWindowId: number | null }) => void
  refreshApplicationMenu: () => void
  refreshSettingsWindow: (options: { profileId: string; section: 'profiles' }) => void
}

export async function runBrowserImportLaunch(
  deps: BrowserImportLaunchDeps,
): Promise<BrowserImportLaunchResult | null> {
  const profiles = await deps.runBrowserImportWizard()
  const preferredProfile = profiles[0]
  if (!preferredProfile) {
    return null
  }

  const openResult = deps.openProfileWindow(preferredProfile.id)
  const importedWindowId = openResult && typeof openResult.windowId === 'number'
    ? openResult.windowId
    : null
  deps.closeSourceWindow?.({ importedProfileId: preferredProfile.id, importedWindowId })
  deps.refreshApplicationMenu()
  deps.refreshSettingsWindow({ profileId: preferredProfile.id, section: 'profiles' })

  return {
    importedProfileId: preferredProfile.id,
  }
}
