import type { OAuthCredentials } from '@earendil-works/pi-ai/oauth'
import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { chmod, mkdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { getInferenceProviderDefinition, type InferenceProviderId } from '../../../shared/agent-auth/inference-providers.ts'
import { writeUtf8File } from '../encoding/safe-utf8.ts'
import { radiusBrowserHome } from '../persistence/radius-browser-state.ts'
import { INFERENCE_ANTHROPIC_PROVIDER_ID } from './oauth-provider'

const INFERENCE_AGENT_DIR_ENV = 'PI_CODING_AGENT_DIR'
const INFERENCE_AGENT_CONFIG_FILENAMES = ['auth.json', 'models.json'] as const
const completedLegacyAgentMigrationKeys = new Set<string>()

type ApiKeyCredential = {
  type: 'api_key'
  key: string
}

type OAuthCredential = {
  type: 'oauth'
} & OAuthCredentials

export type AuthCredential = ApiKeyCredential | OAuthCredential
export type AuthData = Record<string, AuthCredential>

export function expandTildePath(value: string): string {
  if (value === '~') return homedir()
  if (value.startsWith('~/')) return path.join(homedir(), value.slice(2))
  return value
}

export function getAgentDir(): string {
  const envDir = process.env[INFERENCE_AGENT_DIR_ENV]?.trim()
  return envDir ? expandTildePath(envDir) : getRadiusAgentDir()
}

export function getRadiusAgentDir(): string {
  return path.join(radiusBrowserHome(), 'pi', 'agent')
}

export function getLegacyAgentDir(): string {
  return path.join(homedir(), '.pi', 'agent')
}

export function getAuthPath(agentDir = getAgentDir()): string {
  return path.join(agentDir, 'auth.json')
}

export function getModelsPath(agentDir = getAgentDir()): string {
  return path.join(agentDir, 'models.json')
}

export async function ensureAgentDir(agentDir = getAgentDir()): Promise<string> {
  await mkdir(agentDir, { recursive: true, mode: 0o700 })
  return agentDir
}

function isDefaultRadiusAgentDir(agentDir: string): boolean {
  return !process.env[INFERENCE_AGENT_DIR_ENV]?.trim() && path.resolve(agentDir) === path.resolve(getRadiusAgentDir())
}

export function migrateLegacyAgentConfigIfNeeded({
  targetAgentDir = getAgentDir(),
  legacyAgentDir = getLegacyAgentDir(),
}: {
  targetAgentDir?: string
  legacyAgentDir?: string
} = {}): void {
  if (!isDefaultRadiusAgentDir(targetAgentDir)) return
  const resolvedTargetAgentDir = path.resolve(targetAgentDir)
  const resolvedLegacyAgentDir = path.resolve(legacyAgentDir)
  if (resolvedTargetAgentDir === resolvedLegacyAgentDir) return

  const migrationKey = `${resolvedTargetAgentDir}\0${resolvedLegacyAgentDir}`
  if (completedLegacyAgentMigrationKeys.has(migrationKey)) return

  const migratedFiles: string[] = []
  let hadCopyFailure = false
  for (const fileName of INFERENCE_AGENT_CONFIG_FILENAMES) {
    const sourcePath = path.join(resolvedLegacyAgentDir, fileName)
    const targetPath = path.join(resolvedTargetAgentDir, fileName)
    if (existsSync(targetPath) || !existsSync(sourcePath)) continue

    try {
      mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 })
      copyFileSync(sourcePath, targetPath)
      try {
        chmodSync(targetPath, 0o600)
      } catch {
        // Permissions are best-effort on non-POSIX filesystems.
      }
      migratedFiles.push(fileName)
    } catch (error) {
      hadCopyFailure = true
      console.warn('[browser-shell:provider-auth] skipped legacy provider config migration', JSON.stringify({
        legacyAgentDir: resolvedLegacyAgentDir,
        targetAgentDir: resolvedTargetAgentDir,
        fileName,
        error: error instanceof Error ? error.message : String(error),
      }))
    }
  }

  if (migratedFiles.length > 0) {
    console.info('[browser-shell:provider-auth] migrated legacy provider config into Radius Browser home', JSON.stringify({
      legacyAgentDir: resolvedLegacyAgentDir,
      targetAgentDir: resolvedTargetAgentDir,
      files: migratedFiles,
    }))
  }
  if (!hadCopyFailure) {
    completedLegacyAgentMigrationKeys.add(migrationKey)
  }
}

export function migrateLegacyAgentConfigForPath(filePath: string): void {
  const agentDir = path.dirname(filePath)
  if (!isDefaultRadiusAgentDir(agentDir)) return
  migrateLegacyAgentConfigIfNeeded({ targetAgentDir: agentDir })
}

export function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

export async function readAuthFile(authPath = getAuthPath()): Promise<AuthData> {
  migrateLegacyAgentConfigForPath(authPath)

  let raw: string
  try {
    raw = await readFile(authPath, 'utf8')
  } catch (error) {
    if (isNodeError(error) && error.code === 'ENOENT') return {}
    throw error
  }

  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as AuthData
  } catch (error) {
    throw new Error(`Could not parse provider auth file at ${authPath}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export async function writeAuthFile(auth: AuthData, authPath = getAuthPath()): Promise<void> {
  await mkdir(path.dirname(authPath), { recursive: true, mode: 0o700 })
  await writeUtf8File(authPath, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 })
  try {
    await chmod(authPath, 0o600)
  } catch {
    // Permissions are best-effort on non-POSIX filesystems.
  }
}

export function prioritizeRecordEntry<T>(record: Record<string, T>, key: string, value: T): Record<string, T> {
  const prioritized: Record<string, T> = { [key]: value }
  for (const [entryKey, entryValue] of Object.entries(record)) {
    if (entryKey === key) continue
    prioritized[entryKey] = entryValue
  }
  return prioritized
}

export async function ensureProviderAuthConfig(
  providerId: InferenceProviderId,
  authPath = getAuthPath(),
): Promise<string> {
  const auth = await readAuthFile(authPath)
  if (auth[providerId]) {
    return authPath
  }

  await writeAuthFile(
    prioritizeRecordEntry<AuthCredential>(auth, providerId, {
      type: 'api_key',
      key: '',
    }),
    authPath,
  )
  return authPath
}

export async function saveProviderApiKey(
  providerId: InferenceProviderId,
  apiKey: string,
  authPath = getAuthPath(),
): Promise<string> {
  const trimmedApiKey = apiKey.trim()
  if (!trimmedApiKey) {
    throw new Error('Paste an API key to continue.')
  }

  const provider = getInferenceProviderDefinition(providerId)
  const acceptsPastedApiKey = provider.authKind === 'api-key' || providerId === INFERENCE_ANTHROPIC_PROVIDER_ID
  if (!acceptsPastedApiKey) {
    throw new Error(`${provider.shortLabel} does not accept a pasted API key.`)
  }

  const auth = await readAuthFile(authPath)
  await writeAuthFile(
    prioritizeRecordEntry<AuthCredential>(auth, providerId, {
      type: 'api_key',
      key: trimmedApiKey,
    }),
    authPath,
  )
  return authPath
}

export async function ensureAuthFile(authPath = getAuthPath()): Promise<string> {
  migrateLegacyAgentConfigForPath(authPath)

  try {
    await readFile(authPath, 'utf8')
  } catch (error) {
    if (!isNodeError(error) || error.code !== 'ENOENT') throw error
    await writeAuthFile({}, authPath)
  }
  return authPath
}

export function isOAuthCredential(value: AuthCredential | undefined): value is OAuthCredential {
  return value?.type === 'oauth' &&
    typeof value.access === 'string' &&
    value.access.length > 0 &&
    typeof value.refresh === 'string' &&
    value.refresh.length > 0
}

export function isConfiguredCredential(value: AuthCredential | undefined): value is AuthCredential {
  if (isOAuthCredential(value)) return true
  return value?.type === 'api_key' &&
    typeof value.key === 'string' &&
    value.key.trim().length > 0
}
