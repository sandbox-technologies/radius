import * as electron from 'electron'

export type SystemLocaleAppLike = {
  getPreferredSystemLanguages?: () => string[]
  getLocale?: () => string
  isReady?: () => boolean
}

function defaultElectronApp(): SystemLocaleAppLike | undefined {
  return typeof electron.app === 'object' && electron.app !== null ? electron.app : undefined
}

/**
 * Reads the OS preferred language list instead of Chromium's UI locale
 * (`app.getLocale()`). When `--lang` overrides Chromium's UI locale at startup,
 * `app.getLocale()` keeps reporting that override until relaunch, whereas
 * `app.getPreferredSystemLanguages()` continues to reflect the OS setting and
 * is safe to call before `app.whenReady()`.
 */
export function getPreferredSystemLocale(
  electronApp: SystemLocaleAppLike | null | undefined = defaultElectronApp(),
): string | undefined {
  if (typeof electronApp?.getPreferredSystemLanguages === 'function') {
    try {
      const preferred = electronApp.getPreferredSystemLanguages()
      const primary = Array.isArray(preferred)
        ? preferred.find((entry) => typeof entry === 'string' && entry.trim().length > 0)?.trim()
        : undefined
      if (primary) {
        return primary
      }
    } catch {
      // Fall through to app.getLocale() when preferred system languages are unavailable.
    }
  }
  if (typeof electronApp?.getLocale === 'function') {
    if (typeof electronApp.isReady === 'function' && !electronApp.isReady()) {
      return undefined
    }
    try {
      const locale = electronApp.getLocale().trim()
      return locale || undefined
    } catch {
      return undefined
    }
  }
  return undefined
}
