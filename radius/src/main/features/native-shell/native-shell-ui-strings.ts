import { en, i18n } from '@shared/i18n'

export type NativeShellUiStringKey = keyof typeof en.sidebar

const NATIVE_SHELL_UI_STRING_KEYS = Object.keys(
  en.sidebar,
) as NativeShellUiStringKey[]

/**
 * Resolves every native macOS sidebar/chrome string in the active locale.
 */
export function buildNativeShellUiStrings(): Record<string, string> {
  const strings: Record<string, string> = {}
  for (const key of NATIVE_SHELL_UI_STRING_KEYS) {
    strings[key] = i18n.t(`sidebar.${key}` as never, { skipInterpolation: true })
  }
  return strings
}
