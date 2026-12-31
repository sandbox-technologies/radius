import { getPreferredSystemLocale, type SystemLocaleAppLike } from '@main/lib/system-locale'
import {
  DEFAULT_LOCALE,
  DEFAULT_LOCALE_PREFERENCE,
  initRadiusI18n,
  matchSupportedLocale,
  normalizeLocalePreference,
  resolveRadiusLocale,
  SUPPORTED_LOCALES,
  type LocalePreference,
  type SupportedLocale,
} from '@shared/i18n'

export interface StartupLocaleElectronApp extends SystemLocaleAppLike {
  commandLine?: {
    hasSwitch: (name: string) => boolean
    getSwitchValue: (name: string) => string
    appendSwitch: (name: string, value?: string) => void
  }
}

const CHROMIUM_LANG_BY_LOCALE: Record<SupportedLocale, string> = {
  en: 'en-US',
  'zh-CN': 'zh-CN',
}

let startupChromiumLocale: SupportedLocale | null = null

export function chromiumLangForRadiusLocale(locale: SupportedLocale): string {
  return CHROMIUM_LANG_BY_LOCALE[locale]
}

/**
 * Configures Chromium's `--lang` switch before `app.whenReady()` so Chromium-owned
 * UI (DevTools, built-in web chrome, and page menus) matches Radius's resolved
 * language on launch, and records the boot locale so Settings can surface a
 * relaunch hint if the user switches languages during the session.
 */
export function configureStartupChromiumLanguage(
  electronApp: StartupLocaleElectronApp,
  preference: LocalePreference | string | null | undefined,
): SupportedLocale {
  const systemLocale = getPreferredSystemLocale(electronApp)
  const normalizedPreference = normalizeLocalePreference(preference ?? DEFAULT_LOCALE_PREFERENCE)
  const resolvedLocale = resolveRadiusLocale(normalizedPreference, systemLocale)

  const commandLine = electronApp.commandLine
  if (commandLine?.hasSwitch('lang')) {
    const explicitLang = commandLine.getSwitchValue('lang').trim()
    startupChromiumLocale = explicitLang
      ? (matchSupportedLocale(explicitLang, SUPPORTED_LOCALES) ?? DEFAULT_LOCALE)
      : resolveRadiusLocale('system', systemLocale)
  } else if (commandLine) {
    commandLine.appendSwitch('lang', chromiumLangForRadiusLocale(resolvedLocale))
    startupChromiumLocale = resolvedLocale
  } else {
    startupChromiumLocale = resolveRadiusLocale('system', systemLocale)
  }

  initRadiusI18n({
    preference: normalizedPreference,
    systemLocale,
  })
  return startupChromiumLocale
}

export function getStartupChromiumLocale(): SupportedLocale | null {
  return startupChromiumLocale
}

export function doesChromiumLocaleNeedRelaunch(
  targetLocale: SupportedLocale,
  startupLocale: SupportedLocale | null = startupChromiumLocale,
): boolean {
  if (startupLocale === null) return false
  return targetLocale !== startupLocale
}

export function resetStartupChromiumLocaleForTests(): void {
  startupChromiumLocale = null
}
