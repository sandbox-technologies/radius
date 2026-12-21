import type { ThemePreference } from '@shared/settings/contracts'

export type ResolvedTheme = 'light' | 'dark'

export type AppearanceSnapshot = {
  preference: ThemePreference
  resolvedTheme: ResolvedTheme
  revision: number
}

export function parseAppearanceSnapshot(value: unknown): AppearanceSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const candidate = value as Partial<AppearanceSnapshot>
  if (
    candidate.preference !== 'light'
    && candidate.preference !== 'dark'
    && candidate.preference !== 'system'
  ) {
    return null
  }
  if (candidate.resolvedTheme !== 'light' && candidate.resolvedTheme !== 'dark') return null
  const { revision } = candidate
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return null
  return {
    preference: candidate.preference,
    resolvedTheme: candidate.resolvedTheme,
    revision,
  }
}
