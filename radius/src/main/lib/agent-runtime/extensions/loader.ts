import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'

import { parse as parseYaml } from 'yaml'

import type { BrowserShellRuntimeProvider } from '@shared/chat/contracts'
import {
  normalizeAgentHarnessRuntimeCatalogs,
  type AgentHarnessRuntimeProviderRuntimeCatalog,
} from '@shared/agent-runtime/harness-model-catalog'

import type {
  AgentHarnessActivation,
  AgentHarnessBinaryReference,
  AgentHarnessCapability,
  AgentHarnessExtensionDescriptor,
  AgentHarnessHostApi,
  AgentHarnessManifest,
  AgentHarnessPackageVerification,
  AgentHarnessPlatformSupport,
  AgentHarnessTranscriptCapabilities,
  BundledAgentHarnessExtensionDefinition,
  InstalledAgentHarnessStatus,
} from './plugin-types.ts'
import { redactHarnessLogDetails, redactHarnessLogText } from '../harness-debug-log.ts'
import type {
  RuntimeManagedAgentExtension,
  RuntimeManagedAgentRawAdapter,
} from './types.ts'

export const AGENT_HARNESS_DEV_MODE_ENV = 'RADIUS_AGENT_HARNESS_DEV_MODE'
export const AGENT_HARNESS_EXTENSION_DIRS_ENV = 'RADIUS_AGENT_HARNESS_EXTENSION_DIRS'
export const AGENT_HARNESS_USER_EXTENSION_ROOT_ENV = 'RADIUS_AGENT_HARNESS_USER_EXTENSION_ROOT'
export const AGENT_HARNESS_DISABLED_MARKER = '.disabled'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readNonEmptyString(
  object: Record<string, unknown>,
  key: string,
  sourceLabel: string,
): string {
  const value = object[key]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: missing ${key}.`)
  }
  return value.trim()
}

function readOptionalString(
  object: Record<string, unknown>,
  key: string,
  sourceLabel: string,
): string | undefined {
  const value = object[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: ${key} must be a string.`)
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function readOptionalStringArray(
  object: Record<string, unknown>,
  key: string,
  sourceLabel: string,
): readonly string[] | undefined {
  const value = object[key]
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || entry.trim().length === 0)) {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: ${key} must be a string array.`)
  }
  return value.map((entry) => entry.trim())
}

function readOptionalBinaries(
  object: Record<string, unknown>,
  sourceLabel: string,
): readonly AgentHarnessBinaryReference[] | undefined {
  const value = object.binaries
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: binaries must be an array.`)
  }
  return value.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new Error(`Invalid agent harness manifest ${sourceLabel}: binaries[${index}] must be an object.`)
    }
    return {
      agent: readNonEmptyString(entry, 'agent', sourceLabel),
      versionSource: readOptionalString(entry, 'versionSource', sourceLabel),
    }
  })
}

function readRuntimeProvider(value: string, sourceLabel: string): BrowserShellRuntimeProvider {
  const trimmed = value.trim()
  if (!trimmed) {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: runtime provider must be non-empty.`)
  }
  return trimmed as BrowserShellRuntimeProvider
}

function readOptionalActivation(
  object: Record<string, unknown>,
  sourceLabel: string,
): AgentHarnessActivation | undefined {
  const value = object.activation
  if (value === undefined || value === null) return undefined
  if (!isRecord(value)) {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: activation must be an object.`)
  }
  const type = readNonEmptyString(value, 'type', sourceLabel)
  if (type === 'main-process') return { type: 'main-process' }
  if (type !== 'external-process') {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: unsupported activation.type ${type}.`)
  }
  const catalogSource = readOptionalString(value, 'catalogSource', sourceLabel)
  if (catalogSource && catalogSource !== 'manifest' && catalogSource !== 'rpc') {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: unsupported activation.catalogSource ${catalogSource}.`)
  }
  const args = readOptionalStringArray(value, 'args', sourceLabel)
  const cwd = readOptionalString(value, 'cwd', sourceLabel)
  const envAllowlist = readOptionalStringArray(value, 'envAllowlist', sourceLabel)
  return {
    type: 'external-process',
    command: readNonEmptyString(value, 'command', sourceLabel),
    ...(args ? { args } : {}),
    ...(cwd ? { cwd } : {}),
    ...(envAllowlist ? { envAllowlist } : {}),
    ...(catalogSource ? { catalogSource: catalogSource as 'manifest' | 'rpc' } : {}),
  }
}

function readOptionalPlatforms(
  object: Record<string, unknown>,
  sourceLabel: string,
): readonly AgentHarnessPlatformSupport[] | undefined {
  const value = object.platforms
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: platforms must be an array.`)
  }
  return value.map((entry, index) => {
    if (!isRecord(entry)) {
      throw new Error(`Invalid agent harness manifest ${sourceLabel}: platforms[${index}] must be an object.`)
    }
    const command = readOptionalString(entry, 'command', sourceLabel)
    const args = readOptionalStringArray(entry, 'args', sourceLabel)
    const sha256 = readOptionalString(entry, 'sha256', sourceLabel)
    return {
      platform: readNonEmptyString(entry, 'platform', sourceLabel),
      arch: readNonEmptyString(entry, 'arch', sourceLabel),
      ...(command ? { command } : {}),
      ...(args ? { args } : {}),
      ...(sha256 ? { sha256 } : {}),
    }
  })
}

function readOptionalVerification(
  object: Record<string, unknown>,
  sourceLabel: string,
): AgentHarnessPackageVerification | undefined {
  const value = object.verification
  if (value === undefined || value === null) return undefined
  if (!isRecord(value)) {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: verification must be an object.`)
  }
  const sha256 = value.sha256
  if (sha256 === undefined || sha256 === null) return {}
  if (!isRecord(sha256)) {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: verification.sha256 must be an object.`)
  }
  const hashes: Record<string, string> = {}
  for (const [path, hash] of Object.entries(sha256)) {
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/i.test(hash.trim())) {
      throw new Error(`Invalid agent harness manifest ${sourceLabel}: verification.sha256.${path} must be a sha256 hex string.`)
    }
    hashes[path] = hash.trim().toLowerCase()
  }
  return { sha256: hashes }
}

function readOptionalRuntimeCatalog(
  object: Record<string, unknown>,
  provider: BrowserShellRuntimeProvider,
): AgentHarnessRuntimeProviderRuntimeCatalog | undefined {
  if (!isRecord(object.runtimeCatalog)) return undefined
  const catalogs = normalizeAgentHarnessRuntimeCatalogs({
    [provider]: {
      provider,
      ...object.runtimeCatalog,
    },
  })
  return catalogs[provider]
}

function readOptionalTranscript(
  runtime: Record<string, unknown>,
  sourceLabel: string,
): AgentHarnessTranscriptCapabilities | undefined {
  const value = runtime.transcript
  if (value === undefined || value === null) return undefined
  if (!isRecord(value)) {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: runtime.transcript must be an object.`)
  }
  const interleavedTools = value.interleavedTools
  if (interleavedTools === undefined || interleavedTools === null) return {}
  if (interleavedTools !== 'all' && interleavedTools !== 'explore-and-edits') {
    throw new Error(
      `Invalid agent harness manifest ${sourceLabel}: runtime.transcript.interleavedTools must be "all" or "explore-and-edits".`,
    )
  }
  return { interleavedTools }
}

export function parseAgentHarnessManifest(yamlText: string, sourceLabel = 'inline'): AgentHarnessManifest {
  const parsed = parseYaml(yamlText)
  if (!isRecord(parsed)) {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: root must be an object.`)
  }
  if (parsed.schemaVersion !== 1) {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: schemaVersion must be 1.`)
  }
  if (parsed.kind !== 'agent-harness') {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: kind must be agent-harness.`)
  }
  const runtime = parsed.runtime
  if (!isRecord(runtime)) {
    throw new Error(`Invalid agent harness manifest ${sourceLabel}: runtime must be an object.`)
  }
  const provider = readRuntimeProvider(readNonEmptyString(runtime, 'provider', sourceLabel), sourceLabel)
  const activation = readOptionalActivation(parsed, sourceLabel)
  const transcript = readOptionalTranscript(runtime, sourceLabel)
  return {
    schemaVersion: 1,
    id: readNonEmptyString(parsed, 'id', sourceLabel),
    kind: 'agent-harness',
    version: readNonEmptyString(parsed, 'version', sourceLabel),
    entry: readNonEmptyString(parsed, 'entry', sourceLabel),
    ...(activation ? { activation } : {}),
    runtime: {
      provider,
      rawAdapter: readNonEmptyString(runtime, 'rawAdapter', sourceLabel) as RuntimeManagedAgentRawAdapter,
      label: readOptionalString(runtime, 'label', sourceLabel),
      harness: readOptionalString(runtime, 'harness', sourceLabel),
      ...(transcript ? { transcript } : {}),
    },
    capabilities: readOptionalStringArray(parsed, 'capabilities', sourceLabel) as readonly AgentHarnessCapability[] | undefined,
    binaries: readOptionalBinaries(parsed, sourceLabel),
    platforms: readOptionalPlatforms(parsed, sourceLabel),
    verification: readOptionalVerification(parsed, sourceLabel),
    runtimeCatalog: readOptionalRuntimeCatalog(parsed, provider),
  }
}

export function readAgentHarnessManifestFile(path: string): AgentHarnessManifest {
  return parseAgentHarnessManifest(readFileSync(path, 'utf8'), path)
}

export function createExternalAgentHarnessExtensionDescriptor(input: {
  manifestYaml: string
  manifestPath?: string
  extensionRoot?: string
  sourceLabel: string
  trustLevel: 'dev' | 'signed'
  disabled?: boolean
}): AgentHarnessExtensionDescriptor {
  return {
    manifest: parseAgentHarnessManifest(input.manifestYaml, input.sourceLabel),
    manifestPath: input.manifestPath,
    extensionRoot: input.extensionRoot ?? (input.manifestPath ? dirname(input.manifestPath) : undefined),
    sourceLabel: input.sourceLabel,
    trustLevel: input.trustLevel,
    activationMode: 'external-process-required',
    packageSource: input.trustLevel === 'dev' ? 'dev' : 'installed',
    disabled: input.disabled,
  }
}

export interface DiscoverExternalAgentHarnessExtensionOptions {
  env?: NodeJS.ProcessEnv
  readFile?: (path: string) => string
  pathDelimiter?: string
}

function manifestPathFromExtensionPath(path: string): string {
  return path.endsWith('.yaml') || path.endsWith('.yml') ? path : join(path, 'manifest.yaml')
}

export function discoverExternalAgentHarnessExtensionDescriptors(
  options: DiscoverExternalAgentHarnessExtensionOptions = {},
): AgentHarnessExtensionDescriptor[] {
  const env = options.env ?? process.env
  const extensionDirs = env[AGENT_HARNESS_EXTENSION_DIRS_ENV]?.trim()
  if (!extensionDirs) return []
  if (env[AGENT_HARNESS_DEV_MODE_ENV] !== '1') {
    throw new Error(
      `${AGENT_HARNESS_EXTENSION_DIRS_ENV} is set, but external agent harness extensions ` +
        `require signed loading or ${AGENT_HARNESS_DEV_MODE_ENV}=1 for local development.`,
    )
  }
  const read = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'))
  const separator = options.pathDelimiter ?? delimiter
  return extensionDirs
    .split(separator)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => {
      const manifestPath = manifestPathFromExtensionPath(entry)
      return createExternalAgentHarnessExtensionDescriptor({
        manifestYaml: read(manifestPath),
        manifestPath,
        extensionRoot: manifestPath.endsWith('.yaml') || manifestPath.endsWith('.yml') ? dirname(manifestPath) : entry,
        sourceLabel: manifestPath,
        trustLevel: 'dev',
      })
    })
}

export interface DiscoverInstalledAgentHarnessExtensionOptions {
  env?: NodeJS.ProcessEnv
  extensionRoot?: string
  readFile?: (path: string) => string
  exists?: (path: string) => boolean
  readdir?: (path: string) => string[]
  stat?: (path: string) => { isDirectory(): boolean }
}

export interface DiscoverInstalledAgentHarnessExtensionResult {
  descriptors: AgentHarnessExtensionDescriptor[]
  statuses: InstalledAgentHarnessStatus[]
}

export function defaultAgentHarnessUserExtensionRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env[AGENT_HARNESS_USER_EXTENSION_ROOT_ENV]?.trim() || join(homedir(), '.radius', 'extensions')
}

export function discoverInstalledAgentHarnessExtensionDescriptors(
  options: DiscoverInstalledAgentHarnessExtensionOptions = {},
): DiscoverInstalledAgentHarnessExtensionResult {
  const env = options.env ?? process.env
  const root = options.extensionRoot ?? defaultAgentHarnessUserExtensionRoot(env)
  const exists = options.exists ?? existsSync
  const read = options.readFile ?? ((path: string) => readFileSync(path, 'utf8'))
  const list = options.readdir ?? ((path: string) => readdirSync(path))
  const stat = options.stat ?? ((path: string) => statSync(path))
  if (!exists(root)) return { descriptors: [], statuses: [] }

  const descriptors: AgentHarnessExtensionDescriptor[] = []
  const statuses: InstalledAgentHarnessStatus[] = []
  for (const entry of list(root).sort()) {
    const extensionRoot = join(root, entry)
    try {
      if (!stat(extensionRoot).isDirectory()) continue
      const manifestPath = join(extensionRoot, 'manifest.yaml')
      if (!exists(manifestPath)) {
        statuses.push({
          id: entry,
          source: 'installed',
          state: 'invalid',
          extensionRoot,
          manifestPath,
          message: 'Missing manifest.yaml.',
        })
        continue
      }
      const descriptor = createExternalAgentHarnessExtensionDescriptor({
        manifestYaml: read(manifestPath),
        manifestPath,
        extensionRoot,
        sourceLabel: manifestPath,
        trustLevel: 'signed',
        disabled: exists(join(extensionRoot, AGENT_HARNESS_DISABLED_MARKER)),
      })
      descriptors.push(descriptor)
    } catch (error) {
      statuses.push({
        id: entry,
        source: 'installed',
        state: 'invalid',
        extensionRoot,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { descriptors, statuses }
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function resolvePackagePath(extensionRoot: string, packagePath: string): string {
  const resolved = isAbsolute(packagePath)
    ? packagePath
    : resolve(extensionRoot, packagePath)
  const relativePath = relative(extensionRoot, resolved)
  if (relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error(`Package path escapes extension root: ${packagePath}`)
  }
  return resolved
}

export function verifyInstalledAgentHarnessDescriptor(
  descriptor: AgentHarnessExtensionDescriptor,
  options: { platform?: NodeJS.Platform; arch?: NodeJS.Architecture } = {},
): InstalledAgentHarnessStatus {
  const { manifest } = descriptor
  const provider = manifest.runtime.provider
  const baseStatus = {
    id: manifest.id,
    provider,
    source: descriptor.packageSource ?? 'installed',
    extensionRoot: descriptor.extensionRoot,
    manifestPath: descriptor.manifestPath,
    trustLevel: descriptor.trustLevel,
    label: manifest.runtime.label,
  } satisfies Omit<InstalledAgentHarnessStatus, 'state' | 'message'>

  if (descriptor.disabled) {
    return { ...baseStatus, state: 'disabled', message: 'Harness is disabled.' }
  }
  if (descriptor.trustLevel === 'dev') {
    return { ...baseStatus, state: 'ready' }
  }

  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const platformEntry = manifest.platforms?.find((entry) => entry.platform === platform && entry.arch === arch)
  if (manifest.platforms?.length && !platformEntry) {
    return {
      ...baseStatus,
      state: 'unsupported-platform',
      message: `Harness does not support ${platform}-${arch}.`,
    }
  }

  const hashes: Record<string, string> = {
    ...(manifest.verification?.sha256 ?? {}),
  }
  if (platformEntry?.command && platformEntry.sha256) {
    hashes[platformEntry.command] = platformEntry.sha256.toLowerCase()
  }
  if (manifest.activation?.type === 'external-process') {
    const command = platformEntry?.command ?? manifest.activation.command
    if (command !== 'radius-agent-harness-worker' && !isAbsolute(command)) {
      hashes[command] ??= ''
    }
  }
  const entries = Object.entries(hashes)
  if (entries.length === 0) {
    return {
      ...baseStatus,
      state: 'invalid',
      message: 'Installed harness is missing verification.sha256 metadata.',
    }
  }

  try {
    const extensionRoot = descriptor.extensionRoot
    if (!extensionRoot) throw new Error('Installed harness has no extension root.')
    for (const [packagePath, expectedHash] of entries) {
      if (!expectedHash) {
        return {
          ...baseStatus,
          state: 'invalid',
          message: `Installed harness is missing a sha256 hash for ${packagePath}.`,
        }
      }
      const absolutePath = resolvePackagePath(extensionRoot, packagePath)
      if (!existsSync(absolutePath)) {
        return {
          ...baseStatus,
          state: 'invalid',
          message: `Verified package file is missing: ${packagePath}.`,
        }
      }
      const actualHash = sha256File(absolutePath)
      if (actualHash !== expectedHash.toLowerCase()) {
        return {
          ...baseStatus,
          state: 'invalid',
          message: `Hash mismatch for ${packagePath}.`,
        }
      }
    }
  } catch (error) {
    return {
      ...baseStatus,
      state: 'invalid',
      message: error instanceof Error ? error.message : String(error),
    }
  }
  return { ...baseStatus, state: 'ready' }
}

export interface AgentHarnessHostApiOptions {
  log?(level: 'debug' | 'info' | 'warn' | 'error', message: string, details?: Record<string, unknown>): void
}

export interface BundledAgentHarnessLoadOptions {
  createHost?(manifest: AgentHarnessManifest, sourceLabel: string): AgentHarnessHostApi
  hostOptions?: AgentHarnessHostApiOptions
}

export function createDefaultAgentHarnessHostApi(
  manifest: AgentHarnessManifest,
  options: AgentHarnessHostApiOptions = {},
): AgentHarnessHostApi {
  const capabilities = new Set(manifest.capabilities ?? [])
  return {
    apiVersion: 1,
    environment: 'main',
    extensionId: manifest.id,
    hasCapability(capability) {
      return capabilities.has(capability)
    },
    requireCapability(capability) {
      if (!capabilities.has(capability)) {
        throw new Error(`Agent harness extension ${manifest.id} requires undeclared capability ${capability}.`)
      }
    },
    log(level, message, details) {
      const safeMessage = redactHarnessLogText(message)
      const safeDetails = details ? redactHarnessLogDetails(details) : undefined
      if (options.log) {
        options.log(level, safeMessage, safeDetails)
        return
      }
      if (level === 'debug') return
      const payload = safeDetails ? ` ${JSON.stringify(safeDetails)}` : ''
      const line = `[agent-harness-extension] ${safeMessage}${payload}`
      if (level === 'error') console.error(line)
      else if (level === 'warn') console.warn(line)
      else console.log(line)
    },
  }
}

function assertExtensionMatchesManifest(
  extension: RuntimeManagedAgentExtension,
  manifest: AgentHarnessManifest,
): void {
  if (extension.id !== manifest.id) {
    throw new Error(`Agent harness extension ${manifest.id} activated with mismatched id ${extension.id}.`)
  }
  if (extension.provider !== manifest.runtime.provider) {
    throw new Error(
      `Agent harness extension ${manifest.id} activated with mismatched provider ${extension.provider}.`,
    )
  }
  if (extension.rawAdapter !== manifest.runtime.rawAdapter) {
    throw new Error(
      `Agent harness extension ${manifest.id} activated with mismatched adapter ${extension.rawAdapter}.`,
    )
  }
}

export function loadBundledAgentHarnessExtensions(
  definitions: readonly BundledAgentHarnessExtensionDefinition[],
  options: BundledAgentHarnessLoadOptions = {},
): RuntimeManagedAgentExtension[] {
  return definitions.map((definition) => {
    const manifest = parseAgentHarnessManifest(definition.manifestYaml, definition.sourceLabel)
    const host = options.createHost?.(manifest, definition.sourceLabel)
      ?? createDefaultAgentHarnessHostApi(manifest, options.hostOptions)
    if (!definition.module) throw new Error(`Harness ${manifest.id} requires a worker process.`)
    const extension = definition.module.activate(host, manifest)
    assertExtensionMatchesManifest(extension, manifest)
    return extension
  })
}

export function loadBundledAgentHarnessExtensionDescriptors(
  definitions: readonly BundledAgentHarnessExtensionDefinition[],
): AgentHarnessExtensionDescriptor[] {
  return definitions.map((definition) => {
    const manifest = parseAgentHarnessManifest(definition.manifestYaml, definition.sourceLabel)
    return {
      manifest,
      sourceLabel: definition.sourceLabel,
      trustLevel: 'bundled',
      activationMode: manifest.activation?.type === 'external-process'
        ? 'external-process-required'
        : 'main-process-bundled',
      packageSource: 'bundled',
      modelCatalog: definition.modelCatalog,
    }
  })
}
