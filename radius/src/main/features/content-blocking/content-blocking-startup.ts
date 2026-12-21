type ContentBlockingSession = {
  getContentBlockingPrefs?: () => { enabled?: boolean; enabledIsDefault?: boolean }
  setContentBlockingPrefs?: (patch: { enabled: boolean }) => boolean
}

// Initialize only the native default, never an explicit user or managed value.
// Older Electron lanes lack enabledIsDefault and must not be guessed at.
export function initializeContentBlockingDefaults(
  browserSession: ContentBlockingSession,
): boolean {
  const prefs = browserSession.getContentBlockingPrefs?.()
  if (prefs?.enabled !== false || prefs.enabledIsDefault !== true) return false
  return browserSession.setContentBlockingPrefs?.({ enabled: true }) === true
}
