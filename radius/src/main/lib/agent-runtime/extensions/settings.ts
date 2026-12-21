import type { BrowserShellRuntimeProvider } from '@shared/chat/contracts'
import { agentHarnessRegistryService, getRuntimeManagedAgentExtensionForProvider } from './service.ts'
import {
  parseAgentHarnessSettingsConfigSources,
  type AgentHarnessSettingsConfig,
  type AgentHarnessSettingsSetupLane,
} from '@shared/agent-runtime/harness-settings-catalog.ts'
import type {
  RuntimeAgentAuthApiKeyInput,
  RuntimeAgentAuthClearInput,
  RuntimeAgentAuthSaveResult,
  RuntimeAgentAuthStatus,
  RuntimeAgentAuthStatusInput,
  RuntimeAgentSettingsClearInput,
  RuntimeAgentSettingsExecuteInput,
  RuntimeAgentSettingsExecuteResult,
  RuntimeAgentSettingsStatus,
  RuntimeAgentSettingsStatusInput,
  RuntimeAgentSettingsSubmitInput,
  RuntimeAgentSettingsSubmitResult,
} from './types.ts'
import { ensureAgentRuntimeReadyForProvider } from '../runtime-provisioner.ts'
import {
  clearAgentHarnessSecretValues,
  readAgentHarnessSecretValues,
  saveAgentHarnessSecretValues,
} from '../agent-harness-secrets.ts'
import { debugHarnessRuntime, warnHarnessRuntime } from '../harness-debug-log.ts'

function settingsConfigForProvider(
  provider: BrowserShellRuntimeProvider,
): AgentHarnessSettingsConfig | undefined {
  return parseAgentHarnessSettingsConfigSources(agentHarnessRegistryService.listSettingsConfigSources())
    .find((config) => config.runtimeProvider === provider)
}

function defaultSetupLane(config: AgentHarnessSettingsConfig): AgentHarnessSettingsSetupLane | undefined {
  return config.setupLanes.find((lane) => lane.id === config.defaultSetupLane)
    ?? config.setupLanes.find((lane) => lane.default)
    ?? config.setupLanes[0]
}

function currentSetupLaneId(config: AgentHarnessSettingsConfig, setupLaneId: string): string {
  if (config.id === 'codex' && setupLaneId === 'codex-native-config') return 'codex-cli'
  if (
    config.id === 'claude-code'
    && (setupLaneId === 'claude-native-config' || setupLaneId === 'claude-oauth')
  ) return 'claude-cli'
  return setupLaneId
}

export function getAgentHarnessSetupLane(
  provider: BrowserShellRuntimeProvider,
  setupLaneId?: string,
): { config: AgentHarnessSettingsConfig; lane: AgentHarnessSettingsSetupLane } | null {
  const config = settingsConfigForProvider(provider)
  if (!config) return null
  const lane = setupLaneId
    ? config.setupLanes.find((candidate) => candidate.id === currentSetupLaneId(config, setupLaneId))
    : defaultSetupLane(config)
  return lane ? { config, lane } : null
}

export function getAgentHarnessSetupLaneForCredentialSource(
  provider: BrowserShellRuntimeProvider,
  credentialSource?: string,
): { config: AgentHarnessSettingsConfig; lane: AgentHarnessSettingsSetupLane } | null {
  const config = settingsConfigForProvider(provider)
  if (!config) return null
  const lane = credentialSource
    ? config.setupLanes.find((candidate) => candidate.credentialSource === credentialSource)
    : defaultSetupLane(config)
  return lane ? { config, lane } : null
}

function secretFieldIds(lane: AgentHarnessSettingsSetupLane): string[] {
  return lane.fields?.filter((field) => field.type === 'secret').map((field) => field.id) ?? []
}

export async function getRuntimeManagedAgentSecretValues(
  provider: BrowserShellRuntimeProvider,
  setupLaneId?: string,
): Promise<Record<string, string>> {
  const resolved = getAgentHarnessSetupLane(provider, setupLaneId)
  if (!resolved) return {}
  const fieldIds = secretFieldIds(resolved.lane)
  if (fieldIds.length === 0) return {}
  return await readAgentHarnessSecretValues({
    harnessId: resolved.config.id,
    setupLaneId: resolved.lane.id,
    fieldIds,
  })
}

export async function getRuntimeManagedAgentSecretValuesForTurn(
  provider: BrowserShellRuntimeProvider,
  credentialSource?: string,
): Promise<Record<string, string>> {
  const resolved = getAgentHarnessSetupLaneForCredentialSource(provider, credentialSource)
  if (!resolved) return {}
  const fieldIds = secretFieldIds(resolved.lane)
  if (fieldIds.length === 0) return {}
  return await readAgentHarnessSecretValues({
    harnessId: resolved.config.id,
    setupLaneId: resolved.lane.id,
    fieldIds,
  })
}

export async function getRuntimeManagedAgentAuthStatus(
  provider: BrowserShellRuntimeProvider,
  input: RuntimeAgentAuthStatusInput = {},
): Promise<RuntimeAgentAuthStatus | null> {
  const extension = getRuntimeManagedAgentExtensionForProvider(provider)
  if (!extension) return null
  const secretValues = await getRuntimeManagedAgentSecretValues(provider, input.setupLaneId)
  const secureInput = { ...input, ...(Object.keys(secretValues).length > 0 ? { secretValues } : {}) }
  if (extension.settings?.status) return await extension.settings.status(secureInput)
  if (!extension.auth) return null
  return await extension.auth.status(secureInput)
}

export async function saveRuntimeManagedAgentApiKey(
  provider: BrowserShellRuntimeProvider,
  input: RuntimeAgentAuthApiKeyInput,
): Promise<RuntimeAgentAuthSaveResult | void> {
  return await submitRuntimeManagedAgentSettings(provider, {
    setupLaneId: input.setupLaneId,
    values: { apiKey: input.apiKey },
  })
}

export async function clearRuntimeManagedAgentAuth(
  provider: BrowserShellRuntimeProvider,
  input: RuntimeAgentAuthClearInput,
): Promise<void> {
  await clearRuntimeManagedAgentSettings(provider, input)
}

export async function getRuntimeManagedAgentSettingsStatus(
  provider: BrowserShellRuntimeProvider,
  input: RuntimeAgentSettingsStatusInput = {},
): Promise<RuntimeAgentSettingsStatus | null> {
  const extension = getRuntimeManagedAgentExtensionForProvider(provider)
  if (!extension) return null
  const secretValues = await getRuntimeManagedAgentSecretValues(provider, input.setupLaneId)
  const secureInput = { ...input, ...(Object.keys(secretValues).length > 0 ? { secretValues } : {}) }
  if (extension.settings?.status) return await extension.settings.status(secureInput)
  if (extension.auth) return await extension.auth.status(secureInput)
  return null
}

export async function submitRuntimeManagedAgentSettings(
  provider: BrowserShellRuntimeProvider,
  input: RuntimeAgentSettingsSubmitInput,
): Promise<RuntimeAgentSettingsSubmitResult | void> {
  const apiKey = input.values.apiKey
  if (typeof apiKey === 'string' || input.setupLaneId.toLowerCase().includes('api')) {
    debugHarnessRuntime('settings:secret-submit-start', {
      provider,
      setupLaneId: input.setupLaneId,
      hasApiKey: typeof apiKey === 'string' && apiKey.trim().length > 0,
    })
  }
  const extension = getRuntimeManagedAgentExtensionForProvider(provider)
  if (!extension) {
    warnHarnessRuntime('settings:secret-submit-failed', {
      failureStage: 'extension-lookup',
      provider,
      setupLaneId: input.setupLaneId,
    })
    throw new Error(`Harness ${provider} is not registered.`)
  }
  const resolved = getAgentHarnessSetupLane(provider, input.setupLaneId)
  const fieldIds = resolved ? secretFieldIds(resolved.lane) : []
  const submittedSecretValues = Object.fromEntries(fieldIds.flatMap((fieldId) => {
    const value = input.values[fieldId]
    return typeof value === 'string' && value.trim() ? [[fieldId, value.trim()]] : []
  }))
  const existingSecretValues = await getRuntimeManagedAgentSecretValues(provider, input.setupLaneId)
  const secretValues = { ...existingSecretValues, ...submittedSecretValues }
  const values = Object.fromEntries(
    Object.entries(input.values).filter(([fieldId]) => !fieldIds.includes(fieldId)),
  )
  const secureInput: RuntimeAgentSettingsSubmitInput = {
    setupLaneId: input.setupLaneId,
    values,
    ...(Object.keys(secretValues).length > 0 ? { secretValues } : {}),
  }
  await ensureAgentRuntimeReadyForProvider(provider)
  if (extension.settings?.submit) {
    const result = await extension.settings.submit(secureInput)
    if (resolved && Object.keys(submittedSecretValues).length > 0) {
      await saveAgentHarnessSecretValues({
        harnessId: resolved.config.id,
        setupLaneId: resolved.lane.id,
        fieldIds,
      }, submittedSecretValues)
    }
    if (typeof apiKey === 'string' || input.setupLaneId.toLowerCase().includes('api')) {
      debugHarnessRuntime('settings:secret-submit-complete', {
        provider,
        setupLaneId: input.setupLaneId,
        handler: 'settings',
        hasModelCatalog: Boolean(result?.modelCatalog),
      })
    }
    return result
  }
  if (extension.auth?.saveApiKey && typeof secretValues.apiKey === 'string') {
    const result = await extension.auth.saveApiKey({
      setupLaneId: input.setupLaneId,
      apiKey: secretValues.apiKey,
    })
    if (resolved && Object.keys(submittedSecretValues).length > 0) {
      await saveAgentHarnessSecretValues({
        harnessId: resolved.config.id,
        setupLaneId: resolved.lane.id,
        fieldIds,
      }, submittedSecretValues)
    }
    debugHarnessRuntime('settings:secret-submit-complete', {
      provider,
      setupLaneId: input.setupLaneId,
      handler: 'auth',
      hasModelCatalog: Boolean(result?.modelCatalog),
    })
    return result
  }
  warnHarnessRuntime('settings:secret-submit-failed', {
    failureStage: 'handler-lookup',
    provider,
    setupLaneId: input.setupLaneId,
    hasSettingsController: Boolean(extension.settings?.submit),
    hasAuthSaveApiKey: Boolean(extension.auth?.saveApiKey),
  })
  throw new Error(`Harness ${provider} does not support settings submission.`)
}

export async function clearRuntimeManagedAgentSettings(
  provider: BrowserShellRuntimeProvider,
  input: RuntimeAgentSettingsClearInput,
): Promise<void> {
  const extension = getRuntimeManagedAgentExtensionForProvider(provider)
  if (!extension) {
    throw new Error(`Harness ${provider} is not registered.`)
  }
  const resolved = getAgentHarnessSetupLane(provider, input.setupLaneId)
  if (resolved) {
    const fieldIds = secretFieldIds(resolved.lane)
    if (fieldIds.length > 0) {
      await clearAgentHarnessSecretValues({
        harnessId: resolved.config.id,
        setupLaneId: resolved.lane.id,
        fieldIds,
      })
    }
  }
  if (extension.settings?.clear) {
    await extension.settings.clear(input)
    return
  }
  if (extension.auth?.clear) {
    await extension.auth.clear(input)
    return
  }
  if (resolved && secretFieldIds(resolved.lane).length > 0) return
  throw new Error(`Harness ${provider} does not support clearing settings.`)
}

export async function executeRuntimeManagedAgentSettingsAction(
  provider: BrowserShellRuntimeProvider,
  input: RuntimeAgentSettingsExecuteInput,
): Promise<RuntimeAgentSettingsExecuteResult | void> {
  const extension = getRuntimeManagedAgentExtensionForProvider(provider)
  if (!extension) {
    throw new Error(`Harness ${provider} is not registered.`)
  }
  if (!extension.settings?.execute) {
    throw new Error(`Harness ${provider} does not support settings actions.`)
  }
  if (input.signal?.aborted) {
    const error = new Error(`Harness ${provider} settings action canceled.`)
    error.name = 'AbortError'
    throw error
  }
  if (input.actionId === 'codex.login' || input.actionId === 'claude.login') {
    const runtimeReady = ensureAgentRuntimeReadyForProvider(provider)
    const { signal } = input
    if (signal) {
      await new Promise<void>((resolve, reject) => {
        let settled = false
        const finish = (callback: () => void) => {
          if (settled) return
          settled = true
          signal.removeEventListener('abort', onAbort)
          callback()
        }
        const onAbort = () => {
          const error = new Error(`Harness ${provider} settings action canceled.`)
          error.name = 'AbortError'
          finish(() => reject(error))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        runtimeReady.then(
          () => finish(() => resolve()),
          (error) => finish(() => reject(error)),
        )
        if (signal.aborted) onAbort()
      })
    } else {
      await runtimeReady
    }
  }
  if (input.signal?.aborted) {
    const error = new Error(`Harness ${provider} settings action canceled.`)
    error.name = 'AbortError'
    throw error
  }
  return await extension.settings.execute(input)
}
