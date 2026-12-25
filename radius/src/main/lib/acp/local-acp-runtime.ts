import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { constants } from 'node:fs'
import { access, chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'

import type {
  RuntimeAgentSettingsExecuteResult,
  RuntimeAgentSettingsStatus,
} from '@main/lib/agent-runtime/extensions/types.ts'
import { runHiddenCliLogin } from '@main/lib/agent-runtime/hidden-cli-login.ts'
import { createAgentHarnessModelCatalogFingerprint } from '@main/lib/agent-runtime/model-catalog-fingerprint.ts'
import { getShellEnhancedProcessEnv, mergePathValues } from '@main/lib/process-env.ts'
import { INFERENCE_PROVIDERS, type InferenceProviderDefinition } from '@shared/agent-auth/inference-providers.ts'
import type { AgentHarnessRuntimeProviderModelCatalog } from '@shared/agent-runtime/harness-model-catalog.ts'

import { discoverAcpModels } from './model-catalog.ts'

export type LocalAcpProviderId = 'kimi' | 'pi-acp'

export interface LocalAcpPathOptions {
  homeDir?: string
  pathEnv?: string
  extraDirs?: readonly string[]
}

export interface LocalAcpAuthOptions {
  homeDir?: string
  env?: NodeJS.ProcessEnv
  environment?: NodeJS.ProcessEnv
  pathEnv?: string
  resolveShellEnv?: () => Promise<NodeJS.ProcessEnv>
}

const LOCAL_ACP_LABELS: Record<LocalAcpProviderId, string> = {
  kimi: 'Kimi Code CLI',
  'pi-acp': 'Pi ACP',
}

const KIMI_ENV_KEYS = ['KIMI_API_KEY', 'MOONSHOT_API_KEY', 'KIMI_CODE_API_KEY'] as const

const EXTRA_PI_ENV_KEYS = ['GOOGLE_API_KEY', 'GROQ_API_KEY', 'CEREBRAS_API_KEY'] as const

const BEDROCK_NON_PAIR_ENV_KEYS = [
  'AWS_PROFILE',
  'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI',
  'AWS_CONTAINER_CREDENTIALS_FULL_URI',
  'AWS_WEB_IDENTITY_TOKEN_FILE',
] as const

function hasEnvValue(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name]
  return typeof value === 'string' && value.trim().length > 0
}

function mergeLocalAcpEnvironment(
  baseEnv: NodeJS.ProcessEnv,
  environment?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  if (!environment) return { ...baseEnv }
  const explicitOverridePath = environment.PATH && environment.PATH !== process.env.PATH
    ? environment.PATH
    : undefined
  const mergedPath = mergePathValues(explicitOverridePath, baseEnv.PATH, environment.PATH)
  return {
    ...baseEnv,
    ...environment,
    ...(mergedPath ? { PATH: mergedPath } : {}),
  }
}

async function resolveLocalAcpEnv(
  options: Pick<LocalAcpAuthOptions, 'env' | 'environment' | 'pathEnv' | 'resolveShellEnv'> = {},
): Promise<NodeJS.ProcessEnv> {
  if (options.env !== undefined) {
    const baseEnv: NodeJS.ProcessEnv = { ...options.env }
    if (options.pathEnv !== undefined) baseEnv.PATH = options.pathEnv
    return mergeLocalAcpEnvironment(baseEnv, options.environment)
  }
  const resolved = await (options.resolveShellEnv
    ? options.resolveShellEnv()
    : getShellEnhancedProcessEnv(process.env))
  const baseEnv: NodeJS.ProcessEnv = { ...resolved }
  if (options.pathEnv !== undefined) {
    baseEnv.PATH = mergePathValues(resolved.PATH, options.pathEnv)
  }
  return mergeLocalAcpEnvironment(baseEnv, options.environment)
}

function hasConfiguredInferenceProviderEnv(
  provider: InferenceProviderDefinition,
  env: NodeJS.ProcessEnv,
): boolean {
  if (!provider.envVars?.length && !provider.requiredAnyEnvVars?.length) return false
  if (provider.envVars?.length && !provider.envVars.some(name => hasEnvValue(env, name))) {
    return false
  }
  if (provider.requiredEnvVars?.length && !provider.requiredEnvVars.every(name => hasEnvValue(env, name))) {
    return false
  }
  if (provider.requiredAnyEnvVars?.length && !provider.requiredAnyEnvVars.some(name => hasEnvValue(env, name))) {
    return false
  }
  if (provider.id === 'amazon-bedrock') {
    const hasNonPair = BEDROCK_NON_PAIR_ENV_KEYS.some(name => hasEnvValue(env, name))
    return hasNonPair || (hasEnvValue(env, 'AWS_ACCESS_KEY_ID') && hasEnvValue(env, 'AWS_SECRET_ACCESS_KEY'))
  }
  return true
}

function hasPiConfiguredProviderEnv(env: NodeJS.ProcessEnv): boolean {
  if (INFERENCE_PROVIDERS.some(provider => hasConfiguredInferenceProviderEnv(provider, env))) {
    return true
  }
  return EXTRA_PI_ENV_KEYS.some(name => hasEnvValue(env, name))
}

async function hasGoogleVertexAmbientCredentials(
  env: NodeJS.ProcessEnv,
  homeDir: string,
): Promise<boolean> {
  const hasProject = hasEnvValue(env, 'GOOGLE_CLOUD_PROJECT') || hasEnvValue(env, 'GCLOUD_PROJECT')
  const hasLocation = hasEnvValue(env, 'GOOGLE_CLOUD_LOCATION')
  if (!hasProject || !hasLocation) return false
  const credentialsPath = env.GOOGLE_APPLICATION_CREDENTIALS?.trim()
  const targetPath = credentialsPath
    ? expandHomePath(credentialsPath, homeDir)
    : join(homeDir, '.config', 'gcloud', 'application_default_credentials.json')
  try {
    const info = await stat(targetPath)
    return info.isFile()
  } catch {
    return false
  }
}

function expandHomePath(rawPath: string, homeDir: string): string {
  const trimmed = rawPath.trim()
  if (trimmed === '~') return homeDir
  if (trimmed.startsWith('~/')) return join(homeDir, trimmed.slice(2))
  return isAbsolute(trimmed) ? trimmed : resolve(homeDir, trimmed)
}

function resolvePiAgentDir(homeDir: string, env: NodeJS.ProcessEnv): string {
  const override = env.PI_CODING_AGENT_DIR?.trim()
  return override ? expandHomePath(override, homeDir) : join(homeDir, '.pi', 'agent')
}

export function buildLocalAcpPath(
  pathEnv: string | undefined = process.env.PATH,
  homeDir: string = homedir(),
  extraDirs: readonly string[] = [],
): string {
  const candidates = [
    ...extraDirs,
    ...(pathEnv ?? '').split(delimiter),
    join(homeDir, '.local', 'bin'),
    join(homeDir, '.kimi-code', 'bin'),
    join(homeDir, '.npm-global', 'bin'),
    join(homeDir, '.bun', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
  const seen = new Set<string>()
  const unique: string[] = []
  for (const entry of candidates) {
    const trimmed = entry.trim()
    if (!trimmed || !isAbsolute(trimmed) || seen.has(trimmed)) continue
    seen.add(trimmed)
    unique.push(trimmed)
  }
  return unique.join(delimiter)
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.X_OK)
    const info = await stat(filePath)
    return info.isFile()
  } catch {
    return false
  }
}

export async function resolveLocalExecutable(
  names: readonly string[],
  options: LocalAcpPathOptions = {},
): Promise<string | undefined> {
  const homeDir = options.homeDir ?? homedir()
  const searchDirs = buildLocalAcpPath(options.pathEnv, homeDir, options.extraDirs).split(delimiter)
  const candidates: string[] = []
  for (const dir of searchDirs) {
    for (const name of names) {
      candidates.push(join(dir, name))
    }
  }
  const results = await Promise.all(candidates.map(candidate => isExecutableFile(candidate)))
  const matchIndex = results.findIndex(Boolean)
  return matchIndex >= 0 ? candidates[matchIndex] : undefined
}

async function resolveCachedNpxPiAcp(homeDir: string): Promise<string | undefined> {
  const npxRoot = join(homeDir, '.npm', '_npx')
  const entries = await readdir(npxRoot, { withFileTypes: true }).catch(() => [])
  const candidates = await Promise.all(
    entries
      .filter(entry => entry.isDirectory())
      .map(async entry => {
        const binPath = join(npxRoot, entry.name, 'node_modules', '.bin', 'pi-acp')
        if (!(await isExecutableFile(binPath))) return undefined
        const info = await stat(binPath).catch(() => null)
        return info ? { binPath, mtimeMs: info.mtimeMs } : undefined
      }),
  )
  const valid = candidates.filter((item): item is { binPath: string; mtimeMs: number } => Boolean(item))
  valid.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return valid[0]?.binPath
}

interface ResolvedPiAcpCommand {
  command: string
  args: string[]
  extraDirs: string[]
  piExecutable?: string
}

async function resolvePiAcpCommand(
  options: { homeDir?: string; pathEnv?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<ResolvedPiAcpCommand | undefined> {
  const homeDir = options.homeDir ?? homedir()
  const env = options.env ?? process.env
  const piAgentDir = resolvePiAgentDir(homeDir, env)
  const piExtraDirs = [
    join(piAgentDir, 'bin'),
    join(piAgentDir, 'npm', 'node_modules', '.bin'),
  ]
  const explicitPiCommand = env.PI_ACP_PI_COMMAND?.trim()
  const explicitPiAcpCommand = env.PI_ACP_COMMAND?.trim()

  const [piFromPath, nodeExecutable, directPiAcp, cachedPiAcp] = await Promise.all([
    explicitPiCommand && isAbsolute(explicitPiCommand) && await isExecutableFile(explicitPiCommand)
      ? Promise.resolve(explicitPiCommand)
      : resolveLocalExecutable(['pi'], { homeDir, pathEnv: options.pathEnv, extraDirs: piExtraDirs }),
    resolveLocalExecutable(['node'], { homeDir, pathEnv: options.pathEnv }),
    explicitPiAcpCommand && isAbsolute(explicitPiAcpCommand) && await isExecutableFile(explicitPiAcpCommand)
      ? Promise.resolve(explicitPiAcpCommand)
      : resolveLocalExecutable(['pi-acp'], { homeDir, pathEnv: options.pathEnv, extraDirs: piExtraDirs }),
    resolveCachedNpxPiAcp(homeDir),
  ])

  const resolvedBin = directPiAcp ?? cachedPiAcp
  if (!resolvedBin) return undefined

  const extraDirs = [
    dirname(resolvedBin),
    ...(piFromPath ? [dirname(piFromPath)] : []),
    ...(nodeExecutable ? [dirname(nodeExecutable)] : []),
  ]
  return {
    command: resolvedBin,
    args: [],
    extraDirs,
    piExecutable: piFromPath,
  }
}

async function hasNonEmptyJsonObject(filePath: string): Promise<boolean> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return Boolean(parsed && typeof parsed !== 'object' ? false : parsed && !Array.isArray(parsed) && Object.keys(parsed).length > 0)
  } catch {
    return false
  }
}

async function hasKimiCredentialsFile(dirPath: string): Promise<boolean> {
  const entries = await readdir(dirPath, { withFileTypes: true }).catch(() => [])
  const jsonPaths = entries
    .filter(entry => (entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.json'))
    .map(entry => join(dirPath, entry.name))
  const checks = await Promise.all(jsonPaths.map(filePath => hasNonEmptyJsonObject(filePath)))
  return checks.some(Boolean)
}

async function hasKimiConfigProvider(filePath: string): Promise<boolean> {
  try {
    const content = await readFile(filePath, 'utf8')
    return /(?:^|\n)\s*\[(?:models|providers)\./.test(content) || /\bapi_key\s*=\s*["'][^"']+["']/.test(content)
  } catch {
    return false
  }
}

async function hasPiConfiguredModels(filePath: string): Promise<boolean> {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
    const providers = (parsed as { providers?: unknown }).providers
    return Boolean(providers && typeof providers === 'object' && !Array.isArray(providers) && Object.keys(providers).length > 0)
  } catch {
    return false
  }
}

async function statMtimeMs(filePath: string | undefined): Promise<number | null> {
  if (!filePath) return null
  const info = await stat(filePath).catch(() => null)
  return info ? Math.trunc(info.mtimeMs) : null
}

async function computeLocalAcpCatalogFingerprint(
  provider: LocalAcpProviderId,
  options: LocalAcpAuthOptions = {},
): Promise<string> {
  const homeDir = options.homeDir ?? homedir()
  const env = await resolveLocalAcpEnv(options)
  const pathEnv = env.PATH
  if (provider === 'kimi') {
    const kimiExecutable = await resolveLocalExecutable(['kimi'], { homeDir, pathEnv })
    const [binMtime, codeTomlMtime, legacyTomlMtime] = await Promise.all([
      statMtimeMs(kimiExecutable),
      statMtimeMs(join(homeDir, '.kimi-code', 'config.toml')),
      statMtimeMs(join(homeDir, '.kimi', 'config.toml')),
    ])
    return createAgentHarnessModelCatalogFingerprint({
      provider,
      executable: kimiExecutable ?? null,
      binMtime,
      codeTomlMtime,
      legacyTomlMtime,
    })
  }
  const piAgentDir = resolvePiAgentDir(homeDir, env)
  const resolved = await resolvePiAcpCommand({ homeDir, pathEnv, env })
  const [adapterMtime, piMtime, modelsMtime, settingsMtime] = await Promise.all([
    statMtimeMs(resolved?.command),
    statMtimeMs(resolved?.piExecutable),
    statMtimeMs(join(piAgentDir, 'models.json')),
    statMtimeMs(join(piAgentDir, 'settings.json')),
  ])
  return createAgentHarnessModelCatalogFingerprint({
    provider,
    adapter: resolved?.command ?? null,
    adapterMtime,
    piExecutable: resolved?.piExecutable ?? null,
    piMtime,
    modelsMtime,
    settingsMtime,
  })
}

export async function getLocalAcpAuthStatus(
  provider: LocalAcpProviderId,
  options: LocalAcpAuthOptions = {},
): Promise<RuntimeAgentSettingsStatus> {
  const homeDir = options.homeDir ?? homedir()
  const env = await resolveLocalAcpEnv(options)
  const pathEnv = env.PATH
  if (provider === 'kimi') {
    const [kimiExecutable, hasCredFile, hasCodeToml, hasLegacyToml] = await Promise.all([
      resolveLocalExecutable(['kimi'], { homeDir, pathEnv }),
      hasKimiCredentialsFile(join(homeDir, '.kimi-code', 'credentials')),
      hasKimiConfigProvider(join(homeDir, '.kimi-code', 'config.toml')),
      hasKimiConfigProvider(join(homeDir, '.kimi', 'config.toml')),
    ])
    const hasEnvKey = KIMI_ENV_KEYS.some(key => hasEnvValue(env, key))
    if (!kimiExecutable) {
      return {
        connected: false,
        credentialType: 'ambient',
        credentialSource: 'none',
        authLabel: 'Kimi Code CLI',
        description: 'Install Kimi Code CLI (`kimi`) and sign in with `kimi login`.',
      }
    }
    const connected = hasEnvKey || hasCredFile || hasCodeToml || hasLegacyToml
    return {
      connected,
      credentialType: hasEnvKey ? 'api-key' : 'oauth',
      credentialSource: hasEnvKey ? 'environment' : (connected ? 'ambient' : 'none'),
      authLabel: 'Kimi Code CLI',
      ...(connected ? {} : { description: 'Run `kimi login` or configure providers in `~/.kimi-code/config.toml`.' }),
    }
  }

  const piAgentDir = resolvePiAgentDir(homeDir, env)
  const [piAcpCommand, hasAuthJson, hasModelsJson, hasVertexAmbient] = await Promise.all([
    resolvePiAcpCommand({ homeDir, pathEnv, env }),
    hasNonEmptyJsonObject(join(piAgentDir, 'auth.json')),
    hasPiConfiguredModels(join(piAgentDir, 'models.json')),
    hasGoogleVertexAmbientCredentials(env, homeDir),
  ])
  const hasProviderEnv = hasPiConfiguredProviderEnv(env)
  if (!piAcpCommand || !piAcpCommand.piExecutable) {
    return {
      connected: false,
      credentialType: 'ambient',
      credentialSource: 'none',
      authLabel: 'Pi providers (~/.pi/agent)',
      description: !piAcpCommand
        ? 'Install `pi-acp` (`npm install -g pi-acp`) and `pi` CLI to use Pi ACP in Radius.'
        : 'Install `pi` CLI on PATH so Pi ACP can launch it.',
    }
  }
  const connected = hasAuthJson || hasModelsJson || hasProviderEnv || hasVertexAmbient
  return {
    connected,
    credentialType: 'ambient',
    credentialSource: hasProviderEnv && !hasAuthJson && !hasModelsJson && !hasVertexAmbient
      ? 'environment'
      : (connected ? 'ambient' : 'none'),
    authLabel: 'Pi providers (~/.pi/agent)',
    ...(connected ? {} : { description: 'Configure credentials in `~/.pi/agent/auth.json` or `~/.pi/agent/models.json`.' }),
  }
}

export async function spawnLocalAcp(
  provider: LocalAcpProviderId,
  cwd: string,
  environment?: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<ChildProcessWithoutNullStreams> {
  const shellEnv = await getShellEnhancedProcessEnv(process.env)
  const env = mergeLocalAcpEnvironment(shellEnv, environment)
  const homeDir = homedir()
  if (provider === 'kimi') {
    const kimiExecutable = await resolveLocalExecutable(['kimi'], { homeDir, pathEnv: env.PATH })
    if (!kimiExecutable) {
      throw new Error('Kimi Code CLI (`kimi`) was not found on PATH. Install `kimi` and try again.')
    }
    env.PATH = buildLocalAcpPath(env.PATH, homeDir, [dirname(kimiExecutable)])
    return spawn(kimiExecutable, ['acp'], {
      cwd,
      env,
      signal,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  }

  const resolved = await resolvePiAcpCommand({ homeDir, pathEnv: env.PATH, env })
  if (!resolved) {
    throw new Error('Pi ACP (`pi-acp`) is not installed locally. Install it with `npm install -g pi-acp` and try again.')
  }
  const piCommand = resolved.piExecutable
  if (!piCommand) {
    throw new Error('Pi CLI (`pi`) was not found on PATH. Install `pi` and try again.')
  }
  env.PI_ACP_PI_COMMAND = piCommand
  env.PI_ACP_ENABLE_EMBEDDED_CONTEXT = env.PI_ACP_ENABLE_EMBEDDED_CONTEXT ?? 'true'
  env.PI_SKIP_VERSION_CHECK = env.PI_SKIP_VERSION_CHECK ?? '1'
  env.PATH = buildLocalAcpPath(env.PATH, homeDir, resolved.extraDirs)
  return spawn(resolved.command, resolved.args, {
    cwd,
    env,
    signal,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
}

export async function fetchLocalAcpModelCatalog(
  provider: LocalAcpProviderId,
  catalog: AgentHarnessRuntimeProviderModelCatalog,
  options: { cwd?: string } = {},
): Promise<AgentHarnessRuntimeProviderModelCatalog> {
  const cwd = options.cwd ?? homedir()
  const cacheFingerprint = await computeLocalAcpCatalogFingerprint(provider)
  return await discoverAcpModels(
    catalog,
    cwd,
    signal => spawnLocalAcp(provider, cwd, undefined, signal),
    {
      label: LOCAL_ACP_LABELS[provider],
      waitForCommandsMs: 350,
      cacheFingerprint,
    },
  )
}

async function ensureLocalConfigFile(filePath: string, initialContent: string, mode = 0o600): Promise<string> {
  const existing = await stat(filePath).catch(() => null)
  if (!existing) {
    await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
    try {
      await writeFile(filePath, initialContent, { encoding: 'utf8', flag: 'wx', mode })
      await chmod(filePath, mode).catch(() => {})
    } catch {
      // Ignore race if created concurrently.
    }
  }
  return filePath
}

export async function executeLocalAcpSettingsAction(
  provider: LocalAcpProviderId,
  actionId: string,
  catalog: AgentHarnessRuntimeProviderModelCatalog,
  signal?: AbortSignal,
  options: Pick<LocalAcpAuthOptions, 'homeDir' | 'env' | 'resolveShellEnv'> = {},
): Promise<RuntimeAgentSettingsExecuteResult | undefined> {
  const homeDir = options.homeDir ?? homedir()
  const env = await resolveLocalAcpEnv(options)
  if (provider === 'kimi') {
    if (actionId === 'kimi.login') {
      const kimiExecutable = await resolveLocalExecutable(['kimi'], { homeDir, pathEnv: env.PATH })
      if (!kimiExecutable) {
        throw new Error('Kimi Code CLI (`kimi`) was not found on PATH.')
      }
      await runHiddenCliLogin({
        command: kimiExecutable,
        args: ['login'],
        label: 'Kimi Code CLI',
        env: { ...env, PATH: buildLocalAcpPath(env.PATH, homeDir, [dirname(kimiExecutable)]) },
        signal,
      })
      const discovered = await fetchLocalAcpModelCatalog('kimi', catalog).catch(() => undefined)
      return { modelCatalog: discovered ?? catalog }
    }
    if (actionId === 'kimi.openConfig') {
      const primaryConfig = join(homeDir, '.kimi-code', 'config.toml')
      const legacyConfig = join(homeDir, '.kimi', 'config.toml')
      const primaryExists = await stat(primaryConfig).catch(() => null)
      const legacyExists = primaryExists ? null : await stat(legacyConfig).catch(() => null)
      const target = legacyExists?.isFile() ? legacyConfig : primaryConfig
      return { openFilePath: await ensureLocalConfigFile(target, '', 0o600) }
    }
    if (actionId === 'kimi.refreshModels') {
      return { modelCatalog: await fetchLocalAcpModelCatalog('kimi', catalog) }
    }
    throw new Error(`Unsupported Kimi Code CLI settings action: ${actionId}`)
  }

  const piAgentDir = resolvePiAgentDir(homeDir, env)
  if (actionId === 'pi-acp.refreshModels') {
    return { modelCatalog: await fetchLocalAcpModelCatalog('pi-acp', catalog) }
  }
  if (actionId === 'pi-acp.openAuthFile') {
    return { openFilePath: await ensureLocalConfigFile(join(piAgentDir, 'auth.json'), '{}\n', 0o600) }
  }
  if (actionId === 'pi-acp.openModelsFile') {
    return { openFilePath: await ensureLocalConfigFile(join(piAgentDir, 'models.json'), '{\n  "providers": {}\n}\n', 0o600) }
  }
  throw new Error(`Unsupported Pi ACP settings action: ${actionId}`)
}
