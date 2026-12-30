import { homedir } from 'os'
import { isAbsolute, resolve } from 'path'

export const BROWSER_SHELL_LOAD_EXTENSION_ENV = 'BROWSER_SHELL_LOAD_EXTENSION'

export interface StartupExtensionPathOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  home?: string
}

function expandHomePrefix(value: string, home: string): string {
  if (value === '~') return home
  if (value.startsWith('~/')) return resolve(home, value.slice(2))
  return value
}

export function resolveStartupExtensionPaths({
  cwd = process.cwd(),
  env = process.env,
  home = homedir(),
}: StartupExtensionPathOptions = {}): string[] {
  const rawValues = [
    env[BROWSER_SHELL_LOAD_EXTENSION_ENV],
  ].filter((value): value is string => typeof value === 'string' && value.trim().length > 0)

  const seen = new Set<string>()
  const paths: string[] = []

  for (const rawValue of rawValues) {
    for (const entry of rawValue.split(/[,\n]/)) {
      const trimmed = entry.trim()
      if (!trimmed) continue
      const expanded = expandHomePrefix(trimmed, home)
      const absolute = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded)
      if (seen.has(absolute)) continue
      seen.add(absolute)
      paths.push(absolute)
    }
  }

  return paths
}
