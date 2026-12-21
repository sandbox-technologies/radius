import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { Readable, Writable } from 'node:stream'
import {
  ClientSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
  type AvailableCommand,
  type LoadSessionResponse,
  type NewSessionResponse,
} from '@agentclientprotocol/sdk'
import { acpRuntimeModelId } from '@shared/agent-runtime/acp-model-id.ts'
import type { AgentHarnessRuntimeProviderModelCatalog } from '@shared/agent-runtime/harness-model-catalog.ts'
import type { BrowserShellChatMode } from '@shared/chat/contracts.ts'
import {
  normalizeAgentHarnessSlashCommands,
  type AgentHarnessSlashCommand,
} from '@shared/agent-runtime/harness-slash-commands.ts'
import { acpSelectConfig, acpSupportsAuto, acpSupportsPlan } from './session-config.ts'

export type AcpSessionCatalog = Pick<NewSessionResponse, 'models' | 'configOptions' | 'modes'> & {
  availableCommands?: readonly AvailableCommand[]
}

/**
 * Interactive TUI-only commands that cannot operate over headless ACP stdio and
 * should not appear in Radius's composer `/` popup.
 */
const TUI_ONLY_SLASH_COMMANDS = new Set([
  'login',
  'logout',
  'exit',
  'quit',
  'q',
  'theme',
  'themes',
  'hotkeys',
  'keybindings',
  'editor',
  'vim',
  'terminal',
  'setup',
])

export function acpSlashCommands(
  commands?: readonly AvailableCommand[] | null,
): readonly AgentHarnessSlashCommand[] | undefined {
  if (!commands?.length) return undefined
  const candidates: AgentHarnessSlashCommand[] = []
  for (const command of commands) {
    const name = command.name?.trim().replace(/^\/+/, '')
    if (!name || TUI_ONLY_SLASH_COMMANDS.has(name.toLowerCase())) continue
    const description = command.description?.trim()
    const argumentHint = command.input?.hint?.trim()
    candidates.push({
      name,
      ...(description ? { description } : {}),
      ...(argumentHint ? { argumentHint } : {}),
      handling: { kind: 'passthrough', invoke: argumentHint ? 'composed' : 'immediate' },
    })
  }
  return normalizeAgentHarnessSlashCommands(candidates)
}

/**
 * Plan mode is opt-in per harness manifest. A server advertising a `plan`
 * mode must not add the composer toggle to a harness whose manifest only
 * declares `[agent]`; a manifest that opts in still loses `plan` when the
 * live session does not advertise it.
 */
export function acpCatalogChatModes(
  chatModes: readonly BrowserShellChatMode[] | undefined,
  session: Pick<LoadSessionResponse, 'modes' | 'configOptions'>,
): readonly BrowserShellChatMode[] | undefined {
  if (!chatModes?.length) return chatModes
  if (!chatModes.includes('plan') || acpSupportsPlan(session)) return chatModes
  const remaining = chatModes.filter(mode => mode !== 'plan')
  return remaining.length > 0 ? remaining : undefined
}

export function acpCatalogFromModels(
  catalog: AgentHarnessRuntimeProviderModelCatalog,
  session?: AcpSessionCatalog,
): AgentHarnessRuntimeProviderModelCatalog | undefined {
  if (!session) return undefined
  const { models: nativeModels, configOptions, availableCommands } = session
  const commands = acpSlashCommands(availableCommands)
  const { chatModes: manifestChatModes, ...catalogWithoutChatModes } = catalog
  const chatModes = acpCatalogChatModes(manifestChatModes, session)
  const discovered: AgentHarnessRuntimeProviderModelCatalog = {
    ...catalogWithoutChatModes,
    ...(chatModes ? { chatModes } : {}),
    permissions: acpSupportsAuto(session) ? undefined : { unsupportedModes: ['auto-approve'] },
    ...(commands ? { commands } : {}),
  }
  const modelConfig = acpSelectConfig(configOptions, 'model')
  if (modelConfig?.options.length) {
    const levels = acpSelectConfig(configOptions, 'thought_level')?.options.map(option => option.value)
    const models = modelConfig.options.map(({ value, name, description }) => ({
      id: acpRuntimeModelId(catalog.provider, value),
      runtimeModelId: value,
      label: name,
      ...(description ? { description } : {}),
      ...(levels?.length ? { thinking: true, supportedThinkingLevels: levels } : {}),
      providerDefault: value === modelConfig.currentValue,
    }))
    return {
      ...discovered,
      providerDefaultModel: models.find(model => model.providerDefault)?.id,
      models: [...catalog.models, ...models],
    }
  }
  if (!nativeModels?.availableModels.length) return undefined
  const models = nativeModels.availableModels.map(({ modelId, name, description }) => ({
    id: acpRuntimeModelId(catalog.provider, modelId),
    runtimeModelId: modelId,
    label: name,
    ...(description ? { description } : {}),
    providerDefault: modelId === nativeModels.currentModelId,
  }))
  return {
    ...discovered,
    providerDefaultModel: models.find(model => model.providerDefault)?.id,
    models: [...catalog.models, ...models],
  }
}

export interface DiscoverAcpModelsOptions {
  label?: string
  waitForCommandsMs?: number
  cacheFingerprint?: string
}

export async function discoverAcpModels(
  catalog: AgentHarnessRuntimeProviderModelCatalog,
  cwd: string,
  spawn: (signal: AbortSignal) => Promise<ChildProcessWithoutNullStreams>,
  options: DiscoverAcpModelsOptions = {},
): Promise<AgentHarnessRuntimeProviderModelCatalog> {
  const label = options.label ?? catalog.label
  const child = await spawn(AbortSignal.timeout(15_000))
  const terminated = once(child, 'close').then(() => {
    throw new Error(`${label} exited before returning its model list.`)
  })
  child.stderr.resume()

  let availableCommands: AvailableCommand[] | undefined
  let resolveCommands: (() => void) | undefined
  const commandsReady = new Promise<void>(resolve => {
    resolveCommands = resolve
  })

  try {
    const acp = new ClientSideConnection(() => ({
      async sessionUpdate({ update }) {
        if (update.sessionUpdate === 'available_commands_update') {
          availableCommands = update.availableCommands
          resolveCommands?.()
        }
      },
      async requestPermission() { return { outcome: { outcome: 'cancelled' } } },
    }), ndJsonStream(
      Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    ))
    void acp.closed.catch(() => {})
    const initialized = await Promise.race([terminated, acp.initialize({
      protocolVersion: PROTOCOL_VERSION,
      clientInfo: { name: 'radius', title: 'Radius', version: '1' },
      clientCapabilities: {},
    })])
    if (initialized.protocolVersion !== PROTOCOL_VERSION) throw new Error(`Unsupported ${label} protocol version.`)
    const session = await Promise.race([terminated, acp.newSession({ cwd, mcpServers: [] })])
    const waitMs = options.waitForCommandsMs ?? 0
    if (waitMs > 0 && !availableCommands) {
      let timer: NodeJS.Timeout | undefined
      await Promise.race([
        terminated,
        commandsReady,
        new Promise<void>(resolve => { timer = setTimeout(resolve, waitMs).unref() }),
      ]).catch(() => {})
      if (timer) clearTimeout(timer)
    }
    const discovered = acpCatalogFromModels(catalog, { ...session, availableCommands })
    if (!discovered) throw new Error(`${label} did not advertise any models.`)
    return options.cacheFingerprint
      ? { ...discovered, cacheFingerprint: options.cacheFingerprint }
      : discovered
  } finally {
    child.stdin.end()
    if (child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => child.kill('SIGKILL'), 1000).unref()
      child.once('close', () => clearTimeout(timer))
    }
  }
}
