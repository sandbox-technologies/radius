export { createCodexRuntimeConfiguration, type CodexRuntimeConfiguration } from './runtime-configuration'
import { createCodexBridgeModelCatalog } from '@shared/codex/codex-bridge-model-catalog'
import type {
  AgentHarnessExtensionModule,
  AgentHarnessHostApi,
  AgentHarnessManifest,
} from '@main/lib/agent-runtime/extensions/plugin-types.ts'
import type {
  RuntimeAgentAuthStatus,
  RuntimeAgentSettingsController,
  RuntimeAgentSettingsExecuteResult,
  RuntimeAgentPlanResponseInput,
  RuntimeAgentPlanResponseResult,
  RuntimeAgentTurnStartInput,
  RuntimeAgentTurnSteerInput,
  RuntimeManagedAgentExtension,
} from '@main/lib/agent-runtime/extensions/types.ts'
import { debugHarnessRuntime, warnHarnessRuntime } from '@main/lib/agent-runtime/harness-debug-log.ts'
import { openPathInDefaultApp } from '@main/lib/agent-runtime/open-path.ts'
import { codexAccountNeedsOpenAiLogin, type CodexAppServerAccountInfo } from '../../../lib/codex/account-info.ts'
import type { CodexHomeMode } from '../../../lib/codex/user-config.ts'

export interface CodexRuntimeExtensionDependencies {
  startTurn(input: RuntimeAgentTurnStartInput): Promise<void>
  abortTurn(requestId: string): Promise<void> | void
  steerTurn(input: RuntimeAgentTurnSteerInput): Promise<void> | void
  getAuthStatus(setupLaneId?: string): Promise<RuntimeAgentAuthStatus>
  getApiKeyAuthStatus?(setupLaneId?: string, secretValues?: Record<string, string>): Promise<RuntimeAgentAuthStatus | null>
  saveApiKey(apiKey: string, setupLaneId?: string): Promise<void>
  clearApiKey?(setupLaneId?: string): Promise<void>
  runLogin(setupLaneId?: string, signal?: AbortSignal): Promise<void>
  openConfig(target: 'config-file' | 'auth-file' | 'home', setupLaneId?: string): Promise<RuntimeAgentSettingsExecuteResult | void>
}

const CODEX_AUTH_STATUS_CACHE_MS = 10_000

const cachedCodexAuthStatuses = new Map<
  CodexHomeMode,
  { expiresAt: number; promise: Promise<RuntimeAgentAuthStatus> }
>()

function codexHomeModeForSetupLane(setupLaneId?: string): CodexHomeMode {
  if (setupLaneId === 'codex-api-key') return 'radius-api-key'
  return 'user'
}

function respondToCodexPlan(input: RuntimeAgentPlanResponseInput): RuntimeAgentPlanResponseResult {
  if (input.actionId === 'dismiss') {
    return { ok: true, resolution: 'dismissed', continuation: { kind: 'none' } }
  }
  if (input.actionId === 'revise') {
    const guidance = input.guidance?.trim()
    if (!guidance) throw new Error('Plan revision requires guidance.')
    const editedPlan = input.editedMarkdown?.trim()
    return {
      ok: true,
      resolution: 'revision-requested',
      continuation: {
        kind: 'next-turn',
        chatMode: 'plan',
        message: editedPlan
          ? `Revise this edited plan using the feedback below.\n\nEdited plan:\n\n${editedPlan}\n\nFeedback:\n\n${guidance}`
          : `Revise the plan using this feedback:\n\n${guidance}`,
      },
    }
  }
  if (input.actionId !== 'implement') throw new Error(`Unsupported Codex plan action: ${input.actionId}`)
  const editedPlan = input.editedMarkdown?.trim()
  return {
    ok: true,
    resolution: 'accepted',
    continuation: {
      kind: 'next-turn',
      chatMode: 'agent',
      message: editedPlan
        ? `Implement this approved plan:\n\n${editedPlan}`
        : 'Implement the approved plan.',
    },
  }
}

function codexAuthStatusFromAccountInfo(info: CodexAppServerAccountInfo): RuntimeAgentAuthStatus {
  const accountType = info.accountType?.toLowerCase()
  const providerLabel = info.modelProvider ?? (accountType === 'amazonbedrock' ? 'amazon-bedrock' : 'openai')

  if (accountType === 'chatgpt') {
    return {
      connected: true,
      credentialSource: 'auth-file',
      credentialType: 'oauth',
      description: 'Codex app-server reported an OAuth account.',
      providerLabel,
      authLabel: info.email ? `Codex OAuth (${info.email})` : 'Codex OAuth',
    }
  }

  if (accountType === 'apikey') {
    return {
      connected: true,
      credentialSource: 'ambient',
      credentialType: 'api-key',
      description: 'Codex app-server reported API key auth.',
      providerLabel,
      authLabel: 'API key',
    }
  }

  if (accountType === 'amazonbedrock') {
    return {
      connected: true,
      credentialSource: 'ambient',
      credentialType: 'ambient',
      description: 'Codex app-server reported Amazon Bedrock auth.',
      providerLabel,
      authLabel: 'Codex config',
    }
  }

  if (codexAccountNeedsOpenAiLogin(info)) return disconnectedCodexAuthStatus()

  return {
    connected: true,
    credentialSource: 'ambient',
    credentialType: 'ambient',
    description: 'Codex app-server resolved auth and provider from Codex config.',
    providerLabel: info.modelProvider ?? 'Codex config',
    authLabel: 'Codex config',
  }
}

function disconnectedCodexAuthStatus(error?: unknown): RuntimeAgentAuthStatus {
  const detail = error instanceof Error && error.message.trim() ? ` ${error.message}` : ''
  return {
    connected: false,
    credentialSource: 'none',
    credentialType: 'none',
    description: `Codex app-server could not verify auth.${detail || ' Run codex login or configure config.toml.'}`,
    providerLabel: 'Not configured',
    authLabel: 'Needs login',
  }
}

async function readCodexAuthStatus(homeMode: CodexHomeMode): Promise<RuntimeAgentAuthStatus> {
  try {
    const { refreshCodexAppServerAccountInfo } = await import('../../../lib/codex/account-info.ts')
    return codexAuthStatusFromAccountInfo(await refreshCodexAppServerAccountInfo({ homeMode }))
  } catch (error) {
    return disconnectedCodexAuthStatus(error)
  }
}

function getCachedCodexAuthStatus(homeMode: CodexHomeMode): Promise<RuntimeAgentAuthStatus> {
  const now = Date.now()
  const cached = cachedCodexAuthStatuses.get(homeMode)
  if (cached && cached.expiresAt > now) {
    return cached.promise
  }
  const promise = readCodexAuthStatus(homeMode)
  cachedCodexAuthStatuses.set(homeMode, {
    expiresAt: now + CODEX_AUTH_STATUS_CACHE_MS,
    promise,
  })
  void promise.then((status) => {
    if (!status.connected && cachedCodexAuthStatuses.get(homeMode)?.promise === promise) {
      cachedCodexAuthStatuses.delete(homeMode)
    }
  })
  return promise
}

function clearCachedCodexAuthStatus(homeMode?: CodexHomeMode): void {
  if (homeMode) cachedCodexAuthStatuses.delete(homeMode)
  else cachedCodexAuthStatuses.clear()
}

/** The Codex path over ACP, when this process has it switched on. */
async function codexAcp() {
  if (process.env.RADIUS_CODEX_ACP !== '1') return undefined
  return await import('../../../lib/codex/acp-turn.ts')
}

/** The ACP path runs Codex on this Mac only. */
async function runsOnAnotherMac(input: RuntimeAgentTurnStartInput): Promise<boolean> {
  const { codexThreadLocationAtStart } = await import('../../../lib/codex/codex-bridge-runner.ts')
  return Boolean(codexThreadLocationAtStart(input.request.conversationId, input.cwd))
}

/** The values Codex takes for `model_reasoning_effort` in config.toml and for a turn's effort alike. */
const defaultDependencies: CodexRuntimeExtensionDependencies = {
  startTurn: async (input) => {
    const acp = await codexAcp()
    if (acp && !await runsOnAnotherMac(input)) return await acp.runCodexAcpTurn(input)
    const { runCodexBridgeChat } = await import('../../../lib/codex/codex-bridge-runner.ts')
    await runCodexBridgeChat(input)
  },
  abortTurn: async (requestId) => {
    ;(await codexAcp())?.abortCodexAcpTurn(requestId)
    const { abortCodexBridgeRun } = await import('../../../lib/codex/codex-bridge-runner.ts')
    abortCodexBridgeRun(requestId)
  },
  steerTurn: async (input) => {
    const acp = await codexAcp()
    if (acp?.hasCodexAcpTurn(input.requestId)) return await acp.steerCodexAcpTurn(input)
    const { steerCodexBridgeRun } = await import('../../../lib/codex/codex-bridge-runner.ts')
    await steerCodexBridgeRun(input.requestId, input.message, input.images)
  },
  getAuthStatus: async (setupLaneId) => {
    return getCachedCodexAuthStatus(codexHomeModeForSetupLane(setupLaneId))
  },
  getApiKeyAuthStatus: async (setupLaneId, secretValues) => {
    const {
      readUserCodexApiKeyAuthState,
      scopeCodexEnvToHome,
    } = await import('../../../lib/codex/user-config.ts')
    const homeMode = codexHomeModeForSetupLane(setupLaneId)
    const state = await readUserCodexApiKeyAuthState(scopeCodexEnvToHome(homeMode), secretValues)
    debugHarnessRuntime('codex:settings-api-key-status', {
      authPath: state.authPath,
      configPath: state.configPath,
      providerId: state.providerId,
      providerLabel: state.providerLabel,
      apiKeyEnvVar: state.apiKeyEnvVar,
      authMode: state.authMode,
      hasApiKey: state.hasApiKey,
      configured: state.configured,
    })
    if (!state.configured) {
      return {
        connected: false,
        credentialSource: 'none',
        credentialType: 'api-key',
        description: `Save an API key for ${state.providerLabel}.`,
        providerLabel: state.providerLabel,
        authLabel: 'Not configured',
      }
    }
    return {
      connected: true,
      credentialSource: 'secure-store',
      credentialType: 'api-key',
      description: `Radius has an encrypted API key for ${state.providerLabel}.`,
      providerLabel: state.providerLabel,
      authLabel: 'API key',
      canClear: true,
    }
  },
  saveApiKey: async (apiKey, setupLaneId) => {
    if (!apiKey.trim()) throw new Error('Paste an API key to continue.')
    clearCachedCodexAuthStatus(codexHomeModeForSetupLane(setupLaneId))
  },
  clearApiKey: async (setupLaneId) => {
    clearCachedCodexAuthStatus(codexHomeModeForSetupLane(setupLaneId))
  },
  runLogin: async (setupLaneId, signal) => {
    const { runCodexAppServerAccountLogin } = await import('../../../lib/codex/account-login.ts')
    const homeMode = codexHomeModeForSetupLane(setupLaneId)
    clearCachedCodexAuthStatus(homeMode)
    debugHarnessRuntime('codex:settings-login-start')
    await runCodexAppServerAccountLogin({ homeMode, signal })
    clearCachedCodexAuthStatus(homeMode)
    debugHarnessRuntime('codex:settings-login-complete')
  },
  openConfig: async (target, setupLaneId) => {
    const {
      ensureUserCodexAuthFile,
      ensureUserCodexConfigFile,
      ensureUserCodexHome,
      scopeCodexEnvToHome,
    } = await import('../../../lib/codex/user-config.ts')
    const env = scopeCodexEnvToHome(codexHomeModeForSetupLane(setupLaneId))
    const targetPath = target === 'config-file'
      ? await ensureUserCodexConfigFile(env)
      : target === 'auth-file'
        ? await ensureUserCodexAuthFile(env)
        : await ensureUserCodexHome(env)
    if (target === 'config-file') {
      return { openFilePath: targetPath }
    }
    return await openPathInDefaultApp(targetPath)
  },
}

function defaultManifest(): AgentHarnessManifest {
  return {
    schemaVersion: 1,
    id: 'codex',
    kind: 'agent-harness',
    version: '0.1.0',
    entry: './index.ts',
    runtime: {
      provider: 'codex-bridge',
      rawAdapter: 'codex',
      label: 'Codex Harness',
      harness: 'codex app-server',
    },
  }
}

function codexAuthStatusForSetupLane(
  status: RuntimeAgentAuthStatus,
  setupLaneId: string | undefined,
): RuntimeAgentAuthStatus {
  if (setupLaneId === 'codex-api-key' && status.credentialType !== 'api-key') {
    return {
      connected: false,
      credentialSource: 'none',
      credentialType: 'api-key',
      description: 'Save an API key for Codex',
      providerLabel: status.providerLabel,
      authLabel: 'Not configured',
    }
  }
  return {
    connected: status.connected,
    credentialSource: status.credentialSource,
    credentialType: status.credentialType,
    description: status.description,
    providerLabel: status.providerLabel,
    authLabel: status.authLabel,
    ...(setupLaneId === 'codex-api-key' && status.connected ? { canClear: true } : {}),
  }
}

export function createCodexRuntimeExtension(
  dependencies: CodexRuntimeExtensionDependencies = defaultDependencies,
  manifest: AgentHarnessManifest = defaultManifest(),
  host?: Pick<AgentHarnessHostApi, 'requireCapability'>,
): RuntimeManagedAgentExtension {
  const settings: RuntimeAgentSettingsController = {
    status: async (input) => {
      if (input?.setupLaneId === 'codex-api-key') {
        const apiKeyStatus = await dependencies.getApiKeyAuthStatus?.(input.setupLaneId, input.secretValues)
        if (apiKeyStatus) {
          debugHarnessRuntime('codex:settings-api-key-status-result', {
            connected: apiKeyStatus.connected,
            credentialSource: apiKeyStatus.credentialSource,
            credentialType: apiKeyStatus.credentialType,
            providerLabel: apiKeyStatus.providerLabel,
            authLabel: apiKeyStatus.authLabel,
          })
          return {
            ...apiKeyStatus,
            ...(apiKeyStatus.connected ? { canClear: true } : {}),
          }
        }
      }
      const status = await dependencies.getAuthStatus(input?.setupLaneId)
      return codexAuthStatusForSetupLane(status, input?.setupLaneId)
    },
    submit: async (input) => {
      const submittedApiKey = input.secretValues?.apiKey ?? input.values.apiKey
      debugHarnessRuntime('codex:settings-api-key-submit', {
        setupLaneId: input.setupLaneId,
        hasApiKey: typeof submittedApiKey === 'string' && submittedApiKey.trim().length > 0,
      })
      if (input.setupLaneId !== 'codex-api-key') {
        warnHarnessRuntime('codex:settings-api-key-submit-rejected', {
          failureStage: 'lane-validation',
          setupLaneId: input.setupLaneId,
        })
        throw new Error('Codex only supports API key submission from the API key setup lane.')
      }
      const apiKey = input.secretValues?.apiKey ?? input.values.apiKey
      if (typeof apiKey !== 'string') {
        warnHarnessRuntime('codex:settings-api-key-submit-rejected', {
          failureStage: 'secret-validation',
          setupLaneId: input.setupLaneId,
        })
        throw new Error('Codex API key submission requires values.apiKey.')
      }
      await dependencies.saveApiKey(apiKey.trim(), input.setupLaneId)
      debugHarnessRuntime('codex:settings-api-key-submit-valid', {
        setupLaneId: input.setupLaneId,
      })
    },
    clear: async (input) => {
      if (input.setupLaneId !== 'codex-api-key') {
        throw new Error('Codex only supports clearing the API key setup lane.')
      }
      await dependencies.clearApiKey?.(input.setupLaneId)
    },
    execute: async (input) => {
      switch (input.actionId) {
        case 'codex.login':
          await dependencies.runLogin(input.setupLaneId, input.signal)
          return
        case 'codex.openConfig':
          return await dependencies.openConfig('config-file', 'codex-cli')
        case 'codex.openActiveConfig':
          return await dependencies.openConfig('config-file', input.setupLaneId)
        case 'codex.openIsolatedConfig':
          return await dependencies.openConfig('config-file', input.setupLaneId)
        case 'codex.openAuth':
          await dependencies.openConfig('auth-file', input.setupLaneId)
          return
        case 'codex.openHome':
          await dependencies.openConfig('home', input.setupLaneId)
          return
        default:
          throw new Error(`Unsupported Codex settings action: ${input.actionId}`)
      }
    },
  }
  return {
    id: manifest.id,
    provider: manifest.runtime.provider,
    rawAdapter: manifest.runtime.rawAdapter,
    metadata: {
      label: manifest.runtime.label,
      harness: manifest.runtime.harness,
    },
    models: {
      list: (input = {}) => createCodexBridgeModelCatalog(input.preferences),
      fetch: async (input = {}) => {
        const { fetchCodexBridgeModelCatalog } = await import('../../../lib/codex/model-catalog.ts')
        return await fetchCodexBridgeModelCatalog(input)
      },
    },
    settings,
    auth: {
      status: async (input) => settings.status?.(input) ?? codexAuthStatusForSetupLane(await dependencies.getAuthStatus(input?.setupLaneId), input?.setupLaneId),
      saveApiKey: async (input) => {
        return await settings.submit?.({
          setupLaneId: input.setupLaneId,
          values: {},
          secretValues: { apiKey: input.apiKey },
        })
      },
      clear: async (input) => {
        await settings.clear?.(input)
      },
    },
    permissions: {
      respond: async (input) => {
        host?.requireCapability('permissions.radius-ui')
        if ((await codexAcp())?.replyToCodexAcpPermission(input)) return true
        const { resolvePermissionReply } = await import('../../../lib/agent-runtime/permission-router.ts')
        return resolvePermissionReply(input)
      },
    },
    plan: {
      respond: (input) => {
        host?.requireCapability('chat.plan.respond')
        return respondToCodexPlan(input)
      },
    },
    turn: {
      start: (input) => {
        host?.requireCapability('chat.turn.start')
        host?.requireCapability('browser.dynamic-tools')
        host?.requireCapability('permissions.radius-ui')
        host?.requireCapability('questions.radius-ui')
        return dependencies.startTurn(input)
      },
      steer: (input) => {
        host?.requireCapability('chat.turn.steer')
        return dependencies.steerTurn(input)
      },
      abort: (input) => {
        host?.requireCapability('chat.turn.abort')
        return dependencies.abortTurn(input.requestId)
      },
    },
  }
}

export const codexRuntimeExtension = createCodexRuntimeExtension()

export const codexAgentHarnessExtensionModule: AgentHarnessExtensionModule = {
  activate(host, manifest) {
    host.requireCapability('chat.turn.start')
    host.requireCapability('chat.turn.steer')
    host.requireCapability('chat.turn.abort')
    host.requireCapability('chat.plan.respond')
    host.requireCapability('browser.dynamic-tools')
    host.requireCapability('permissions.radius-ui')
    host.requireCapability('questions.radius-ui')
    host.log('debug', 'Activating Codex agent harness extension.', {
      id: manifest.id,
      provider: manifest.runtime.provider,
      version: manifest.version,
    })
    return createCodexRuntimeExtension(defaultDependencies, manifest, host)
  },
}

export const activate = codexAgentHarnessExtensionModule.activate
